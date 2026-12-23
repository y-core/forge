import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { createD1Client } from "../../storage/db/client";
import type { D1Client } from "../../storage/db/types";
import { convertUuidToBytes, generateUuidv7 } from "../../storage/db/uuid";
import { nullLogger } from "../../testing/context";
import { createFakeD1 } from "../../testing/fakes";
import type { FakeD1Options } from "../../testing/types";
import { AuthStoreError } from "../errors";
import type { AuthUser } from "../types";
import { createAccessTokenStore } from "./access-tokens";
import { eventParams, securityEventText } from "./events.fixture";
import { openAuthSqlite } from "./schema.fixture";
import type { AuthSqlite } from "./schema.fixture";
import { createAuthSessionStore } from "./sessions";
import { actingSession, otherSession } from "./sessions.fixture";
import { createUserStore } from "./users";

const fixedUserId = generateUuidv7();
const HELD = { emailKey: "aurora@example.test", requestedAt: 5_000 };

type FakeDb = ReturnType<typeof createFakeD1>;

function clientOf(rows: (sql: string, params: unknown[]) => unknown[] = () => [], options?: FakeD1Options): [D1Client, FakeDb] {
  const db = createFakeD1(rows, options);
  return [createD1Client(db, { logger: nullLogger }), db];
}

function writerOf(
  rowsWritten: (sql: string, params: unknown[]) => number,
  rows?: (sql: string, params: unknown[]) => unknown[],
): [D1Client, FakeDb] {
  return clientOf(rows, { rowsWritten });
}

function userRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: convertUuidToBytes(fixedUserId),
    email: "Aurora@Example.test",
    email_key: "aurora@example.test",
    email_verified_at: null,
    webauthn_id: null,
    is_admin: 0,
    deactivated_at: null,
    created_at: 1_000,
    updated_at: 2_000,
    email_change_requested_at: null,
    ...overrides,
  };
}

describe("createUserStore — reads", () => {
  it("maps a row to the domain record, including the two boolean and nullable columns", async () => {
    const [client] = clientOf(() => [userRow({ is_admin: 1, email_verified_at: 4_000 })]);
    const found = await createUserStore(client).findById(fixedUserId);
    expect(found).toEqual({
      ok: true,
      data: {
        id: fixedUserId,
        email: "Aurora@Example.test",
        emailKey: "aurora@example.test",
        emailVerifiedAt: 4_000,
        webauthnId: null,
        isAdmin: true,
        deactivatedAt: null,
        createdAt: 1_000,
        updatedAt: 2_000,
        emailChangeRequestedAt: null,
      } satisfies AuthUser,
    });
  });

  it("reports a missing user as ok(null), never as an error", async () => {
    const [client] = clientOf(() => []);
    expect(await createUserStore(client).findById(fixedUserId)).toEqual({ ok: true, data: null });
    expect(await createUserStore(client).findByEmailKey("nobody@example.test")).toEqual({ ok: true, data: null });
  });

  it("looks a user up by the normalized email key, bound as a parameter", async () => {
    const [client, db] = clientOf(() => [userRow()]);
    await createUserStore(client).findByEmailKey("aurora@example.test");
    expect(db.calls).toHaveLength(1);
    expect(db.calls[0]?.sql).toContain("email_key = ?");
    expect(db.calls[0]?.params).toEqual(["aurora@example.test"]);
  });

  it("reads a BLOB column back from bytes, an ArrayBuffer or a number array alike", async () => {
    const bytes = convertUuidToBytes(fixedUserId);
    for (const shape of [bytes, bytes.buffer, [...bytes]]) {
      const [client] = clientOf(() => [userRow({ id: shape })]);
      const found = await createUserStore(client).findById(fixedUserId);
      expect(found.ok && found.data?.id).toBe(fixedUserId);
    }
  });
});

