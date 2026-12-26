// The unit tier's session store deletes one row, so the cascade that takes every app's child session with the parent is proven only on real D1.
import { expect, test } from "@playwright/test";

import { AUTH_SESSION_IDLE_MS, AUTH_SESSION_MAX_MS } from "../../src/auth/config";
import { authorizeUrl, issuerBrowser, mountIssuer, NOTES } from "../../src/auth/issuer/front/front.fixture";
import { createAuthClientSessionStore } from "../../src/auth/issuer/stores/client-sessions";
import { createAuthClientStore } from "../../src/auth/issuer/stores/clients";
import { createAuthCodeStore } from "../../src/auth/issuer/stores/codes";
import { createAuthClientGrantStore } from "../../src/auth/issuer/stores/grants";
import type { AuthClientAccess } from "../../src/auth/issuer/types";
import { createAuthSessionStore } from "../../src/auth/stores/sessions";
import { createD1Client } from "../../src/storage/db/client";
import type { TestD1 } from "../../src/testing/d1/types";
import { openAuthD1, signedUp, tokenHash } from "./auth-d1.fixture";

let db: TestD1;

test.describe.configure({ mode: "serial", timeout: 120_000 });

test.beforeAll(async () => {
  db = await openAuthD1({ issuer: true });
});

test.afterAll(async () => {
  await db?.dispose();
});

test.beforeEach(() => db.reset());

async function count(table: "auth_sessions" | "auth_client_sessions"): Promise<number> {
  const row = await db.binding.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>();
  return row?.n ?? -1;
}

