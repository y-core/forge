import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { createD1Client } from "../../storage/db/client";
import type { D1Client } from "../../storage/db/types";
import { convertUuidToBytes, generateUuidv7 } from "../../storage/db/uuid";
import { nullLogger } from "../../testing/context";
import { createFakeD1 } from "../../testing/fakes";
import type { FakeD1Options } from "../../testing/types";
import { createAccessTokenStore } from "./access-tokens";
import { eventParams, securityEventText } from "./events.fixture";
import { createFactorStore } from "./factors";
import { createRecoveryCodeStore } from "./recovery-codes";
import { openAuthSqlite } from "./schema.fixture";
import type { AuthSqlite } from "./schema.fixture";
import { createAuthSessionStore } from "./sessions";
import { actingSession, otherSession, seededSessions } from "./sessions.fixture";

const fixedUserId = generateUuidv7();
const fixedFactorId = generateUuidv7();
const fixedHash = new Uint8Array(32).fill(7);
const keep = new Uint8Array(32).fill(9);
const ORIGIN = { sessionTokenHash: keep };

type FakeDb = ReturnType<typeof createFakeD1>;

function clientOf(rows: (sql: string, params: unknown[]) => unknown[] = () => [], options?: FakeD1Options): [D1Client, FakeDb] {
  const db = createFakeD1(rows, options);
  return [createD1Client(db, { logger: nullLogger }), db];
}

function rowsOf(params: unknown[]): unknown[][] {
  return Array.from({ length: params.length / 5 }, (_, index) => params.slice(index * 5, (index + 1) * 5));
}

describe("createRecoveryCodeStore — stage", () => {
  it("drops the staged set and inserts every new hash as staged, in one batch that leaves the live set alone", async () => {
    const [client, db] = clientOf();
    const hashes = [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)];
    expect(await createRecoveryCodeStore(client).stage(fixedUserId, hashes, 5_000)).toEqual({ ok: true, data: undefined });
    expect(db.calls.map((call) => call.sql.replace(/\s+/g, " ").trim())).toEqual([
      "DELETE FROM auth_recovery_codes WHERE user_id = ? AND staged = 1",
      "INSERT INTO auth_recovery_codes (id, user_id, code_hash, staged, used_at, created_at) VALUES (?, ?, ?, 1, ?, ?), (?, ?, ?, 1, ?, ?)",
    ]);
    expect(rowsOf(db.calls[1]?.params ?? []).map((row) => row.slice(1))).toEqual([
      [convertUuidToBytes(fixedUserId), hashes[0], null, 5_000],
      [convertUuidToBytes(fixedUserId), hashes[1], null, 5_000],
    ]);
    expect(db.calls.every((call) => !call.sql.includes("staged = 0"))).toBe(true);
  });

  it("stages a full set of codes in one multi-row insert behind the drop", async () => {
    const [client, db] = clientOf();
    const hashes = Array.from({ length: 10 }, (_, index) => new Uint8Array(32).fill(index));
    await createRecoveryCodeStore(client).stage(fixedUserId, hashes, 5_000);
    expect(db.calls.map((call) => call.params.length)).toEqual([1, 50]);
    expect(rowsOf(db.calls[1]?.params ?? []).map((row) => row.slice(1))).toEqual(
      hashes.map((hash) => [convertUuidToBytes(fixedUserId), hash, null, 5_000]),
    );
  });

  it("splits more than twenty codes into inserts of at most twenty rows, every row binding its own five params", async () => {
    const [client, db] = clientOf();
    const hashes = Array.from({ length: 21 }, (_, index) => new Uint8Array(32).fill(index));
    await createRecoveryCodeStore(client).stage(fixedUserId, hashes, 5_000);
    expect(db.calls.map((call) => call.params.length)).toEqual([1, 100, 5]);
    const rows = db.calls.slice(1).flatMap((call) => rowsOf(call.params));
    expect(rows.map((row) => row.slice(1))).toEqual(hashes.map((hash) => [convertUuidToBytes(fixedUserId), hash, null, 5_000]));
    expect(new Set(rows.map((row) => String(row[0]))).size).toBe(21);
  });

  it("fills each insert to D1's hundred params at a twenty-code boundary, and never past it", async () => {
    const cases = [
      { codes: 20, params: [1, 100] },
      { codes: 40, params: [1, 100, 100] },
      { codes: 41, params: [1, 100, 100, 5] },
    ];
    const observed = [];
    for (const { codes } of cases) {
      const [client, db] = clientOf();
      const hashes = Array.from({ length: codes }, (_, index) => new Uint8Array(32).fill(index));
      const staged = await createRecoveryCodeStore(client).stage(fixedUserId, hashes, 5_000);
      observed.push({ codes, params: staged.ok ? db.calls.map((call) => call.params.length) : staged });
    }
    expect(observed).toEqual(cases);
  });

  it("clears the staged set with the drop alone when given no codes, sending no empty insert", async () => {
    const [client, db] = clientOf();
    expect(await createRecoveryCodeStore(client).stage(fixedUserId, [], 5_000)).toEqual({ ok: true, data: undefined });
    expect(db.calls.map((call) => ({ sql: call.sql, params: call.params }))).toEqual([
      { sql: "DELETE FROM auth_recovery_codes WHERE user_id = ? AND staged = 1", params: [convertUuidToBytes(fixedUserId)] },
    ]);
  });

  it("sends the drop and every insert in one batch, so a staged set is never half replaced", async () => {
    const [client, db] = clientOf();
    const batches: number[] = [];
    const batch = db.batch;
    db.batch = (statements) => {
      batches.push(statements.length);
      return batch(statements);
    };
    await createRecoveryCodeStore(client).stage(
      fixedUserId,
      Array.from({ length: 21 }, (_, index) => new Uint8Array(32).fill(index)),
      5_000,
    );
    expect(batches).toEqual([3]);
  });

  it("reports a failure in a later insert as the stage failing, naming the operation", async () => {
    const [client] = clientOf(() => [], {
      failOn: (sql, params) => (sql.startsWith("INSERT") && params.length === 5 ? new Error("D1_ERROR: network lost") : null),
    });
    const hashes = Array.from({ length: 21 }, (_, index) => new Uint8Array(32).fill(index));
    const staged = await createRecoveryCodeStore(client).stage(fixedUserId, hashes, 5_000);
    expect(staged.ok === false && [staged.error.code, staged.error.operation]).toEqual(["unavailable", "recoveryCodes.stage"]);
  });

  it("reports staging for an owner with no user row as a `reference` failure", async () => {
    const [client] = clientOf(() => [], {
      failOn: (sql) =>
        sql.startsWith("INSERT")
          ? new Error("D1_ERROR: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_FOREIGNKEY)")
          : null,
    });
    const staged = await createRecoveryCodeStore(client).stage(fixedUserId, [fixedHash], 5_000);
    expect(staged.ok === false && [staged.error.code, staged.error.operation]).toEqual(["reference", "recoveryCodes.stage"]);
  });

  it("refuses an owner id that is not a UUID without issuing a statement", async () => {
    const [client, db] = clientOf();
    const staged = await createRecoveryCodeStore(client).stage("not-a-uuid", [fixedHash], 5_000);
    expect({ ok: staged.ok, calls: db.calls.length }).toEqual({ ok: false, calls: 0 });
  });
});

