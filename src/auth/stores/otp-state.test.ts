import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { createD1Client } from "../../storage/db/client";
import type { D1Client, D1Database } from "../../storage/db/types";
import { convertUuidToBytes, generateUuidv7 } from "../../storage/db/uuid";
import { nullLogger } from "../../testing/context";
import { createFakeD1 } from "../../testing/fakes";
import type { FakeD1Options } from "../../testing/types";
import { AuthStoreError } from "../errors";
import type { OtpState, OtpStateStore } from "../types";
import { createOtpStateStore } from "./otp-state";
import { openAuthSqlite } from "./otp-state.fixture";
import type { AuthSqlite } from "./otp-state.fixture";
import type { OtpStateRow } from "./types";

const USER_ID = generateUuidv7();
const OTHER_ID = generateUuidv7();
const NOW = 1_700_000_000_000;
const TTL_MS = 600_000;
const COOLDOWN_MS = 60_000;
const WINDOW_MS = 900_000;
const BINDING = new Uint8Array(32).fill(7);
const MAX_PENDING = 5;
const SELECTED =
  "auth_otp_state.token AS token, auth_otp_budget.attempts AS attempts, auth_otp_state.issued_at AS issued_at, auth_otp_state.expires_at AS expires_at";
const JOINED = "FROM auth_otp_state JOIN auth_otp_budget ON auth_otp_budget.user_id = auth_otp_state.user_id";

const STATE: OtpState = { token: "c2VhbGVk", attempts: 0, issuedAt: NOW, expiresAt: NOW + TTL_MS };
const ROW: OtpStateRow = { token: STATE.token, attempts: 1, issued_at: STATE.issuedAt, expires_at: STATE.expiresAt };

type FakeDb = ReturnType<typeof createFakeD1>;

function clientOf(rows: (sql: string, params: unknown[]) => unknown[] = () => [], options?: FakeD1Options): [D1Client, FakeDb] {
  const db = createFakeD1(rows, options);
  return [createD1Client(db as unknown as D1Database, { logger: nullLogger }), db];
}

function normalized(sql: string | undefined): string {
  return (sql ?? "").replace(/\s+/g, " ").trim();
}

describe("createOtpStateStore — issuing", () => {
  it("prunes expired codes, claims the identity's cooldown and pending cap in the budget upsert, then writes only that binding's code", async () => {
    const [client, db] = clientOf(() => [], { rowsWritten: () => 1 });
    expect(await createOtpStateStore(client).issue(USER_ID, STATE, COOLDOWN_MS, BINDING, MAX_PENDING)).toEqual({ ok: true, data: true });
    expect(db.calls.map((call) => normalized(call.sql))).toEqual([
      "DELETE FROM auth_otp_state WHERE user_id = ? AND expires_at <= ?",
      "INSERT INTO auth_otp_budget (user_id, last_issued_at) SELECT ?, ? " +
        "WHERE (SELECT COUNT(*) FROM auth_otp_state WHERE user_id = ? AND binding <> ?) < ? " +
        "ON CONFLICT (user_id) DO UPDATE SET last_issued_at = excluded.last_issued_at WHERE auth_otp_budget.last_issued_at <= ?",
      "INSERT INTO auth_otp_state (user_id, binding, token, issued_at, expires_at) SELECT ?, ?, ?, ?, ? WHERE changes() > 0 " +
        "ON CONFLICT (user_id, binding) DO UPDATE SET token = excluded.token, issued_at = excluded.issued_at, expires_at = excluded.expires_at",
    ]);
    const key = convertUuidToBytes(USER_ID);
    expect(db.calls.map((call) => call.params)).toEqual([
      [key, NOW],
      [key, NOW, key, BINDING, MAX_PENDING, NOW - COOLDOWN_MS],
      [key, BINDING, STATE.token, NOW, NOW + TTL_MS],
    ]);
  });

  it("reports the cooldown or the cap holding as false rather than as a failure", async () => {
    const [client] = clientOf(() => [], { rowsWritten: () => 0 });
    expect(await createOtpStateStore(client).issue(USER_ID, STATE, COOLDOWN_MS, BINDING, MAX_PENDING)).toEqual({ ok: true, data: false });
  });
});

