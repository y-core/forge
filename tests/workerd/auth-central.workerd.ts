// The unit specs drive each half of central mode against a stand-in for the other; this one runs the auth host and two apps
// as Workers, each app calling the auth host's back channel only through its `AUTH` service binding's RPC methods, over real D1.
import { readFileSync } from "node:fs";

import { expect, test } from "@playwright/test";

import { AUTH_FRESH_STEP_UP_MS, AUTH_STEP_UP_MAX_MS } from "../../src/auth/config";
import { createAuthClientStore } from "../../src/auth/issuer/stores/clients";
import { createAuthClientGrantStore } from "../../src/auth/issuer/stores/grants";
import { createAuthUserTombstoneStore } from "../../src/auth/issuer/stores/tombstones";
import { importAuthKeyRing } from "../../src/auth/keys/ring";
import { openAuthToken } from "../../src/auth/keys/token";
import { markAuthDeletionGapReconciled } from "../../src/auth/relying/deletions";
import { createAdminUserStore } from "../../src/auth/stores/admin-users";
import { createFactorStore } from "../../src/auth/stores/factors";
import { createUserStore } from "../../src/auth/stores/users";
import { attrsOf, elementsOf, textOf } from "../../src/auth/web/web.fixture";
import { CSRF_FIELD_DEFAULT, TURNSTILE_FIELD_DEFAULT } from "../../src/form/constants";
import { createD1Client } from "../../src/storage/db/client";
import type { D1Database } from "../../src/storage/db/types";
import { convertUuidToBytes, generateUuidv7 } from "../../src/storage/db/uuid";
import { registerTestAuthClient } from "../../src/testing/auth-client";
import { applyTestMigrations } from "../../src/testing/d1/migrations";
import { serveWorker } from "../../src/testing/harness";
import type { ServedWorker } from "../../src/testing/harness";
import { deriveTotpCodes } from "../../src/testing/totp";
import { readQrCode } from "../../src/ui/core/qr-code.fixture";
import { fixtures } from "../fixtures/auth-central/app/secrets.fixtures";
import type { IssuerEnv } from "../fixtures/auth-central/issuer/app";
// warden-allow code-rules-import-alias — each secrets module exports `fixtures`
import { fixtures as issuerFixtures } from "../fixtures/auth-central/issuer/secrets.fixtures";
import { solveStandIn } from "../fixtures/turnstile-stand-in";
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
const booksSecret = "Ym9va3MtZml4dHVyZS1jbGllbnQtc2VjcmV0LTMyYnk";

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
  return (
    await registerTestAuthClient(issuerDb, {
      slug,
      name: slug,
      redirectUris: [`${origin}/auth/callback`],
      postLogoutUris: [`${origin}/`],
      access: { policy: "invite" },
      secret,
    })
  ).id;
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
  clients = { notes: await register("notes", NOTES, fixtures.AUTH_CLIENT_SECRET), books: await register("books", BOOKS, booksSecret) };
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
  const browser = fleetBrowser(fleet, HOSTS);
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

function recoveryCodesAt(html: string): string[] {
  const grid = /<ul\b[^>]*\bdata-ref="recovery-codes"[^>]*>([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? "";
  return [...grid.matchAll(/<li>([^<]*)<\/li>/g)].map((item) => item[1] ?? "");
}

function savedFieldsAt(html: string): { code: string; saved: string } {
  return { code: /<input type="hidden" name="code" value="([^"]*)"/.exec(html)?.[1] ?? "", saved: "yes" };
}

function hrefAt(html: string, ref: string): string | undefined {
  const tag = new RegExp(`<a\\b[^>]*\\bdata-ref="${ref}"[^>]*>`).exec(html)?.[0] ?? "";
  return /\bhref="([^"]*)"/.exec(tag)?.[1];
}

function topLinksAt(html: string): { href: string | undefined; kind: string | undefined; text: string }[] {
  return elementsOf(html, "a", 'data-ref="auth-top-link"').map((link) => {
    const attrs = attrsOf(link, 'data-ref="auth-top-link"');
    return { href: attrs.href, kind: attrs["data-kind"], text: textOf(link, "a", 'data-ref="auth-top-link"').replace(/<[^>]*>/g, "") };
  });
}

async function refusal(res: Response): Promise<{ status: number; location: string | null }> {
  await res.body?.cancel();
  return { status: res.status, location: res.headers.get("location") };
}

