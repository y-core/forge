import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { createD1Client } from "../../storage/db/client";
import type { D1Client, D1Database } from "../../storage/db/types";
import { convertUuidToBytes, generateUuidv7 } from "../../storage/db/uuid";
import { nullLogger } from "../../testing/context";
import { createFakeD1 } from "../../testing/fakes";
import type { FakeD1Options } from "../../testing/types";
import { eventParams, securityEventText } from "./events.fixture";
import { createFactorStore } from "./factors";
import { openAuthSqlite } from "./otp-state.fixture";
import type { AuthSqlite } from "./otp-state.fixture";
import { createRecoveryCodeStore } from "./recovery-codes";
import { ACTING_SESSION, seededSessions } from "./sessions.fixture";

const USER_ID = generateUuidv7();
const FACTOR_ID = generateUuidv7();
const HASH = new Uint8Array(32).fill(7);
const KEEP = new Uint8Array(32).fill(9);
const ORIGIN = { keep: KEEP };

type FakeDb = ReturnType<typeof createFakeD1>;

function clientOf(rows: (sql: string, params: unknown[]) => unknown[] = () => [], options?: FakeD1Options): [D1Client, FakeDb] {
  const db = createFakeD1(rows, options);
  return [createD1Client(db as unknown as D1Database, { logger: nullLogger }), db];
}

function rowsOf(params: unknown[]): unknown[][] {
  return Array.from({ length: params.length / 5 }, (_, index) => params.slice(index * 5, (index + 1) * 5));
}

describe("createRecoveryCodeStore — stage", () => {
  it("drops the staged set and inserts every new hash as staged, in one batch that leaves the live set alone", async () => {
    const [client, db] = clientOf();
    const hashes = [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)];
    expect(await createRecoveryCodeStore(client).stage(USER_ID, hashes, 5_000)).toEqual({ ok: true, data: undefined });
    expect(db.calls.map((call) => call.sql.replace(/\s+/g, " ").trim())).toEqual([
      "DELETE FROM auth_recovery_codes WHERE user_id = ? AND staged = 1",
      "INSERT INTO auth_recovery_codes (id, user_id, code_hash, staged, used_at, created_at) VALUES (?, ?, ?, 1, ?, ?), (?, ?, ?, 1, ?, ?)",
    ]);
    expect(rowsOf(db.calls[1]?.params ?? []).map((row) => row.slice(1))).toEqual([
      [convertUuidToBytes(USER_ID), hashes[0], null, 5_000],
      [convertUuidToBytes(USER_ID), hashes[1], null, 5_000],
    ]);
    expect(db.calls.every((call) => !call.sql.includes("staged = 0"))).toBe(true);
  });

  it("stages a full set of codes in one multi-row insert behind the drop", async () => {
    const [client, db] = clientOf();
    const hashes = Array.from({ length: 10 }, (_, index) => new Uint8Array(32).fill(index));
    await createRecoveryCodeStore(client).stage(USER_ID, hashes, 5_000);
    expect(db.calls.map((call) => call.params.length)).toEqual([1, 50]);
    expect(rowsOf(db.calls[1]?.params ?? []).map((row) => row.slice(1))).toEqual(
      hashes.map((hash) => [convertUuidToBytes(USER_ID), hash, null, 5_000]),
    );
  });

  it("splits more than twenty codes into inserts of at most twenty rows, every row binding its own five params", async () => {
    const [client, db] = clientOf();
    const hashes = Array.from({ length: 21 }, (_, index) => new Uint8Array(32).fill(index));
    await createRecoveryCodeStore(client).stage(USER_ID, hashes, 5_000);
    expect(db.calls.map((call) => call.params.length)).toEqual([1, 100, 5]);
    const rows = db.calls.slice(1).flatMap((call) => rowsOf(call.params));
    expect(rows.map((row) => row.slice(1))).toEqual(hashes.map((hash) => [convertUuidToBytes(USER_ID), hash, null, 5_000]));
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
      const staged = await createRecoveryCodeStore(client).stage(USER_ID, hashes, 5_000);
      observed.push({ codes, params: staged.ok ? db.calls.map((call) => call.params.length) : staged });
    }
    expect(observed).toEqual(cases);
  });

  it("clears the staged set with the drop alone when given no codes, sending no empty insert", async () => {
    const [client, db] = clientOf();
    expect(await createRecoveryCodeStore(client).stage(USER_ID, [], 5_000)).toEqual({ ok: true, data: undefined });
    expect(db.calls.map((call) => ({ sql: call.sql, params: call.params }))).toEqual([
      { sql: "DELETE FROM auth_recovery_codes WHERE user_id = ? AND staged = 1", params: [convertUuidToBytes(USER_ID)] },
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
      USER_ID,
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
    const staged = await createRecoveryCodeStore(client).stage(USER_ID, hashes, 5_000);
    expect(staged.ok === false && [staged.error.code, staged.error.operation]).toEqual(["unavailable", "recoveryCodes.stage"]);
  });

  it("reports staging for an owner with no user row as a `reference` failure", async () => {
    const [client] = clientOf(() => [], {
      failOn: (sql) =>
        sql.startsWith("INSERT")
          ? new Error("D1_ERROR: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_FOREIGNKEY)")
          : null,
    });
    const staged = await createRecoveryCodeStore(client).stage(USER_ID, [HASH], 5_000);
    expect(staged.ok === false && [staged.error.code, staged.error.operation]).toEqual(["reference", "recoveryCodes.stage"]);
  });

  it("refuses an owner id that is not a UUID without issuing a statement", async () => {
    const [client, db] = clientOf();
    const staged = await createRecoveryCodeStore(client).stage("not-a-uuid", [HASH], 5_000);
    expect({ ok: staged.ok, calls: db.calls.length }).toEqual({ ok: false, calls: 0 });
  });
});

