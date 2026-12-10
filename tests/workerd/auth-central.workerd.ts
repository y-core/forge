// The unit specs drive each half of central mode against a stand-in for the other; this one runs the auth host and two apps
// as Workers, each app calling the auth host's back channel only through its `AUTH` service binding's RPC methods, over real D1.
import { readFileSync } from "node:fs";

import { expect, test } from "@playwright/test";

import { generateClientSecret, hashClientSecret } from "../../src/auth/clients/secret";
import { createAuthClientStore } from "../../src/auth/issuer/stores/clients";
import { createAuthClientGrantStore } from "../../src/auth/issuer/stores/grants";
import { createAuthUserTombstoneStore } from "../../src/auth/issuer/stores/tombstones";
import { markAuthDeletionGapReconciled } from "../../src/auth/relying/deletions";
import { createAdminUserStore } from "../../src/auth/stores/admin-users";
import { createFactorStore } from "../../src/auth/stores/factors";
import { createUserStore } from "../../src/auth/stores/users";
import { CSRF_FIELD_DEFAULT, TURNSTILE_FIELD_DEFAULT } from "../../src/form/constants";
import { createD1Client } from "../../src/storage/db/client";
import type { D1Database } from "../../src/storage/db/types";
import { generateUuidv7 } from "../../src/storage/db/uuid";
import { applyTestMigrations } from "../../src/testing/d1/migrations";
import { serveWorker } from "../../src/testing/harness";
import type { ServedWorker } from "../../src/testing/harness";
import { deriveTotpCodes } from "../../src/testing/totp";
import notesSecrets from "../fixtures/auth-central/app/secrets.fixtures";
import type { IssuerEnv } from "../fixtures/auth-central/issuer/app";
import { TURNSTILE_STAND_IN_PREFIX } from "../fixtures/turnstile-stand-in";
import { fleetBrowser, issuerSessionCookie } from "./auth-central.fixture";

const fixture = new URL("../fixtures/auth-central/", import.meta.url);
const ISSUER = "https://auth.devbox.test:8443";
const NOTES = "https://notes.devbox.test:8443";
const BOOKS = "https://books.devbox.test:8443";
const WORKER = { issuer: "auth-central-issuer", notes: "auth-central-notes", books: "auth-central-books" } as const;
// The auth host reached on an internal name, as behind a proxy that rewrites the Host; its public origin stays ISSUER.
const ISSUER_ALIAS = "https://auth-internal.devbox.test:8443";
const HOSTS = {
  [new URL(ISSUER).host]: WORKER.issuer,
  [new URL(ISSUER_ALIAS).host]: WORKER.issuer,
  [new URL(NOTES).host]: WORKER.notes,
  [new URL(BOOKS).host]: WORKER.books,
};
const booksSecret = generateClientSecret();

let fleet: ServedWorker;
let issuerDb: D1Database;
let issuerEnv: IssuerEnv;
let notesDb: D1Database;
let clients: { readonly notes: string; readonly books: string };

test.describe.configure({ mode: "serial", timeout: 180_000 });

function schema(path: string): { name: string; sql: string } {
  const url = new URL(path, fixture);
  return { name: url.pathname, sql: readFileSync(url, "utf-8") };
}

async function register(slug: string, origin: string, secret: string): Promise<string> {
  const created = await createAuthClientStore(createD1Client(issuerDb)).create(
    {
      slug,
      name: slug,
      redirectUris: [`${origin}/auth/callback`],
      postLogoutUris: [`${origin}/`],
      secretHash: await hashClientSecret(secret),
      access: { policy: "invite" },
    },
    { at: Date.now(), adminId: null },
  );
  if (!created.ok) throw created.error;
  return created.data.id;
}

