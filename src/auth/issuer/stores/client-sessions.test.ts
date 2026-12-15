import { describe, expect, it, spyOn } from "bun:test";

import { convertUuidToBytes } from "../../../storage/db/uuid";
import { AUTH_SESSION_IDLE_MS, AUTH_SESSION_MAX_MS } from "../../config";
import type { AuthClientSessionInput } from "../types";
import { createAuthClientSessionStore } from "./client-sessions";
import { createFakeFailingStoreClient, createFakeStoreClient, statementsOf, storeFailureOf } from "./store-client.fixture";

const USER_ID = "01920000-0000-7000-8000-000000000002";
const CLIENT_ID = "01920000-0000-7000-8000-000000000001";
const PARENT_ID = "01920000-0000-7000-8000-000000000003";
const CHILD_ID = "01920000-0000-7000-8000-000000000004";
const hash = new Uint8Array(32).fill(7);
const TOUCH_INTERVAL_MS = AUTH_SESSION_IDLE_MS / 12;
const BOUNDS = { absoluteLifetimeMs: AUTH_SESSION_MAX_MS, idleTimeoutMs: AUTH_SESSION_IDLE_MS };
const INPUT: AuthClientSessionInput = { parentId: PARENT_ID, clientId: CLIENT_ID, tokenHash: hash, signedInAt: 1_000 };

const RESOLVE_SQL =
  "SELECT auth_users.id, auth_users.email, auth_users.is_admin, auth_sessions.id AS session_id, auth_sessions.signed_in_at, auth_sessions.expires_at, auth_sessions.step_up_at, auth_sessions.step_up_kind, auth_sessions.last_seen_at, auth_sessions.device, " +
  "auth_client_sessions.id AS client_session_id, auth_client_sessions.signed_in_at AS client_signed_in_at, auth_client_sessions.last_seen_at AS client_last_seen_at, auth_client_grants.role " +
  "FROM auth_client_sessions JOIN auth_sessions ON auth_sessions.id = auth_client_sessions.parent_id JOIN auth_users ON auth_users.id = auth_sessions.user_id " +
  "JOIN auth_clients ON auth_clients.id = auth_client_sessions.client_id " +
  "JOIN auth_client_grants ON auth_client_grants.user_id = auth_sessions.user_id AND auth_client_grants.client_id = auth_client_sessions.client_id " +
  "WHERE auth_client_sessions.token_hash = ? AND auth_client_sessions.client_id = ? AND auth_clients.disabled_at IS NULL " +
  "AND auth_sessions.expires_at > ? AND auth_users.deactivated_at IS NULL";
const PARENT_TOUCH_SQL = "UPDATE auth_sessions SET last_seen_at = ? WHERE id = ? AND last_seen_at <= ?";
const CHILD_TOUCH_SQL = "UPDATE auth_client_sessions SET last_seen_at = ? WHERE token_hash = ? AND last_seen_at <= ?";

function resolvedRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: convertUuidToBytes(USER_ID),
    email: "ada@example.test",
    is_admin: 0,
    session_id: convertUuidToBytes(PARENT_ID),
    signed_in_at: 1_000,
    expires_at: 9_000_000,
    step_up_at: null,
    step_up_kind: null,
    last_seen_at: 4_000,
    device: null,
    client_session_id: convertUuidToBytes(CHILD_ID),
    client_signed_in_at: 2_000,
    client_last_seen_at: 4_000,
    role: "admin",
    ...overrides,
  };
}

describe("createAuthClientSessionStore — create", () => {
  it("inserts the child under its parent and client, last seen at sign-in, with a fresh 16-byte id", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 1 });
    expect(await createAuthClientSessionStore(client, BOUNDS).create(INPUT)).toEqual({ ok: true, data: undefined });
    const params = db.calls[0]?.params ?? [];
    expect([statementsOf(db), (params[0] as Uint8Array).length, params.slice(1)]).toEqual([
      ["INSERT INTO auth_client_sessions (id, token_hash, client_id, parent_id, signed_in_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)"],
      16,
      [hash, convertUuidToBytes(CLIENT_ID), convertUuidToBytes(PARENT_ID), 1_000, 1_000],
    ]);
  });

  it("refuses a parent or client id that is not a UUID as the reference failure the foreign key would give", async () => {
    const [client, db] = createFakeStoreClient();
    const store = createAuthClientSessionStore(client, BOUNDS);
    expect([
      storeFailureOf(await store.create({ ...INPUT, parentId: "p" })),
      storeFailureOf(await store.create({ ...INPUT, clientId: "c" })),
      db.calls.length,
    ]).toEqual([["reference", "clientSessions.create"], ["reference", "clientSessions.create"], 0]);
  });
});