describe("createRecoveryCodeStore — holdsStaged", () => {
  it("matches only a staged row of the same owner", async () => {
    const [client, db] = clientOf((sql) => (sql.includes("staged = 1") ? [{ held: 1 }] : []));
    expect(await createRecoveryCodeStore(client).holdsStaged(USER_ID, HASH)).toEqual({ ok: true, data: true });
    expect(db.calls[0]?.params).toEqual([convertUuidToBytes(USER_ID), HASH]);
  });

  it("answers `false` when no staged row carries the hash", async () => {
    const [client] = clientOf(() => []);
    expect(await createRecoveryCodeStore(client).holdsStaged(USER_ID, HASH)).toEqual({ ok: true, data: false });
  });
});

describe("createRecoveryCodeStore — commit", () => {
  it("replaces the live set only where the staged one still holds the confirmed code, and confirms the factor with its guesses cleared", async () => {
    const [client, db] = clientOf();
    expect(await createRecoveryCodeStore(client).commit(USER_ID, FACTOR_ID, HASH, 6_000, ORIGIN)).toEqual({ ok: true, data: false });
    const [, , dropLive, promote, confirm] = db.calls.map((call) => call.sql.replace(/\s+/g, " "));
    expect(dropLive).toContain("DELETE FROM auth_recovery_codes WHERE user_id = ? AND staged = 0 AND EXISTS");
    expect(promote).toContain("UPDATE auth_recovery_codes SET staged = 0 WHERE user_id = ? AND staged = 1");
    expect(confirm).toContain("confirmed_at = COALESCE(confirmed_at, ?), failed_attempts = 0");
    expect(confirm).toEndWith("WHERE id = ? AND user_id = ? AND changes() > 0");
    expect(db.calls[4]?.params).toEqual([6_000, 6_000, convertUuidToBytes(FACTOR_ID), convertUuidToBytes(USER_ID)]);
  });

  it("signs every other session out when a staged set is swapped in, keeping the acting one, and none when there was no staged set", async () => {
    const committedWith = async (staged: number) => {
      const seeded = await seededSessions(USER_ID, (sql) => (sql.includes("WHERE EXISTS (SELECT 1 FROM auth_recovery_codes") ? staged : null));
      await createRecoveryCodeStore(seeded.client).commit(USER_ID, FACTOR_ID, HASH, 6_000, { keep: ACTING_SESSION });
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
        USER_ID,
        FACTOR_ID,
        HASH,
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
    await createRecoveryCodeStore(client).commit(USER_ID, FACTOR_ID, HASH, 6_000, ORIGIN);
    expect({ sql: flat(db.calls[0]?.sql), params: eventParams(db.calls[0]?.params) }).toEqual({
      sql: securityEventText({
        session: true,
        guard: "EXISTS (SELECT 1 FROM auth_recovery_codes WHERE user_id = ? AND staged = 1 AND code_hash = ?)",
      }),
      params: [
        "event-id",
        convertUuidToBytes(USER_ID),
        "recovery-codes-issued",
        "recovery-code",
        KEEP,
        null,
        6_000,
        convertUuidToBytes(USER_ID),
        HASH,
      ],
    });
  });

  it("revokes every other session directly behind the record, so it goes only where the record landed", async () => {
    const [client, db] = clientOf();
    await createRecoveryCodeStore(client).commit(USER_ID, FACTOR_ID, HASH, 6_000, ORIGIN);
    expect({ sql: flat(db.calls[1]?.sql), params: db.calls[1]?.params }).toEqual({
      sql: "DELETE FROM auth_sessions WHERE user_id = ? AND token_hash != ? AND changes() > 0",
      params: [convertUuidToBytes(USER_ID), KEEP],
    });
  });

  it("drops the live set and promotes the staged one only while it still holds the confirmed code", async () => {
    const [client, db] = clientOf();
    await createRecoveryCodeStore(client).commit(USER_ID, FACTOR_ID, HASH, 6_000, ORIGIN);
    expect(db.calls.slice(2, 4).map((call) => ({ sql: flat(call.sql), params: call.params }))).toEqual([
      {
        sql: "DELETE FROM auth_recovery_codes WHERE user_id = ? AND staged = 0 AND EXISTS (SELECT 1 FROM auth_recovery_codes WHERE user_id = ? AND staged = 1 AND code_hash = ?)",
        params: [convertUuidToBytes(USER_ID), convertUuidToBytes(USER_ID), HASH],
      },
      {
        sql: "UPDATE auth_recovery_codes SET staged = 0 WHERE user_id = ? AND staged = 1 AND EXISTS (SELECT 1 FROM auth_recovery_codes WHERE user_id = ? AND staged = 1 AND code_hash = ?)",
        params: [convertUuidToBytes(USER_ID), convertUuidToBytes(USER_ID), HASH],
      },
    ]);
  });

  it("confirms only a factor row the same user owns, and only behind a promotion that wrote", async () => {
    const [client, db] = clientOf();
    await createRecoveryCodeStore(client).commit(USER_ID, FACTOR_ID, HASH, 6_000, ORIGIN);
    expect(flat(db.calls[4]?.sql)).toEndWith("WHERE id = ? AND user_id = ? AND changes() > 0");
  });

  it("refuses an owner or factor id that is not a UUID without issuing a statement", async () => {
    const [client, db] = clientOf();
    const store = createRecoveryCodeStore(client);
    const outcomes = [await store.commit("nope", FACTOR_ID, HASH, 6_000, ORIGIN), await store.commit(USER_ID, "nope", HASH, 6_000, ORIGIN)];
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
    await createRecoveryCodeStore(client).consume(USER_ID, FACTOR_ID, HASH, 7_000, ORIGIN);
    expect({ sql: flat(db.calls[0]?.sql), params: db.calls[0]?.params }).toEqual({
      sql: "UPDATE auth_recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND staged = 0 AND used_at IS NULL",
      params: [7_000, convertUuidToBytes(USER_ID), HASH],
    });
  });

  it("clears guesses only on a factor row the same user owns, and only where this call stamped the code", async () => {
    const [client, db] = clientOf(() => [], { rowsWritten: () => 1 });
    await createRecoveryCodeStore(client).consume(USER_ID, FACTOR_ID, HASH, 7_000, ORIGIN);
    expect(flat(db.calls[3]?.sql)).toBe(
      "UPDATE auth_factors SET failed_attempts = 0 WHERE id = ? AND user_id = ? AND EXISTS (SELECT 1 FROM auth_recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at = ?)",
    );
  });

  it("records the use from the acting session directly after the stamp, so only the call that stamped the code records it", async () => {
    const [client, db] = clientOf(() => [], { rowsWritten: () => 1 });
    await createRecoveryCodeStore(client).consume(USER_ID, FACTOR_ID, HASH, 7_000, ORIGIN);
    expect({ sql: flat(db.calls[1]?.sql), params: eventParams(db.calls[1]?.params) }).toEqual({
      sql: securityEventText({ session: true, guard: "changes() > 0" }),
      params: ["event-id", convertUuidToBytes(USER_ID), "recovery-code-used", "recovery-code", KEEP, null, 7_000],
    });
  });

  it("revokes every other session directly behind the record, so it goes only where this call stamped the code", async () => {
    const [client, db] = clientOf(() => [], { rowsWritten: () => 1 });
    await createRecoveryCodeStore(client).consume(USER_ID, FACTOR_ID, HASH, 7_000, ORIGIN);
    expect({ sql: flat(db.calls[2]?.sql), params: db.calls[2]?.params }).toEqual({
      sql: "DELETE FROM auth_sessions WHERE user_id = ? AND token_hash != ? AND changes() > 0",
      params: [convertUuidToBytes(USER_ID), KEEP],
    });
  });

  it("signs every other session out when a code is spent, keeping the acting one, and none for a code already used", async () => {
    const spentWith = async (stamped: number) => {
      const seeded = await seededSessions(USER_ID, (sql) => (sql.startsWith("UPDATE auth_recovery_codes") ? stamped : null));
      await createRecoveryCodeStore(seeded.client).consume(USER_ID, FACTOR_ID, HASH, 7_000, { keep: ACTING_SESSION });
      return seeded.live();
    };
    expect([await spentWith(1), await spentWith(0)]).toEqual([
      [true, false],
      [true, true],
    ]);
  });

  it("records nothing for a code another call already stamped at the same instant", async () => {
    // The fake answers `changes() > 0` from the write before it, as SQLite does.
    let changed = 0;
    let recorded = 0;
    const [client] = clientOf(() => [], {
      rowsWritten: (sql) => {
        if (!sql.includes("auth_security_events")) return (changed = 0);
        const lands = Number(!sql.includes("changes() > 0") || changed > 0);
        recorded += lands;
        return lands;
      },
    });
    expect({ consumed: await createRecoveryCodeStore(client).consume(USER_ID, FACTOR_ID, HASH, 7_000, ORIGIN), recorded }).toEqual({
      consumed: { ok: true, data: false },
      recorded: 0,
    });
  });

  it("answers from the stamp alone, so a guess reset reported without one is not a use", async () => {
    const [client] = clientOf(() => [], { rowsWritten: (sql) => (sql.includes("SET used_at") ? 0 : 1) });
    expect(await createRecoveryCodeStore(client).consume(USER_ID, FACTOR_ID, HASH, 7_000, ORIGIN)).toEqual({ ok: true, data: false });
  });

  it("answers `false` for an owner or factor id that is not a UUID, without a statement", async () => {
    const [client, db] = clientOf();
    const store = createRecoveryCodeStore(client);
    const outcomes = [await store.consume("nope", FACTOR_ID, HASH, 7_000, ORIGIN), await store.consume(USER_ID, "nope", HASH, 7_000, ORIGIN)];
    expect({ outcomes, calls: db.calls.length }).toEqual({
      outcomes: [
        { ok: true, data: false },
        { ok: true, data: false },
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
      await store.stage(USER_ID, [HASH], 1),
      await store.holdsStaged(USER_ID, HASH),
      await store.commit(USER_ID, FACTOR_ID, HASH, 1, ORIGIN),
      await store.consume(USER_ID, FACTOR_ID, HASH, 1, ORIGIN),
      await store.remaining(USER_ID),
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
    expect({ held: await createRecoveryCodeStore(client).holdsStaged("nope", HASH), calls: db.calls.length }).toEqual({
      held: { ok: true, data: false },
      calls: 0,
    });
  });
});

describe("createRecoveryCodeStore — consume", () => {
  it("answers `true` when the one live, unused code was stamped, and clears the guesses in the same batch", async () => {
    const [client, db] = clientOf(() => [], { rowsWritten: (sql) => (sql.includes("SET used_at") ? 1 : 0) });
    expect(await createRecoveryCodeStore(client).consume(USER_ID, FACTOR_ID, HASH, 7_000, ORIGIN)).toEqual({ ok: true, data: true });
    expect(db.calls).toHaveLength(4);
    expect(db.calls[0]?.sql).toContain("staged = 0 AND used_at IS NULL");
    expect(db.calls[3]?.sql).toContain("SET failed_attempts = 0");
    expect(db.calls[3]?.params).toEqual([convertUuidToBytes(FACTOR_ID), convertUuidToBytes(USER_ID), convertUuidToBytes(USER_ID), HASH, 7_000]);
  });

  it("answers `false` for a code that was already used, staged, or another user's", async () => {
    const [client] = clientOf(() => [], { rowsWritten: () => 0 });
    expect(await createRecoveryCodeStore(client).consume(USER_ID, FACTOR_ID, HASH, 7_000, ORIGIN)).toEqual({ ok: true, data: false });
  });
});

describe("createRecoveryCodeStore — remaining", () => {
  it("counts the live codes not yet used", async () => {
    const [client, db] = clientOf(() => [{ remaining: 4 }]);
    expect(await createRecoveryCodeStore(client).remaining(USER_ID)).toEqual({ ok: true, data: 4 });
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
    await sqlite.signUp(USER_ID);
    const enrolled = await createFactorStore(sqlite.client).enrol({ userId: USER_ID, kind: "recovery-code", confirmedAt: null }, 1_000);
    if (!enrolled.ok) throw new Error("enrol failed");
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
    await store.stage(USER_ID, [first], 2_000);
    expect(await store.commit(USER_ID, factorId, first, 3_000, { keep: null })).toEqual({ ok: true, data: true });
    expect(await state()).toEqual({ factor: { confirmed_at: 3_000, failed_attempts: 0 }, staged: [0], events: 1 });
  });

  it("commits nothing when a re-stage replaced the set after the code was checked, leaving the guesses spent", async () => {
    const store = createRecoveryCodeStore(sqlite.client);
    await store.stage(USER_ID, [first], 2_000);
    expect(await store.holdsStaged(USER_ID, first)).toEqual({ ok: true, data: true });
    await store.stage(USER_ID, [second], 2_500);
    expect(await store.commit(USER_ID, factorId, first, 3_000, { keep: null })).toEqual({ ok: true, data: false });
    expect(await state()).toEqual({ factor: { confirmed_at: null, failed_attempts: 3 }, staged: [1], events: 0 });
  });

  it("leaves the live set and the guesses alone when a second commit finds the staged set already promoted", async () => {
    const store = createRecoveryCodeStore(sqlite.client);
    await store.stage(USER_ID, [first], 2_000);
    await store.commit(USER_ID, factorId, first, 3_000, { keep: null });
    await sqlite.d1.binding.prepare("UPDATE auth_factors SET failed_attempts = 2").run();
    expect(await store.commit(USER_ID, factorId, first, 4_000, { keep: null })).toEqual({ ok: true, data: false });
    expect(await state()).toEqual({ factor: { confirmed_at: 3_000, failed_attempts: 2 }, staged: [0], events: 1 });
  });
});