test.beforeAll(async () => {
  fleet = await serveWorker({
    config: new URL("issuer/wrangler.jsonc", fixture).pathname,
    secretsModule: "secrets.ts",
    with: [
      { config: new URL("notes/wrangler.jsonc", fixture).pathname, secretsModule: "../app/secrets.ts" },
      {
        config: new URL("books/wrangler.jsonc", fixture).pathname,
        secretsModule: "../app/secrets.ts",
        secrets: { AUTH_CLIENT_SECRET: booksSecret },
      },
    ],
  });
  issuerEnv = await fleet.harness.getWorker<IssuerEnv>(WORKER.issuer).getEnv();
  issuerDb = issuerEnv.DB as D1Database;
  await applyTestMigrations(issuerDb, [schema("../../../src/auth/schema.sql"), schema("../../../src/auth/issuer/schema.sql")], "auth-central");
  for (const app of [WORKER.notes, WORKER.books]) {
    const { DB } = await fleet.harness.getWorker<{ DB: D1Database }>(app).getEnv();
    await applyTestMigrations(DB, [schema("../../../src/auth/relying/schema.sql"), schema("app/schema.sql")], "auth-central");
  }
  clients = { notes: await register("notes", NOTES, notesSecrets.AUTH_CLIENT_SECRET), books: await register("books", BOOKS, booksSecret) };
  await fleet.setVars({ [WORKER.notes]: { AUTH_CLIENT_ID: clients.notes }, [WORKER.books]: { AUTH_CLIENT_ID: clients.books } });
  // A reload poisons every binding stub read before it, so the spec reads them again, over the storage the reload kept.
  issuerEnv = await fleet.harness.getWorker<IssuerEnv>(WORKER.issuer).getEnv();
  issuerDb = issuerEnv.DB as D1Database;
  notesDb = (await fleet.harness.getWorker<{ DB: D1Database }>(WORKER.notes).getEnv()).DB;
});

test.afterAll(async () => {
  await fleet?.harness.close();
});

async function account(grants: Partial<Record<keyof typeof clients, string>>, { enrolled = true }: { enrolled?: boolean } = {}): Promise<string> {
  const email = `${generateUuidv7()}@example.com`;
  const created = await createUserStore(createD1Client(issuerDb)).create(
    { email, emailKey: email, emailVerifiedAt: Date.now(), isAdmin: false },
    Date.now(),
  );
  if (!created.ok) throw created.error;
  for (const [app, role] of Object.entries(grants)) {
    const granted = await createAuthClientGrantStore(createD1Client(issuerDb)).put(
      { userId: created.data.id, clientId: clients[app as keyof typeof clients] },
      role,
      { at: Date.now(), adminId: null },
    );
    if (!granted.ok) throw granted.error;
  }
  if (enrolled) {
    const app = await createFactorStore(createD1Client(issuerDb)).enroll(
      { userId: created.data.id, kind: "totp-app", secret: new Uint8Array([9]), confirmedAt: Date.now() },
      Date.now(),
    );
    if (!app.ok) throw app.error;
  }
  return created.data.id;
}

async function atIssuer(userId: string, steppedUp = true) {
  const browser = fleetBrowser(fleet.harness, HOSTS);
  const stepUpAt = steppedUp ? Date.now() - 1_000 : undefined;
  const [name, value] = (await issuerSessionCookie(issuerEnv, ISSUER, userId, stepUpAt)).split("=") as [string, string];
  browser.jar(new URL(ISSUER).host).set(name, value);
  return browser;
}

async function signedIn(userId: string, apps: readonly string[] = [NOTES]) {
  const browser = await atIssuer(userId);
  for (const app of apps) {
    const { res } = await browser.follow(`${app}/notes`);
    if (res.status !== 200) throw new Error(`signedIn: ${app}/notes answered ${res.status} after the sign-in`);
  }
  return browser;
}

function at(url: string): string {
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname}`;
}

function formAt(html: string, pathname: string): { action: string; csrf: string } {
  for (const form of html.matchAll(/<form\b[^>]*\baction="([^"]*)"[^>]*>([\s\S]*?)<\/form>/g)) {
    const action = (form[1] ?? "").replaceAll("&amp;", "&");
    if (new URL(action, ISSUER).pathname !== pathname) continue;
    const csrf = new RegExp(`name="${CSRF_FIELD_DEFAULT}" value="([^"]+)"`).exec(form[2] ?? "")?.[1];
    if (csrf === undefined) throw new Error(`formAt: the form posting to ${pathname} holds no CSRF token`);
    return { action, csrf };
  }
  throw new Error(`formAt: no form posts to ${pathname}`);
}

function textAt(html: string, ref: string): string {
  return (new RegExp(`data-ref="${ref}"[^>]*>([^<]*)<`).exec(html)?.[1] ?? "").replaceAll("&amp;", "&").trim();
}