describe("createRecoveryCodeStore — holdsStaged", () => {
  it("matches only a staged row of the same owner", async () => {
    const [client, db] = clientOf((sql) => (sql.includes("staged = 1") ? [{ held: 1 }] : []));
    expect(await createRecoveryCodeStore(client).holdsStaged(fixedUserId, fixedHash)).toEqual({ ok: true, data: true });
    expect(db.calls[0]?.params).toEqual([convertUuidToBytes(fixedUserId), fixedHash]);
  });

  it("answers `false` when no staged row carries the hash", async () => {
    const [client] = clientOf(() => []);
    expect(await createRecoveryCodeStore(client).holdsStaged(fixedUserId, fixedHash)).toEqual({ ok: true, data: false });
  });
});

describe("createRecoveryCodeStore — commit", () => {
  it("replaces the live set only where the staged one still holds the confirmed code, and confirms the factor with its guesses cleared", async () => {
    const [client, db] = clientOf();
    expect(await createRecoveryCodeStore(client).commit(fixedUserId, fixedFactorId, fixedHash, 6_000, ORIGIN)).toEqual({ ok: true, data: false });
    const [, , dropLive, promote, confirm] = db.calls.map((call) => call.sql.replace(/\s+/g, " "));
    expect(dropLive).toContain("DELETE FROM auth_recovery_codes WHERE user_id = ? AND staged = 0 AND EXISTS");
    expect(promote).toContain("UPDATE auth_recovery_codes SET staged = 0 WHERE user_id = ? AND staged = 1");
    expect(confirm).toContain("confirmed_at = COALESCE(confirmed_at, ?), failed_attempts = 0");
    expect(confirm).toEndWith("WHERE id = ? AND user_id = ? AND changes() > 0");
    expect(db.calls[4]?.params).toEqual([6_000, 6_000, convertUuidToBytes(fixedFactorId), convertUuidToBytes(fixedUserId)]);
  });

  it("signs every other session out when a staged set is swapped in, keeping the acting one, and none when there was no staged set", async () => {
    const committedWith = async (staged: number) => {
      const seeded = await seededSessions(fixedUserId, (sql) => (sql.includes("WHERE EXISTS (SELECT 1 FROM auth_recovery_codes") ? staged : null));
      await createRecoveryCodeStore(seeded.client).commit(fixedUserId, fixedFactorId, fixedHash, 6_000, { sessionTokenHash: actingSession });
      return seeded.live();
    };
    expect([await committedWith(1), await committedWith(0)]).toEqual([
      [true, false],
      [true, true],
    ]);
  });
});