describe("createAuthClientSessionStore — resolveForClient", () => {
  it("scopes the read to the client and holds the parent to the base store's expiry, owner and idle terms", async () => {
    const [client, db] = createFakeStoreClient(() => []);
    await createAuthClientSessionStore(client, BOUNDS).resolveForClient(hash, CLIENT_ID, 5_000);
    expect([statementsOf(db), db.calls[0]?.params]).toEqual([
      [`${RESOLVE_SQL} AND auth_sessions.last_seen_at > ? LIMIT 1`],
      [hash, convertUuidToBytes(CLIENT_ID), 5_000, 5_000 - AUTH_SESSION_IDLE_MS],
    ]);
  });

  it("drops the idle term when the parent's idle bound is `null`", async () => {
    const [client, db] = createFakeStoreClient(() => []);
    await createAuthClientSessionStore(client, { ...BOUNDS, idleTimeoutMs: null }).resolveForClient(hash, CLIENT_ID, 5_000);
    expect(statementsOf(db)).toEqual([`${RESOLVE_SQL} LIMIT 1`]);
  });

  it("maps the parent and owner as the base store does, beside the child and the grant's role", async () => {
    const [client] = createFakeStoreClient(() => [resolvedRow()]);
    expect(await createAuthClientSessionStore(client, BOUNDS).resolveForClient(hash, CLIENT_ID, 5_000)).toEqual({
      ok: true,
      data: {
        user: { id: USER_ID, email: "ada@example.test", isAdmin: false },
        session: { id: PARENT_ID, signedInAt: 1_000, expiresAt: 9_000_000, lastSeenAt: 4_000, stepUpAt: null, stepUpKind: null, device: null },
        clientSession: { id: CHILD_ID, signedInAt: 2_000, lastSeenAt: 4_000 },
        role: "admin",
      },
    });
  });

  it("answers `null` for a client id that is not a UUID without reading", async () => {
    const [client, db] = createFakeStoreClient(() => [resolvedRow()]);
    expect([await createAuthClientSessionStore(client, BOUNDS).resolveForClient(hash, "notes", 5_000), db.calls.length]).toEqual([
      { ok: true, data: null },
      0,
    ]);
  });

  it("writes no touch inside the interval, and touches parent and child together once either is past it", async () => {
    const [client, db] = createFakeStoreClient((sql) =>
      sql.startsWith("SELECT") ? [resolvedRow({ last_seen_at: 0, client_last_seen_at: 0 })] : [],
    );
    const store = createAuthClientSessionStore(client, BOUNDS);
    await store.resolveForClient(hash, CLIENT_ID, TOUCH_INTERVAL_MS - 1);
    const inside = statementsOf(db).length;
    await store.resolveForClient(hash, CLIENT_ID, TOUCH_INTERVAL_MS);
    expect([inside, statementsOf(db).slice(2), db.calls.slice(2).map((call) => call.params)]).toEqual([
      1,
      [PARENT_TOUCH_SQL, CHILD_TOUCH_SQL],
      [
        [TOUCH_INTERVAL_MS, convertUuidToBytes(PARENT_ID), 0],
        [TOUCH_INTERVAL_MS, hash, 0],
      ],
    ]);
  });

  it("touches parent and child together when only one of them is past the interval", async () => {
    const touches: Record<string, string[]> = {};
    const due = {
      parent: { last_seen_at: 0, client_last_seen_at: TOUCH_INTERVAL_MS },
      child: { last_seen_at: TOUCH_INTERVAL_MS, client_last_seen_at: 0 },
    };
    for (const [which, row] of Object.entries(due)) {
      const [client, db] = createFakeStoreClient((sql) => (sql.startsWith("SELECT") ? [resolvedRow(row)] : []));
      await createAuthClientSessionStore(client, BOUNDS).resolveForClient(hash, CLIENT_ID, TOUCH_INTERVAL_MS);
      touches[which] = statementsOf(db).slice(1);
    }
    expect(touches).toEqual({ parent: [PARENT_TOUCH_SQL, CHILD_TOUCH_SQL], child: [PARENT_TOUCH_SQL, CHILD_TOUCH_SQL] });
  });

  it("still resolves when the touch fails", async () => {
    const [client] = createFakeStoreClient((sql) => (sql.startsWith("SELECT") ? [resolvedRow({ last_seen_at: 0 })] : []), {
      failOn: (sql) => (sql.startsWith("UPDATE") ? new Error("D1_ERROR: network connection lost") : null),
    });
    const found = await createAuthClientSessionStore(client, BOUNDS).resolveForClient(hash, CLIENT_ID, 5_000_000);
    expect(found.ok && found.data?.role).toBe("admin");
  });

  it("reports a row whose child id will not decode as `unavailable`, rather than throwing", async () => {
    const [client] = createFakeStoreClient(() => [resolvedRow({ client_session_id: new Uint8Array([1]) })]);
    expect(storeFailureOf(await createAuthClientSessionStore(client, BOUNDS).resolveForClient(hash, CLIENT_ID, 5_000))).toEqual([
      "unavailable",
      "clientSessions.resolveForClient",
    ]);
  });

  it("surfaces a D1 failure as one AuthStoreError naming the operation", async () => {
    expect(
      storeFailureOf(await createAuthClientSessionStore(createFakeFailingStoreClient(), BOUNDS).resolveForClient(hash, CLIENT_ID, 5_000)),
    ).toEqual(["unavailable", "clientSessions.resolveForClient"]);
  });
});