function hrefAt(html: string, ref: string): string | undefined {
  const tag = new RegExp(`<a\\b[^>]*\\bdata-ref="${ref}"[^>]*>`).exec(html)?.[0] ?? "";
  return /\bhref="([^"]*)"/.exec(tag)?.[1];
}

async function refusal(res: Response): Promise<{ status: number; location: string | null }> {
  await res.body?.cancel();
  return { status: res.status, location: res.headers.get("location") };
}

test("signs in through /authorize and the callback with a code and PKCE, landing on the guarded route it started from", async () => {
  const userId = await account({ notes: "member" });
  const browser = await atIssuer(userId);
  const { res, visited } = await browser.follow(`${NOTES}/notes`);
  const authorize = new URL(visited[2] ?? "");
  const callback = new URL(visited[3] ?? "");
  expect(visited.map(at)).toEqual([`${NOTES}/notes`, `${NOTES}/auth/signin`, `${ISSUER}/authorize`, `${NOTES}/auth/callback`, `${NOTES}/notes`]);
  expect([
    authorize.searchParams.get("client_id"),
    authorize.searchParams.get("redirect_uri"),
    authorize.searchParams.get("code_challenge_method"),
    callback.searchParams.get("iss"),
    callback.searchParams.get("state") === authorize.searchParams.get("state"),
  ]).toEqual([clients.notes, `${NOTES}/auth/callback`, "S256", ISSUER, true]);
  expect([res.status, await res.json()]).toEqual([200, { userId, role: "member" }]);
});

test("answers a callback whose code the auth host cannot redeem with the app's own 503 page, uncached and naming no reason", async () => {
  const userId = await account({ books: "member" });
  const browser = await atIssuer(userId);
  const clientStore = createAuthClientStore(createD1Client(issuerDb));
  const started = await browser.send(`${BOOKS}/auth/signin`);
  const authorized = await browser.send(started.headers.get("location") ?? "");
  const callback = authorized.headers.get("location") ?? "";
  let res: Response;
  let body: string;
  try {
    const disabled = await clientStore.setDisabled(clients.books, true, { at: Date.now(), adminId: null });
    if (!disabled.ok || !disabled.data) throw new Error("the books client was not disabled");
    res = await browser.send(callback);
    body = await res.text();
  } finally {
    await clientStore.setDisabled(clients.books, false, { at: Date.now(), adminId: null });
  }

  expect([started.status, authorized.status, at(callback)]).toEqual([302, 302, `${BOOKS}/auth/callback`]);
  expect([res.status, res.headers.get("content-type"), res.headers.get("cache-control"), body]).toEqual([
    503,
    "text/html; charset=utf-8",
    "no-store",
    `<!DOCTYPE html><html lang="en"><head><title>Notes</title></head><body>
<h1>Sign-in did not finish</h1>
<p><a href="/auth/signin">Try again</a></p>
</body></html>`,
  ]);
  expect(body.includes("unavailable")).toBe(false);
});

test("names the registered app on the issuer's sign-in page, in the popup too, and no app for a client paired with another's callback", async () => {
  const browser = fleetBrowser(fleet.harness, HOSTS);
  const page = await browser.follow(`${NOTES}/notes`);
  const popup = await browser.follow(`${NOTES}/auth/signin/popup`);
  const signinFor = (clientId: string) => {
    const authorize = new URLSearchParams({
      client_id: clientId,
      redirect_uri: `${NOTES}/auth/callback`,
      state: "s-123",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
    });
    return `${ISSUER}/auth/signin?next=${encodeURIComponent(`/authorize?${authorize.toString()}`)}`;
  };
  const paired = await browser.send(signinFor(clients.notes));
  const mismatched = await browser.send(signinFor(clients.books));
  const mismatchedHtml = await mismatched.text();
  const header = /data-slot="card-header"[\s\S]*?data-slot="card-content"/.exec(mismatchedHtml)?.[0] ?? "";

  expect([page.visited.map(at), page.res.status, textAt(await page.res.text(), "journey-app-name")]).toEqual([
    [`${NOTES}/notes`, `${NOTES}/auth/signin`, `${ISSUER}/authorize`, `${ISSUER}/auth/signin`],
    200,
    "notes",
  ]);
  expect([popup.visited.map(at).at(-1), popup.res.status, textAt(await popup.res.text(), "journey-app-name")]).toEqual([
    `${ISSUER}/auth/signin`,
    200,
    "notes",
  ]);
  expect([paired.status, textAt(await paired.text(), "journey-app-name")]).toEqual([200, "notes"]);
  expect([mismatched.status, mismatchedHtml.includes('data-ref="journey-app"'), header === "", /notes|books|Continue to/i.test(header)]).toEqual([
    200,
    false,
    false,
    false,
  ]);
});