describe("createRecoveryCodeStore — commit, statement by statement", () => {
  it("answers whether a staged set was there to swap in, which is what its event records", async () => {
    const answerWith = async (recorded: number) =>
      createRecoveryCodeStore(clientOf(() => [], { rowsWritten: (sql) => (sql.includes("auth_security_events") ? recorded : 1) })[0]).commit(
        fixedUserId,
        fixedFactorId,
        fixedHash,
        6_000,
        ORIGIN,
      );
    expect([await answerWith(1), await answerWith(0)]).toEqual([
      { ok: true, data: true },
      { ok: true, data: false },
    ]);
  });

  const flat = (sql: string | undefined) => sql?.replace(/\s+/g, " ").trim();

  it("records the issue from the acting session first, only where the owner's staged set holds the confirmed code", async () => {
    const [client, db] = clientOf();
    await createRecoveryCodeStore(client).commit(fixedUserId, fixedFactorId, fixedHash, 6_000, ORIGIN);
    expect({ sql: flat(db.calls[0]?.sql), params: eventParams(db.calls[0]?.params) }).toEqual({
      sql: securityEventText({
        session: true,
        guard:
          "EXISTS (SELECT 1 FROM auth_recovery_codes WHERE user_id = ? AND staged = 1 AND code_hash = ?) AND EXISTS (SELECT 1 FROM auth_sessions WHERE token_hash = ? AND user_id = ?)",
      }),
      params: [
        "event-id",
        convertUuidToBytes(fixedUserId),
        "recovery-codes-issued",
        "recovery-code",
        keep,
        null,
        6_000,
        convertUuidToBytes(fixedUserId),
        fixedHash,
        keep,
        convertUuidToBytes(fixedUserId),
      ],
    });
  });

  it("revokes every other session directly behind the record, so it goes only where the record landed", async () => {
    const [client, db] = clientOf();
    await createRecoveryCodeStore(client).commit(fixedUserId, fixedFactorId, fixedHash, 6_000, ORIGIN);
    expect({ sql: flat(db.calls[1]?.sql), params: db.calls[1]?.params }).toEqual({
      sql: "DELETE FROM auth_sessions WHERE user_id = ? AND token_hash != ? AND changes() > 0",
      params: [convertUuidToBytes(fixedUserId), keep],
    });
  });

  it("drops the live set and promotes the staged one only while it still holds the confirmed code", async () => {
    const [client, db] = clientOf();
    await createRecoveryCodeStore(client).commit(fixedUserId, fixedFactorId, fixedHash, 6_000, ORIGIN);
    expect(db.calls.slice(2, 4).map((call) => ({ sql: flat(call.sql), params: call.params }))).toEqual([
      {
        sql: "DELETE FROM auth_recovery_codes WHERE user_id = ? AND staged = 0 AND EXISTS (SELECT 1 FROM auth_recovery_codes WHERE user_id = ? AND staged = 1 AND code_hash = ?) AND EXISTS (SELECT 1 FROM auth_sessions WHERE token_hash = ? AND user_id = ?)",
        params: [convertUuidToBytes(fixedUserId), convertUuidToBytes(fixedUserId), fixedHash, keep, convertUuidToBytes(fixedUserId)],
      },
      {
        sql: "UPDATE auth_recovery_codes SET staged = 0 WHERE user_id = ? AND staged = 1 AND EXISTS (SELECT 1 FROM auth_recovery_codes WHERE user_id = ? AND staged = 1 AND code_hash = ?) AND EXISTS (SELECT 1 FROM auth_sessions WHERE token_hash = ? AND user_id = ?)",
        params: [convertUuidToBytes(fixedUserId), convertUuidToBytes(fixedUserId), fixedHash, keep, convertUuidToBytes(fixedUserId)],
      },
    ]);
  });

  it("confirms only a factor row the same user owns, and only behind a promotion that wrote", async () => {
    const [client, db] = clientOf();
    await createRecoveryCodeStore(client).commit(fixedUserId, fixedFactorId, fixedHash, 6_000, ORIGIN);
    expect(flat(db.calls[4]?.sql)).toEndWith("WHERE id = ? AND user_id = ? AND changes() > 0");
  });

  it("refuses an owner or factor id that is not a UUID without issuing a statement", async () => {
    const [client, db] = clientOf();
    const store = createRecoveryCodeStore(client);
    const outcomes = [
      await store.commit("nope", fixedFactorId, fixedHash, 6_000, ORIGIN),
      await store.commit(fixedUserId, "nope", fixedHash, 6_000, ORIGIN),
    ];
    expect({ refused: outcomes.map((outcome) => outcome.ok === false && outcome.error.operation), calls: db.calls.length }).toEqual({
      refused: ["recoveryCodes.commit", "recoveryCodes.commit"],
      calls: 0,
    });
  });
});

