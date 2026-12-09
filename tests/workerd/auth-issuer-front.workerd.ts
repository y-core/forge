// The unit tier's session store deletes one row, so the cascade that takes every app's child session with the parent is proven only on real D1.
import { expect, test } from "@playwright/test";

import { AUTH_SESSION_IDLE_MS, AUTH_SESSION_MAX_MS } from "../../src/auth/config";
import { authorizeUrl, issuerBrowser, mountIssuer, NOTES } from "../../src/auth/issuer/front/front.fixture";
import { createAuthClientSessionStore } from "../../src/auth/issuer/stores/client-sessions";
import { createAuthClientStore } from "../../src/auth/issuer/stores/clients";
import { createAuthCodeStore } from "../../src/auth/issuer/stores/codes";
import { createAuthClientGrantStore } from "../../src/auth/issuer/stores/grants";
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
  const userId = await signedUp(db, Date.now());
  const registered = await createAuthClientStore(client).create(
    { slug: "notes", name: "Notes", redirectUris: NOTES.redirectUris, postLogoutUris: NOTES.postLogoutUris, secretHash: tokenHash() },
    Date.now(),
  );
  if (!registered.ok) throw registered.error;
  const clientId = registered.data.id;
  const grants = createAuthClientGrantStore(client);
  const codes = createAuthCodeStore(client);
  await grants.put({ userId, clientId }, "member", Date.now());

  const stores = { clients: createAuthClientStore(client), grants, codes };
  const { app } = mountIssuer({ stores, sessions: createAuthSessionStore(client), userId });
  const browser = issuerBrowser(app);
  expect((await browser.signIn()).status).toBe(204);

  const answer = await browser.get(authorizeUrl({ client_id: clientId }));
  const code = new URL(answer.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const taken = await codes.take(code);
  if (!taken.ok || taken.data === null) throw new Error("the code /authorize issued was not stored");
  const books = await createAuthClientStore(client).create(
    { slug: "books", name: "Books", redirectUris: ["https://books.example.test/cb"], postLogoutUris: [], secretHash: tokenHash() },
    Date.now(),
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
