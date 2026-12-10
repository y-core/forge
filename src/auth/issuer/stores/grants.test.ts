import { describe, expect, it, spyOn } from "bun:test";

import { convertUuidToBytes } from "../../../storage/db/uuid";
import type { AuthClientMember } from "../types";
import { createAuthClientGrantStore } from "./grants";
import { createFakeFailingStoreClient, createFakeStoreClient, statementsOf, storeFailureOf } from "./store-client.fixture";

const MEMBER: AuthClientMember = { userId: "01920000-0000-7000-8000-000000000002", clientId: "01920000-0000-7000-8000-000000000001" };
const userKey = convertUuidToBytes(MEMBER.userId);
const clientKey = convertUuidToBytes(MEMBER.clientId);
const STAMP = { at: 1_000, adminId: null };
const CLIENT_EVENT = "INSERT INTO auth_client_events (id, client_id, user_id, admin_id, action, at) SELECT ?, ?, ?, ?, ?, ? WHERE";
const SWEEP_SQL = "DELETE FROM auth_client_sessions WHERE client_id = ? AND parent_id IN (SELECT id FROM auth_sessions WHERE user_id = ?)";

describe("createAuthClientGrantStore — put", () => {
  it("upserts, so granting a held grant changes its role rather than conflicting", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 1 });
    expect(await createAuthClientGrantStore(client).put(MEMBER, "admin", STAMP)).toEqual({ ok: true, data: undefined });
    expect([statementsOf(db), db.calls[1]?.params]).toEqual([
      [
        "INSERT INTO auth_client_events (id, client_id, user_id, admin_id, action, at) SELECT ?, ?, ?, ?, CASE WHEN EXISTS (SELECT 1 FROM auth_client_grants WHERE user_id = ? AND client_id = ?) THEN 'grant-role-changed' ELSE 'grant-added' END, ? WHERE NOT EXISTS (SELECT 1 FROM auth_client_grants WHERE user_id = ? AND client_id = ? AND role = ?)",
        "INSERT INTO auth_client_grants (user_id, client_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id, client_id) DO UPDATE SET role = excluded.role, updated_at = excluded.updated_at",
      ],
      [userKey, clientKey, "admin", 1_000, 1_000],
    ]);
  });

  it("refuses an id that is not a UUID as the reference failure the foreign key would give", async () => {
    const [client] = createFakeStoreClient();
    expect(storeFailureOf(await createAuthClientGrantStore(client).put({ ...MEMBER, userId: "ada" }, "member", STAMP))).toEqual([
      "reference",
      "clientGrants.put",
    ]);
  });
});

describe("createAuthClientGrantStore — ensure", () => {
  const ENSURE_SQL = [
    "INSERT INTO auth_client_grants (user_id, client_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id, client_id) DO NOTHING",
    `${CLIENT_EVENT} changes() > 0`,
    "SELECT * FROM auth_client_grants WHERE user_id = ? AND client_id = ?",
  ];
  const held = { user_id: userKey, client_id: clientKey, role: "admin", created_at: 500, updated_at: 700 };

  function readsBack(rows: unknown[]) {
    return (statement: string) => (statement.startsWith("SELECT") ? rows : []);
  }

  it("inserts without overwriting and reads the grant back in one batch, answering `created` when the insert wrote a row", async () => {
    const written = { user_id: userKey, client_id: clientKey, role: "member", created_at: 1_000, updated_at: 1_000 };
    const [client, db] = createFakeStoreClient(readsBack([written]), { rowsWritten: (statement) => (statement.startsWith("INSERT") ? 1 : 0) });
    const ensured = await createAuthClientGrantStore(client).ensure(MEMBER, "member", STAMP);
    const grantCalls = db.calls.filter((call) => !call.sql.includes("auth_client_events"));
    expect([ensured, statementsOf(db), grantCalls.map((call) => call.params)]).toEqual([
      { ok: true, data: { grant: { ...MEMBER, role: "member", createdAt: 1_000, updatedAt: 1_000 }, created: true } },
      ENSURE_SQL,
      [
        [userKey, clientKey, "member", 1_000, 1_000],
        [userKey, clientKey],
      ],
    ]);
  });

  it("answers the grant already held, its role and stamps untouched, as not `created` when the insert wrote nothing", async () => {
    const [client] = createFakeStoreClient(readsBack([held]), { rowsWritten: () => 0 });
    expect(await createAuthClientGrantStore(client).ensure(MEMBER, "member", STAMP)).toEqual({
      ok: true,
      data: { grant: { ...MEMBER, role: "admin", createdAt: 500, updatedAt: 700 }, created: false },
    });
  });

  it.each([
    { name: "a user id", member: { ...MEMBER, userId: "ada" } },
    { name: "a client id", member: { ...MEMBER, clientId: "notes" } },
  ])("refuses $name that is not a UUID as the reference failure the foreign key would give, without writing", async ({ member }) => {
    const [client, db] = createFakeStoreClient();
    expect([storeFailureOf(await createAuthClientGrantStore(client).ensure(member, "member", STAMP)), db.calls.length]).toEqual([
      ["reference", "clientGrants.ensure"],
      0,
    ]);
  });

  it("surfaces a D1 failure as one AuthStoreError naming the operation", async () => {
    expect(storeFailureOf(await createAuthClientGrantStore(createFakeFailingStoreClient()).ensure(MEMBER, "member", STAMP))).toEqual([
      "unavailable",
      "clientGrants.ensure",
    ]);
  });

  it("reports a batch whose read-back finds no grant as `unavailable`", async () => {
    const [client] = createFakeStoreClient(() => [], { rowsWritten: () => 1 });
    expect(storeFailureOf(await createAuthClientGrantStore(client).ensure(MEMBER, "member", STAMP))).toEqual([
      "unavailable",
      "clientGrants.ensure",
    ]);
  });
});