describe("createRecoveryCodeStore — consume, statement by statement", () => {
  const flat = (sql: string | undefined) => sql?.replace(/\s+/g, " ").trim();

  it("stamps only the owner's own live, unused code", async () => {
    const [client, db] = clientOf(() => [], { rowsWritten: () => 1 });
    await createRecoveryCodeStore(client).consume(fixedUserId, fixedFactorId, fixedHash, 7_000, 5, ORIGIN);
    expect({ sql: flat(db.calls[0]?.sql), params: db.calls[0]?.params }).toEqual({
      sql: "UPDATE auth_recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND staged = 0 AND used_at IS NULL AND EXISTS (SELECT 1 FROM auth_sessions WHERE token_hash = ? AND user_id = ?)",
      params: [7_000, convertUuidToBytes(fixedUserId), fixedHash, keep, convertUuidToBytes(fixedUserId)],
    });
  });

  it("clears guesses only on a factor row the same user owns, and only where this call's own use was recorded", async () => {
    const [client, db] = clientOf(() => [], { rowsWritten: () => 1 });
    await createRecoveryCodeStore(client).consume(fixedUserId, fixedFactorId, fixedHash, 7_000, 5, ORIGIN);
    expect({ sql: flat(db.calls[3]?.sql), recorded: db.calls[3]?.params.at(-1) }).toEqual({
      sql: "UPDATE auth_factors SET failed_attempts = 0 WHERE id = ? AND user_id = ? AND EXISTS (SELECT 1 FROM auth_security_events WHERE id = ?)",
      recorded: db.calls[1]?.params[0],
    });
  });

  it("records the use from the acting session directly after the stamp, so only the call that stamped the code records it", async () => {
    const [client, db] = clientOf(() => [], { rowsWritten: () => 1 });
    await createRecoveryCodeStore(client).consume(fixedUserId, fixedFactorId, fixedHash, 7_000, 5, ORIGIN);
    expect({ sql: flat(db.calls[1]?.sql), params: eventParams(db.calls[1]?.params) }).toEqual({
      sql: securityEventText({ session: true, guard: "changes() > 0" }),
      params: ["event-id", convertUuidToBytes(fixedUserId), "recovery-code-used", "recovery-code", keep, null, 7_000],
    });
  });

  it("revokes every other session directly behind the record, so it goes only where this call stamped the code", async () => {
    const [client, db] = clientOf(() => [], { rowsWritten: () => 1 });
    await createRecoveryCodeStore(client).consume(fixedUserId, fixedFactorId, fixedHash, 7_000, 5, ORIGIN);
    expect({ sql: flat(db.calls[2]?.sql), params: db.calls[2]?.params }).toEqual({
      sql: "DELETE FROM auth_sessions WHERE user_id = ? AND token_hash != ? AND changes() > 0",
      params: [convertUuidToBytes(fixedUserId), keep],
    });
  });

  it("revokes every access token the user holds last, only where this call's own use was recorded", async () => {
    const [client, db] = clientOf(() => [], { rowsWritten: () => 1 });
    await createRecoveryCodeStore(client).consume(fixedUserId, fixedFactorId, fixedHash, 7_000, 5, ORIGIN);
    expect({ sql: flat(db.calls.at(-1)?.sql), params: db.calls.at(-1)?.params }).toEqual({
      sql: "UPDATE auth_access_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND EXISTS (SELECT 1 FROM auth_security_events WHERE id = ?)",
      params: [7_000, convertUuidToBytes(fixedUserId), db.calls[1]?.params[0]],
    });
  });

  it("signs every other session out when a code is spent, keeping the acting one, and none for a code already used", async () => {
    const spentWith = async (stamped: number) => {
      const seeded = await seededSessions(fixedUserId, (sql) => (sql.startsWith("UPDATE auth_recovery_codes") ? stamped : null));
      await createRecoveryCodeStore(seeded.client).consume(fixedUserId, fixedFactorId, fixedHash, 7_000, 5, { sessionTokenHash: actingSession });
      return seeded.live();
    };
    expect([await spentWith(1), await spentWith(0)]).toEqual([
      [true, false],
      [true, true],
    ]);
  });

  it("answers from the stamp alone, so a guess reset reported without one is not a use", async () => {
    const [client] = clientOf(() => [], { rowsWritten: (sql) => (sql.includes("SET used_at") ? 0 : 1) });
    expect(await createRecoveryCodeStore(client).consume(fixedUserId, fixedFactorId, fixedHash, 7_000, 5, ORIGIN)).toEqual({
      ok: true,
      data: { consumed: false, guesses: null },
    });
  });

  it("answers `false` for an owner or factor id that is not a UUID, without a statement", async () => {
    const [client, db] = clientOf();
    const store = createRecoveryCodeStore(client);
    const outcomes = [
      await store.consume("nope", fixedFactorId, fixedHash, 7_000, 5, ORIGIN),
      await store.consume(fixedUserId, "nope", fixedHash, 7_000, 5, ORIGIN),
    ];
    expect({ outcomes, calls: db.calls.length }).toEqual({
      outcomes: [
        { ok: true, data: { consumed: false, guesses: null } },
        { ok: true, data: { consumed: false, guesses: null } },
      ],
      calls: 0,
    });
  });
});