async function enrollTotpBackTo(browser: ReturnType<typeof fleetBrowser>, enrollStart: string, authorizePath: string): Promise<void> {
  const begin = formAt(enrollStart, "/auth/enroll/totp/begin");
  const begun = await browser.post(new URL(begin.action, ISSUER).href, { [CSRF_FIELD_DEFAULT]: begin.csrf });
  expect(begun.status).toBe(303);
  const enrollPage = await (await browser.follow(new URL(begun.headers.get("location") ?? "", ISSUER).href)).res.text();
  const uri = readQrCode(enrollPage);
  const enroll = formAt(enrollPage, "/auth/enroll/totp");
  const enrolled = await browser.post(new URL(enroll.action, ISSUER).href, {
    code: (await deriveTotpCodes(uri, Date.now())).current,
    [CSRF_FIELD_DEFAULT]: enroll.csrf,
  });
  const toCodes = new URL(enrolled.headers.get("location") ?? "", ISSUER);
  expect([enrolled.status, toCodes.pathname, toCodes.searchParams.get("next")]).toEqual([303, "/account/recovery-codes", authorizePath]);

  const generate = formAt(await (await browser.send(toCodes.href)).text(), "/account/recovery-codes");
  const generated = await browser.post(new URL(generate.action, ISSUER).href, { [CSRF_FIELD_DEFAULT]: generate.csrf });
  const codesPage = await generated.text();
  const confirm = formAt(codesPage, "/account/recovery-codes/confirm");
  const confirmed = await browser.post(new URL(confirm.action, ISSUER).href, { ...savedFieldsAt(codesPage), [CSRF_FIELD_DEFAULT]: confirm.csrf });
  expect([generated.status, recoveryCodesAt(codesPage).length, await refusal(confirmed)]).toEqual([
    200,
    10,
    { status: 303, location: authorizePath },
  ]);
}

async function emailedCode(userId: string): Promise<string> {
  const ring = await importAuthKeyRing([issuerFixtures.AUTH_KEY_A, issuerFixtures.AUTH_KEY_B]);
  // The sign-up mails its code from `waitUntil`, so the row may land just after the answer.
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const { results } = await issuerDb.prepare("SELECT token FROM auth_otp_state ORDER BY issued_at DESC").all<{ token: string }>();
    for (const { token } of results) {
      const opened = await openAuthToken(ring, "verify", token);
      const [subject, code] = opened.ok ? opened.data.payload.split("\0") : [];
      if (subject === userId && code !== undefined) return code;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`emailedCode: no live code for ${userId}`);
}

test("signs a new visitor up from the app's /auth/signup through prompt=create, back through /authorize to the app once enrolled", async () => {
  const clientStore = createAuthClientStore(createD1Client(issuerDb));
  const opened = await clientStore.setAccess(clients.notes, { policy: "open", defaultRole: "member" }, { at: Date.now(), adminId: null });
  if (!opened.ok || !opened.data) throw new Error("the notes client was not opened");
  try {
    const browser = fleetBrowser(fleet, HOSTS);
    const { res, visited } = await browser.follow(`${NOTES}/auth/signup?next=%2Fnotes`);
    const authorize = new URL(visited[1] ?? "");
    const authorizePath = `${authorize.pathname}${authorize.search}`;
    expect([visited.map(at), authorize.searchParams.get("prompt"), new URL(visited[2] ?? "").searchParams.get("next"), res.status]).toEqual([
      [`${NOTES}/auth/signup`, `${ISSUER}/authorize`, `${ISSUER}/auth/signup`],
      "create",
      authorizePath,
      200,
    ]);

    const email = `${generateUuidv7()}@example.com`;
    const signup = formAt(await res.text(), "/auth/signup");
    const submitted = await browser.post(new URL(signup.action, ISSUER).href, {
      email,
      [TURNSTILE_FIELD_DEFAULT]: solveStandIn("auth-signup", "auth.devbox.test"),
      [CSRF_FIELD_DEFAULT]: signup.csrf,
    });
    const toVerify = new URL(submitted.headers.get("location") ?? "", ISSUER);
    expect([submitted.status, toVerify.pathname, toVerify.searchParams.get("next")]).toEqual([303, "/auth/verify", authorizePath]);

    const user = await createUserStore(createD1Client(issuerDb)).findByEmailKey(email);
    if (!user.ok || user.data === null) throw new Error("the sign-up wrote no account");
    const verify = formAt(await (await browser.send(toVerify.href)).text(), "/auth/verify");
    const verified = await browser.post(new URL(verify.action, ISSUER).href, {
      code: await emailedCode(user.data.id),
      [TURNSTILE_FIELD_DEFAULT]: solveStandIn("auth-verify", "auth.devbox.test"),
      [CSRF_FIELD_DEFAULT]: verify.csrf,
    });
    const toEnroll = await browser.follow(new URL(verified.headers.get("location") ?? "", ISSUER).href);
    expect([verified.status, toEnroll.visited.map(at).at(-1)]).toEqual([303, `${ISSUER}/auth/enroll/totp`]);
    await enrollTotpBackTo(browser, await toEnroll.res.text(), authorizePath);

    const back = await browser.follow(new URL(authorizePath, ISSUER).href);
    expect(back.visited.map(at)).toEqual([`${ISSUER}/authorize`, `${NOTES}/auth/callback`, `${NOTES}/notes`]);
    expect([back.res.status, await back.res.json()]).toEqual([200, { userId: user.data.id, role: "member" }]);
  } finally {
    await clientStore.setAccess(clients.notes, { policy: "invite" }, { at: Date.now(), adminId: null });
  }
});