describe("createAuthClientGrantStore — reads", () => {
  const row = { user_id: userKey, client_id: clientKey, role: "member", created_at: 1_000, updated_at: 2_000 };

  it("maps a grant row", async () => {
    const [client] = createFakeStoreClient(() => [row]);
    expect(await createAuthClientGrantStore(client).find(MEMBER)).toEqual({
      ok: true,
      data: { ...MEMBER, role: "member", createdAt: 1_000, updatedAt: 2_000 },
    });
  });

  it("lists a client's grants by user id, after the user id a page names", async () => {
    const [client, db] = createFakeStoreClient(() => [row]);
    const store = createAuthClientGrantStore(client);
    await store.listByClient(MEMBER.clientId);
    await store.listByClient(MEMBER.clientId, { after: MEMBER.userId, limit: 5 });
    expect([statementsOf(db), db.calls.map((call) => call.params)]).toEqual([
      [
        "SELECT * FROM auth_client_grants WHERE client_id = ? ORDER BY user_id LIMIT ?",
        "SELECT * FROM auth_client_grants WHERE client_id = ? AND user_id > ? ORDER BY user_id LIMIT ?",
      ],
      [
        [clientKey, 50],
        [clientKey, userKey, 5],
      ],
    ]);
  });

  it("answers an empty page for a cursor that is not a UUID, and lists a user's grants", async () => {
    const [client, db] = createFakeStoreClient(() => [row]);
    const store = createAuthClientGrantStore(client);
    const unknownCursor = await store.listByClient(MEMBER.clientId, { after: "ada" });
    const byUser = await store.listByUser(MEMBER.userId);
    expect([unknownCursor, byUser.ok && byUser.data.length, statementsOf(db), db.calls.map((call) => call.params)]).toEqual([
      { ok: true, data: [] },
      1,
      ["SELECT * FROM auth_client_grants WHERE user_id = ? ORDER BY client_id LIMIT ?"],
      [[userKey, 50]],
    ]);
  });

  it("pages a user's grants after the client id the cursor names, and answers an empty page for one that is not a UUID", async () => {
    const [client, db] = createFakeStoreClient(() => []);
    const store = createAuthClientGrantStore(client);
    await store.listByUser(MEMBER.userId, { after: MEMBER.clientId, limit: 500 });
    const unknownCursor = await store.listByUser(MEMBER.userId, { after: "notes" });
    expect([unknownCursor, statementsOf(db), db.calls.map((call) => call.params)]).toEqual([
      { ok: true, data: [] },
      ["SELECT * FROM auth_client_grants WHERE user_id = ? AND client_id > ? ORDER BY client_id LIMIT ?"],
      [[userKey, clientKey, 200]],
    ]);
  });
});