describe("createUserStore — writes", () => {
  it("returns the record it inserted, with both timestamps set to the given instant", async () => {
    const [client] = clientOf();
    const created = await createUserStore(client).create({ email: "Aurora@Example.test", emailKey: "aurora@example.test" }, 9_000);
    expect(created.ok && created.data).toEqual({
      id: created.ok ? created.data.id : "",
      email: "Aurora@Example.test",
      emailKey: "aurora@example.test",
      emailVerifiedAt: null,
      webauthnId: null,
      isAdmin: false,
      deactivatedAt: null,
      createdAt: 9_000,
      updatedAt: 9_000,
      emailChangeRequestedAt: null,
    });
  });

  it("stamps the new address verified in the statement that moves it", async () => {
    const [client, db] = writerOf(() => 1);
    expect(await createUserStore(client).changeEmail(fixedUserId, "new@example.test", "new@example.test", 9_000, HELD)).toEqual({
      ok: true,
      data: true,
    });
    expect(db.calls[0]?.sql.replace(/\s+/g, " ")).toBe(
      "UPDATE auth_users SET email = ?, email_key = ?, email_verified_at = ?, updated_at = ? WHERE id = ? AND email_key = ? AND email_change_requested_at = ? AND deactivated_at IS NULL",
    );
    expect(db.calls[0]?.params.slice(0, 4)).toEqual(["new@example.test", "new@example.test", 9_000, 9_000]);
  });

  it("moves the row only while it holds the address key and request stamp the link was minted against", async () => {
    const [client, db] = writerOf(() => 1);
    await createUserStore(client).changeEmail(fixedUserId, "new@example.test", "new@example.test", 9_000, HELD);
    expect(db.calls[0]?.params.slice(4)).toEqual([convertUuidToBytes(fixedUserId), "aurora@example.test", 5_000]);
  });

  it("records `email-changed` directly after the move, deletes every session, revokes every access token and drops every pending sign-in code the user holds, in the batch that moves the address", async () => {
    const [client, db] = writerOf(() => 1);
    const batches: string[][] = [];
    const batch = db.batch;
    db.batch = (statements) => {
      batches.push(statements.map((statement) => (statement as unknown as { sql: string }).sql.replace(/\s+/g, " ").trim()));
      return batch(statements);
    };
    await createUserStore(client).changeEmail(fixedUserId, "new@example.test", "new@example.test", 9_000, HELD);
    const key = convertUuidToBytes(fixedUserId);
    expect({
      batches,
      event: eventParams(db.calls[1]?.params),
      deleted: db.calls[2]?.params,
      revoked: db.calls[3]?.params,
      codes: db.calls[4]?.params,
    }).toEqual({
      batches: [
        [
          "UPDATE auth_users SET email = ?, email_key = ?, email_verified_at = ?, updated_at = ? WHERE id = ? AND email_key = ? AND email_change_requested_at = ? AND deactivated_at IS NULL",
          securityEventText({ guard: "changes() > 0" }),
          "DELETE FROM auth_sessions WHERE user_id = ? AND changes() > 0",
          "UPDATE auth_access_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND EXISTS (SELECT 1 FROM auth_users WHERE id = ? AND email_key = ? AND email_change_requested_at = ? AND email_verified_at = ?)",
          "DELETE FROM auth_otp_state WHERE user_id = ? AND EXISTS (SELECT 1 FROM auth_users WHERE id = ? AND email_key = ? AND email_change_requested_at = ? AND email_verified_at = ?)",
        ],
      ],
      event: ["event-id", key, "email-changed", null, null, 9_000],
      deleted: [key],
      revoked: [9_000, key, key, "new@example.test", 5_000, 9_000],
      codes: [key, key, "new@example.test", 5_000, 9_000],
    });
  });

  it("holds no address on the event it records, old or new", async () => {
    const [client, db] = writerOf(() => 1);
    await createUserStore(client).changeEmail(fixedUserId, "new@example.test", "new@example.test", 9_000, HELD);
    expect(db.calls[1]?.params.some((param) => typeof param === "string" && param.includes("@"))).toBe(false);
  });

  it("answers false when the move matched no row, whatever the session delete reported", async () => {
    const [client] = writerOf((sql) => (sql.startsWith("DELETE") ? 3 : 0));
    expect(await createUserStore(client).changeEmail(fixedUserId, "new@example.test", "new@example.test", 9_000, HELD)).toEqual({
      ok: true,
      data: false,
    });
  });

  it("classifies the moving statement's unique-index refusal as a `conflict` naming the index", async () => {
    const [client] = clientOf(undefined, {
      failOn: (sql) =>
        sql.startsWith("UPDATE auth_users")
          ? new Error("D1_ERROR: UNIQUE constraint failed: auth_users.email_key: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_UNIQUE)")
          : null,
    });
    const moved = await createUserStore(client).changeEmail(fixedUserId, "taken@example.test", "taken@example.test", 9_000, HELD);
    expect(!moved.ok && [moved.error.code, moved.error.constraint]).toEqual(["conflict", "auth_users.email_key"]);
  });

  it("has no capability to delete a user", () => {
    const [client] = clientOf();
    expect("remove" in createUserStore(client)).toBe(false);
    expect("setAdmin" in createUserStore(client)).toBe(false);
  });

  it("reports a verification stamp against a missing id, rather than returning success", async () => {
    const [missing] = writerOf(() => 0);
    const [present] = writerOf(() => 1);
    expect(await createUserStore(missing).markEmailVerified(fixedUserId, "aurora@example.test", 1)).toEqual({ ok: true, data: false });
    expect(await createUserStore(present).markEmailVerified(fixedUserId, "aurora@example.test", 1)).toEqual({ ok: true, data: true });
  });
});