test("sends a user owing an enrollment from /authorize to enroll, and returns them to /authorize once enrolled", async () => {
  const userId = await account({ notes: "member" }, { enrolled: false });
  const browser = await atIssuer(userId, false);
  const { res, visited } = await browser.follow(`${NOTES}/notes`);
  const authorize = new URL(visited[2] ?? "");
  const authorizePath = `${authorize.pathname}${authorize.search}`;
  expect(visited.map(at)).toEqual([`${NOTES}/notes`, `${NOTES}/auth/signin`, `${ISSUER}/authorize`, `${ISSUER}/auth/enroll/totp`]);
  expect(new URL(visited[3] ?? "").searchParams.get("next")).toBe(authorizePath);
  expect(res.status).toBe(200);

  const begin = formAt(await res.text(), "/auth/enroll/totp/begin");
  const begun = await browser.post(new URL(begin.action, ISSUER).href, { [CSRF_FIELD_DEFAULT]: begin.csrf });
  expect(begun.status).toBe(303);
  const enrollPage = await (await browser.follow(new URL(begun.headers.get("location") ?? "", ISSUER).href)).res.text();
  const uri = textAt(enrollPage, "totp-uri");
  const enroll = formAt(enrollPage, "/auth/enroll/totp");
  const t0 = Date.now();
  const enrolled = await browser.post(new URL(enroll.action, ISSUER).href, {
    code: (await deriveTotpCodes(uri, t0)).current,
    [CSRF_FIELD_DEFAULT]: enroll.csrf,
  });
  const toVerify = new URL(enrolled.headers.get("location") ?? "", ISSUER);
  expect([enrolled.status, toVerify.pathname, toVerify.searchParams.get("next")]).toEqual([303, "/auth/verify", authorizePath]);

  const verify = formAt(await (await browser.send(toVerify.href)).text(), "/auth/verify");
  const verified = await browser.post(new URL(verify.action, ISSUER).href, {
    code: (await deriveTotpCodes(uri, t0 + 30_000)).current,
    [TURNSTILE_FIELD_DEFAULT]: `${TURNSTILE_STAND_IN_PREFIX}auth-verify@auth.devbox.test`,
    [CSRF_FIELD_DEFAULT]: verify.csrf,
  });
  const toCodes = new URL(verified.headers.get("location") ?? "", ISSUER);
  expect([verified.status, toCodes.pathname, toCodes.searchParams.get("next")]).toEqual([303, "/account/recovery-codes", authorizePath]);

  const generate = formAt(await (await browser.send(toCodes.href)).text(), "/account/recovery-codes");
  const generated = await browser.post(new URL(generate.action, ISSUER).href, { [CSRF_FIELD_DEFAULT]: generate.csrf });
  const codesPage = await generated.text();
  const codes = textAt(codesPage, "recovery-codes")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const confirm = formAt(codesPage, "/account/recovery-codes/confirm");
  const confirmed = await browser.post(new URL(confirm.action, ISSUER).href, { code: codes[0] ?? "", [CSRF_FIELD_DEFAULT]: confirm.csrf });
  expect([generated.status, await refusal(confirmed)]).toEqual([200, { status: 303, location: authorizePath }]);

  const back = await browser.follow(new URL(authorizePath, ISSUER).href);
  expect(back.visited.map(at)).toEqual([`${ISSUER}/authorize`, `${NOTES}/auth/callback`, `${NOTES}/notes`]);
  expect([back.res.status, await back.res.json()]).toEqual([200, { userId, role: "member" }]);
});

test("sends a visitor the auth host holds no grant for to its access-denied page, and the app stays signed out", async () => {
  const userId = await account({ books: "member" });
  const browser = await atIssuer(userId);
  const { res, visited } = await browser.follow(`${NOTES}/notes`);
  await res.body?.cancel();
  expect([res.status, visited.map(at).at(-1), await refusal(await browser.send(`${NOTES}/notes`))]).toEqual([
    403,
    `${ISSUER}/authorize`,
    { status: 302, location: "/auth/signin?next=%2Fnotes" },
  ]);
});