test("the global sign-out deletes the parent session and every app's child of it", async () => {
  const client = createD1Client(db.binding);
  const userId = await signedUp(db, Date.now(), { verifiedAt: Date.now() });
  const registered = await createAuthClientStore(client).create(
    {
      slug: "notes",
      name: "Notes",
      redirectUris: NOTES.redirectUris,
      postLogoutUris: NOTES.postLogoutUris,
      secretHash: tokenHash(),
      access: { policy: "invite" },
    },
    { at: Date.now(), adminId: null },
  );
  if (!registered.ok) throw registered.error;
  const clientId = registered.data.id;
  const grants = createAuthClientGrantStore(client);
  const codes = createAuthCodeStore(client);
  await grants.put({ userId, clientId }, "member", { at: Date.now(), adminId: null });

  const stores = { clients: createAuthClientStore(client), grants, codes };
  const { app } = mountIssuer({ stores, sessions: createAuthSessionStore(client), userId });
  const browser = issuerBrowser(app);
  expect((await browser.signIn()).status).toBe(204);

  const answer = await browser.get(authorizeUrl({ client_id: clientId }));
  const code = new URL(answer.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const taken = await codes.take(code);
  if (!taken.ok || taken.data === null) throw new Error("the code /authorize issued was not stored");
  const books = await createAuthClientStore(client).create(
    {
      slug: "books",
      name: "Books",
      redirectUris: ["https://books.example.test/cb"],
      postLogoutUris: [],
      secretHash: tokenHash(),
      access: { policy: "invite" },
    },
    { at: Date.now(), adminId: null },
  );
  if (!books.ok) throw books.error;
  const children = createAuthClientSessionStore(client, { absoluteLifetimeMs: AUTH_SESSION_MAX_MS, idleTimeoutMs: AUTH_SESSION_IDLE_MS });
  for (const childOf of [clientId, books.data.id]) {
    const created = await children.create({ parentId: taken.data.sessionId, clientId: childOf, tokenHash: tokenHash(), signedInAt: Date.now() });
    if (!created.ok) throw created.error;
  }
  expect([await count("auth_sessions"), await count("auth_client_sessions")]).toEqual([1, 2]);

  const signedOut = await browser.submit(
    `/signout?${new URLSearchParams({ client_id: clientId, post_logout_redirect_uri: NOTES.postLogoutUris[0] ?? "" })}`,
  );
  expect([signedOut.status, signedOut.headers.get("location")]).toEqual([303, NOTES.postLogoutUris[0]]);
  expect([await count("auth_sessions"), await count("auth_client_sessions")]).toEqual([0, 0]);
});

test.describe("a client's access policy, on real D1", () => {
  async function registeredWith(access: AuthClientAccess): Promise<string> {
    const created = await createAuthClientStore(createD1Client(db.binding)).create(
      { slug: "notes", name: "Notes", redirectUris: NOTES.redirectUris, postLogoutUris: [], secretHash: tokenHash(), access },
      { at: Date.now(), adminId: null },
    );
    if (!created.ok) throw created.error;
    return created.data.id;
  }

  async function signedInTo(userId: string) {
    const client = createD1Client(db.binding);
    const stores = { clients: createAuthClientStore(client), grants: createAuthClientGrantStore(client), codes: createAuthCodeStore(client) };
    const browser = issuerBrowser(mountIssuer({ stores, sessions: createAuthSessionStore(client), userId }).app);
    expect((await browser.signIn()).status).toBe(204);
    return browser;
  }

  async function grantRows(): Promise<{ role: string; updated_at: number }[]> {
    return (await db.binding.prepare("SELECT role, updated_at FROM auth_client_grants").all<{ role: string; updated_at: number }>()).results;
  }

  function codeTarget(res: Response): [number, string, boolean] {
    const location = new URL(res.headers.get("location") ?? "", "http://localhost");
    return [res.status, `${location.origin}${location.pathname}`, location.searchParams.has("code")];
  }

  const CALLBACK = NOTES.redirectUris[0] ?? "";

  async function grantAutos(): Promise<{ user: string; admin: string | null }[]> {
    return (
      await db.binding
        .prepare("SELECT lower(hex(user_id)) AS user, admin_id AS admin FROM auth_client_events WHERE action = 'grant-auto'")
        .all<{ user: string; admin: string | null }>()
    ).results;
  }

  test("an open client grants its default role on the first /authorize, recording one grant-auto, and a replay writes no second row or event", async () => {
    const userId = await signedUp(db, Date.now(), { verifiedAt: Date.now() });
    const clientId = await registeredWith({ policy: "open", defaultRole: "member" });
    const browser = await signedInTo(userId);
    const first = await browser.get(authorizeUrl({ client_id: clientId }));
    const afterFirst = await grantRows();
    const autosAfterFirst = await grantAutos();
    const replay = await browser.get(authorizeUrl({ client_id: clientId }));
    expect([
      codeTarget(first),
      codeTarget(replay),
      afterFirst.map((row) => row.role),
      await grantRows(),
      autosAfterFirst,
      await grantAutos(),
    ]).toEqual([
      [302, CALLBACK, true],
      [302, CALLBACK, true],
      ["member"],
      afterFirst,
      [{ user: userId.replaceAll("-", ""), admin: null }],
      autosAfterFirst,
    ]);
  });

  test("once an open client is switched to invite, a visitor holding no grant is denied with the 403 page and granted nothing", async () => {
    const [first, second] = [
      await signedUp(db, Date.now(), { verifiedAt: Date.now() }),
      await signedUp(db, Date.now(), { verifiedAt: Date.now() }),
    ];
    const clientId = await registeredWith({ policy: "open", defaultRole: "member" });
    const admitted = await (await signedInTo(first)).get(authorizeUrl({ client_id: clientId }));
    const switched = await createAuthClientStore(createD1Client(db.binding)).setAccess(
      clientId,
      { policy: "invite" },
      { at: Date.now(), adminId: null },
    );
    const res = await (await signedInTo(second)).get(authorizeUrl({ client_id: clientId }));
    const html = await res.text();
    expect([
      codeTarget(admitted),
      switched,
      [res.status, res.headers.get("location"), /<main id="(issuer-[a-z-]+)"/.exec(html)?.[1]],
      await grantRows().then((rows) => rows.length),
      (await grantAutos()).map((row) => row.user),
    ]).toEqual([[302, CALLBACK, true], { ok: true, data: "written" }, [403, null, "issuer-denied"], 1, [first.replaceAll("-", "")]]);
  });

  test("a grant an admin raised to admin keeps its role and updated_at through another /authorize on an open client", async () => {
    const userId = await signedUp(db, Date.now(), { verifiedAt: Date.now() });
    const clientId = await registeredWith({ policy: "open", defaultRole: "member" });
    const browser = await signedInTo(userId);
    await browser.get(authorizeUrl({ client_id: clientId }));
    const raised = await createAuthClientGrantStore(createD1Client(db.binding)).put({ userId, clientId }, "admin", { at: 5_000, adminId: null });
    if (!raised.ok) throw raised.error;
    const again = await browser.get(authorizeUrl({ client_id: clientId }));
    expect([codeTarget(again), await grantRows()]).toEqual([[302, CALLBACK, true], [{ role: "admin", updated_at: 5_000 }]]);
  });

  test("an invite client denies a visitor holding no grant with the 403 page, writing no grant row", async () => {
    const userId = await signedUp(db, Date.now(), { verifiedAt: Date.now() });
    const clientId = await registeredWith({ policy: "invite" });
    const browser = await signedInTo(userId);
    const res = await browser.get(authorizeUrl({ client_id: clientId }));
    const html = await res.text();
    expect([res.status, res.headers.get("location"), /<main id="(issuer-[a-z-]+)"/.exec(html)?.[1], await grantRows()]).toEqual([
      403,
      null,
      "issuer-denied",
      [],
    ]);
  });
});
