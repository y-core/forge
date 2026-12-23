import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { createD1Client } from "../../storage/db/client";
import type { D1Client } from "../../storage/db/types";
import { convertUuidToBytes, generateUuidv7 } from "../../storage/db/uuid";
import { nullLogger } from "../../testing/context";
import { createFakeD1 } from "../../testing/fakes";
import type { FakeD1Options } from "../../testing/types";
import { createAdminUserStore } from "./admin-users";
import { createCredentialStore } from "./credentials";
import { eventParams, securityEventText, squashSql } from "./events.fixture";
import { createFactorStore } from "./factors";
import { openAuthSqlite } from "./schema.fixture";
import type { AuthSqlite } from "./schema.fixture";
import { createAuthSessionStore } from "./sessions";
import { actingSession } from "./sessions.fixture";

const fixedUserId = generateUuidv7();
const otherId = generateUuidv7();
const keep = new Uint8Array(32).fill(7);
const ORIGIN = { sessionTokenHash: keep };
const LIVE = "EXISTS (SELECT 1 FROM auth_sessions WHERE token_hash = ? AND user_id = ?)";
const HELD = `EXISTS (SELECT 1 FROM auth_credentials WHERE id = ? AND user_id = ? AND ${LIVE})`;
const COUNTED = "user_id = ? AND confirmed_at IS NOT NULL AND kind IN (SELECT value FROM json_each(?))";
const LAST_PASSKEY = "kind = ? AND NOT EXISTS (SELECT 1 FROM auth_credentials WHERE user_id = ? AND id != ?)";
const REMAINS = `NOT EXISTS (SELECT 1 FROM auth_factors WHERE ${COUNTED} AND (${LAST_PASSKEY}))`;
const HOLDS_RECOVERABLE =
  "EXISTS (SELECT 1 FROM auth_factors WHERE user_id = ? AND kind IN (SELECT value FROM json_each(?)) AND confirmed_at IS NOT NULL)";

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

function sameBytes(value: unknown, expected: Uint8Array): boolean {
  return value instanceof Uint8Array && value.length === expected.length && value.every((byte, i) => byte === expected[i]);
}

describe("createCredentialStore", () => {
  it("stores transports as JSON and reads an absent list back as empty", async () => {
    const [client, db] = clientOf();
    await createCredentialStore(client).create(
      {
        userId: fixedUserId,
        credentialId: "Y3JlZA",
        publicKey: new Uint8Array([4, 5]),
        algorithm: -7,
        signCount: 0,
        transports: ["internal", "hybrid"],
      },
      7_000,
      ORIGIN,
    );
    expect(db.calls[0]?.params).toContain('["internal","hybrid"]');

    const [reader] = clientOf(() => [
      {
        id: convertUuidToBytes(otherId),
        user_id: convertUuidToBytes(fixedUserId),
        credential_id: "Y3JlZA",
        public_key: [4, 5],
        algorithm: -7,
        sign_count: 3,
        transports: null,
        backup_eligible: 1,
        backed_up: 0,
        label: null,
        last_used_at: null,
        created_at: 1,
        updated_at: 2,
      },
    ]);
    const found = await createCredentialStore(reader).findByCredentialId("Y3JlZA");
    expect(found.ok && found.data).toEqual({
      id: otherId,
      userId: fixedUserId,
      credentialId: "Y3JlZA",
      publicKey: new Uint8Array([4, 5]),
      algorithm: -7,
      signCount: 3,
      transports: [],
      backupEligible: true,
      backedUp: false,
      label: null,
      lastUsedAt: null,
      createdAt: 1,
      updatedAt: 2,
    });
  });

  it("looks a credential up by the base64url id the browser reports, with no decode step", async () => {
    const [client, db] = clientOf(() => []);
    await createCredentialStore(client).findByCredentialId("Y3JlZA");
    expect(db.calls[0]?.params).toEqual(["Y3JlZA"]);
  });

  it("records a use with the new sign count, the backup flag and the timestamp", async () => {
    const [client, db] = writerOf(() => 1);
    expect(await createCredentialStore(client).recordUse(otherId, 12, true, 8_000, 5, ORIGIN)).toEqual({
      ok: true,
      data: { used: true, guesses: null },
    });
    expect(db.calls[2]?.params).toEqual([12, 1, 8_000, 8_000, convertUuidToBytes(otherId), 12, 12]);
  });

  it("reports a use recorded against a missing credential, rather than returning success", async () => {
    const [client] = writerOf(() => 0);
    expect(await createCredentialStore(client).recordUse(otherId, 12, true, 8_000, 5, ORIGIN)).toEqual({
      ok: true,
      data: { used: false, guesses: null },
    });
  });

  it("carries the sign-count rule in the statement, so the database and not the caller refuses a repeat", async () => {
    const [client, db] = writerOf(() => 1);
    await createCredentialStore(client).recordUse(otherId, 12, true, 8_000, 5, ORIGIN);
    expect(db.calls[2]?.sql.replace(/\s+/g, " ")).toBe(
      "UPDATE auth_credentials SET sign_count = ?, backed_up = ?, last_used_at = ?, updated_at = ? WHERE id = ? AND (sign_count < ? OR (sign_count = 0 AND ? = 0))",
    );
  });
});