test("sends ISSUER as iss from an /authorize reached on another host, and the app's callback accepts it", async () => {
  const userId = await account({ notes: "member" });
  const browser = fleetBrowser(fleet.harness, HOSTS);
  const [name, value] = (await issuerSessionCookie(issuerEnv, ISSUER_ALIAS, userId, Date.now() - 1_000)).split("=") as [string, string];
  browser.jar(new URL(ISSUER_ALIAS).host).set(name, value);
  const started = await browser.send(`${NOTES}/notes`);
  const signin = await browser.send(new URL(started.headers.get("location") ?? "", NOTES).href);
  const authorize = new URL(signin.headers.get("location") ?? "");
  const aliased = new URL(`${authorize.pathname}${authorize.search}`, ISSUER_ALIAS).href;
  const authorized = await browser.send(aliased);
  const callback = new URL(authorized.headers.get("location") ?? "");
  const { res, visited } = await browser.follow(callback.href);

  expect([at(authorize.href), authorized.status, at(callback.href), callback.searchParams.get("iss")]).toEqual([
    `${ISSUER}/authorize`,
    302,
    `${NOTES}/auth/callback`,
    ISSUER,
  ]);
  expect([visited.map(at), res.status, await res.json()]).toEqual([[`${NOTES}/auth/callback`, `${NOTES}/notes`], 200, { userId, role: "member" }]);
});

test("links the auth host's /account back to the app its ?client= names, at the app's registered origin", async () => {
  const browser = await atIssuer(await account({ notes: "member" }));
  const res = await browser.send(`${ISSUER}/account?client=${clients.notes}`);
  const html = await res.text();
  expect([res.status, hrefAt(html, "auth-return-to-app"), textAt(html, "auth-return-to-app")]).toEqual([200, NOTES, "Return to notes"]);
});

const ACCOUNT_WITHOUT_LINK = '<!DOCTYPE html><html lang="en"><head><title>Account</title></head><body><h1>Account</h1></body></html>';

for (const { label, client } of [
  { label: "an unregistered client", client: () => generateUuidv7() },
  { label: "a value that is no client id", client: () => "javascript:alert(1)" },
]) {
  test(`renders the auth host's /account with no link back, and no echo, for ${label}`, async () => {
    const browser = await atIssuer(await account({ notes: "member" }));
    const res = await browser.send(`${ISSUER}/account?client=${encodeURIComponent(client())}`);
    expect([res.status, await res.text()]).toEqual([200, ACCOUNT_WITHOUT_LINK]);
  });
}

test("renders the auth host's /account with no link back, and no echo, for a disabled client", async () => {
  const browser = await atIssuer(await account({ books: "member" }));
  const clientStore = createAuthClientStore(createD1Client(issuerDb));
  let res: Response;
  let body: string;
  try {
    const disabled = await clientStore.setDisabled(clients.books, true, { at: Date.now(), adminId: null });
    if (!disabled.ok || !disabled.data) throw new Error("the books client was not disabled");
    res = await browser.send(`${ISSUER}/account?client=${clients.books}`);
    body = await res.text();
  } finally {
    await clientStore.setDisabled(clients.books, false, { at: Date.now(), adminId: null });
  }
  expect([res.status, body]).toEqual([200, ACCOUNT_WITHOUT_LINK]);
});

test("points the app's nav account link at the auth host's /account naming the app's client", async () => {
  const browser = await signedIn(await account({ notes: "member" }));
  const page = await (await browser.send(`${NOTES}/account`)).text();
  expect(hrefAt(page, "account")).toBe(`${ISSUER}/account?client=${clients.notes}`);
});

test("a revoked grant refuses the app's very next request", async () => {
  const userId = await account({ notes: "member" });
  const browser = await signedIn(userId);
  const before = await browser.send(`${NOTES}/notes`);
  const revoked = await createAuthClientGrantStore(createD1Client(issuerDb)).revoke(
    { userId, clientId: clients.notes },
    { at: Date.now(), adminId: null },
  );
  const after = await browser.send(`${NOTES}/notes`);
  expect([before.status, await before.json(), revoked]).toEqual([200, { userId, role: "member" }, { ok: true, data: true }]);
  expect(await refusal(after)).toEqual({ status: 302, location: "/auth/signin?next=%2Fnotes" });
});

