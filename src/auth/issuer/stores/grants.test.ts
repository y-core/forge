import { describe, expect, it } from "bun:test";

import { convertUuidToBytes } from "../../../storage/db/uuid";
import type { AuthClientMember } from "../types";
import { createAuthClientGrantStore } from "./grants";
import { createFakeFailingStoreClient, createFakeStoreClient, statementsOf, storeFailureOf } from "./store-client.fixture";

const MEMBER: AuthClientMember = { userId: "01920000-0000-7000-8000-000000000002", clientId: "01920000-0000-7000-8000-000000000001" };
const userKey = convertUuidToBytes(MEMBER.userId);
const clientKey = convertUuidToBytes(MEMBER.clientId);
const SWEEP_SQL = "DELETE FROM auth_client_sessions WHERE client_id = ? AND parent_id IN (SELECT id FROM auth_sessions WHERE user_id = ?)";

describe("createAuthClientGrantStore — put", () => {
  it("upserts, so granting a held grant changes its role rather than conflicting", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 1 });
    expect(await createAuthClientGrantStore(client).put(MEMBER, "admin", 1_000)).toEqual({ ok: true, data: undefined });
    expect([statementsOf(db), db.calls[0]?.params]).toEqual([
      [
        "INSERT INTO auth_client_grants (user_id, client_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id, client_id) DO UPDATE SET role = excluded.role, updated_at = excluded.updated_at",
      ],
      [userKey, clientKey, "admin", 1_000, 1_000],
    ]);
  });

  it("refuses an id that is not a UUID as the reference failure the foreign key would give", async () => {
    const [client] = createFakeStoreClient();
    expect(storeFailureOf(await createAuthClientGrantStore(client).put({ ...MEMBER, userId: "ada" }, "member", 1))).toEqual([
      "reference",
      "clientGrants.put",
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
    expect(await createAuthClientGrantStore(client).revoke(MEMBER)).toEqual({ ok: true, data: true });
    expect([statementsOf(db), db.calls.map((call) => call.params)]).toEqual([
      [SWEEP_SQL, "DELETE FROM auth_client_grants WHERE user_id = ? AND client_id = ?"],
      [
        [clientKey, userKey],
        [userKey, clientKey],
      ],
    ]);
  });

  it("answers `false` when there was no grant", async () => {
    const [client] = createFakeStoreClient(() => [], { rowsWritten: (sql) => (sql.includes("auth_client_grants") ? 0 : 3) });
    expect(await createAuthClientGrantStore(client).revoke(MEMBER)).toEqual({ ok: true, data: false });
  });

  it("surfaces a D1 failure as one AuthStoreError naming the operation", async () => {
    expect(storeFailureOf(await createAuthClientGrantStore(createFakeFailingStoreClient()).revoke(MEMBER))).toEqual([
      "unavailable",
      "clientGrants.revoke",
    ]);
  });
});