describe("createAuthClientGrantStore — revoke", () => {
  it("deletes the user's child sessions for the client in the same batch as the grant", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 1 });
    expect(await createAuthClientGrantStore(client).revoke(MEMBER, STAMP)).toEqual({ ok: true, data: true });
    const grantCalls = db.calls.filter((call) => !call.sql.includes("auth_client_events"));
    expect([statementsOf(db), grantCalls.map((call) => call.params)]).toEqual([
      [SWEEP_SQL, "DELETE FROM auth_client_grants WHERE user_id = ? AND client_id = ?", `${CLIENT_EVENT} changes() > 0`],
      [
        [clientKey, userKey],
        [userKey, clientKey],
      ],
    ]);
  });

  it("answers `false` when there was no grant", async () => {
    const [client] = createFakeStoreClient(() => [], { rowsWritten: (sql) => (sql.includes("auth_client_grants") ? 0 : 3) });
    expect(await createAuthClientGrantStore(client).revoke(MEMBER, STAMP)).toEqual({ ok: true, data: false });
  });

  it("surfaces a D1 failure as one AuthStoreError naming the operation", async () => {
    expect(storeFailureOf(await createAuthClientGrantStore(createFakeFailingStoreClient()).revoke(MEMBER, STAMP))).toEqual([
      "unavailable",
      "clientGrants.revoke",
    ]);
  });
});

describe("createAuthClientGrantStore — client events", () => {
  const ADMIN_ID = "01920000-0000-7000-8000-00000000000a";
  const adminKey = convertUuidToBytes(ADMIN_ID);
  const byAdmin = { at: 7_000, adminId: ADMIN_ID };
  const MALFORMED = { at: 1, adminId: "ada" };
  type Store = ReturnType<typeof createAuthClientGrantStore>;

  it("put records its event before the upsert, choosing the action and the guard from the grant held before it", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 1 });
    await createAuthClientGrantStore(client).put(MEMBER, "admin", byAdmin);
    expect([statementsOf(db)[0], db.calls[0]?.params]).toEqual([
      "INSERT INTO auth_client_events (id, client_id, user_id, admin_id, action, at) SELECT ?, ?, ?, ?, CASE WHEN EXISTS (SELECT 1 FROM auth_client_grants WHERE user_id = ? AND client_id = ?) THEN 'grant-role-changed' ELSE 'grant-added' END, ? WHERE NOT EXISTS (SELECT 1 FROM auth_client_grants WHERE user_id = ? AND client_id = ? AND role = ?)",
      [expect.any(Uint8Array), clientKey, userKey, adminKey, userKey, clientKey, 7_000, userKey, clientKey, "admin"],
    ]);
  });

  it("ensure records `grant-added` directly after its insert, guarded on the insert having written a row", async () => {
    const held = { user_id: userKey, client_id: clientKey, role: "member", created_at: 7_000, updated_at: 7_000 };
    const [client, db] = createFakeStoreClient((statement) => (statement.startsWith("SELECT") ? [held] : []), { rowsWritten: () => 1 });
    await createAuthClientGrantStore(client).ensure(MEMBER, "member", byAdmin);
    expect([statementsOf(db)[1], db.calls[1]?.params]).toEqual([
      `${CLIENT_EVENT} changes() > 0`,
      [expect.any(Uint8Array), clientKey, userKey, adminKey, "grant-added", 7_000],
    ]);
  });

  it("revoke records `grant-revoked` directly after the grant's delete, after the session sweep, guarded on the delete", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 1 });
    await createAuthClientGrantStore(client).revoke(MEMBER, byAdmin);
    expect([statementsOf(db), db.calls[2]?.params]).toEqual([
      [SWEEP_SQL, "DELETE FROM auth_client_grants WHERE user_id = ? AND client_id = ?", `${CLIENT_EVENT} changes() > 0`],
      [expect.any(Uint8Array), clientKey, userKey, adminKey, "grant-revoked", 7_000],
    ]);
  });

  it.each([
    { name: "the grant's delete wrote a row while the sweep and the event wrote none", sweep: 0, grant: 1, event: 0, revoked: true },
    { name: "the grant's delete wrote nothing while the sweep and the event wrote rows", sweep: 3, grant: 0, event: 1, revoked: false },
  ])("revoke answers from the grant's delete alone: $name", async ({ sweep, grant, event, revoked }) => {
    const written = (statement: string) =>
      statement.startsWith("DELETE FROM auth_client_sessions") ? sweep : statement.includes("auth_client_events") ? event : grant;
    const [client] = createFakeStoreClient(() => [], { rowsWritten: written });
    expect(await createAuthClientGrantStore(client).revoke(MEMBER, byAdmin)).toEqual({ ok: true, data: revoked });
  });

  it.each([
    { name: "put", write: (store: Store) => store.put(MEMBER, "member", MALFORMED), answer: ["reference", "clientGrants.put"] },
    { name: "ensure", write: (store: Store) => store.ensure(MEMBER, "member", MALFORMED), answer: ["reference", "clientGrants.ensure"] },
    { name: "revoke", write: (store: Store) => store.revoke(MEMBER, MALFORMED), answer: { ok: true, data: false } },
  ])("$name answers a stamp whose administrator id is not a UUID as its not-found form, sending no statement", async ({ write, answer }) => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 1 });
    const outcome = await write(createAuthClientGrantStore(client));
    expect([outcome.ok ? outcome : storeFailureOf(outcome), db.calls]).toEqual([answer, []]);
  });
});