test("a demotion is seen by requireClientRole on the app's very next request", async () => {
  const userId = await account({ notes: "admin" });
  const browser = await signedIn(userId);
  const before = await browser.send(`${NOTES}/admin`);
  const demoted = await createAuthClientGrantStore(createD1Client(issuerDb)).put({ userId, clientId: clients.notes }, "member", {
    at: Date.now(),
    adminId: null,
  });
  const after = await browser.send(`${NOTES}/admin`);
  const still = await browser.send(`${NOTES}/notes`);
  expect([before.status, await before.text(), demoted.ok]).toEqual([200, "Administration.", true]);
  expect([after.status, await after.text(), still.status, await still.json()]).toEqual([403, "Forbidden", 200, { userId, role: "member" }]);
});

test("a session one app holds never resolves at another app, though the user holds a grant for both", async () => {
  const userId = await account({ notes: "member", books: "member" });
  const browser = await signedIn(userId);
  const own = await browser.send(`${NOTES}/notes`);
  const booksJar = browser.jar(new URL(BOOKS).host);
  booksJar.clear();
  for (const [name, value] of browser.jar(new URL(NOTES).host)) booksJar.set(name, value);
  const presented = await browser.send(`${BOOKS}/notes`);
  expect([own.status, await own.json()]).toEqual([200, { userId, role: "member" }]);
  expect(await refusal(presented)).toEqual({ status: 302, location: "/auth/signin?next=%2Fnotes" });
});

test("the global sign-out ends the parent session, and with it the session every app holds", async () => {
  const userId = await account({ notes: "member", books: "member" });
  const browser = await signedIn(userId, [NOTES, BOOKS]);
  const page = await (await browser.send(`${NOTES}/account`)).text();
  const token = new RegExp(`name="${CSRF_FIELD_DEFAULT}" value="([^"]+)"`).exec(page)?.[1] ?? "";
  const leaving = await browser.post(`${NOTES}/auth/signout`, { [CSRF_FIELD_DEFAULT]: token });
  const confirm = new URL(leaving.headers.get("location") ?? "");
  const confirmPage = await (await browser.send(confirm.href)).text();
  const action = (/action="([^"]*)"/.exec(confirmPage)?.[1] ?? "").replaceAll("&amp;", "&");
  const issuerToken = new RegExp(`name="${CSRF_FIELD_DEFAULT}" value="([^"]+)"`).exec(confirmPage)?.[1] ?? "";
  const signedOut = await browser.post(new URL(action, ISSUER).href, { [CSRF_FIELD_DEFAULT]: issuerToken });

  expect([leaving.status, at(confirm.href), confirm.searchParams.get("client_id"), confirm.searchParams.get("post_logout_redirect_uri")]).toEqual([
    303,
    `${ISSUER}/signout`,
    clients.notes,
    `${NOTES}/`,
  ]);
  expect(await refusal(signedOut)).toEqual({ status: 303, location: `${NOTES}/` });
  expect([await refusal(await browser.send(`${BOOKS}/notes`)), await refusal(await browser.send(`${NOTES}/notes`))]).toEqual([
    { status: 302, location: "/auth/signin?next=%2Fnotes" },
    { status: 302, location: "/auth/signin?next=%2Fnotes" },
  ]);
});

test("a deleted account reaches the app through syncAuthDeletions, which removes its rows and moves the cursor past it", async () => {
  const [gone, kept] = [await account({ notes: "member" }), await account({ notes: "member" })];
  await notesDb.batch([
    notesDb.prepare("INSERT INTO notes (user_id, body) VALUES (?, 'gone')").bind(gone),
    notesDb.prepare("INSERT INTO notes (user_id, body) VALUES (?, 'kept')").bind(kept),
  ]);
  const removed = await createAdminUserStore(createD1Client(issuerDb)).remove(gone);
  const tombstones = await createAuthUserTombstoneStore(createD1Client(issuerDb)).listAfter(0, 10);
  if (!tombstones.ok) throw tombstones.error;

  const run = await fleet.harness.getWorker(WORKER.notes).scheduled({ cron: "*/5 * * * *" });
  const notes = await notesDb.prepare("SELECT user_id, body FROM notes ORDER BY id").all<{ user_id: string; body: string }>();
  const cursor = await notesDb.prepare("SELECT last_seq FROM auth_deletion_cursor").first<{ last_seq: number }>();
  expect([removed, tombstones.data.map((tombstone) => tombstone.userId)]).toEqual([{ ok: true, data: "changed" }, [gone]]);
  expect([run.outcome, notes.results, cursor?.last_seq]).toEqual(["ok", [{ user_id: kept, body: "kept" }], tombstones.data[0]?.seq]);
});