describe("createOtpStateStore — spending a guess", () => {
  it("spends the guess against the identity's budget only where the binding holds a live code, and reads that code back behind the write", async () => {
    const [client, db] = clientOf(() => [ROW], { rowsWritten: () => 1 });
    expect(await createOtpStateStore(client).countAttempt(USER_ID, 3, NOW, WINDOW_MS, BINDING)).toEqual({
      ok: true,
      data: { token: STATE.token, attempts: 1, issuedAt: STATE.issuedAt, expiresAt: STATE.expiresAt },
    });
    expect(db.calls.map((call) => normalized(call.sql))).toEqual([
      "UPDATE auth_otp_budget SET attempts = CASE WHEN window_started_at > ? THEN attempts + 1 ELSE 1 END, " +
        "window_started_at = CASE WHEN window_started_at > ? THEN window_started_at ELSE ? END " +
        "WHERE user_id = ? AND (window_started_at IS NULL OR window_started_at <= ? OR attempts < ?) " +
        "AND EXISTS (SELECT 1 FROM auth_otp_state WHERE user_id = ? AND binding = ? AND expires_at > ?)",
      `SELECT ${SELECTED} ${JOINED} WHERE auth_otp_state.user_id = ? AND auth_otp_state.binding = ? ` +
        "AND auth_otp_state.expires_at > ? AND changes() > 0",
    ]);
    const key = convertUuidToBytes(USER_ID);
    const lapsed = NOW - WINDOW_MS;
    expect(db.calls.map((call) => call.params)).toEqual([
      [lapsed, lapsed, NOW, key, lapsed, 3, key, BINDING, NOW],
      [key, BINDING, NOW],
    ]);
  });

  it("reports a refused guess as null, which is the budget and the expiry collapsed into one answer", async () => {
    const [client] = clientOf(() => []);
    expect(await createOtpStateStore(client).countAttempt(USER_ID, 3, NOW, WINDOW_MS, BINDING)).toEqual({ ok: true, data: null });
  });

  it("holds a read against the clock and the binding, so an expired code or another browser's is no code at all", async () => {
    const [client, db] = clientOf(() => []);
    expect(await createOtpStateStore(client).read(USER_ID, NOW, BINDING)).toEqual({ ok: true, data: null });
    expect(normalized(db.calls[0]?.sql)).toBe(
      `SELECT ${SELECTED} ${JOINED} WHERE auth_otp_state.user_id = ? AND auth_otp_state.binding = ? AND auth_otp_state.expires_at > ? LIMIT 1`,
    );
    expect(db.calls[0]?.params).toEqual([convertUuidToBytes(USER_ID), BINDING, NOW]);
  });

  it("reads the live code without spending a guess", async () => {
    const [client] = clientOf(() => [ROW]);
    const live = await createOtpStateStore(client).read(USER_ID, NOW, BINDING);
    expect(live).toEqual({ ok: true, data: { token: STATE.token, attempts: 1, issuedAt: STATE.issuedAt, expiresAt: STATE.expiresAt } });
  });

  it("clears one identity's codes and budget by its own key", async () => {
    const [client, db] = clientOf(() => [], { rowsWritten: () => 1 });
    expect(await createOtpStateStore(client).clear(OTHER_ID)).toEqual({ ok: true, data: undefined });
    expect(db.calls.map((call) => normalized(call.sql))).toEqual([
      "DELETE FROM auth_otp_state WHERE user_id = ?",
      "DELETE FROM auth_otp_budget WHERE user_id = ?",
    ]);
    expect(db.calls.map((call) => call.params)).toEqual([[convertUuidToBytes(OTHER_ID)], [convertUuidToBytes(OTHER_ID)]]);
  });
});

// `clear` is an unconditional delete, so rolling an undeliverable issue back with it would wipe a
// second issue that raced it and did reach the address.
describe("createOtpStateStore — discarding one named code", () => {
  it("names the token in both statements, and gives the cooldown back only where that code was the identity's last issue", async () => {
    const [client, db] = clientOf(() => [], { rowsWritten: () => 1 });
    expect(await createOtpStateStore(client).discard(USER_ID, STATE.token)).toEqual({ ok: true, data: undefined });
    expect(db.calls.map((call) => normalized(call.sql))).toEqual([
      "UPDATE auth_otp_budget SET last_issued_at = 0 WHERE user_id = ? " +
        "AND last_issued_at = (SELECT issued_at FROM auth_otp_state WHERE user_id = ? AND token = ?)",
      "DELETE FROM auth_otp_state WHERE user_id = ? AND token = ?",
    ]);
    const key = convertUuidToBytes(USER_ID);
    expect(db.calls.map((call) => call.params)).toEqual([
      [key, key, STATE.token],
      [key, STATE.token],
    ]);
  });

  it("reports success when the code was already replaced, since the rollback has nothing left to undo", async () => {
    const [client] = clientOf(() => [], { rowsWritten: () => 0 });
    expect(await createOtpStateStore(client).discard(USER_ID, STATE.token)).toEqual({ ok: true, data: undefined });
  });
});