describe("createRecoveryCodeStore — a failing database", () => {
  it("reports every operation's failure as `unavailable`, naming the operation", async () => {
    const [client] = clientOf(() => [], { failOn: () => new Error("D1_ERROR: network lost") });
    const store = createRecoveryCodeStore(client);
    const outcomes = [
      await store.stage(fixedUserId, [fixedHash], 1),
      await store.holdsStaged(fixedUserId, fixedHash),
      await store.commit(fixedUserId, fixedFactorId, fixedHash, 1, ORIGIN),
      await store.consume(fixedUserId, fixedFactorId, fixedHash, 1, 5, ORIGIN),
      await store.remaining(fixedUserId),
    ];
    expect(outcomes.map((outcome) => outcome.ok === false && `${outcome.error.code} ${outcome.error.operation}`)).toEqual([
      "unavailable recoveryCodes.stage",
      "unavailable recoveryCodes.holdsStaged",
      "unavailable recoveryCodes.commit",
      "unavailable recoveryCodes.consume",
      "unavailable recoveryCodes.remaining",
    ]);
  });

  it("answers `false` from `holdsStaged` for an owner id that is not a UUID, without a statement", async () => {
    const [client, db] = clientOf();
    expect({ held: await createRecoveryCodeStore(client).holdsStaged("nope", fixedHash), calls: db.calls.length }).toEqual({
      held: { ok: true, data: false },
      calls: 0,
    });
  });
});

describe("createRecoveryCodeStore — consume", () => {
  it("answers `true` when the one live, unused code was stamped, and clears the guesses in the same batch", async () => {
    const [client, db] = clientOf(() => [], { rowsWritten: (sql) => (sql.includes("SET used_at") ? 1 : 0) });
    expect(await createRecoveryCodeStore(client).consume(fixedUserId, fixedFactorId, fixedHash, 7_000, 5, ORIGIN)).toEqual({
      ok: true,
      data: { consumed: true, guesses: null },
    });
    expect(db.calls).toHaveLength(8);
    expect(db.calls[0]?.sql).toContain("staged = 0 AND used_at IS NULL");
    expect(db.calls[3]?.sql).toContain("SET failed_attempts = 0");
    expect(db.calls[3]?.params).toEqual([convertUuidToBytes(fixedFactorId), convertUuidToBytes(fixedUserId), db.calls[1]?.params[0]]);
  });

  it("answers `false` for a code that was already used, staged, or another user's", async () => {
    const [client] = clientOf(() => [], { rowsWritten: () => 0 });
    expect(await createRecoveryCodeStore(client).consume(fixedUserId, fixedFactorId, fixedHash, 7_000, 5, ORIGIN)).toEqual({
      ok: true,
      data: { consumed: false, guesses: null },
    });
  });
});

describe("createRecoveryCodeStore — remaining", () => {
  it("counts the live codes not yet used", async () => {
    const [client, db] = clientOf(() => [{ remaining: 4 }]);
    expect(await createRecoveryCodeStore(client).remaining(fixedUserId)).toEqual({ ok: true, data: 4 });
    expect(db.calls[0]?.sql).toContain("staged = 0 AND used_at IS NULL");
  });

  it("answers zero for an owner id that is not a UUID, without a statement", async () => {
    const [client, db] = clientOf();
    expect(await createRecoveryCodeStore(client).remaining("nope")).toEqual({ ok: true, data: 0 });
    expect(db.calls).toHaveLength(0);
  });
});