describe("createUserStore — changeEmail against SQLite", () => {
  const OTHER_ID = generateUuidv7();
  const OTHER_USER_SESSION = new Uint8Array(32).fill(3);
  const held = { emailKey: `${fixedUserId}@example.test`, requestedAt: 5_000 };
  let sqlite: AuthSqlite;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  beforeEach(async () => {
    await sqlite.d1.reset();
    await sqlite.signUp(fixedUserId);
    await sqlite.signUp(OTHER_ID);
    await sqlite.d1.binding.prepare("UPDATE auth_users SET email_change_requested_at = 5000").run();
    const tokens = createAccessTokenStore(sqlite.client);
    const issue = (userId: string, label: string, fill: number, at: number) =>
      tokens.create({ userId, tokenHash: new Uint8Array(32).fill(fill), label, scopes: [], expiresAt: null }, at);
    await issue(fixedUserId, "first", 1, 1_000);
    await issue(fixedUserId, "second", 2, 1_000);
    const revoked = await issue(fixedUserId, "revoked", 3, 1_000);
    if (revoked.ok) await tokens.revoke(revoked.data.id, fixedUserId, 1_500);
    await issue(OTHER_ID, "other", 4, 1_000);
    const sessions = createAuthSessionStore(sqlite.client);
    for (const [userId, tokenHash] of [
      [fixedUserId, actingSession],
      [fixedUserId, otherSession],
      [OTHER_ID, OTHER_USER_SESSION],
    ] as const) {
      await sessions.create({ tokenHash, userId, signedInAt: 1_000, signedInWith: "email-otp" }, null);
    }
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  const state = async () => {
    const tokens = await sqlite.d1.rows<{ label: string; revoked_at: number | null }>(
      "SELECT label, revoked_at FROM auth_access_tokens ORDER BY label",
    );
    const sessions = await sqlite.d1.rows<{ user_id: Uint8Array; n: number }>("SELECT user_id, COUNT(*) AS n FROM auth_sessions GROUP BY user_id");
    const sessionsOf = (userId: string) =>
      sessions.find((row) => new Uint8Array(row.user_id).toString() === convertUuidToBytes(userId).toString())?.n ?? 0;
    const events = await sqlite.d1.binding
      .prepare("SELECT COUNT(*) AS n FROM auth_security_events WHERE type = 'email-changed'")
      .first<number>("n");
    return {
      tokens: Object.fromEntries(tokens.map((row) => [row.label, row.revoked_at])),
      sessions: { user: sessionsOf(fixedUserId), other: sessionsOf(OTHER_ID) },
      events,
    };
  };

  const untouched = { tokens: { first: null, other: null, revoked: 1_500, second: null }, sessions: { user: 2, other: 1 }, events: 0 };

  it("revokes every live access token the user holds when the move lands, sparing an earlier stamp and another user's tokens", async () => {
    const store = createUserStore(sqlite.client);
    expect(await store.changeEmail(fixedUserId, "new@example.test", "new@example.test", 9_000, held)).toEqual({ ok: true, data: true });
    expect(await state()).toEqual({
      tokens: { first: 9_000, other: null, revoked: 1_500, second: 9_000 },
      sessions: { user: 0, other: 1 },
      events: 1,
    });
  });

  it("writes nothing for a deactivated account: no move, no change request and no verification stamp", async () => {
    await sqlite.d1.binding.prepare("UPDATE auth_users SET deactivated_at = 8000").run();
    const row = () => sqlite.d1.rows("SELECT * FROM auth_users ORDER BY id");
    const before = await row();
    const store = createUserStore(sqlite.client);
    const answers = [
      await store.changeEmail(fixedUserId, "new@example.test", "new@example.test", 9_000, held),
      await store.claimEmailChange(fixedUserId, 900_000, 60_000),
      await store.markEmailVerified(fixedUserId, held.emailKey, 9_000),
    ];
    expect({ answers, row: await row(), state: await state() }).toEqual({
      answers: answers.map(() => ({ ok: true, data: false })),
      row: before,
      state: untouched,
    });
  });

  it("stamps an address verified only while the account still holds it", async () => {
    const store = createUserStore(sqlite.client);
    const verifiedAt = async () => {
      const found = await store.findById(fixedUserId);
      return found.ok && found.data?.emailVerifiedAt;
    };
    const moved = [await store.markEmailVerified(fixedUserId, "old@example.test", 9_000), await verifiedAt()];
    const current = [await store.markEmailVerified(fixedUserId, held.emailKey, 9_000), await verifiedAt()];
    expect({ moved, held: current }).toEqual({ moved: [{ ok: true, data: false }, null], held: [{ ok: true, data: true }, 9_000] });
  });

  it("revokes nothing for a stale link, whose request stamp the row no longer holds", async () => {
    const store = createUserStore(sqlite.client);
    expect(await store.changeEmail(fixedUserId, "new@example.test", "new@example.test", 9_000, { ...held, requestedAt: 4_000 })).toEqual({
      ok: true,
      data: false,
    });
    expect(await state()).toEqual(untouched);
  });

  it("revokes nothing when the new address is another user's, refusing the move as a `conflict`", async () => {
    const taken = `${OTHER_ID}@example.test`;
    const moved = await createUserStore(sqlite.client).changeEmail(fixedUserId, taken, taken, 9_000, held);
    expect({ code: !moved.ok && moved.error.code, state: await state() }).toEqual({ code: "conflict", state: untouched });
  });

  it("leaves the address unmoved and every session in place when the revocation fails", async () => {
    await sqlite.d1.binding
      .prepare("CREATE TRIGGER refuse_token_revoke BEFORE UPDATE ON auth_access_tokens BEGIN SELECT RAISE(ABORT, 'refused'); END")
      .run();
    const moved = await createUserStore(sqlite.client).changeEmail(fixedUserId, "new@example.test", "new@example.test", 9_000, held);
    const user = await createUserStore(sqlite.client).findById(fixedUserId);
    expect({
      failure: !moved.ok && `${moved.error.code} ${moved.error.operation}`,
      emailKey: user.ok && user.data?.emailKey,
      state: await state(),
    }).toEqual({ failure: "unavailable users.changeEmail", emailKey: held.emailKey, state: untouched });
  });

  it("drops the sign-in codes pending for the user when the move lands, so a code mailed to the old address no longer signs in", async () => {
    const pending = (userId: string, fill: number) =>
      sqlite.d1.binding
        .prepare("INSERT INTO auth_otp_state (user_id, binding, token, issued_at, expires_at) VALUES (?, ?, 'sealed', 8000, 99000)")
        .bind(convertUuidToBytes(userId), new Uint8Array(32).fill(fill))
        .run();
    await pending(fixedUserId, 1);
    await pending(OTHER_ID, 2);
    const store = createUserStore(sqlite.client);
    const codesOf = async (userId: string) =>
      sqlite.d1.binding.prepare("SELECT COUNT(*) AS n FROM auth_otp_state WHERE user_id = ?").bind(convertUuidToBytes(userId)).first<number>("n");

    await store.changeEmail(fixedUserId, "new@example.test", "new@example.test", 9_000, { ...held, requestedAt: 4_000 });
    expect([await codesOf(fixedUserId), await codesOf(OTHER_ID)]).toEqual([1, 1]);
    await store.changeEmail(fixedUserId, "new@example.test", "new@example.test", 9_000, held);
    expect([await codesOf(fixedUserId), await codesOf(OTHER_ID)]).toEqual([0, 1]);
  });

  it("revokes nothing on a replay of a link already answered, leaving a token issued since live", async () => {
    const store = createUserStore(sqlite.client);
    await store.changeEmail(fixedUserId, "new@example.test", "new@example.test", 9_000, held);
    await createAccessTokenStore(sqlite.client).create(
      { userId: fixedUserId, tokenHash: new Uint8Array(32).fill(5), label: "since", scopes: [], expiresAt: null },
      9_200,
    );
    expect(await store.changeEmail(fixedUserId, "new@example.test", "new@example.test", 9_500, held)).toEqual({ ok: true, data: false });
    expect((await state()).tokens).toEqual({ first: 9_000, other: null, revoked: 1_500, second: 9_000, since: null });
  });
});

describe("createUserStore — the WebAuthn handle", () => {
  const HANDLE = new Uint8Array([1, 2, 3, 4]);
  const WON_BY_ANOTHER = new Uint8Array([9, 9]);

  it("resolves a user from the handle alone, which is the whole of a discoverable login", async () => {
    const [client, db] = clientOf(() => [userRow({ webauthn_id: [...HANDLE] })]);
    const found = await createUserStore(client).findByWebAuthnId(HANDLE);
    expect(found.ok && found.data?.id).toBe(fixedUserId);
    expect(found.ok && found.data?.webauthnId).toEqual(HANDLE);
    expect(db.calls[0]?.sql).toContain("webauthn_id = ?");
    expect(db.calls[0]?.params).toEqual([HANDLE]);
  });

  it("reports a user with no handle yet as null, not as empty bytes", async () => {
    const [client] = clientOf(() => [userRow()]);
    const found = await createUserStore(client).findById(fixedUserId);
    expect(found.ok && found.data?.webauthnId).toBeNull();
  });

  const selectOnly = (row: Record<string, unknown>) => (sql: string) => (sql.startsWith("SELECT") ? [row] : []);

  it("mints the handle in one conditional statement, only while the column is null", async () => {
    const [client, db] = writerOf(() => 1, selectOnly(userRow({ webauthn_id: [...HANDLE] })));
    const set = await createUserStore(client).setWebAuthnIdIfAbsent(fixedUserId, HANDLE, 9_000);
    expect(set.ok && set.data?.webauthnId).toEqual(HANDLE);
    expect(db.calls.map((call) => ({ sql: call.sql.replace(/\s+/g, " ").trim(), params: call.params }))).toEqual([
      {
        sql: "UPDATE auth_users SET webauthn_id = ?, updated_at = ? WHERE id = ? AND webauthn_id IS NULL",
        params: [HANDLE, 9_000, convertUuidToBytes(fixedUserId)],
      },
      { sql: "SELECT * FROM auth_users WHERE id = ?", params: [convertUuidToBytes(fixedUserId)] },
    ]);
  });

  it("returns the handle a concurrent request already set, rather than an error", async () => {
    const [client] = writerOf(() => 0, selectOnly(userRow({ webauthn_id: [...WON_BY_ANOTHER] })));
    expect(await createUserStore(client).setWebAuthnIdIfAbsent(fixedUserId, HANDLE, 9_000)).toEqual({
      ok: true,
      data: {
        id: fixedUserId,
        email: "Aurora@Example.test",
        emailKey: "aurora@example.test",
        emailVerifiedAt: null,
        webauthnId: WON_BY_ANOTHER,
        isAdmin: false,
        deactivatedAt: null,
        createdAt: 1_000,
        updatedAt: 2_000,
        emailChangeRequestedAt: null,
      } satisfies AuthUser,
    });
  });

  it("answers ok(null) for an id that is not a UUID, without a statement", async () => {
    const [client, db] = writerOf(() => 1);
    expect({ set: await createUserStore(client).setWebAuthnIdIfAbsent("nope", HANDLE, 9_000), calls: db.calls.length }).toEqual({
      set: { ok: true, data: null },
      calls: 0,
    });
  });

  it("reports a failing write or read as `unavailable`, and a handle another user holds as a `conflict` on its index", async () => {
    const cases = [
      { failing: "UPDATE", message: "D1_ERROR: network lost", expected: ["unavailable", "users.setWebAuthnIdIfAbsent", undefined] },
      { failing: "SELECT", message: "D1_ERROR: network lost", expected: ["unavailable", "users.setWebAuthnIdIfAbsent", undefined] },
      {
        failing: "UPDATE",
        message: "D1_ERROR: UNIQUE constraint failed: auth_users.webauthn_id: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_UNIQUE)",
        expected: ["conflict", "users.setWebAuthnIdIfAbsent", "auth_users.webauthn_id"],
      },
    ];
    const observed = [];
    for (const { failing, message } of cases) {
      const [client] = clientOf(selectOnly(userRow()), { failOn: (sql) => (sql.startsWith(failing) ? new Error(message) : null) });
      const set = await createUserStore(client).setWebAuthnIdIfAbsent(fixedUserId, HANDLE, 9_000);
      observed.push(set.ok ? set : [set.error.code, set.error.operation, set.error.constraint]);
    }
    expect(observed).toEqual(cases.map((entry) => entry.expected));
  });

  it("reports a row read back that will not decode as `unavailable`, not a throw", async () => {
    // An id of three bytes is no UUID.
    const [client] = writerOf(() => 1, selectOnly(userRow({ id: new Uint8Array(3) })));
    const set = await createUserStore(client).setWebAuthnIdIfAbsent(fixedUserId, HANDLE, 9_000);
    expect(set.ok === false && [set.error.code, set.error.operation]).toEqual(["unavailable", "users.setWebAuthnIdIfAbsent"]);
  });

  it("mints and reads the handle back in one batch, the read behind the write", async () => {
    const [client, db] = writerOf(() => 1);
    const batches: number[] = [];
    const batch = db.batch;
    db.batch = (statements) => {
      batches.push(statements.length);
      return batch(statements);
    };
    await createUserStore(client).setWebAuthnIdIfAbsent(fixedUserId, HANDLE, 9_000);
    expect({ batches, statements: db.calls.map((call) => call.sql.split(" ")[0]) }).toEqual({ batches: [2], statements: ["UPDATE", "SELECT"] });
  });

  it("reports a missing user as ok(null), rather than claiming a handle was minted", async () => {
    const [client] = writerOf(() => 0);
    expect(await createUserStore(client).setWebAuthnIdIfAbsent(fixedUserId, HANDLE, 1)).toEqual({ ok: true, data: null });
  });
});

describe("createUserStore — the address-change cooldown", () => {
  const normalized = (sql: string | undefined) => sql?.replace(/\s+/g, " ").trim();

  it("stamps the request and decides the cooldown in the one statement that writes, with no read before it", async () => {
    const [client, db] = writerOf(() => 1);
    expect(await createUserStore(client).claimEmailChange(fixedUserId, 500_000, 300_000)).toEqual({ ok: true, data: true });
    expect(db.calls.map((call) => [normalized(call.sql), call.params])).toEqual([
      [
        "UPDATE auth_users SET email_change_requested_at = ? WHERE id = ? AND deactivated_at IS NULL AND (email_change_requested_at IS NULL OR email_change_requested_at <= ?)",
        [500_000, convertUuidToBytes(fixedUserId), 200_000],
      ],
    ]);
  });

  it("answers false when the statement wrote no row, which is the cooldown refusing", async () => {
    const [client] = writerOf(() => 0);
    expect(await createUserStore(client).claimEmailChange(fixedUserId, 500_000, 300_000)).toEqual({ ok: true, data: false });
  });

  it("surfaces a D1 failure as unavailable, naming the operation", async () => {
    const [client] = clientOf(() => [], { failOn: () => new Error("D1_ERROR: network") });
    const outcome = await createUserStore(client).claimEmailChange(fixedUserId, 500_000, 300_000);
    expect(outcome.ok === false && [outcome.error.code, outcome.error.operation]).toEqual(["unavailable", "users.claimEmailChange"]);
  });
});

describe("createUserStore — failures", () => {
  it("reports a unique-constraint violation as a conflict naming the index", async () => {
    const [client] = clientOf(() => [], {
      failOn: () => new Error("D1_ERROR: UNIQUE constraint failed: auth_users.email_key: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_UNIQUE)"),
    });
    const outcome = await createUserStore(client).create({ email: "a@b.test", emailKey: "a@b.test" }, 1);
    expect(outcome.ok).toBe(false);
    expect(outcome.ok === false && outcome.error).toBeInstanceOf(AuthStoreError);
    expect(outcome.ok === false && outcome.error.code).toBe("conflict");
    expect(outcome.ok === false && outcome.error.constraint).toBe("auth_users.email_key");
    expect(outcome.ok === false && outcome.error.operation).toBe("users.create");
  });

  it("reports anything else as unavailable, and never throws across the boundary", async () => {
    const [client] = clientOf(() => [], { failOn: () => new Error("D1_ERROR: network") });
    const outcome = await createUserStore(client).findById(fixedUserId);
    expect(outcome.ok === false && outcome.error.code).toBe("unavailable");
    expect(outcome.ok === false && outcome.error.operation).toBe("users.findById");
  });
});