describe("createOtpStateStore — against SQLite", () => {
  const MAX_ATTEMPTS = 3;
  let sqlite: AuthSqlite;
  let store: OtpStateStore;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
    store = createOtpStateStore(sqlite.client);
  });

  beforeEach(async () => {
    await sqlite.d1.reset();
    await sqlite.signUp(USER_ID);
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  const bindingOf = (fill: number) => new Uint8Array(32).fill(fill);
  const codeAt = (token: string, issuedAt: number, ttlMs = TTL_MS): OtpState => ({ token, attempts: 0, issuedAt, expiresAt: issuedAt + ttlMs });
  const issue = async (token: string, at: number, binding: Uint8Array<ArrayBuffer>, maxPending = MAX_PENDING, ttlMs = TTL_MS) => {
    const outcome = await store.issue(USER_ID, codeAt(token, at, ttlMs), COOLDOWN_MS, binding, maxPending);
    return outcome.ok ? outcome.data : "unavailable";
  };
  const tokenRead = async (binding: Uint8Array<ArrayBuffer>, at: number) => {
    const found = await store.read(USER_ID, at, binding);
    return found.ok ? (found.data?.token ?? null) : "unavailable";
  };
  const guess = async (binding: Uint8Array<ArrayBuffer>, at: number) => {
    const spent = await store.countAttempt(USER_ID, MAX_ATTEMPTS, at, WINDOW_MS, binding);
    return spent.ok ? (spent.data?.attempts ?? null) : "unavailable";
  };
  const budget = async () =>
    sqlite.d1.rows<{ last_issued_at: number; attempts: number; window_started_at: number | null }>(
      "SELECT last_issued_at, attempts, window_started_at FROM auth_otp_budget",
    );
  const codes = async () => (await sqlite.d1.rows<{ token: string }>("SELECT token FROM auth_otp_state ORDER BY token")).map((row) => row.token);

  it("leaves the first browser's pending code readable and guessable when another browser asks once the cooldown has run", async () => {
    const [first, second] = [bindingOf(1), bindingOf(2)];
    const issued = [await issue("Zmlyc3Q", NOW, first), await issue("c2Vjb25k", NOW + COOLDOWN_MS, second)];
    const spent = await store.countAttempt(USER_ID, MAX_ATTEMPTS, NOW + COOLDOWN_MS, WINDOW_MS, first);
    expect({
      issued,
      first: await tokenRead(first, NOW + COOLDOWN_MS),
      second: await tokenRead(second, NOW + COOLDOWN_MS),
      spentAgainst: spent.ok ? (spent.data?.token ?? null) : "unavailable",
    }).toEqual({ issued: [true, true], first: "Zmlyc3Q", second: "c2Vjb25k", spentAgainst: "Zmlyc3Q" });
  });

  it("holds the cooldown across every binding, writing no code for a browser refused inside it", async () => {
    const [first, second] = [bindingOf(1), bindingOf(2)];
    await issue("Zmlyc3Q", NOW, first);
    const early = await issue("ZWFybHk", NOW + COOLDOWN_MS - 1, second);
    const held = await codes();
    const onTime = await issue("b25UaW1l", NOW + COOLDOWN_MS, second);
    expect({ early, held, onTime, after: await codes() }).toEqual({
      early: false,
      held: ["Zmlyc3Q"],
      onTime: true,
      after: ["Zmlyc3Q", "b25UaW1l"],
    });
  });

  it("refuses a new browser while the cap of other browsers hold live codes, admits a holder's own resend, and prunes what expired", async () => {
    const [a, b, c, d] = [bindingOf(1), bindingOf(2), bindingOf(3), bindingOf(4)];
    await issue("YQ", NOW, a, 3);
    await issue("Yg", NOW + COOLDOWN_MS, b, 3);
    await issue("Yw", NOW + 2 * COOLDOWN_MS, c, 3);
    const capped = await issue("ZA", NOW + 3 * COOLDOWN_MS, d, 3);
    const resend = await issue("YTI", NOW + 3 * COOLDOWN_MS, a, 3);
    const live = [await tokenRead(a, NOW + 3 * COOLDOWN_MS), await tokenRead(b, NOW + 3 * COOLDOWN_MS), await tokenRead(c, NOW + 3 * COOLDOWN_MS)];
    const lapsed = NOW + 3 * COOLDOWN_MS + TTL_MS;
    const admitted = await issue("ZDI", lapsed, d, 3);
    expect({ capped, resend, live, admitted, left: await codes() }).toEqual({
      capped: false,
      resend: true,
      live: ["YTI", "Yg", "Yw"],
      admitted: true,
      left: ["ZDI"],
    });
  });

  it("admits the guess ceiling once per window for the identity, however many browsers hold a code", async () => {
    const bindings = [bindingOf(1), bindingOf(2), bindingOf(3)];
    for (const [ordinal, binding] of bindings.entries())
      await issue(`Y29kZQ${ordinal}`, NOW + ordinal * COOLDOWN_MS, binding, MAX_PENDING, 2 * WINDOW_MS);
    const firstGuess = NOW + 2 * COOLDOWN_MS;
    const spent: (number | null | string)[] = [];
    for (let round = 0; round < 3 * MAX_ATTEMPTS; round++) spent.push(await guess(bindings[round % bindings.length] ?? bindingOf(0), firstGuess));
    const reopened: (number | null | string)[] = [];
    for (let round = 0; round <= MAX_ATTEMPTS; round++)
      reopened.push(await guess(bindings[round % bindings.length] ?? bindingOf(0), firstGuess + WINDOW_MS));
    expect({ spent, reopened }).toEqual({ spent: [1, 2, 3, null, null, null, null, null, null], reopened: [1, 2, 3, null] });
  });

  it("holds a spent window shut until a full window has run from its first guess, not a millisecond less", async () => {
    await issue("Zmlyc3Q", NOW, bindingOf(1), MAX_PENDING, 2 * WINDOW_MS);
    for (let round = 0; round < MAX_ATTEMPTS; round++) await guess(bindingOf(1), NOW);
    expect({ shut: await guess(bindingOf(1), NOW + WINDOW_MS - 1), reopened: await guess(bindingOf(1), NOW + WINDOW_MS) }).toEqual({
      shut: null,
      reopened: 1,
    });
  });

  it("spends a guess against a code until the instant it expires, and nothing from then on", async () => {
    await issue("Zmlyc3Q", NOW, bindingOf(1));
    const live = await guess(bindingOf(1), NOW + TTL_MS - 1);
    expect({ live, expired: await guess(bindingOf(1), NOW + TTL_MS), budget: await budget() }).toEqual({
      live: 1,
      expired: null,
      budget: [{ last_issued_at: NOW, attempts: 1, window_started_at: NOW + TTL_MS - 1 }],
    });
  });

  it("writes no code for an issue the cooldown or the cap refuses after pruning an expired one, so the prune's deletions admit nothing", async () => {
    await issue("c2hvcnQ", NOW, bindingOf(1), MAX_PENDING, 1_000);
    const cooled = await issue("Y29vbGVk", NOW + 2_000, bindingOf(2));
    const afterCooldown = await codes();
    await issue("bG9uZw", NOW + COOLDOWN_MS, bindingOf(3));
    await issue("c2hvcnQy", NOW + 2 * COOLDOWN_MS, bindingOf(4), MAX_PENDING, 1_000);
    const capped = await issue("Y2FwcGVk", NOW + 3 * COOLDOWN_MS, bindingOf(5), 1);
    expect({ cooled, afterCooldown, capped, afterCap: await codes() }).toEqual({
      cooled: false,
      afterCooldown: [],
      capped: false,
      afterCap: ["bG9uZw"],
    });
  });

  it("spends nothing for a guess from a browser that holds no live code", async () => {
    await issue("Zmlyc3Q", NOW, bindingOf(1));
    await guess(bindingOf(1), NOW);
    const before = await budget();
    expect({ refused: await guess(bindingOf(2), NOW), before, after: await budget() }).toEqual({
      refused: null,
      before: [{ last_issued_at: NOW, attempts: 1, window_started_at: NOW }],
      after: [{ last_issued_at: NOW, attempts: 1, window_started_at: NOW }],
    });
  });

  it("admits exactly one of many parallel issues from different browsers at one instant, since the cooldown is the budget write's own condition", async () => {
    const outcomes = await Promise.all(Array.from({ length: 8 }, (_, index) => issue(`cGFy${index}`, NOW, bindingOf(index + 1))));
    expect({ admitted: outcomes.filter((outcome) => outcome === true).length, codes: (await codes()).length }).toEqual({ admitted: 1, codes: 1 });
  });

  it("discards only the named code so a racing sent one survives, gives the cooldown back only for the last issue, and keeps the guess window a failed delivery would otherwise reopen", async () => {
    const [first, second] = [bindingOf(1), bindingOf(2)];
    await issue("Zmlyc3Q", NOW, first);
    await guess(first, NOW);
    await issue("c2Vjb25k", NOW + COOLDOWN_MS, second);
    await store.discard(USER_ID, "Zmlyc3Q");
    const older = { codes: await codes(), budget: await budget() };
    await store.discard(USER_ID, "c2Vjb25k");
    expect({ older, latest: { codes: await codes(), budget: await budget() } }).toEqual({
      older: { codes: ["c2Vjb25k"], budget: [{ last_issued_at: NOW + COOLDOWN_MS, attempts: 1, window_started_at: NOW }] },
      latest: { codes: [], budget: [{ last_issued_at: 0, attempts: 1, window_started_at: NOW }] },
    });
  });

  it("clears every browser's code and the budget, so the next issue is admitted at once with a fresh window", async () => {
    await issue("Zmlyc3Q", NOW, bindingOf(1));
    await issue("c2Vjb25k", NOW + COOLDOWN_MS, bindingOf(2));
    await guess(bindingOf(1), NOW + COOLDOWN_MS);
    await store.clear(USER_ID);
    const cleared = { codes: await codes(), budget: await budget() };
    const again = await issue("YWdhaW4", NOW + COOLDOWN_MS, bindingOf(1));
    expect({ cleared, again, budget: await budget() }).toEqual({
      cleared: { codes: [], budget: [] },
      again: true,
      budget: [{ last_issued_at: NOW + COOLDOWN_MS, attempts: 0, window_started_at: null }],
    });
  });

  it("refuses a binding that is not 32 bytes as invalid, and a code with no binding at all", async () => {
    const outcomes = [];
    for (const length of [31, 33]) {
      const refused = await store.issue(USER_ID, STATE, COOLDOWN_MS, new Uint8Array(length), MAX_PENDING);
      outcomes.push(refused.ok ? refused : `${refused.error.code} ${refused.error.operation}`);
    }
    const unbound = await sqlite.d1.binding
      .prepare("INSERT INTO auth_otp_state (user_id, token, issued_at, expires_at) VALUES (?, 'otp', 1, 2)")
      .bind(convertUuidToBytes(USER_ID))
      .run()
      .then(
        () => "written",
        () => "refused",
      );
    expect({ outcomes, unbound, codes: await codes(), budget: await budget() }).toEqual({
      outcomes: ["invalid otpState.issue", "invalid otpState.issue"],
      unbound: "refused",
      codes: [],
      budget: [],
    });
  });

  it("reports an issue for an identity with no user row as a reference failure — what the decoy's write meets", async () => {
    const refused = await store.issue(OTHER_ID, STATE, COOLDOWN_MS, BINDING, MAX_PENDING);
    expect(refused.ok ? refused : `${refused.error.code} ${refused.error.operation}`).toBe("reference otpState.issue");
  });
});

describe("createOtpStateStore — failures", () => {
  it("surfaces every backend failure as an AuthStoreError, never as a thrown error", async () => {
    const [client] = clientOf(() => [], { failOn: () => new Error("D1 unreachable") });
    const store = createOtpStateStore(client);
    const outcomes = [
      ["otpState.issue", await store.issue(USER_ID, STATE, COOLDOWN_MS, BINDING, MAX_PENDING)],
      ["otpState.countAttempt", await store.countAttempt(USER_ID, 3, NOW, WINDOW_MS, BINDING)],
      ["otpState.read", await store.read(USER_ID, NOW, BINDING)],
      ["otpState.discard", await store.discard(USER_ID, STATE.token)],
      ["otpState.clear", await store.clear(USER_ID)],
    ] as const;

    for (const [operation, outcome] of outcomes) {
      expect(`${operation}: ${outcome.ok}`).toBe(`${operation}: false`);
      if (outcome.ok) continue;
      expect(outcome.error).toBeInstanceOf(AuthStoreError);
      expect(`${outcome.error.code} ${outcome.error.operation}`).toBe(`unavailable ${operation}`);
    }
  });
});