describe("createCredentialStore — ownership-scoped writes", () => {
  function ownedBy(userId: string): [D1Client, FakeDb] {
    const owner = convertUuidToBytes(userId);
    return writerOf((_sql, params) => (sameBytes(params.at(-1), owner) ? 1 : 0));
  }

  const FLOOR = ["totp-app", "passkey"] as const;
  const PROBE = `SELECT (SELECT COUNT(*) FROM auth_credentials WHERE id = ? AND user_id = ? AND ${LIVE}) AS present`;

  function probed(present: number, removable: number, written: (sql: string) => number): [D1Client, FakeDb] {
    return clientOf((sql) => (squashSql(sql).startsWith(PROBE) ? [{ present, removable }] : []), { rowsWritten: written });
  }

  it("deletes the owner's credential and reports `not-found` for another user's", async () => {
    const owner = convertUuidToBytes(fixedUserId);
    const [client] = clientOf(
      (sql, params) => (squashSql(sql).startsWith(PROBE) ? [{ present: Number(sameBytes(params[1], owner)), removable: 1 }] : []),
      { rowsWritten: (sql, params) => (sql.startsWith("DELETE FROM auth_credentials") && sameBytes(params[1], owner) ? 1 : 0) },
    );
    const credentials = createCredentialStore(client);
    expect(await credentials.removeForUser(otherId, fixedUserId, 8_000, ORIGIN, [])).toEqual({ ok: true, data: "changed" });
    expect(await credentials.removeForUser(otherId, otherId, 8_000, ORIGIN, [])).toEqual({ ok: true, data: "not-found" });
  });

  it("probes, then revokes the owner's other sessions and records the removal only where the floor still holds, deletes the credential under the same guard, then drops the passkey factor and the recovery codes once nothing is left to hold them", async () => {
    const [client, db] = probed(1, 1, (sql) => Number(sql.startsWith("DELETE FROM auth_credentials")));
    expect(await createCredentialStore(client).removeForUser(otherId, fixedUserId, 8_000, ORIGIN, FLOOR)).toEqual({ ok: true, data: "changed" });
    const owner = convertUuidToBytes(fixedUserId);
    const credential = convertUuidToBytes(otherId);
    const floor = '["totp-app","passkey"]';
    const remains = [owner, floor, "passkey", owner, credential];
    const held = [credential, owner, keep, owner, ...remains];
    expect(db.calls.map((call, index) => [squashSql(call.sql), index === 2 ? eventParams(call.params, 6) : call.params])).toEqual([
      [`${PROBE}, ${REMAINS} AS removable`, held],
      [`DELETE FROM auth_sessions WHERE user_id = ? AND token_hash != ? AND ${HELD} AND ${REMAINS}`, [owner, keep, ...held]],
      [
        securityEventText({ session: true, guard: `${HELD} AND ${REMAINS}` }),
        ["event-id", owner, "factor-removed", "passkey", keep, null, "now", ...held],
      ],
      [`DELETE FROM auth_credentials WHERE id = ? AND user_id = ? AND ${LIVE} AND ${REMAINS}`, held],
      [
        "DELETE FROM auth_factors WHERE user_id = ? AND kind = ? AND NOT EXISTS (SELECT 1 FROM auth_credentials WHERE user_id = ?)",
        [owner, "passkey", owner],
      ],
      [`DELETE FROM auth_recovery_codes WHERE user_id = ? AND NOT ${HOLDS_RECOVERABLE}`, [owner, owner, '["totp-app","passkey"]']],
      [
        `DELETE FROM auth_factors WHERE user_id = ? AND kind = ? AND NOT ${HOLDS_RECOVERABLE}`,
        [owner, "recovery-code", owner, '["totp-app","passkey"]'],
      ],
    ]);
  });

  it("drops the spared-session term when no session is kept, rather than binding a NULL that would spare every one", async () => {
    const [client, db] = clientOf((sql) => (sql.includes("AS present") ? [{ present: 1, removable: 1 }] : []), { rowsWritten: () => 1 });
    await createCredentialStore(client).removeForUser(otherId, fixedUserId, 8_000, { sessionTokenHash: null }, []);
    const unnamed = HELD.replace(LIVE, "1");
    expect(db.calls.map((call) => squashSql(call.sql)).slice(1, 3)).toEqual([
      `DELETE FROM auth_sessions WHERE user_id = ? AND ${unnamed} AND 1`,
      securityEventText({ guard: `${unnamed} AND 1` }),
    ]);
  });

  it("answers `changed`, `not-found` and `second-factor-required` from the probe and the delete", async () => {
    const outcome = async (present: number, removable: number) => {
      const [client] = probed(present, removable, (sql) => (sql.startsWith("DELETE FROM auth_credentials") ? present * removable : 0));
      const removed = await createCredentialStore(client).removeForUser(otherId, fixedUserId, 8_000, ORIGIN, FLOOR);
      return removed.ok ? removed.data : removed.error.code;
    };
    expect([await outcome(1, 1), await outcome(0, 1), await outcome(1, 0)]).toEqual(["changed", "not-found", "second-factor-required"]);
  });

  it("surfaces a failed registration batch as unavailable, naming the operation", async () => {
    const [client] = clientOf(() => [], { failOn: (sql) => (sql.includes("auth_security_events") ? new Error("D1_ERROR: network") : null) });
    const outcome = await createCredentialStore(client).create(
      { userId: fixedUserId, credentialId: "Y3JlZA", publicKey: new Uint8Array([4]), algorithm: -7, signCount: 0 },
      7_000,
      ORIGIN,
    );
    expect(outcome.ok === false && [outcome.error.code, outcome.error.operation]).toEqual(["unavailable", "credentials.create"]);
  });

  it("answers by the credential's own deletion, so an owner holding no other session still sees it removed", async () => {
    const [client] = probed(1, 1, (sql) => (sql.includes("DELETE FROM auth_credentials") ? 1 : 0));
    expect(await createCredentialStore(client).removeForUser(otherId, fixedUserId, 8_000, ORIGIN, FLOOR)).toEqual({ ok: true, data: "changed" });
  });

  it("reports a probe that allowed the removal but a delete that removed nothing as unavailable, not as a change", async () => {
    const [client] = probed(1, 1, (sql) => (sql.includes("DELETE FROM auth_credentials") ? 0 : 1));
    const outcome = await createCredentialStore(client).removeForUser(otherId, fixedUserId, 8_000, ORIGIN, FLOOR);
    expect(outcome.ok === false && [outcome.error.code, outcome.error.operation]).toEqual(["unavailable", "credentials.removeForUser"]);
  });

  it("answers `not-found` for a credential that is gone, however many sessions the batch would have reached", async () => {
    const [client] = probed(0, 1, (sql) => (sql.includes("DELETE FROM auth_sessions") ? 4 : 0));
    expect(await createCredentialStore(client).removeForUser(otherId, fixedUserId, 8_000, ORIGIN, FLOOR)).toEqual({ ok: true, data: "not-found" });
  });

  it("surfaces a failed batch as unavailable, naming the operation", async () => {
    const [client] = clientOf(() => [], { failOn: () => new Error("D1_ERROR: network") });
    const outcome = await createCredentialStore(client).removeForUser(otherId, fixedUserId, 8_000, ORIGIN, FLOOR);
    expect(outcome.ok === false && [outcome.error.code, outcome.error.operation]).toEqual(["unavailable", "credentials.removeForUser"]);
  });

  it("relabels the owner's credential and reports false for another user's", async () => {
    const [client, db] = ownedBy(fixedUserId);
    const credentials = createCredentialStore(client);
    expect(await credentials.relabel(otherId, fixedUserId, "Work laptop", 8_000)).toEqual({ ok: true, data: true });
    expect(await credentials.relabel(otherId, otherId, "Work laptop", 8_000)).toEqual({ ok: true, data: false });
    expect(db.calls[0]?.params).toEqual(["Work laptop", 8_000, convertUuidToBytes(otherId), convertUuidToBytes(fixedUserId)]);
    expect(db.calls[0]?.sql.replace(/\s+/g, " ")).toContain("WHERE id = ? AND user_id = ?");
  });

  it("clears a label when asked for one, rather than refusing null", async () => {
    const [client, db] = ownedBy(fixedUserId);
    expect(await createCredentialStore(client).relabel(otherId, fixedUserId, null, 8_000)).toEqual({ ok: true, data: true });
    expect(db.calls[0]?.params[0]).toBeNull();
  });

  it("has no unscoped delete left to reach for", () => {
    const [client] = clientOf();
    expect("remove" in createCredentialStore(client)).toBe(false);
  });
});