test("signs a visitor already signed in at the auth host in from /auth/signup with no sign-up page", async () => {
  const userId = await account({ notes: "member" });
  const browser = await atIssuer(userId);
  const { res, visited } = await browser.follow(`${NOTES}/auth/signup?next=%2Fnotes`);
  expect([visited.map(at), res.status, await res.json()]).toEqual([
    [`${NOTES}/auth/signup`, `${ISSUER}/authorize`, `${NOTES}/auth/callback`, `${NOTES}/notes`],
    200,
    { userId, role: "member" },
  ]);
});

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

async function staleSigninForm(): Promise<{ browser: ReturnType<typeof fleetBrowser>; form: { action: string; csrf: string }; asked: string }> {
  const browser = fleetBrowser(fleet, HOSTS);
  const { res, visited } = await browser.follow(`${NOTES}/notes`);
  const page = new URL(visited.at(-1) ?? "");
  expect([at(page.href), res.status]).toEqual([`${ISSUER}/auth/signin`, 200]);
  return { browser, form: formAt(await res.text(), "/auth/signin"), asked: page.searchParams.get("next") ?? "" };
}

test("a sign-in page left open while another tab signed in continues /authorize to the app", async () => {
  const userId = await account({ notes: "member" });
  const { browser, form, asked } = await staleSigninForm();
  const [name, value] = (await issuerSessionCookie(issuerEnv, ISSUER, userId, Date.now() - 1_000)).split("=") as [string, string];
  browser.jar(new URL(ISSUER).host).set(name, value);

  const posted = await browser.post(new URL(form.action, ISSUER).href, { email: "ada@example.com", _csrf: form.csrf });
  const back = new URL(posted.headers.get("location") ?? "", ISSUER);
  const { res, visited } = await browser.follow(back.href);

  expect([posted.status, back.pathname, [...back.searchParams.keys()], back.searchParams.get("next"), new URL(asked, ISSUER).pathname]).toEqual([
    303,
    "/auth/signin",
    ["next"],
    asked,
    "/authorize",
  ]);
  expect([visited.map(at), res.status, await res.json()]).toEqual([
    [`${ISSUER}/auth/signin`, `${ISSUER}/authorize`, `${NOTES}/auth/callback`, `${NOTES}/notes`],
    200,
    { userId, role: "member" },
  ]);
});

test("sends a sign-in page left open while its session was replaced by a fresh anonymous one back to a fresh form", async () => {
  const { browser, form, asked } = await staleSigninForm();
  browser.jar(new URL(ISSUER).host).clear();
  await (await browser.send(`${ISSUER}/auth/signin`)).body?.cancel();

  const posted = await browser.post(new URL(form.action, ISSUER).href, { email: "ada@example.com", _csrf: form.csrf });
  const back = new URL(posted.headers.get("location") ?? "", ISSUER);
  const page = await browser.send(back.href);
  const fresh = formAt(await page.text(), "/auth/signin");

  expect([posted.status, back.pathname, back.searchParams.get("next"), page.status, fresh.csrf !== "" && fresh.csrf !== form.csrf]).toEqual([
    303,
    "/auth/signin",
    asked,
    200,
    true,
  ]);
});