describe("createAuthClientGrantStore — grantOpenDefault", () => {
  const OPEN_SQL = [
    "INSERT INTO auth_client_grants (user_id, client_id, role, created_at, updated_at) SELECT ?, id, default_role, ?, ? FROM auth_clients WHERE id = ? AND access_policy = 'open' AND disabled_at IS NULL ON CONFLICT (user_id, client_id) DO NOTHING",
    `${CLIENT_EVENT} changes() > 0`,
    "SELECT * FROM auth_client_grants WHERE user_id = ? AND client_id = ?",
  ];
  const readsBack = (rows: unknown[]) => (statement: string) => (statement.startsWith("SELECT * FROM auth_client_grants") ? rows : []);

  it("inserts from the client row only while it is open and enabled, records `grant-auto` with no administrator, and reads the grant back in one batch", async () => {
    const written = { user_id: userKey, client_id: clientKey, role: "guest", created_at: 4_000, updated_at: 4_000 };
    const [client, db] = createFakeStoreClient(readsBack([written]), { rowsWritten: (statement) => (statement.startsWith("INSERT") ? 1 : 0) });
    const batch = spyOn(db, "batch");
    expect([
      await createAuthClientGrantStore(client).grantOpenDefault(MEMBER, 4_000),
      statementsOf(db),
      db.calls.map((call) => call.params),
      batch.mock.calls.length,
    ]).toEqual([
      { ok: true, data: { ...MEMBER, role: "guest", createdAt: 4_000, updatedAt: 4_000 } },
      OPEN_SQL,
      [
        [userKey, 4_000, 4_000, clientKey],
        [expect.any(Uint8Array), clientKey, userKey, null, "grant-auto", 4_000],
        [userKey, clientKey],
      ],
      1,
    ]);
  });

  it("answers `null` when the read-back finds no grant, as for a client no longer open", async () => {
    const [client] = createFakeStoreClient(readsBack([]));
    expect(await createAuthClientGrantStore(client).grantOpenDefault(MEMBER, 4_000)).toEqual({ ok: true, data: null });
  });

  it.each([
    { name: "a user id", member: { ...MEMBER, userId: "ada" } },
    { name: "a client id", member: { ...MEMBER, clientId: "notes" } },
  ])("refuses $name that is not a UUID as the reference failure the foreign key would give, sending no statement", async ({ member }) => {
    const [client, db] = createFakeStoreClient();
    expect([storeFailureOf(await createAuthClientGrantStore(client).grantOpenDefault(member, 4_000)), db.calls]).toEqual([
      ["reference", "clientGrants.grantOpenDefault"],
      [],
    ]);
  });

  it("reports a read-back that will not decode as `unavailable`", async () => {
    const [client] = createFakeStoreClient(
      readsBack([{ user_id: "not-bytes", client_id: clientKey, role: "guest", created_at: 1, updated_at: 1 }]),
    );
    expect(storeFailureOf(await createAuthClientGrantStore(client).grantOpenDefault(MEMBER, 4_000))).toEqual([
      "unavailable",
      "clientGrants.grantOpenDefault",
    ]);
  });

  it("surfaces a D1 failure as one AuthStoreError naming the operation", async () => {
    expect(storeFailureOf(await createAuthClientGrantStore(createFakeFailingStoreClient()).grantOpenDefault(MEMBER, 4_000))).toEqual([
      "unavailable",
      "clientGrants.grantOpenDefault",
    ]);
  });
});