test("a cursor below a purged tombstone fails the pull at gap, and resumes at oldest - 1 once the app has reconciled", async () => {
  // Runs on the cursor the previous case left: two more deletions, the older one's tombstone purged as a 90-day purge would.
  const [lost, seen] = [await account({ notes: "member" }), await account({ notes: "member" })];
  await notesDb.batch([
    notesDb.prepare("INSERT INTO notes (user_id, body) VALUES (?, 'lost')").bind(lost),
    notesDb.prepare("INSERT INTO notes (user_id, body) VALUES (?, 'seen')").bind(seen),
  ]);
  const admin = createAdminUserStore(createD1Client(issuerDb));
  const removed = [await admin.remove(lost), await admin.remove(seen)];
  await issuerDb.prepare("DELETE FROM auth_user_tombstones WHERE seq < (SELECT MAX(seq) FROM auth_user_tombstones)").run();
  const before = await notesDb.prepare("SELECT last_seq FROM auth_deletion_cursor").first<{ last_seq: number }>();
  const oldest = await createAuthUserTombstoneStore(createD1Client(issuerDb)).oldestSeq();
  if (!oldest.ok) throw oldest.error;

  const gapped = await fleet.harness.getWorker(WORKER.notes).scheduled({ cron: "*/5 * * * *" });
  const held = await notesDb.prepare("SELECT body FROM notes WHERE body IN ('lost', 'seen') ORDER BY id").all<{ body: string }>();
  const stayed = await notesDb.prepare("SELECT last_seq FROM auth_deletion_cursor").first<{ last_seq: number }>();
  await notesDb.prepare("DELETE FROM notes WHERE user_id = ?").bind(lost).run();
  const skipped = await markAuthDeletionGapReconciled(createD1Client(notesDb), oldest.data);
  const resumed = await fleet.harness.getWorker(WORKER.notes).scheduled({ cron: "*/5 * * * *" });
  const left = await notesDb.prepare("SELECT body FROM notes WHERE body IN ('lost', 'seen')").all<{ body: string }>();
  const after = await notesDb.prepare("SELECT last_seq FROM auth_deletion_cursor").first<{ last_seq: number }>();

  expect(removed).toEqual([
    { ok: true, data: "changed" },
    { ok: true, data: "changed" },
  ]);
  expect([gapped.outcome, held.results.map((row) => row.body), stayed?.last_seq]).toEqual(["exception", ["lost", "seen"], before?.last_seq]);
  expect(skipped).toEqual({ ok: true, data: true });
  expect([resumed.outcome, left.results, after?.last_seq]).toEqual(["ok", [], oldest.data]);
});

test("markAuthDeletionGapReconciled moves an app's cursor to oldest - 1, never backwards, over the app's own D1", async () => {
  const booksDb = (await fleet.harness.getWorker<{ DB: D1Database }>(WORKER.books).getEnv()).DB;
  const db = createD1Client(booksDb);
  const cursor = () => booksDb.prepare("SELECT last_seq, updated_at FROM auth_deletion_cursor").all<{ last_seq: number; updated_at: number }>();
  const empty = (await cursor()).results;
  const seen: unknown[] = [];
  for (const [oldest, stamp] of [
    [10, 1000],
    [10, 2000],
    [5, 3000],
    [20, 4000],
  ] as const) {
    seen.push([await markAuthDeletionGapReconciled(db, oldest, stamp), (await cursor()).results]);
  }

  expect(empty).toEqual([]);
  expect(seen).toEqual([
    [{ ok: true, data: true }, [{ last_seq: 9, updated_at: 1000 }]],
    [{ ok: true, data: false }, [{ last_seq: 9, updated_at: 1000 }]],
    [{ ok: true, data: false }, [{ last_seq: 9, updated_at: 1000 }]],
    [{ ok: true, data: true }, [{ last_seq: 19, updated_at: 4000 }]],
  ]);
});