test("a sign-up page left open while another tab signed in continues /authorize?prompt=create to the app", async () => {
  const userId = await account({ notes: "member" });
  const browser = fleetBrowser(fleet, HOSTS);
  const opened = await browser.follow(`${NOTES}/auth/signup?next=%2Fnotes`);
  const page = new URL(opened.visited.at(-1) ?? "");
  expect([at(page.href), opened.res.status]).toEqual([`${ISSUER}/auth/signup`, 200]);
  const form = formAt(await opened.res.text(), "/auth/signup");
  const asked = page.searchParams.get("next") ?? "";
  const [name, value] = (await issuerSessionCookie(issuerEnv, ISSUER, userId, Date.now() - 1_000)).split("=") as [string, string];
  browser.jar(new URL(ISSUER).host).set(name, value);

  const posted = await browser.post(new URL(form.action, ISSUER).href, { email: "eve@example.com", _csrf: form.csrf });
  const back = new URL(posted.headers.get("location") ?? "", ISSUER);
  const { res, visited } = await browser.follow(back.href);

  expect([posted.status, back.pathname, back.searchParams.get("next"), new URL(asked, ISSUER).searchParams.get("prompt")]).toEqual([
    303,
    "/auth/signup",
    asked,
    "create",
  ]);
  expect([visited.map(at), res.status, await res.json()]).toEqual([
    [`${ISSUER}/auth/signup`, `${ISSUER}/authorize`, `${NOTES}/auth/callback`, `${NOTES}/notes`],
    200,
    { userId, role: "member" },
  ]);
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

test("names the registered app on the issuer's sign-in page, and no app for a client paired with another's callback", async () => {
  const browser = fleetBrowser(fleet, HOSTS);
  const page = await browser.follow(`${NOTES}/notes`);
  const pageHtml = await page.res.text();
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
  const pairedHtml = await paired.text();
  const mismatched = await browser.send(signinFor(clients.books));
  const mismatchedHtml = await mismatched.text();
  const heading = (/<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(mismatchedHtml)?.[1] ?? "").replace(/<[^>]*>/g, "").trim();

  expect([page.visited.map(at), page.res.status, textAt(pageHtml, "journey-app-name")]).toEqual([
    [`${NOTES}/notes`, `${NOTES}/auth/signin`, `${ISSUER}/authorize`, `${ISSUER}/auth/signin`],
    200,
    "notes",
  ]);
  expect([paired.status, textAt(pairedHtml, "journey-app-name")]).toEqual([200, "notes"]);
  expect([
    mismatched.status,
    mismatchedHtml.includes('data-ref="journey-app"'),
    mismatchedHtml.includes('data-ref="journey-app-name"'),
    heading,
  ]).toEqual([200, false, false, "Sign in"]);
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

  await enrollTotpBackTo(browser, await res.text(), authorizePath);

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

test("returns a visitor without a grant to the app's callback as a 403 when the /authorize request asks for it", async () => {
  const browser = await atIssuer(await account({ books: "member" }));
  const started = await browser.send(`${NOTES}/auth/signin`);
  const { res, visited } = await browser.follow(`${started.headers.get("location") ?? ""}&denial=redirect`);
  await res.body?.cancel();
  expect([res.status, visited.map(at), new URL(visited.at(-1) ?? "").searchParams.get("error")]).toEqual([
    403,
    [`${ISSUER}/authorize`, `${NOTES}/auth/callback`],
    "access_denied",
  ]);
});

test("answers prompt=none for a signed-out visitor on the app's callback, showing no page", async () => {
  const browser = fleetBrowser(fleet, HOSTS);
  const started = await browser.send(`${NOTES}/auth/signin`);
  const res = await browser.send(`${started.headers.get("location") ?? ""}&prompt=none`);
  const location = new URL(res.headers.get("location") ?? "");
  expect([res.status, at(location.href), location.searchParams.get("error"), location.searchParams.get("iss")]).toEqual([
    302,
    `${NOTES}/auth/callback`,
    "login_required",
    ISSUER,
  ]);
});

test("sends ISSUER as iss from an /authorize reached on another host, and the app's callback accepts it", async () => {
  const userId = await account({ notes: "member" });
  const browser = fleetBrowser(fleet, HOSTS);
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
  expect([res.status, topLinksAt(html), elementsOf(html, "a", 'data-ref="auth-continue"')]).toEqual([
    200,
    [{ href: NOTES, kind: "app", text: "‹ Back to notes" }],
    [],
  ]);
});

test("remembers the app its ?client= names across the auth host's account pages, drawing it on the account home alone", async () => {
  const browser = await atIssuer(await account({ notes: "member" }));
  await (await browser.send(`${ISSUER}/account?client=${clients.notes}`)).body?.cancel();
  const subpage = await (await browser.send(`${ISSUER}/account/sessions`)).text();
  const home = await (await browser.send(`${ISSUER}/account`)).text();
  expect({ subpage: topLinksAt(subpage), home: topLinksAt(home) }).toEqual({
    subpage: [{ href: "/account", kind: "up", text: "‹ Account" }],
    home: [{ href: NOTES, kind: "app", text: "‹ Back to notes" }],
  });
});

test("pages the auth host's /account/activity 25 events at a time, Older reaching the rest and Newest returning", async () => {
  const userId = await account({ notes: "member" });
  const seeded = Array.from({ length: 30 }, () => generateUuidv7()).toSorted();
  await issuerDb.batch(
    seeded.map((id, index) =>
      issuerDb
        .prepare(
          "INSERT INTO auth_security_events (id, user_id, type, factor_kind, session_id, admin_id, at) VALUES (?, ?, 'signed-in', 'email-otp', NULL, NULL, ?)",
        )
        .bind(convertUuidToBytes(id), convertUuidToBytes(userId), Date.now() - (seeded.length - index) * 60_000),
    ),
  );
  const browser = await atIssuer(userId);
  const total = await issuerDb
    .prepare("SELECT COUNT(*) AS n FROM auth_security_events WHERE user_id = ?")
    .bind(convertUuidToBytes(userId))
    .first<{ n: number }>();
  const read = async (path: string) => {
    const html = await (await browser.send(`${ISSUER}${path}`)).text();
    const link = (ref: string) => attrsOf(html, `data-ref="${ref}"`).href?.replaceAll("&amp;", "&") ?? null;
    return {
      rows: elementsOf(html, "tr", 'data-ref="security-event"').map((row) => attrsOf(row, 'data-ref="security-event-at"').datetime),
      older: link("security-event-older"),
      newest: link("security-event-newest"),
    };
  };

  const first = await read("/account/activity");
  const second = await read(first.older ?? "");
  const back = await read(second.newest ?? "");
  const refused = await browser.send(`${ISSUER}/account/activity?after=not-an-event`);

  expect({
    first: [first.rows.length, first.older?.startsWith("/account/activity?after="), first.newest],
    second: [second.rows.length, second.older, second.newest],
    overlap: second.rows.filter((when) => first.rows.includes(when)),
    back: back.rows,
  }).toEqual({ first: [25, true, null], second: [(total?.n ?? 0) - 25, null, "/account/activity"], overlap: [], back: first.rows });
  expect(await refusal(refused)).toEqual({ status: 302, location: "/account/activity" });
});

for (const { label, client } of [
  { label: "an unregistered client", client: () => generateUuidv7() },
  { label: "a value that is no client id", client: () => "javascript:alert(1)" },
]) {
  test(`renders the auth host's /account with no link back, and no echo, for ${label}`, async () => {
    const browser = await atIssuer(await account({ notes: "member" }));
    const asked = client();
    const res = await browser.send(`${ISSUER}/account?client=${encodeURIComponent(asked)}`);
    const html = await res.text();
    expect([res.status, topLinksAt(html), html.includes(asked)]).toEqual([200, [], false]);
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
  // The disabled client's id is the value a leak would echo; the page has no other source for it.
  expect([res.status, topLinksAt(body), body.includes(clients.books)]).toEqual([200, [], false]);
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
  const beforeBody = await before.json();
  const revoked = await createAuthClientGrantStore(createD1Client(issuerDb)).revoke(
    { userId, clientId: clients.notes },
    { at: Date.now(), adminId: null },
  );
  const after = await browser.send(`${NOTES}/notes`);
  expect([before.status, beforeBody, revoked]).toEqual([200, { userId, role: "member" }, { ok: true, data: true }]);
  expect(await refusal(after)).toEqual({ status: 302, location: "/auth/signin?next=%2Fnotes" });
});

test("a demotion is seen by requireClientRole on the app's very next request", async () => {
  const userId = await account({ notes: "admin" });
  const browser = await signedIn(userId);
  const before = await browser.send(`${NOTES}/admin`);
  const beforeBody = await before.text();
  const demoted = await createAuthClientGrantStore(createD1Client(issuerDb)).put({ userId, clientId: clients.notes }, "member", {
    at: Date.now(),
    adminId: null,
  });
  const after = await browser.send(`${NOTES}/admin`);
  const afterBody = await after.text();
  const still = await browser.send(`${NOTES}/notes`);
  expect([before.status, beforeBody, demoted.ok]).toEqual([200, "Administration.", true]);
  expect([after.status, afterBody, still.status, await still.json()]).toEqual([403, "Forbidden", 200, { userId, role: "member" }]);
});

test("a session one app holds never resolves at another app, though the user holds a grant for both", async () => {
  const userId = await account({ notes: "member", books: "member" });
  const browser = await signedIn(userId);
  const own = await browser.send(`${NOTES}/notes`);
  const ownBody = await own.json();
  const booksJar = browser.jar(new URL(BOOKS).host);
  booksJar.clear();
  for (const [name, value] of browser.jar(new URL(NOTES).host)) booksJar.set(name, value);
  const presented = await browser.send(`${BOOKS}/notes`);
  expect([own.status, ownBody]).toEqual([200, { userId, role: "member" }]);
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

test("the back-channel sign-out ends the parent and every app's session over the binding, and returns the form to its page", async () => {
  const userId = await account({ notes: "member", books: "member" });
  const browser = await signedIn(userId, [NOTES, BOOKS]);
  const page = await (await browser.send(`${NOTES}/here/page`)).text();
  const token = new RegExp(`name="${CSRF_FIELD_DEFAULT}" value="([^"]+)"`).exec(page)?.[1] ?? "";
  const signedOut = await browser.send(`${NOTES}/here/signout`, {
    method: "POST",
    headers: { origin: NOTES, referer: `${NOTES}/here/page`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ [CSRF_FIELD_DEFAULT]: token }).toString(),
  });
  const parents = await issuerDb
    .prepare("SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = ?")
    .bind(convertUuidToBytes(userId))
    .first<{ n: number }>();
  const events = await issuerDb
    .prepare("SELECT COUNT(*) AS n FROM auth_security_events WHERE user_id = ? AND type = 'sessions-revoked'")
    .bind(convertUuidToBytes(userId))
    .first<{ n: number }>();

  expect([await refusal(signedOut), parents?.n, events?.n]).toEqual([{ status: 303, location: "/here/page" }, 0, 1]);
  expect([await refusal(await browser.send(`${BOOKS}/notes`)), await refusal(await browser.send(`${NOTES}/notes`))]).toEqual([
    { status: 302, location: "/auth/signin?next=%2Fnotes" },
    { status: 302, location: "/auth/signin?next=%2Fnotes" },
  ]);
  expect(/<p id="who">([^<]*)<\/p>/.exec(await (await browser.send(`${NOTES}/here/page`)).text())?.[1]).toBe("Nobody signed in.");
});

test("the back-channel sign-out answers htmx with HX-Refresh and no navigation", async () => {
  const userId = await account({ notes: "member" });
  const browser = await signedIn(userId);
  const page = await (await browser.send(`${NOTES}/here/htmx`)).text();
  const token = new RegExp(`name="${CSRF_FIELD_DEFAULT}" value="([^"]+)"`).exec(page)?.[1] ?? "";
  const signedOut = await browser.send(`${NOTES}/here/signout`, {
    method: "POST",
    headers: { origin: NOTES, "hx-request": "true", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ [CSRF_FIELD_DEFAULT]: token }).toString(),
  });

  expect([signedOut.status, signedOut.headers.get("hx-refresh"), signedOut.headers.get("location")]).toEqual([204, "true", null]);
  expect(await refusal(await browser.send(`${NOTES}/notes`))).toEqual({ status: 302, location: "/auth/signin?next=%2Fnotes" });
});

test("answers a stale step-up with the app's own page linking the step-up route, which asks /authorize for max_age", async () => {
  const userId = await account({ notes: "member" });
  const browser = fleetBrowser(fleet, HOSTS);
  const [name, value] = (await issuerSessionCookie(issuerEnv, ISSUER, userId, Date.now() - AUTH_FRESH_STEP_UP_MS - 60_000)).split("=") as [
    string,
    string,
  ];
  browser.jar(new URL(ISSUER).host).set(name, value);
  expect((await browser.follow(`${NOTES}/notes`)).res.status).toBe(200);
  const form = await (await browser.send(`${NOTES}/step-up-offer`)).text();
  const token = new RegExp(`name="${CSRF_FIELD_DEFAULT}" value="([^"]+)"`).exec(form)?.[1] ?? "";
  const refused = await browser.post(`${NOTES}/step-up-offer`, { [CSRF_FIELD_DEFAULT]: token });
  const refusedPage = await refused.text();
  const stepUpHref = (/<a href="([^"]*)">Verify again<\/a>/.exec(refusedPage)?.[1] ?? "").replaceAll("&amp;", "&");
  expect([refused.status, stepUpHref]).toEqual([403, "/auth/step-up?next=%2Fstep-up-offer"]);

  const { visited } = await browser.follow(`${NOTES}${stepUpHref}`);
  const authorize = new URL(visited[1] ?? "");
  const verifyNext = new URL(visited[2] ?? "").searchParams.get("next") ?? "";
  expect([visited.map(at), authorize.searchParams.get("max_age"), new URL(verifyNext, ISSUER).searchParams.has("max_age")]).toEqual([
    [`${NOTES}/auth/step-up`, `${ISSUER}/authorize`, `${ISSUER}/auth/verify`],
    "900",
    false,
  ]);
});

test("a step-up finished with a recovery code shows the repair page, whose Continue button reaches the app's redirect_uri", async () => {
  const userId = await account({ notes: "member" });
  const holder = await atIssuer(userId);
  const toCodes = `${ISSUER}/account/recovery-codes`;
  const generate = formAt(await (await holder.send(toCodes)).text(), "/account/recovery-codes");
  const codesPage = await (await holder.post(new URL(generate.action, ISSUER).href, { [CSRF_FIELD_DEFAULT]: generate.csrf })).text();
  const codes = recoveryCodesAt(codesPage);
  const confirm = formAt(codesPage, "/account/recovery-codes/confirm");
  expect(
    await refusal(await holder.post(new URL(confirm.action, ISSUER).href, { ...savedFieldsAt(codesPage), [CSRF_FIELD_DEFAULT]: confirm.csrf })),
  ).toMatchObject({ status: 303 });

  const browser = fleetBrowser(fleet, HOSTS);
  const [name, value] = (await issuerSessionCookie(issuerEnv, ISSUER, userId, Date.now() - AUTH_FRESH_STEP_UP_MS - 60_000)).split("=") as [
    string,
    string,
  ];
  browser.jar(new URL(ISSUER).host).set(name, value);
  const { visited } = await browser.follow(`${NOTES}/auth/step-up?next=%2Fnotes`);
  const toVerify = new URL(visited[2] ?? "");
  const authorizePath = toVerify.searchParams.get("next") ?? "";
  expect([visited.map(at), new URL(authorizePath, ISSUER).pathname]).toEqual([
    [`${NOTES}/auth/step-up`, `${ISSUER}/authorize`, `${ISSUER}/auth/verify`],
    "/authorize",
  ]);
  toVerify.searchParams.set("factor", "recovery-code");
  const verify = formAt(await (await browser.send(toVerify.href)).text(), "/auth/verify");
  const verified = await browser.post(new URL(verify.action, ISSUER).href, {
    code: codes[1] ?? "",
    [TURNSTILE_FIELD_DEFAULT]: solveStandIn("auth-verify", "auth.devbox.test"),
    [CSRF_FIELD_DEFAULT]: verify.csrf,
  });
  const repair = new URL(verified.headers.get("location") ?? "", ISSUER);
  expect([verified.status, repair.pathname, repair.searchParams.get("recovered"), repair.searchParams.get("next")]).toEqual([
    303,
    "/account/factors",
    "1",
    authorizePath,
  ]);

  const repairPage = await (await browser.send(repair.href)).text();
  const onward = (hrefAt(repairPage, "auth-continue") ?? "").replaceAll("&amp;", "&");
  expect([onward, textAt(repairPage, "auth-continue")]).toEqual([authorizePath, "Continue to notes"]);
  const back = await browser.follow(new URL(onward, ISSUER).href);
  expect(back.visited.map(at)).toEqual([`${ISSUER}/authorize`, `${NOTES}/auth/callback`, `${NOTES}/notes`]);
  expect([back.res.status, await back.res.json()]).toEqual([200, { userId, role: "member" }]);
});

test("a session whose step-up outlived the window opens /account on the authenticator-app step-up, which says nothing is mailed and offers a sign-out", async () => {
  const userId = await account({ notes: "member" });
  const browser = fleetBrowser(fleet, HOSTS);
  const [name, value] = (await issuerSessionCookie(issuerEnv, ISSUER, userId, Date.now() - AUTH_STEP_UP_MAX_MS - 60_000)).split("=") as [
    string,
    string,
  ];
  browser.jar(new URL(ISSUER).host).set(name, value);
  const { visited, res } = await browser.follow(`${ISSUER}/account`);
  const page = await res.text();
  expect({
    visited: visited.map(at),
    prompt: page.includes("Open your authenticator app and enter the code it shows"),
    unmailed: page.includes("nothing is sent by email"),
    label: page.includes("Authenticator app code"),
    signout: /<a\b(?=[^>]*\bhref="\/auth\/signout")(?=[^>]*\bdata-ref="verify-signout")[^>]*>Not you\? Sign out<\/a>/.test(page),
    differentEmail: page.includes("Use a different email"),
  }).toEqual({
    visited: [`${ISSUER}/account`, `${ISSUER}/auth/verify`],
    prompt: true,
    unmailed: true,
    label: true,
    signout: true,
    differentEmail: false,
  });
});

async function administrator(): Promise<string> {
  const email = `${generateUuidv7()}@example.com`;
  const created = await createUserStore(createD1Client(issuerDb)).create(
    { email, emailKey: email, emailVerifiedAt: Date.now(), isAdmin: true },
    Date.now(),
  );
  if (!created.ok) throw created.error;
  return created.data.id;
}

test("a deleted account reaches the app through syncAuthDeletions, which removes its rows and moves the cursor past it", async () => {
  const [gone, kept] = [await account({ notes: "member" }), await account({ notes: "member" })];
  await notesDb.batch([
    notesDb.prepare("INSERT INTO notes (user_id, body) VALUES (?, 'gone')").bind(gone),
    notesDb.prepare("INSERT INTO notes (user_id, body) VALUES (?, 'kept')").bind(kept),
  ]);
  const removed = await createAdminUserStore(createD1Client(issuerDb)).remove({ id: gone, adminId: await administrator() });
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
  const adminId = await administrator();
  const removed = [await admin.remove({ id: lost, adminId }), await admin.remove({ id: seen, adminId })];
  await issuerDb.prepare("DELETE FROM auth_user_tombstones WHERE seq < (SELECT MAX(seq) FROM auth_user_tombstones)").run();
  const before = await notesDb.prepare("SELECT last_seq FROM auth_deletion_cursor").first<{ last_seq: number }>();
  const oldest = await createAuthUserTombstoneStore(createD1Client(issuerDb)).locate(0);
  if (!oldest.ok) throw oldest.error;

  const gapped = await fleet.harness.getWorker(WORKER.notes).scheduled({ cron: "*/5 * * * *" });
  const held = await notesDb.prepare("SELECT body FROM notes WHERE body IN ('lost', 'seen') ORDER BY id").all<{ body: string }>();
  const stayed = await notesDb.prepare("SELECT last_seq FROM auth_deletion_cursor").first<{ last_seq: number }>();
  await notesDb.prepare("DELETE FROM notes WHERE user_id = ?").bind(lost).run();
  const skipped = await markAuthDeletionGapReconciled(createD1Client(notesDb), oldest.data.oldest);
  const resumed = await fleet.harness.getWorker(WORKER.notes).scheduled({ cron: "*/5 * * * *" });
  const left = await notesDb.prepare("SELECT body FROM notes WHERE body IN ('lost', 'seen')").all<{ body: string }>();
  const after = await notesDb.prepare("SELECT last_seq FROM auth_deletion_cursor").first<{ last_seq: number }>();

  expect(removed).toEqual([
    { ok: true, data: "changed" },
    { ok: true, data: "changed" },
  ]);
  expect([gapped.outcome, held.results.map((row) => row.body), stayed?.last_seq]).toEqual(["exception", ["lost", "seen"], before?.last_seq]);
  expect(skipped).toEqual({ ok: true, data: true });
  expect([resumed.outcome, left.results, after?.last_seq]).toEqual(["ok", [], oldest.data.oldest]);
});

test("an auth host put back to an earlier point fails the pull at gap though its seqs were reused, and a reconcile ends caught up", async () => {
  // Runs on the feed the previous case left. The rewind drops the newest tombstone, so SQLite hands its seq to the next deletion.
  const [pulled, missed, later] = [await account({ notes: "member" }), await account({ notes: "member" }), await account({ notes: "member" })];
  const admin = createAdminUserStore(createD1Client(issuerDb));
  const adminId = await administrator();
  const notes = fleet.harness.getWorker(WORKER.notes);
  const position = () =>
    notesDb.prepare("SELECT last_seq, last_deleted_at FROM auth_deletion_cursor").first<{ last_seq: number; last_deleted_at: number }>();
  const newest = async () => (await issuerDb.prepare("SELECT MAX(seq) AS seq FROM auth_user_tombstones").first<{ seq: number }>())?.seq ?? 0;

  await admin.remove({ id: pulled, adminId });
  const caughtUp = await notes.scheduled({ cron: "*/5 * * * *" });
  const before = await position();
  await issuerDb.prepare("DELETE FROM auth_user_tombstones WHERE seq = (SELECT MAX(seq) FROM auth_user_tombstones)").run();
  await notesDb.prepare("INSERT INTO notes (user_id, body) VALUES (?, 'missed')").bind(missed).run();
  await admin.remove({ id: missed, adminId });
  const reusedSeq = await newest();
  await admin.remove({ id: later, adminId });

  const gapped = await notes.scheduled({ cron: "*/5 * * * *" });
  const stayed = await position();
  const held = await notesDb.prepare("SELECT body FROM notes WHERE body = 'missed'").all<{ body: string }>();
  const located = await createAuthUserTombstoneStore(createD1Client(issuerDb)).locate(0);
  if (!located.ok) throw located.error;
  const marked = await markAuthDeletionGapReconciled(createD1Client(notesDb), located.data.oldest);
  const resumed = await notes.scheduled({ cron: "*/5 * * * *" });
  const left = await notesDb.prepare("SELECT body FROM notes WHERE body = 'missed'").all<{ body: string }>();

  expect([caughtUp.outcome, before]).toEqual(["ok", { last_seq: reusedSeq, last_deleted_at: expect.any(Number) }]);
  expect([gapped.outcome, stayed, held.results]).toEqual(["exception", before, [{ body: "missed" }]]);
  expect([marked, resumed.outcome, left.results]).toEqual([{ ok: true, data: true }, "ok", []]);
  expect((await position())?.last_seq).toBe(await newest());
});

test("markAuthDeletionGapReconciled moves an app's cursor to oldest - 1, backwards too, over the app's own D1", async () => {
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
    [{ ok: true, data: true }, [{ last_seq: 4, updated_at: 3000 }]],
    [{ ok: true, data: true }, [{ last_seq: 19, updated_at: 4000 }]],
  ]);
});

test("refuses a sign-up whose Turnstile token was already spent, or whose secret is not the widget's", async () => {
  const signupWith = async (token: string) => {
    const browser = fleetBrowser(fleet, HOSTS);
    const page = await (await browser.send(`${ISSUER}/auth/signup`)).text();
    const signup = formAt(page, "/auth/signup");
    const email = `${generateUuidv7()}@example.com`;
    const res = await browser.post(new URL(signup.action, ISSUER).href, {
      email,
      [TURNSTILE_FIELD_DEFAULT]: token,
      [CSRF_FIELD_DEFAULT]: signup.csrf,
    });
    await res.body?.cancel();
    const user = await createUserStore(createD1Client((await fleet.harness.getWorker<IssuerEnv>(WORKER.issuer).getEnv()).DB)).findByEmailKey(email);
    return [res.status, user.ok && user.data !== null];
  };
  const token = solveStandIn("auth-signup", "auth.devbox.test");
  const answers = [await signupWith(token), await signupWith(token)];
  await fleet.setVars({ [WORKER.issuer]: { TURNSTILE_SECRET_KEY: "another-widget-secret" } });
  try {
    answers.push(await signupWith(solveStandIn("auth-signup", "auth.devbox.test")));
  } finally {
    await fleet.setVars({ [WORKER.issuer]: { TURNSTILE_SECRET_KEY: issuerEnv.TURNSTILE_SECRET_KEY } });
  }
  expect(answers).toEqual([
    [303, true],
    [422, false],
    [422, false],
  ]);
});