describe("createAuthClientSessionStore — removal", () => {
  it("removes one child only where the client holds it", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 1 });
    expect(await createAuthClientSessionStore(client, BOUNDS).remove(hash, CLIENT_ID)).toEqual({ ok: true, data: true });
    expect([statementsOf(db), db.calls[0]?.params]).toEqual([
      ["DELETE FROM auth_client_sessions WHERE token_hash = ? AND client_id = ?"],
      [hash, convertUuidToBytes(CLIENT_ID)],
    ]);
  });

  it("removes every child the user holds for the client, answering how many went", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 2 });
    expect(await createAuthClientSessionStore(client, BOUNDS).removeForClient({ userId: USER_ID, clientId: CLIENT_ID })).toEqual({
      ok: true,
      data: 2,
    });
    expect([statementsOf(db), db.calls[0]?.params]).toEqual([
      ["DELETE FROM auth_client_sessions WHERE client_id = ? AND parent_id IN (SELECT id FROM auth_sessions WHERE user_id = ?)"],
      [convertUuidToBytes(CLIENT_ID), convertUuidToBytes(USER_ID)],
    ]);
  });

  it("records sessions-revoked from the parent the client's child names, then deletes that parent, in one batch", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 1 });
    const batch = spyOn(db, "batch");
    const removed = await createAuthClientSessionStore(client, BOUNDS).removeParent(hash, CLIENT_ID, 7_000);
    const [event, parent] = db.calls;
    expect([removed, statementsOf(db), (event?.params[0] as Uint8Array | undefined)?.length, event?.params.slice(1), parent?.params]).toEqual([
      { ok: true, data: true },
      [
        "INSERT INTO auth_security_events (id, user_id, type, factor_kind, session_id, admin_id, at) " +
          "SELECT ?, auth_sessions.user_id, ?, NULL, auth_sessions.id, NULL, ? " +
          "FROM auth_client_sessions JOIN auth_sessions ON auth_sessions.id = auth_client_sessions.parent_id " +
          "WHERE auth_client_sessions.token_hash = ? AND auth_client_sessions.client_id = ?",
        "DELETE FROM auth_sessions WHERE id = (SELECT parent_id FROM auth_client_sessions WHERE auth_client_sessions.token_hash = ? AND auth_client_sessions.client_id = ?)",
      ],
      16,
      ["sessions-revoked", 7_000, hash, convertUuidToBytes(CLIENT_ID)],
      [hash, convertUuidToBytes(CLIENT_ID)],
    ]);
    expect(batch.mock.calls.map(([statements]) => statements.length)).toEqual([2]);
  });

  it("answers `false` when the delete took no parent", async () => {
    const [client] = createFakeStoreClient(() => [], { rowsWritten: () => 0 });
    expect(await createAuthClientSessionStore(client, BOUNDS).removeParent(hash, CLIENT_ID, 7_000)).toEqual({ ok: true, data: false });
  });

  it("surfaces a failed parent removal as one AuthStoreError naming the operation", async () => {
    expect(storeFailureOf(await createAuthClientSessionStore(createFakeFailingStoreClient(), BOUNDS).removeParent(hash, CLIENT_ID, 7_000))).toEqual(
      ["unavailable", "clientSessions.removeParent"],
    );
  });

  it("answers `false` and `0` for ids that are not UUIDs without writing", async () => {
    const [client, db] = createFakeStoreClient();
    const store = createAuthClientSessionStore(client, BOUNDS);
    expect([
      await store.remove(hash, "notes"),
      await store.removeForClient({ userId: "ada", clientId: CLIENT_ID }),
      await store.removeParent(hash, "notes", 7_000),
      db.calls.length,
    ]).toEqual([{ ok: true, data: false }, { ok: true, data: 0 }, { ok: true, data: false }, 0]);
  });
});

describe("createAuthClientSessionStore — construction", () => {
  it("refuses a call that omits the bounds, or either bound, at bun check", () => {
    const [client] = createFakeStoreClient();
    // @ts-expect-error — the bounds argument is missing
    const unbounded = () => createAuthClientSessionStore(client);
    // @ts-expect-error — neither bound is given
    const defaulted = () => createAuthClientSessionStore(client, {});
    // @ts-expect-error — the idle bound is missing
    const idleDefaulted = () => createAuthClientSessionStore(client, { absoluteLifetimeMs: AUTH_SESSION_MAX_MS });
    expect([unbounded, defaulted, idleDefaulted]).toHaveLength(3);
  });
});