describe("createRecoveryCodeStore — commit against SQLite", () => {
  let sqlite: AuthSqlite;
  let factorId: string;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  beforeEach(async () => {
    await sqlite.d1.reset();
    await sqlite.signUp(fixedUserId);
    const enrolled = await createFactorStore(sqlite.client).enroll({ userId: fixedUserId, kind: "recovery-code", confirmedAt: null }, 1_000);
    if (!enrolled.ok) throw new Error("enroll failed");
    factorId = enrolled.data.id;
    await sqlite.d1.binding.prepare("UPDATE auth_factors SET failed_attempts = 3").run();
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  const first = new Uint8Array(32).fill(1);
  const second = new Uint8Array(32).fill(2);
  const state = async () => {
    const factor = await sqlite.d1.binding.prepare("SELECT confirmed_at, failed_attempts FROM auth_factors").first<Record<string, unknown>>();
    const codes = await sqlite.d1.binding.prepare("SELECT staged FROM auth_recovery_codes ORDER BY staged").all<{ staged: number }>();
    const events = await sqlite.d1.binding.prepare("SELECT COUNT(*) AS n FROM auth_security_events").first<number>("n");
    return { factor, staged: codes.results.map((row) => row.staged), events };
  };

  it("promotes the staged set holding the confirmed code, confirms the factor and clears its guesses", async () => {
    const store = createRecoveryCodeStore(sqlite.client);
    await store.stage(fixedUserId, [first], 2_000);
    expect(await store.commit(fixedUserId, factorId, first, 3_000, { sessionTokenHash: null })).toEqual({ ok: true, data: true });
    expect(await state()).toEqual({ factor: { confirmed_at: 3_000, failed_attempts: 0 }, staged: [0], events: 1 });
  });

  it("commits nothing when a re-stage replaced the set after the code was checked, leaving the guesses spent", async () => {
    const store = createRecoveryCodeStore(sqlite.client);
    await store.stage(fixedUserId, [first], 2_000);
    expect(await store.holdsStaged(fixedUserId, first)).toEqual({ ok: true, data: true });
    await store.stage(fixedUserId, [second], 2_500);
    expect(await store.commit(fixedUserId, factorId, first, 3_000, { sessionTokenHash: null })).toEqual({ ok: true, data: false });
    expect(await state()).toEqual({ factor: { confirmed_at: null, failed_attempts: 3 }, staged: [1], events: 0 });
  });

  it("leaves the live set and the guesses alone when a second commit finds the staged set already promoted", async () => {
    const store = createRecoveryCodeStore(sqlite.client);
    await store.stage(fixedUserId, [first], 2_000);
    await store.commit(fixedUserId, factorId, first, 3_000, { sessionTokenHash: null });
    await sqlite.d1.binding.prepare("UPDATE auth_factors SET failed_attempts = 2").run();
    expect(await store.commit(fixedUserId, factorId, first, 4_000, { sessionTokenHash: null })).toEqual({ ok: true, data: false });
    expect(await state()).toEqual({ factor: { confirmed_at: 3_000, failed_attempts: 2 }, staged: [0], events: 1 });
  });
});

describe("createRecoveryCodeStore — consume clears a factor lock, against SQLite", () => {
  const SECOND_USER = generateUuidv7();
  const live = new Uint8Array(32).fill(1);
  const wrong = new Uint8Array(32).fill(2);
  let sqlite: AuthSqlite;
  let factorId: string;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  beforeEach(async () => {
    await sqlite.d1.reset();
    const factors = createFactorStore(sqlite.client);
    const codes = createRecoveryCodeStore(sqlite.client);
    for (const userId of [fixedUserId, SECOND_USER]) {
      await sqlite.signUp(userId);
      const recovery = await factors.enroll({ userId, kind: "recovery-code", confirmedAt: null }, 1_000);
      if (!recovery.ok) throw new Error("enroll failed");
      if (userId === fixedUserId) factorId = recovery.data.id;
      await codes.stage(userId, [live], 1_000);
      await codes.commit(userId, recovery.data.id, live, 1_500, { sessionTokenHash: null });
      await factors.enroll({ userId, kind: "totp-app", secret: new Uint8Array([1]), confirmedAt: 1_000 }, 1_000);
    }
    await sqlite.d1.binding.prepare("UPDATE auth_factors SET failed_total = 30, locked_at = 2_000 WHERE kind = 'totp-app'").run();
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

  it("clears the owner's authenticator-app count and lock when a live code is spent", async () => {
    expect(await createRecoveryCodeStore(sqlite.client).consume(fixedUserId, factorId, live, 3_000, 5, { sessionTokenHash: null })).toEqual({
      ok: true,
      data: { consumed: true, guesses: 30 },
    });
    expect(await totpLock(fixedUserId)).toEqual({ failed_total: 0, locked_at: null });
  });

  it("clears nothing for a wrong code or one already spent", async () => {
    const store = createRecoveryCodeStore(sqlite.client);
    expect(await store.consume(fixedUserId, factorId, wrong, 3_000, 5, { sessionTokenHash: null })).toEqual({
      ok: true,
      data: { consumed: false, guesses: null },
    });
    expect(await totpLock(fixedUserId)).toEqual({ failed_total: 30, locked_at: 2_000 });

    await store.consume(fixedUserId, factorId, live, 3_000, 5, { sessionTokenHash: null });
    await sqlite.d1.binding.prepare("UPDATE auth_factors SET failed_total = 30, locked_at = 4_000 WHERE kind = 'totp-app'").run();
    expect(await store.consume(fixedUserId, factorId, live, 5_000, 5, { sessionTokenHash: null })).toEqual({
      ok: true,
      data: { consumed: false, guesses: null },
    });
    expect(await totpLock(fixedUserId)).toEqual({ failed_total: 30, locked_at: 4_000 });
  });

  it("leaves another user's lock in place", async () => {
    await createRecoveryCodeStore(sqlite.client).consume(fixedUserId, factorId, live, 3_000, 5, { sessionTokenHash: null });
    expect(await totpLock(SECOND_USER)).toEqual({ failed_total: 30, locked_at: 2_000 });
  });

  async function guessEvents() {
    const listed = await sqlite.d1.binding
      .prepare("SELECT user_id = ? AS owned, factor_kind, at FROM auth_security_events WHERE type = 'factor-guesses'")
      .bind(convertUuidToBytes(fixedUserId))
      .all<Record<string, unknown>>();
    return listed.results;
  }

  async function setTotpFailedTotal(failedTotal: number) {
    await sqlite.d1.binding.prepare("UPDATE auth_factors SET failed_total = ?, locked_at = NULL WHERE kind = 'totp-app'").bind(failedTotal).run();
  }

  it("records one factor-guesses row for the authenticator app in the spending batch where the cleared count reaches the floor, and answers it", async () => {
    await setTotpFailedTotal(5);
    expect(await createRecoveryCodeStore(sqlite.client).consume(fixedUserId, factorId, live, 3_000, 5, { sessionTokenHash: null })).toEqual({
      ok: true,
      data: { consumed: true, guesses: 5 },
    });
    expect(await guessEvents()).toEqual([{ owned: 1, factor_kind: "totp-app", at: 3_000 }]);
    expect(await totpLock(fixedUserId)).toEqual({ failed_total: 0, locked_at: null });
  });

  it("records nothing where the cleared count is one below the floor, and still clears it", async () => {
    await setTotpFailedTotal(4);
    expect(await createRecoveryCodeStore(sqlite.client).consume(fixedUserId, factorId, live, 3_000, 5, { sessionTokenHash: null })).toEqual({
      ok: true,
      data: { consumed: true, guesses: null },
    });
    expect(await guessEvents()).toEqual([]);
    expect(await totpLock(fixedUserId)).toEqual({ failed_total: 0, locked_at: null });
  });

  it("records nothing and answers no count for an unconfirmed authenticator app, however many codes its enrollment refused", async () => {
    await setTotpFailedTotal(30);
    await sqlite.d1.binding.prepare("UPDATE auth_factors SET confirmed_at = NULL WHERE kind = 'totp-app'").run();
    expect(await createRecoveryCodeStore(sqlite.client).consume(fixedUserId, factorId, live, 3_000, 5, { sessionTokenHash: null })).toEqual({
      ok: true,
      data: { consumed: true, guesses: null },
    });
    expect(await guessEvents()).toEqual([]);
  });

  it("records, clears and revokes nothing for a code spent again in the same millisecond", async () => {
    const store = createRecoveryCodeStore(sqlite.client);
    expect(await store.consume(fixedUserId, factorId, live, 3_000, 5, { sessionTokenHash: null })).toEqual({
      ok: true,
      data: { consumed: true, guesses: 30 },
    });
    await createAccessTokenStore(sqlite.client).create(
      { userId: fixedUserId, tokenHash: new Uint8Array(32).fill(80), label: "since", scopes: [], expiresAt: null },
      3_000,
    );
    await sqlite.d1.binding.prepare("UPDATE auth_factors SET failed_total = 30, locked_at = 2_000 WHERE kind = 'totp-app'").run();
    expect({
      again: await store.consume(fixedUserId, factorId, live, 3_000, 5, { sessionTokenHash: null }),
      events: await guessEvents(),
      lock: await totpLock(fixedUserId),
      revoked: await sqlite.d1.rows<{ revoked_at: number | null }>("SELECT revoked_at FROM auth_access_tokens"),
    }).toEqual({
      again: { ok: true, data: { consumed: false, guesses: null } },
      events: [{ owned: 1, factor_kind: "totp-app", at: 3_000 }],
      lock: { failed_total: 30, locked_at: 2_000 },
      revoked: [{ revoked_at: null }],
    });
  });

  it("records nothing for a wrong code or one already spent, however high the count", async () => {
    const store = createRecoveryCodeStore(sqlite.client);
    await store.consume(fixedUserId, factorId, wrong, 3_000, 5, { sessionTokenHash: null });
    await store.consume(fixedUserId, factorId, live, 3_000, 5, { sessionTokenHash: null });
    await setTotpFailedTotal(30);
    expect(await store.consume(fixedUserId, factorId, live, 5_000, 5, { sessionTokenHash: null })).toEqual({
      ok: true,
      data: { consumed: false, guesses: null },
    });
    expect(await guessEvents()).toEqual([{ owned: 1, factor_kind: "totp-app", at: 3_000 }]);
  });
});

describe("createRecoveryCodeStore — consume revokes access tokens, against SQLite", () => {
  const OTHER_ID = generateUuidv7();
  const OTHER_USER_SESSION = new Uint8Array(32).fill(3);
  const mine = new Uint8Array(32).fill(1);
  const theirs = new Uint8Array(32).fill(2);
  let sqlite: AuthSqlite;
  let factorId: string;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  beforeEach(async () => {
    await sqlite.d1.reset();
    const factors = createFactorStore(sqlite.client);
    const codes = createRecoveryCodeStore(sqlite.client);
    for (const [userId, code] of [
      [fixedUserId, mine],
      [OTHER_ID, theirs],
    ] as const) {
      await sqlite.signUp(userId);
      const recovery = await factors.enroll({ userId, kind: "recovery-code", confirmedAt: null }, 1_000);
      if (!recovery.ok) throw new Error("enroll failed");
      if (userId === fixedUserId) factorId = recovery.data.id;
      await codes.stage(userId, [code], 1_000);
      await codes.commit(userId, recovery.data.id, code, 1_200, { sessionTokenHash: null });
    }
    const tokens = createAccessTokenStore(sqlite.client);
    await issue("first", fixedUserId, 1_000);
    await issue("second", fixedUserId, 1_000);
    const revoked = await issue("revoked", fixedUserId, 1_000);
    if (revoked.ok) await tokens.revoke(revoked.data.id, fixedUserId, 1_500);
    await issue("other", OTHER_ID, 1_000);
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

  let issued = 0;
  const issue = (label: string, userId: string, at: number) =>
    createAccessTokenStore(sqlite.client).create(
      { userId, tokenHash: new Uint8Array(32).fill(100 + (issued += 1)), label, scopes: [], expiresAt: null },
      at,
    );

  const state = async () => {
    const tokens = await sqlite.d1.rows<{ label: string; revoked_at: number | null }>(
      "SELECT label, revoked_at FROM auth_access_tokens ORDER BY label",
    );
    const sessions = await sqlite.d1.rows<{ token_hash: Uint8Array }>("SELECT token_hash FROM auth_sessions");
    const holds = (hash: Uint8Array) => sessions.some((row) => new Uint8Array(row.token_hash).toString() === hash.toString());
    const events = await sqlite.d1.binding
      .prepare("SELECT COUNT(*) AS n FROM auth_security_events WHERE type = 'recovery-code-used'")
      .first<number>("n");
    return {
      tokens: Object.fromEntries(tokens.map((row) => [row.label, row.revoked_at])),
      sessions: { acting: holds(actingSession), other: holds(otherSession), otherUser: holds(OTHER_USER_SESSION) },
      events,
    };
  };

  const untouched = {
    tokens: { first: null, other: null, revoked: 1_500, second: null },
    sessions: { acting: true, other: true, otherUser: true },
    events: 0,
  };

  it("revokes every live access token the user holds when a code is spent, sparing an earlier stamp and another user's tokens", async () => {
    const consumed = await createRecoveryCodeStore(sqlite.client).consume(fixedUserId, factorId, mine, 7_000, 5, {
      sessionTokenHash: actingSession,
    });
    expect({ consumed, state: await state() }).toEqual({
      consumed: { ok: true, data: { consumed: true, guesses: null } },
      state: {
        tokens: { first: 7_000, other: null, revoked: 1_500, second: 7_000 },
        sessions: { acting: true, other: false, otherUser: true },
        events: 1,
      },
    });
  });

  it("revokes nothing for a wrong code", async () => {
    const consumed = await createRecoveryCodeStore(sqlite.client).consume(fixedUserId, factorId, new Uint8Array(32).fill(9), 7_000, 5, {
      sessionTokenHash: actingSession,
    });
    expect({ consumed, state: await state() }).toEqual({ consumed: { ok: true, data: { consumed: false, guesses: null } }, state: untouched });
  });

  it("revokes nothing for a code already spent, leaving a token issued since live", async () => {
    const store = createRecoveryCodeStore(sqlite.client);
    await store.consume(fixedUserId, factorId, mine, 7_000, 5, { sessionTokenHash: actingSession });
    await issue("since", fixedUserId, 7_500);
    expect(await store.consume(fixedUserId, factorId, mine, 8_000, 5, { sessionTokenHash: actingSession })).toEqual({
      ok: true,
      data: { consumed: false, guesses: null },
    });
    expect((await state()).tokens).toEqual({ first: 7_000, other: null, revoked: 1_500, second: 7_000, since: null });
  });

  it("revokes nothing for either user when one spends the other's code", async () => {
    const consumed = await createRecoveryCodeStore(sqlite.client).consume(fixedUserId, factorId, theirs, 7_000, 5, {
      sessionTokenHash: actingSession,
    });
    expect({ consumed, state: await state() }).toEqual({ consumed: { ok: true, data: { consumed: false, guesses: null } }, state: untouched });
  });

  it("leaves the code unspent and every session in place when the revocation fails", async () => {
    await sqlite.d1.binding
      .prepare("CREATE TRIGGER refuse_token_revoke BEFORE UPDATE ON auth_access_tokens BEGIN SELECT RAISE(ABORT, 'refused'); END")
      .run();
    const store = createRecoveryCodeStore(sqlite.client);
    const consumed = await store.consume(fixedUserId, factorId, mine, 7_000, 5, { sessionTokenHash: actingSession });
    expect({
      failure: !consumed.ok && `${consumed.error.code} ${consumed.error.operation}`,
      remaining: await store.remaining(fixedUserId),
      state: await state(),
    }).toEqual({ failure: "unavailable recoveryCodes.consume", remaining: { ok: true, data: 1 }, state: untouched });
  });
});