describe("createCredentialStore — recordUse clears a factor lock, against SQLite", () => {
  const SECOND_USER = generateUuidv7();
  let sqlite: AuthSqlite;
  let credentialId: string;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  beforeEach(async () => {
    await sqlite.d1.reset();
    for (const userId of [fixedUserId, SECOND_USER]) {
      await sqlite.signUp(userId);
      await createFactorStore(sqlite.client).enroll({ userId, kind: "totp-app", secret: new Uint8Array([1]), confirmedAt: 1_000 }, 1_000);
    }
    const created = await createCredentialStore(sqlite.client).create(
      { userId: fixedUserId, credentialId: "cred-1", publicKey: new Uint8Array([1, 2]), algorithm: -7, signCount: 5 },
      1_000,
      { sessionTokenHash: null },
    );
    if (!created.ok || created.data.status !== "created") throw new Error("create failed");
    credentialId = created.data.credential.id;
    await sqlite.d1.binding.prepare("UPDATE auth_factors SET failed_total = 30, locked_at = 2_000").run();
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  async function totpLock(userId: string) {
    return sqlite.d1.binding
      .prepare("SELECT failed_total, locked_at FROM auth_factors WHERE user_id = ? AND kind = 'totp-app'")
      .bind(convertUuidToBytes(userId))
      .first<Record<string, unknown>>();
  }

  async function guessEvents() {
    const listed = await sqlite.d1.binding
      .prepare(
        `SELECT user_id = ? AS owned, factor_kind, session_id IS NOT NULL AND session_id = (SELECT id FROM auth_sessions WHERE token_hash = ?) AS acting, at
         FROM auth_security_events WHERE type = 'factor-guesses'`,
      )
      .bind(convertUuidToBytes(fixedUserId), actingSession)
      .all<Record<string, unknown>>();
    return listed.results;
  }

  async function setFailedTotal(failedTotal: number) {
    await sqlite.d1.binding.prepare("UPDATE auth_factors SET failed_total = ?, locked_at = NULL").bind(failedTotal).run();
  }

  it("clears the owner's authenticator-app count and lock when the sign count advances, and no other user's", async () => {
    expect(await createCredentialStore(sqlite.client).recordUse(credentialId, 6, false, 3_000, 5, { sessionTokenHash: null })).toEqual({
      ok: true,
      data: { used: true, guesses: 30 },
    });
    expect([await totpLock(fixedUserId), await totpLock(SECOND_USER)]).toEqual([
      { failed_total: 0, locked_at: null },
      { failed_total: 30, locked_at: 2_000 },
    ]);
  });

  it("clears nothing for a reused sign count where another account's credential would still advance to it", async () => {
    await createCredentialStore(sqlite.client).create(
      { userId: SECOND_USER, credentialId: "cred-2", publicKey: new Uint8Array([1, 2]), algorithm: -7, signCount: 0 },
      1_000,
      { sessionTokenHash: null },
    );
    const reused = await createCredentialStore(sqlite.client).recordUse(credentialId, 5, false, 3_000, 5, { sessionTokenHash: null });
    expect([reused, await guessEvents()]).toEqual([{ ok: true, data: { used: false, guesses: null } }, []]);
  });

  it("stores the backup flag of each use, on and then off", async () => {
    const store = createCredentialStore(sqlite.client);
    const flags = [];
    for (const [signCount, backedUp] of [
      [6, true],
      [7, false],
    ] as const) {
      await store.recordUse(credentialId, signCount, backedUp, 3_000, 5, { sessionTokenHash: null });
      const held = await store.findByCredentialId("cred-1");
      flags.push(held.ok && held.data?.backedUp);
    }
    expect(flags).toEqual([true, false]);
  });

  it("clears nothing, records nothing and answers false for a reused sign count", async () => {
    expect(await createCredentialStore(sqlite.client).recordUse(credentialId, 5, false, 3_000, 5, { sessionTokenHash: null })).toEqual({
      ok: true,
      data: { used: false, guesses: null },
    });
    expect(await totpLock(fixedUserId)).toEqual({ failed_total: 30, locked_at: 2_000 });
    expect(await guessEvents()).toEqual([]);
  });

  it("records one factor-guesses row for the authenticator app, from the acting session, where the cleared count reaches the floor", async () => {
    await createAuthSessionStore(sqlite.client).create(
      { tokenHash: actingSession, userId: fixedUserId, signedInAt: 1_000, signedInWith: "email-otp" },
      null,
    );
    await setFailedTotal(5);
    expect(await createCredentialStore(sqlite.client).recordUse(credentialId, 6, false, 3_000, 5, { sessionTokenHash: actingSession })).toEqual({
      ok: true,
      data: { used: true, guesses: 5 },
    });
    expect(await guessEvents()).toEqual([{ owned: 1, factor_kind: "totp-app", acting: 1, at: 3_000 }]);
    expect(await totpLock(fixedUserId)).toEqual({ failed_total: 0, locked_at: null });
  });

  it("records nothing and answers no count where the cleared count is one below the floor, and still clears it", async () => {
    await setFailedTotal(4);
    expect(await createCredentialStore(sqlite.client).recordUse(credentialId, 6, false, 3_000, 5, { sessionTokenHash: null })).toEqual({
      ok: true,
      data: { used: true, guesses: null },
    });
    expect(await guessEvents()).toEqual([]);
    expect(await totpLock(fixedUserId)).toEqual({ failed_total: 0, locked_at: null });
  });

  it("records nothing and answers no count for an unconfirmed authenticator app, however many codes its enrollment refused", async () => {
    await setFailedTotal(30);
    await sqlite.d1.binding.prepare("UPDATE auth_factors SET confirmed_at = NULL WHERE kind = 'totp-app'").run();
    expect(await createCredentialStore(sqlite.client).recordUse(credentialId, 6, false, 3_000, 5, { sessionTokenHash: null })).toEqual({
      ok: true,
      data: { used: true, guesses: null },
    });
    expect(await guessEvents()).toEqual([]);
  });
});

describe("createCredentialStore — create as one guarded write, against SQLite", () => {
  const ADMIN = generateUuidv7();
  const OTHER = generateUuidv7();
  const ENDED = new Uint8Array(32).fill(3);
  const PASSKEY = { userId: fixedUserId, credentialId: "cred-1", publicKey: new Uint8Array([1, 2]), algorithm: -7, signCount: 5 } as const;
  let sqlite: AuthSqlite;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  beforeEach(async () => {
    await sqlite.d1.reset();
    await sqlite.signUp(fixedUserId);
    await sqlite.signUp(OTHER);
    await sqlite.signUpAdmin(ADMIN);
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  async function signIn(userId: string, tokenHash: Uint8Array<ArrayBuffer>) {
    const created = await createAuthSessionStore(sqlite.client).create({ tokenHash, userId, signedInAt: 1_000, signedInWith: "email-otp" }, null);
    if (!created.ok) throw created.error;
  }

  const create = (sessionTokenHash: Uint8Array<ArrayBuffer> | null, credentialId = "cred-1") =>
    createCredentialStore(sqlite.client).create({ ...PASSKEY, credentialId }, 7_000, { sessionTokenHash });

  async function held() {
    const listed = await sqlite.d1.binding
      .prepare(
        `SELECT (SELECT COUNT(*) FROM auth_credentials) AS credentials,
                (SELECT COUNT(*) FROM auth_factors WHERE kind = 'passkey' AND confirmed_at IS NOT NULL) AS confirmed,
                (SELECT COUNT(*) FROM auth_factors WHERE kind = 'passkey' AND confirmed_at IS NULL) AS pending,
                (SELECT COUNT(*) FROM auth_security_events WHERE type = 'factor-added') AS added,
                (SELECT COUNT(*) FROM auth_sessions) AS sessions`,
      )
      .first<Record<string, number>>();
    return listed;
  }

  const NOTHING = { credentials: 0, confirmed: 0, pending: 0, added: 0 };

  it("writes the credential, its confirmed factor row and one event, and keeps only the acting session", async () => {
    await signIn(fixedUserId, actingSession);
    await signIn(fixedUserId, ENDED);
    const created = await create(actingSession);
    const factor = await createFactorStore(sqlite.client).find(fixedUserId, "passkey");
    expect(created).toMatchObject({
      ok: true,
      data: { status: "created", credential: { credentialId: "cred-1" }, factor: { confirmedAt: 7_000 } },
    });
    expect(created.ok && created.data.status === "created" && created.data.factor).toEqual(factor.ok && factor.data);
    expect(await held()).toEqual({ credentials: 1, confirmed: 1, pending: 0, added: 1, sessions: 1 });
  });

  it.each([
    [false, false],
    [true, false],
    [true, true],
    [false, true],
  ])("reads back backupEligible %p and backedUp %p as it was created with them, with its label", async (backupEligible, backedUp) => {
    const store = createCredentialStore(sqlite.client);
    const created = await store.create({ ...PASSKEY, backupEligible, backedUp, label: "Phone" }, 7_000, { sessionTokenHash: null });
    const read = await store.findByCredentialId("cred-1");
    const answered = created.ok && created.data.status === "created" ? created.data.credential : null;
    expect([read, answered]).toMatchObject([
      { ok: true, data: { backupEligible, backedUp, label: "Phone" } },
      { backupEligible, backedUp, label: "Phone" },
    ]);
  });

  it("answers and stores neither flag, and no label, where the caller named none", async () => {
    const created = await create(null);
    const read = await createCredentialStore(sqlite.client).findByCredentialId("cred-1");
    const none = { backupEligible: false, backedUp: false, label: null };
    expect([created, read]).toMatchObject([
      { ok: true, data: { status: "created", credential: none } },
      { ok: true, data: none },
    ]);
  });

  it("writes nothing for a session an administrator's reset ended, and leaves the owner's new session alive", async () => {
    await signIn(fixedUserId, ENDED);
    await createAdminUserStore(sqlite.client).resetFactors({ id: fixedUserId, at: 2_000, adminId: ADMIN });
    await signIn(fixedUserId, actingSession);
    expect(await create(ENDED)).toEqual({ ok: true, data: { status: "session-ended" } });
    expect(await held()).toEqual({ ...NOTHING, sessions: 1 });
  });

  it("writes nothing for a live session of another account, and revokes nobody's", async () => {
    await signIn(OTHER, actingSession);
    await signIn(fixedUserId, ENDED);
    expect(await create(actingSession)).toEqual({ ok: true, data: { status: "session-ended" } });
    expect(await held()).toEqual({ ...NOTHING, sessions: 2 });
  });

  it("leaves a pending factor row pending where the session has ended", async () => {
    await createFactorStore(sqlite.client).enroll({ userId: fixedUserId, kind: "passkey" }, 1_000);
    expect(await create(ENDED)).toEqual({ ok: true, data: { status: "session-ended" } });
    expect(await held()).toEqual({ ...NOTHING, pending: 1, sessions: 0 });
  });

  it("confirms a pending factor row in place, and keeps the instant of a confirmed one", async () => {
    const pending = await createFactorStore(sqlite.client).enroll({ userId: fixedUserId, kind: "passkey" }, 1_000);
    await signIn(fixedUserId, actingSession);
    const first = await create(actingSession);
    const second = await createCredentialStore(sqlite.client).create({ ...PASSKEY, credentialId: "cred-2" }, 9_000, {
      sessionTokenHash: actingSession,
    });
    const id = pending.ok ? pending.data.id : "";
    expect([first, second].map((outcome) => outcome.ok && outcome.data.status === "created" && outcome.data.factor)).toMatchObject([
      { id, confirmedAt: 7_000, updatedAt: 7_000 },
      { id, confirmedAt: 7_000, updatedAt: 7_000 },
    ]);
    expect(await held()).toEqual({ credentials: 2, confirmed: 1, pending: 0, added: 2, sessions: 1 });
  });

  it("admits a `null` session hash, for a script or a seed, and revokes every session the owner holds", async () => {
    await signIn(fixedUserId, actingSession);
    expect(await create(null)).toMatchObject({ ok: true, data: { status: "created" } });
    expect(await held()).toEqual({ credentials: 1, confirmed: 1, pending: 0, added: 1, sessions: 0 });
  });

  it("leaves no credential behind a factor write that fails, and registers the same authenticator on the retry", async () => {
    await signIn(fixedUserId, actingSession);
    await sqlite.d1.binding
      .prepare("CREATE TRIGGER refuse_passkey BEFORE INSERT ON auth_factors BEGIN SELECT RAISE(ABORT, 'D1_ERROR: network'); END")
      .run();
    try {
      expect((await create(actingSession)).ok).toBe(false);
      expect(await held()).toEqual({ ...NOTHING, sessions: 1 });
    } finally {
      await sqlite.d1.binding.prepare("DROP TRIGGER refuse_passkey").run();
    }
    expect(await create(actingSession)).toMatchObject({ ok: true, data: { status: "created" } });
  });

  it("answers a credential id already registered as a conflict, writing no factor row and revoking nothing", async () => {
    await signIn(OTHER, ENDED);
    await signIn(fixedUserId, actingSession);
    await createCredentialStore(sqlite.client).create({ ...PASSKEY, userId: OTHER }, 6_000, { sessionTokenHash: ENDED });
    const outcome = await create(actingSession);
    expect(outcome.ok === false && outcome.error.code).toBe("conflict");
    expect(await held()).toEqual({ credentials: 1, confirmed: 1, pending: 0, added: 1, sessions: 2 });
  });
});
