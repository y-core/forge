import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { createD1Client } from "../../storage/db/client";
import type { D1Client } from "../../storage/db/types";
import { convertUuidToBytes, generateUuidv7 } from "../../storage/db/uuid";
import { nullLogger } from "../../testing/context";
import { createFakeD1 } from "../../testing/fakes";
import type { FakeD1Options } from "../../testing/types";
import { AUTH_OTP_GUESS_CEILING } from "../config";
import { AuthStoreError } from "../errors";
import type { AuthOtpGuessBudget, OtpState, OtpStateStore } from "../types";
import { createAdminUserStore } from "./admin-users";
import { eventParams, securityEventText } from "./events.fixture";
import { createOtpStateStore } from "./otp-state";
import { openAuthSqlite } from "./schema.fixture";
import type { AuthSqlite } from "./schema.fixture";
import type { OtpStateRow } from "./types";

const fixedUserId = generateUuidv7();
const otherId = generateUuidv7();
const NOW = 1_700_000_000_000;
const TTL_MS = 600_000;
const COOLDOWN_MS = 60_000;
const WINDOW_MS = 900_000;
const fixedBinding = new Uint8Array(32).fill(7);
const MAX_PENDING = 5;
const SELECTED =
  "auth_otp_state.token AS token, auth_otp_state.attempts AS attempts, auth_otp_state.issued_at AS issued_at, auth_otp_state.expires_at AS expires_at";
const JOINED = "FROM auth_otp_state JOIN auth_otp_budget ON auth_otp_budget.user_id = auth_otp_state.user_id";

const BUDGET: AuthOtpGuessBudget = { maxAttempts: 3, windowMs: WINDOW_MS, ceiling: AUTH_OTP_GUESS_CEILING, maxPending: MAX_PENDING };
const CAP = AUTH_OTP_GUESS_CEILING + (MAX_PENDING + 1) * BUDGET.maxAttempts;
const NO_ORIGIN = { sessionTokenHash: null };

const STATE: OtpState = { token: "c2VhbGVk", attempts: 0, issuedAt: NOW, expiresAt: NOW + TTL_MS };
const ROW: OtpStateRow = { token: STATE.token, attempts: 1, issued_at: STATE.issuedAt, expires_at: STATE.expiresAt };

type FakeDb = ReturnType<typeof createFakeD1>;

function clientOf(rows: (sql: string, params: unknown[]) => unknown[] = () => [], options?: FakeD1Options): [D1Client, FakeDb] {
  const db = createFakeD1(rows, options);
  return [createD1Client(db, { logger: nullLogger }), db];
}

function normalized(sql: string | undefined): string {
  return (sql ?? "").replace(/\s+/g, " ").trim();
}

describe("createOtpStateStore — issuing", () => {
  it("prunes expired codes, claims the identity's cooldown and pending cap in the budget upsert, writes only that binding's code below the ceiling, stamps the lock and records otp-locked for the first claim at it, then reads the lock", async () => {
    const [client, db] = clientOf(() => [], { rowsWritten: () => 1 });
    expect(await createOtpStateStore(client).issue(fixedUserId, STATE, COOLDOWN_MS, fixedBinding, BUDGET, NO_ORIGIN)).toEqual({
      ok: true,
      data: { status: "issued" },
    });
    expect(db.calls.map((call) => normalized(call.sql))).toEqual([
      "DELETE FROM auth_otp_state WHERE user_id = ? AND expires_at <= ?",
      "INSERT INTO auth_otp_budget (user_id, last_issued_at) SELECT ?, ? " +
        "WHERE (SELECT COUNT(*) FROM auth_otp_state WHERE user_id = ? AND binding <> ?) < ? " +
        "ON CONFLICT (user_id) DO UPDATE SET last_issued_at = excluded.last_issued_at WHERE auth_otp_budget.last_issued_at <= ?",
      "INSERT INTO auth_otp_state (user_id, binding, token, issued_at, expires_at) SELECT ?, ?, ?, ?, ? WHERE changes() > 0 " +
        "AND NOT EXISTS (SELECT 1 FROM auth_otp_budget WHERE user_id = ? AND (locked_at IS NOT NULL OR failed_total >= ?)) " +
        "ON CONFLICT (user_id, binding) DO UPDATE SET token = excluded.token, issued_at = excluded.issued_at, expires_at = excluded.expires_at",
      "UPDATE auth_otp_budget SET locked_at = ? WHERE user_id = ? AND locked_at IS NULL AND failed_total >= ? AND last_issued_at = ?",
      securityEventText({ guard: "changes() > 0" }),
      "SELECT locked_at FROM auth_otp_budget WHERE user_id = ?",
    ]);
    const key = convertUuidToBytes(fixedUserId);
    expect(db.calls.map((call, index) => (index === 4 ? eventParams(call.params) : call.params))).toEqual([
      [key, NOW],
      [key, NOW, key, fixedBinding, MAX_PENDING, NOW - COOLDOWN_MS],
      [key, fixedBinding, STATE.token, NOW, NOW + TTL_MS, key, AUTH_OTP_GUESS_CEILING],
      [NOW, key, AUTH_OTP_GUESS_CEILING, NOW],
      ["event-id", key, "otp-locked", "email-otp", null, NOW],
      [key],
    ]);
  });

  it("reports the cooldown or the cap holding as refused rather than as a failure", async () => {
    const [client] = clientOf(() => [], { rowsWritten: () => 0 });
    expect(await createOtpStateStore(client).issue(fixedUserId, STATE, COOLDOWN_MS, fixedBinding, BUDGET, NO_ORIGIN)).toEqual({
      ok: true,
      data: { status: "refused" },
    });
  });

  it("reports a claim that landed on a locked account as locked with its stamp, and a lock the cooldown refused as refused", async () => {
    const locked = (claimed: number) =>
      clientOf(() => [{ locked_at: 5_000 }], { rowsWritten: (sql) => (sql.includes("INSERT INTO auth_otp_budget") ? claimed : 0) })[0];
    const outcomes = [
      await createOtpStateStore(locked(1)).issue(fixedUserId, STATE, COOLDOWN_MS, fixedBinding, BUDGET, NO_ORIGIN),
      await createOtpStateStore(locked(0)).issue(fixedUserId, STATE, COOLDOWN_MS, fixedBinding, BUDGET, NO_ORIGIN),
    ];
    expect(outcomes).toEqual([
      { ok: true, data: { status: "locked", lockedAt: 5_000 } },
      { ok: true, data: { status: "refused" } },
    ]);
  });
});

describe("createOtpStateStore — spending a guess", () => {
  it("spends the guess against the account's count below the cap only where this browser's live code has room in its window, then its window, then reads the spend back, in that order", async () => {
    const guessed = { ...ROW, spent: 1 };
    const [client, db] = clientOf((sql) => (sql.includes("AS spent") ? [guessed] : []), { rowsWritten: () => 1 });
    expect(await createOtpStateStore(client).countAttempt(fixedUserId, NOW, BUDGET, fixedBinding)).toEqual({
      ok: true,
      data: { state: { token: STATE.token, attempts: 1, issuedAt: STATE.issuedAt, expiresAt: STATE.expiresAt }, ceilingReached: false },
    });
    expect(db.calls.map((call) => normalized(call.sql))).toEqual([
      "UPDATE auth_otp_budget SET failed_total = failed_total + 1 WHERE user_id = ? AND failed_total < ? " +
        "AND EXISTS (SELECT 1 FROM auth_otp_state WHERE user_id = ? AND binding = ? AND expires_at > ? " +
        "AND (window_started_at IS NULL OR (window_started_at > ? AND attempts < ?) " +
        "OR (window_started_at <= ? AND auth_otp_budget.failed_total < ?)))",
      "UPDATE auth_otp_state SET attempts = CASE WHEN window_started_at > ? THEN attempts + 1 ELSE 1 END, " +
        "window_started_at = CASE WHEN window_started_at > ? THEN window_started_at ELSE ? END " +
        "WHERE user_id = ? AND binding = ? AND changes() > 0",
      "SELECT changes() AS spent, token, attempts, issued_at, expires_at, " +
        "(SELECT failed_total >= ? FROM auth_otp_budget WHERE user_id = ?) AS ceiling_reached " +
        "FROM auth_otp_state WHERE user_id = ? AND binding = ? AND expires_at > ?",
    ]);
    const key = convertUuidToBytes(fixedUserId);
    const lapsed = NOW - WINDOW_MS;
    expect(db.calls.map((call) => call.params)).toEqual([
      [key, CAP, key, fixedBinding, NOW, lapsed, 3, lapsed, AUTH_OTP_GUESS_CEILING],
      [lapsed, lapsed, NOW, key, fixedBinding],
      [AUTH_OTP_GUESS_CEILING, key, key, fixedBinding, NOW],
    ]);
  });

  it("reports a refused guess as no code, which is the budget and the expiry collapsed into one answer", async () => {
    const [client] = clientOf(() => []);
    expect(await createOtpStateStore(client).countAttempt(fixedUserId, NOW, BUDGET, fixedBinding)).toEqual({
      ok: true,
      data: { state: null, ceilingReached: false },
    });
  });

  it("clears the guess count and the lock only while the lock is the stamp given, recording locks-cleared where it did", async () => {
    const [client, db] = clientOf(() => [], { rowsWritten: () => 1 });
    expect(await createOtpStateStore(client).unlock(fixedUserId, 5_000, NOW)).toEqual({ ok: true, data: true });
    const key = convertUuidToBytes(fixedUserId);
    expect(db.calls.map((call, index) => ({ sql: normalized(call.sql), params: index === 1 ? eventParams(call.params) : call.params }))).toEqual([
      { sql: "UPDATE auth_otp_budget SET failed_total = 0, locked_at = NULL WHERE user_id = ? AND locked_at = ?", params: [key, 5_000] },
      { sql: securityEventText({ guard: "changes() > 0" }), params: ["event-id", key, "locks-cleared", "email-otp", null, NOW] },
    ]);
  });

  it("holds a read against the clock and the binding, so an expired code or another browser's is no code at all", async () => {
    const [client, db] = clientOf(() => []);
    expect(await createOtpStateStore(client).read(fixedUserId, NOW, fixedBinding)).toEqual({ ok: true, data: null });
    expect(normalized(db.calls[0]?.sql)).toBe(
      `SELECT ${SELECTED} ${JOINED} WHERE auth_otp_state.user_id = ? AND auth_otp_state.binding = ? AND auth_otp_state.expires_at > ? LIMIT 1`,
    );
    expect(db.calls[0]?.params).toEqual([convertUuidToBytes(fixedUserId), fixedBinding, NOW]);
  });

  it("reads the live code without spending a guess", async () => {
    const [client] = clientOf(() => [ROW]);
    const live = await createOtpStateStore(client).read(fixedUserId, NOW, fixedBinding);
    expect(live).toEqual({ ok: true, data: { token: STATE.token, attempts: 1, issuedAt: STATE.issuedAt, expiresAt: STATE.expiresAt } });
  });

  it("clears one identity's codes and budget by its own key", async () => {
    const [client, db] = clientOf(() => [], { rowsWritten: () => 1 });
    expect(await createOtpStateStore(client).clear(otherId, NOW, 3, NO_ORIGIN)).toEqual({ ok: true, data: null });
    expect(db.calls.map((call) => normalized(call.sql))).toEqual([
      "SELECT failed_total - 1 AS guesses FROM auth_otp_budget WHERE user_id = ?",
      securityEventText({ guard: "EXISTS (SELECT 1 FROM auth_otp_budget WHERE user_id = ? AND failed_total - 1 >= ?)" }),
      "DELETE FROM auth_otp_state WHERE user_id = ?",
      "DELETE FROM auth_otp_budget WHERE user_id = ?",
    ]);
    const key = convertUuidToBytes(otherId);
    expect(db.calls.map((call, index) => (index === 1 ? eventParams(call.params) : call.params))).toEqual([
      [key],
      ["event-id", key, "factor-guesses", "email-otp", null, NOW, key, 3],
      [key],
      [key],
    ]);
  });
});

describe("createOtpStateStore — discarding one named code", () => {
  it("names the token in both statements, and gives the cooldown back only where that code was the identity's last issue", async () => {
    const [client, db] = clientOf(() => [], { rowsWritten: () => 1 });
    expect(await createOtpStateStore(client).discard(fixedUserId, STATE.token)).toEqual({ ok: true, data: undefined });
    expect(db.calls.map((call) => normalized(call.sql))).toEqual([
      "UPDATE auth_otp_budget SET last_issued_at = 0 WHERE user_id = ? " +
        "AND last_issued_at = (SELECT issued_at FROM auth_otp_state WHERE user_id = ? AND token = ?)",
      "DELETE FROM auth_otp_state WHERE user_id = ? AND token = ?",
    ]);
    const key = convertUuidToBytes(fixedUserId);
    expect(db.calls.map((call) => call.params)).toEqual([
      [key, key, STATE.token],
      [key, STATE.token],
    ]);
  });

  it("reports success when the code was already replaced, since the rollback has nothing left to undo", async () => {
    const [client] = clientOf(() => [], { rowsWritten: () => 0 });
    expect(await createOtpStateStore(client).discard(fixedUserId, STATE.token)).toEqual({ ok: true, data: undefined });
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
    await sqlite.signUp(fixedUserId);
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  const bindingOf = (fill: number) => new Uint8Array(32).fill(fill);
  const codeAt = (token: string, issuedAt: number, ttlMs = TTL_MS): OtpState => ({ token, attempts: 0, issuedAt, expiresAt: issuedAt + ttlMs });
  const issue = async (token: string, at: number, binding: Uint8Array<ArrayBuffer>, maxPending = MAX_PENDING, ttlMs = TTL_MS) => {
    const outcome = await store.issue(fixedUserId, codeAt(token, at, ttlMs), COOLDOWN_MS, binding, { ...BUDGET, maxPending }, NO_ORIGIN);
    return outcome.ok ? outcome.data.status === "issued" : "unavailable";
  };
  const tokenRead = async (binding: Uint8Array<ArrayBuffer>, at: number) => {
    const found = await store.read(fixedUserId, at, binding);
    return found.ok ? (found.data?.token ?? null) : "unavailable";
  };
  const guess = async (binding: Uint8Array<ArrayBuffer>, at: number) => {
    const spent = await store.countAttempt(fixedUserId, at, BUDGET, binding);
    return spent.ok ? (spent.data.state?.attempts ?? null) : "unavailable";
  };
  const budget = async () =>
    sqlite.d1.rows<{ last_issued_at: number; failed_total: number }>("SELECT last_issued_at, failed_total FROM auth_otp_budget");
  const windows = async () =>
    sqlite.d1.rows<{ token: string; attempts: number; window_started_at: number | null }>(
      "SELECT token, attempts, window_started_at FROM auth_otp_state ORDER BY token",
    );
  const codes = async () => (await sqlite.d1.rows<{ token: string }>("SELECT token FROM auth_otp_state ORDER BY token")).map((row) => row.token);

  it("leaves the first browser's pending code readable and guessable when another browser asks once the cooldown has run", async () => {
    const [first, second] = [bindingOf(1), bindingOf(2)];
    const issued = [await issue("Zmlyc3Q", NOW, first), await issue("c2Vjb25k", NOW + COOLDOWN_MS, second)];
    const spent = await store.countAttempt(fixedUserId, NOW + COOLDOWN_MS, BUDGET, first);
    expect({
      issued,
      first: await tokenRead(first, NOW + COOLDOWN_MS),
      second: await tokenRead(second, NOW + COOLDOWN_MS),
      spentAgainst: spent.ok ? (spent.data.state?.token ?? null) : "unavailable",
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

  it("leaves the owner's code its own window when another browser spends every guess of its own", async () => {
    const [owner, attacker] = [bindingOf(1), bindingOf(2)];
    await issue("b3duZXI", NOW, owner);
    await issue("YXR0YWNr", NOW + COOLDOWN_MS, attacker);
    const spent: (number | null | string)[] = [];
    for (let round = 0; round <= MAX_ATTEMPTS; round++) spent.push(await guess(attacker, NOW + COOLDOWN_MS));
    expect({ spent, owner: await guess(owner, NOW + COOLDOWN_MS) }).toEqual({ spent: [1, 2, 3, null], owner: 1 });
  });

  it("admits a lone browser its own maxAttempts and holds the spent window shut until a full window has run from its first guess, not a millisecond less", async () => {
    await issue("Zmlyc3Q", NOW, bindingOf(1), MAX_PENDING, 2 * WINDOW_MS);
    const admitted: (number | null | string)[] = [];
    for (let round = 0; round <= MAX_ATTEMPTS; round++) admitted.push(await guess(bindingOf(1), NOW + round));
    expect({ admitted, shut: await guess(bindingOf(1), NOW + WINDOW_MS - 1), reopened: await guess(bindingOf(1), NOW + WINDOW_MS) }).toEqual({
      admitted: [1, 2, 3, null],
      shut: null,
      reopened: 1,
    });
  });

  it("keeps a live browser's spent window through a resend to that browser, and gives a new browser a window of its own", async () => {
    const [resent, fresh] = [bindingOf(1), bindingOf(2)];
    await issue("Zmlyc3Q", NOW, resent);
    await guess(resent, NOW);
    await guess(resent, NOW + 1);
    const resend = await issue("cmVzZW50", NOW + COOLDOWN_MS, resent);
    const newBrowser = await issue("ZnJlc2g", NOW + 2 * COOLDOWN_MS, fresh);
    const afterIssue = await windows();
    expect({
      resend,
      newBrowser,
      afterIssue,
      resentGuesses: [await guess(resent, NOW + 2 * COOLDOWN_MS), await guess(resent, NOW + 2 * COOLDOWN_MS)],
      freshGuess: await guess(fresh, NOW + 2 * COOLDOWN_MS),
    }).toEqual({
      resend: true,
      newBrowser: true,
      afterIssue: [
        { token: "ZnJlc2g", attempts: 0, window_started_at: null },
        { token: "cmVzZW50", attempts: 2, window_started_at: NOW },
      ],
      resentGuesses: [3, null],
      freshGuess: 1,
    });
  });

  it("counts every admitted guess from every browser in the account's failed_total, and no refused one", async () => {
    const [first, second, third] = [bindingOf(1), bindingOf(2), bindingOf(3)];
    for (const [index, binding] of [first, second, third].entries()) await issue(`YnJvd3Nlcg${index}`, NOW + index * COOLDOWN_MS, binding);
    const at = NOW + 2 * COOLDOWN_MS;
    const spent: (number | null | string)[] = [];
    const rounds: readonly (readonly [Uint8Array<ArrayBuffer>, number])[] = [
      [first, 2],
      [second, MAX_ATTEMPTS + 1],
      [third, 1],
    ];
    for (const [binding, count] of rounds) for (let round = 0; round < count; round++) spent.push(await guess(binding, at));
    expect({ spent, budget: await budget() }).toEqual({ spent: [1, 2, 1, 2, 3, null, 1], budget: [{ last_issued_at: at, failed_total: 6 }] });
  });

  it("spends a guess against a code until the instant it expires, and nothing from then on", async () => {
    await issue("Zmlyc3Q", NOW, bindingOf(1));
    const live = await guess(bindingOf(1), NOW + TTL_MS - 1);
    expect({ live, expired: await guess(bindingOf(1), NOW + TTL_MS), budget: await budget(), windows: await windows() }).toEqual({
      live: 1,
      expired: null,
      budget: [{ last_issued_at: NOW, failed_total: 1 }],
      windows: [{ token: "Zmlyc3Q", attempts: 1, window_started_at: NOW + TTL_MS - 1 }],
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
    const before = { budget: await budget(), windows: await windows() };
    expect({ refused: await guess(bindingOf(2), NOW), before, after: { budget: await budget(), windows: await windows() } }).toEqual({
      refused: null,
      before: { budget: [{ last_issued_at: NOW, failed_total: 1 }], windows: [{ token: "Zmlyc3Q", attempts: 1, window_started_at: NOW }] },
      after: { budget: [{ last_issued_at: NOW, failed_total: 1 }], windows: [{ token: "Zmlyc3Q", attempts: 1, window_started_at: NOW }] },
    });
  });

  it("admits exactly one of many parallel issues from different browsers at one instant, since the cooldown is the budget write's own condition", async () => {
    const outcomes = await Promise.all(Array.from({ length: 8 }, (_, index) => issue(`cGFy${index}`, NOW, bindingOf(index + 1))));
    expect({ admitted: outcomes.filter((outcome) => outcome === true).length, codes: (await codes()).length }).toEqual({ admitted: 1, codes: 1 });
  });

  it("discards only the named code and its window so a racing sent one survives, gives the cooldown back only for the last issue, and keeps the account's guess count", async () => {
    const [first, second] = [bindingOf(1), bindingOf(2)];
    await issue("Zmlyc3Q", NOW, first);
    await guess(first, NOW);
    await issue("c2Vjb25k", NOW + COOLDOWN_MS, second);
    await store.discard(fixedUserId, "Zmlyc3Q");
    const older = { codes: await codes(), budget: await budget() };
    await store.discard(fixedUserId, "c2Vjb25k");
    expect({ older, latest: { codes: await codes(), budget: await budget() } }).toEqual({
      older: { codes: ["c2Vjb25k"], budget: [{ last_issued_at: NOW + COOLDOWN_MS, failed_total: 1 }] },
      latest: { codes: [], budget: [{ last_issued_at: 0, failed_total: 1 }] },
    });
  });

  it("clears every browser's code and the budget, so the next issue is admitted at once with a fresh window", async () => {
    await issue("Zmlyc3Q", NOW, bindingOf(1));
    await issue("c2Vjb25k", NOW + COOLDOWN_MS, bindingOf(2));
    await guess(bindingOf(1), NOW + COOLDOWN_MS);
    await store.clear(fixedUserId, NOW, 3, NO_ORIGIN);
    const cleared = { codes: await codes(), budget: await budget() };
    const again = await issue("YWdhaW4", NOW + COOLDOWN_MS, bindingOf(1));
    expect({ cleared, again, budget: await budget(), windows: await windows() }).toEqual({
      cleared: { codes: [], budget: [] },
      again: true,
      budget: [{ last_issued_at: NOW + COOLDOWN_MS, failed_total: 0 }],
      windows: [{ token: "YWdhaW4", attempts: 0, window_started_at: null }],
    });
  });

  it("refuses a binding that is not 32 bytes as invalid, and a code with no binding at all", async () => {
    const outcomes = [];
    for (const length of [31, 33]) {
      const refused = await store.issue(fixedUserId, STATE, COOLDOWN_MS, new Uint8Array(length), BUDGET, NO_ORIGIN);
      outcomes.push(refused.ok ? refused : `${refused.error.code} ${refused.error.operation}`);
    }
    const unbound = await sqlite.d1.binding
      .prepare("INSERT INTO auth_otp_state (user_id, token, issued_at, expires_at) VALUES (?, 'otp', 1, 2)")
      .bind(convertUuidToBytes(fixedUserId))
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
    const refused = await store.issue(otherId, STATE, COOLDOWN_MS, fixedBinding, BUDGET, NO_ORIGIN);
    expect(refused.ok ? refused : `${refused.error.code} ${refused.error.operation}`).toBe("reference otpState.issue");
  });
});

describe("createOtpStateStore — the guess ceiling, against SQLite on a fake clock", () => {
  const CODE_TTL_MS = 600_000;
  let sqlite: AuthSqlite;
  let store: OtpStateStore;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
    store = createOtpStateStore(sqlite.client);
  });

  beforeEach(async () => {
    await sqlite.d1.reset();
    await sqlite.signUp(fixedUserId);
    await sqlite.signUp(otherId);
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  const issueAt = async (userId: string, at: number, origin: { readonly sessionTokenHash: Uint8Array<ArrayBuffer> | null } = NO_ORIGIN) => {
    const outcome = await store.issue(
      userId,
      { token: `dG9r${at}`, attempts: 0, issuedAt: at, expiresAt: at + CODE_TTL_MS },
      COOLDOWN_MS,
      fixedBinding,
      BUDGET,
      origin,
    );
    return outcome.ok ? outcome.data : "unavailable";
  };
  const guessAt = async (at: number, userId = fixedUserId) => {
    const spent = await store.countAttempt(userId, at, BUDGET, fixedBinding);
    return spent.ok ? spent.data : "unavailable";
  };
  const budgetOf = (userId: string) =>
    sqlite.d1.binding
      .prepare("SELECT last_issued_at, failed_total, locked_at FROM auth_otp_budget WHERE user_id = ?")
      .bind(convertUuidToBytes(userId))
      .first<{ last_issued_at: number; failed_total: number; locked_at: number | null }>();
  const eventsOf = (userId: string, type: string) =>
    sqlite.d1.binding
      .prepare("SELECT factor_kind, session_id, admin_id, at FROM auth_security_events WHERE user_id = ? AND type = ?")
      .bind(convertUuidToBytes(userId), type)
      .all<{ factor_kind: string | null; session_id: ArrayLike<number> | null; admin_id: unknown; at: number }>()
      .then((found) => found.results.map((row) => ({ ...row, session_id: row.session_id === null ? null : Array.from(row.session_id) })));
  const codeRows = async (userId: string) =>
    (
      await sqlite.d1.binding
        .prepare("SELECT COUNT(*) AS held FROM auth_otp_state WHERE user_id = ?")
        .bind(convertUuidToBytes(userId))
        .first<{ held: number }>()
    )?.held;
  const spendAdmitted = async (count: number, userId = fixedUserId): Promise<{ readonly admitted: number; readonly next: number }> => {
    let admitted = 0;
    let window = 0;
    const lastWindow = count;
    while (admitted < count && window <= lastWindow) {
      const opened = NOW + window * WINDOW_MS;
      await issueAt(userId, opened);
      for (let guess = 0; guess < BUDGET.maxAttempts && admitted < count; guess++) {
        const spent = await guessAt(opened + guess, userId);
        if (spent !== "unavailable" && spent.state !== null) admitted++;
      }
      window++;
    }
    return { admitted, next: NOW + window * WINDOW_MS };
  };
  const lock = async (userId = fixedUserId): Promise<number> => {
    const { next } = await spendAdmitted(AUTH_OTP_GUESS_CEILING, userId);
    await issueAt(userId, next);
    return next;
  };

  it("admits every one of thirty wrong guesses across ten windows and their reissues, then the next request locks with its own stamp and writes no code", async () => {
    const { admitted, next } = await spendAdmitted(AUTH_OTP_GUESS_CEILING);
    const atCeiling = await budgetOf(fixedUserId);
    const claimed = await issueAt(fixedUserId, next);
    expect({
      admitted,
      failed: atCeiling?.failed_total,
      unlocked: atCeiling?.locked_at,
      claimed,
      after: await budgetOf(fixedUserId),
      codes: await codeRows(fixedUserId),
    }).toEqual({
      admitted: AUTH_OTP_GUESS_CEILING,
      failed: AUTH_OTP_GUESS_CEILING,
      unlocked: null,
      claimed: { status: "locked", lockedAt: next },
      after: expect.objectContaining({ failed_total: AUTH_OTP_GUESS_CEILING, locked_at: next }),
      codes: 0,
    });
  });

  it("admits the thirtieth guess after twenty-nine, so the ceiling is not reached one guess early", async () => {
    const { next } = await spendAdmitted(AUTH_OTP_GUESS_CEILING - 1);
    const before = (await budgetOf(fixedUserId))?.failed_total;
    await issueAt(fixedUserId, next);
    const thirtieth = await guessAt(next);
    expect({ before, admitted: thirtieth !== "unavailable" && thirtieth.state !== null, after: await budgetOf(fixedUserId) }).toEqual({
      before: AUTH_OTP_GUESS_CEILING - 1,
      admitted: true,
      after: expect.objectContaining({ failed_total: AUTH_OTP_GUESS_CEILING, locked_at: null }),
    });
  });

  it("adds nothing to the count for a guess the window refuses", async () => {
    await issueAt(fixedUserId, NOW);
    for (let guess = 0; guess < BUDGET.maxAttempts; guess++) await guessAt(NOW + guess);
    const refused = await guessAt(NOW + BUDGET.maxAttempts);
    expect({ refused, budget: await budgetOf(fixedUserId) }).toEqual({
      refused: { state: null, ceilingReached: false },
      budget: expect.objectContaining({ failed_total: BUDGET.maxAttempts, locked_at: null }),
    });
  });

  it("records exactly one otp-locked event for many parallel requests at the ceiling, naming the session the locking request came from", async () => {
    const keep = new Uint8Array(32).fill(9);
    await sqlite.d1.binding
      .prepare("INSERT INTO auth_sessions (id, token_hash, user_id, signed_in_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(convertUuidToBytes(otherId), keep, convertUuidToBytes(fixedUserId), NOW, NOW, NOW + 86_400_000)
      .run();
    await issueAt(fixedUserId, NOW);
    await sqlite.d1.binding
      .prepare("UPDATE auth_otp_budget SET failed_total = ? WHERE user_id = ?")
      .bind(AUTH_OTP_GUESS_CEILING, convertUuidToBytes(fixedUserId))
      .run();
    const at = NOW + COOLDOWN_MS;
    const outcomes = await Promise.all(Array.from({ length: 8 }, () => issueAt(fixedUserId, at, { sessionTokenHash: keep })));
    const locked = outcomes.filter((outcome) => outcome !== "unavailable" && outcome.status === "locked");
    expect({ locked, events: await eventsOf(fixedUserId, "otp-locked"), stamp: (await budgetOf(fixedUserId))?.locked_at }).toEqual({
      locked: [{ status: "locked", lockedAt: at }],
      events: [{ factor_kind: "email-otp", session_id: Array.from(convertUuidToBytes(otherId)), admin_id: null, at }],
      stamp: at,
    });
  });

  describe("a request at the ceiling", () => {
    const bindingOf = (fill: number) => new Uint8Array(32).fill(fill);
    const issueFrom = async (
      binding: Uint8Array<ArrayBuffer>,
      at: number,
      token = `dG9r${at}`,
      origin: { readonly sessionTokenHash: Uint8Array<ArrayBuffer> | null } = NO_ORIGIN,
    ) => {
      const outcome = await store.issue(
        fixedUserId,
        { token, attempts: 0, issuedAt: at, expiresAt: at + CODE_TTL_MS },
        COOLDOWN_MS,
        binding,
        BUDGET,
        origin,
      );
      return outcome.ok ? outcome.data : "unavailable";
    };
    const guessFrom = async (binding: Uint8Array<ArrayBuffer>, at: number) => {
      const spent = await store.countAttempt(fixedUserId, at, BUDGET, binding);
      return spent.ok ? (spent.data.state?.attempts ?? null) : "unavailable";
    };
    const setCount = (failed: number) =>
      sqlite.d1.binding
        .prepare("UPDATE auth_otp_budget SET failed_total = ? WHERE user_id = ?")
        .bind(failed, convertUuidToBytes(fixedUserId))
        .run();
    const windowsOf = () =>
      sqlite.d1.rows<{ token: string; attempts: number; window_started_at: number | null }>(
        "SELECT token, attempts, window_started_at FROM auth_otp_state ORDER BY token",
      );

    it("locks on the first request from a new browser once the cooldown has run, stamping its instant, writing it no code and recording one otp-locked naming the requesting session", async () => {
      const [sessionId, keep] = [convertUuidToBytes(generateUuidv7()), new Uint8Array(32).fill(9)];
      await sqlite.d1.binding
        .prepare("INSERT INTO auth_sessions (id, token_hash, user_id, signed_in_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(sessionId, keep, convertUuidToBytes(fixedUserId), NOW, NOW, NOW + 86_400_000)
        .run();
      await issueFrom(bindingOf(1), NOW, "b3duZXI");
      await setCount(AUTH_OTP_GUESS_CEILING);
      const at = NOW + COOLDOWN_MS;
      const claimed = await issueFrom(bindingOf(2), at, "bmV3", { sessionTokenHash: keep });
      expect({
        claimed,
        tokens: (await windowsOf()).map((row) => row.token),
        events: await eventsOf(fixedUserId, "otp-locked"),
        budget: await budgetOf(fixedUserId),
      }).toEqual({
        claimed: { status: "locked", lockedAt: at },
        tokens: ["b3duZXI"],
        events: [{ factor_kind: "email-otp", session_id: Array.from(sessionId), admin_id: null, at }],
        budget: { last_issued_at: at, failed_total: AUTH_OTP_GUESS_CEILING, locked_at: at },
      });
    });

    it("answers a resend to a live browser as locked too, leaving that browser's live code as it was", async () => {
      await issueFrom(bindingOf(1), NOW, "b3duZXI");
      await setCount(AUTH_OTP_GUESS_CEILING);
      const resend = await issueFrom(bindingOf(1), NOW + COOLDOWN_MS, "cmVzZW50");
      const live = await store.read(fixedUserId, NOW + COOLDOWN_MS, bindingOf(1));
      expect({ resend, live: live.ok ? live.data?.token : "unavailable" }).toEqual({
        resend: { status: "locked", lockedAt: NOW + COOLDOWN_MS },
        live: "b3duZXI",
      });
    });

    const edges = [
      {
        name: "issues a new browser's code one guess below the ceiling, and stamps nothing",
        failed: AUTH_OTP_GUESS_CEILING - 1,
        at: NOW + COOLDOWN_MS,
        expected: { claimed: { status: "issued" }, codes: 2, stamp: null, events: 0 },
      },
      {
        name: "refuses a request at the ceiling a millisecond inside the cooldown, and stamps nothing",
        failed: AUTH_OTP_GUESS_CEILING,
        at: NOW + COOLDOWN_MS - 1,
        expected: { claimed: { status: "refused" }, codes: 1, stamp: null, events: 0 },
      },
      {
        name: "locks a request at the ceiling the instant the cooldown has run",
        failed: AUTH_OTP_GUESS_CEILING,
        at: NOW + COOLDOWN_MS,
        expected: { claimed: { status: "locked", lockedAt: NOW + COOLDOWN_MS }, codes: 1, stamp: NOW + COOLDOWN_MS, events: 1 },
      },
    ] as const;

    for (const { name, failed, at, expected } of edges) {
      it(name, async () => {
        await issueFrom(bindingOf(1), NOW);
        await setCount(failed);
        const claimed = await issueFrom(bindingOf(2), at);
        expect({
          claimed,
          codes: (await windowsOf()).length,
          stamp: (await budgetOf(fixedUserId))?.locked_at,
          events: (await eventsOf(fixedUserId, "otp-locked")).length,
        }).toEqual(expected);
      });
    }

    it("admits a live browser's guesses within its own window while the account is locked, leaving the stamp as it was", async () => {
      await issueFrom(bindingOf(1), NOW);
      await setCount(AUTH_OTP_GUESS_CEILING);
      const lockedAt = NOW + COOLDOWN_MS;
      const claimed = await issueFrom(bindingOf(2), lockedAt);
      const spent: (number | null | string)[] = [];
      for (let round = 0; round <= BUDGET.maxAttempts; round++) spent.push(await guessFrom(bindingOf(1), lockedAt + round));
      expect({ claimed, spent, budget: await budgetOf(fixedUserId) }).toEqual({
        claimed: { status: "locked", lockedAt },
        spent: [1, 2, 3, null],
        budget: { last_issued_at: lockedAt, failed_total: AUTH_OTP_GUESS_CEILING + 3, locked_at: lockedAt },
      });
    });

    it("admits the guess that brings the count to the cap of 48, one window above what the five live codes the pending cap allows can spend, and refuses the next though its window has room", async () => {
      await issueFrom(bindingOf(1), NOW, "Zmlyc3Q");
      await setCount(47);
      const spent = [await guessFrom(bindingOf(1), NOW), await guessFrom(bindingOf(1), NOW + 1)];
      expect({ spent, failed: (await budgetOf(fixedUserId))?.failed_total, windows: await windowsOf() }).toEqual({
        spent: [1, null],
        failed: 48,
        windows: [{ token: "Zmlyc3Q", attempts: 1, window_started_at: NOW }],
      });
    });

    const SHORT_WINDOW: AuthOtpGuessBudget = { ...BUDGET, windowMs: COOLDOWN_MS };
    const guessShort = async (binding: Uint8Array<ArrayBuffer>, at: number) => {
      const spent = await store.countAttempt(fixedUserId, at, SHORT_WINDOW, binding);
      return spent.ok ? (spent.data.state?.attempts ?? null) : "unavailable";
    };

    it("opens no new window on a live code past the ceiling, so every other browser the pending cap admits, guessing across lapsed windows, leaves the owner's code all its guesses under the cap", async () => {
      const owner = bindingOf(10);
      const attackers = Array.from({ length: MAX_PENDING - 1 }, (_, index) => bindingOf(index + 1));
      await issueFrom(owner, NOW, "b3duZXI");
      for (const [index, binding] of attackers.entries()) await issueFrom(binding, NOW + (index + 1) * COOLDOWN_MS);
      const opened = NOW + attackers.length * COOLDOWN_MS;
      await setCount(AUTH_OTP_GUESS_CEILING - attackers.length);
      const lapses: (number | null | string)[][] = [];
      for (const lapse of [0, 1, 2]) {
        const spent: (number | null | string)[] = [];
        for (const binding of attackers)
          for (let guess = 0; guess < BUDGET.maxAttempts; guess++) spent.push(await guessShort(binding, opened + lapse * COOLDOWN_MS + guess));
        lapses.push(spent);
      }
      const ownerAt = opened + 3 * COOLDOWN_MS;
      const ownerSpent: (number | null | string)[] = [];
      for (let guess = 0; guess < BUDGET.maxAttempts; guess++) ownerSpent.push(await guessShort(owner, ownerAt + guess));
      expect({ lapses, ownerSpent, failed: (await budgetOf(fixedUserId))?.failed_total }).toEqual({
        lapses: [attackers.flatMap(() => [1, 2, 3]), attackers.flatMap(() => [null, null, null]), attackers.flatMap(() => [null, null, null])],
        ownerSpent: [1, 2, 3],
        failed: AUTH_OTP_GUESS_CEILING + (attackers.length + 1) * BUDGET.maxAttempts - attackers.length,
      });
    });

    it("renews a lapsed window below the ceiling, the renewing guess included, and refuses the next renewal at the ceiling as the ceiling's", async () => {
      await issueFrom(bindingOf(1), NOW);
      for (let guess = 0; guess < BUDGET.maxAttempts; guess++) await guessShort(bindingOf(1), NOW + guess);
      await setCount(AUTH_OTP_GUESS_CEILING - 1);
      const renewed = await guessShort(bindingOf(1), NOW + COOLDOWN_MS);
      const inWindow = await guessShort(bindingOf(1), NOW + COOLDOWN_MS + 1);
      const refused = await store.countAttempt(fixedUserId, NOW + 2 * COOLDOWN_MS + 1, SHORT_WINDOW, bindingOf(1));
      expect({ renewed, inWindow, refused, failed: (await budgetOf(fixedUserId))?.failed_total }).toEqual({
        renewed: 1,
        inWindow: 2,
        refused: { ok: true, data: { state: null, ceilingReached: true } },
        failed: AUTH_OTP_GUESS_CEILING + 1,
      });
    });

    it("never stamps the lock nor records otp-locked from a guess, even guesses carrying the count past the ceiling", async () => {
      await issueFrom(bindingOf(1), NOW);
      await setCount(AUTH_OTP_GUESS_CEILING - 1);
      const spent: (number | null | string)[] = [];
      for (let round = 0; round < BUDGET.maxAttempts; round++) spent.push(await guessFrom(bindingOf(1), NOW + round));
      expect({ spent, budget: await budgetOf(fixedUserId), events: await eventsOf(fixedUserId, "otp-locked") }).toEqual({
        spent: [1, 2, 3],
        budget: { last_issued_at: NOW, failed_total: AUTH_OTP_GUESS_CEILING + 2, locked_at: null },
        events: [],
      });
    });

    it("leaves every browser's guess window as it was through an unlock, which clears only the count and the stamp", async () => {
      await issueFrom(bindingOf(1), NOW, "Zmlyc3Q");
      await guessFrom(bindingOf(1), NOW);
      await guessFrom(bindingOf(1), NOW + 1);
      await issueFrom(bindingOf(2), NOW + COOLDOWN_MS, "c2Vjb25k");
      await guessFrom(bindingOf(2), NOW + COOLDOWN_MS);
      await setCount(AUTH_OTP_GUESS_CEILING);
      const lockedAt = NOW + 2 * COOLDOWN_MS;
      const claimed = await issueFrom(bindingOf(3), lockedAt);
      const unlocked = await store.unlock(fixedUserId, lockedAt, lockedAt + 1);
      expect({ claimed, unlocked, windows: await windowsOf(), budget: await budgetOf(fixedUserId) }).toEqual({
        claimed: { status: "locked", lockedAt },
        unlocked: { ok: true, data: true },
        windows: [
          { token: "Zmlyc3Q", attempts: 2, window_started_at: NOW },
          { token: "c2Vjb25k", attempts: 1, window_started_at: NOW + COOLDOWN_MS },
        ],
        budget: { last_issued_at: lockedAt, failed_total: 0, locked_at: null },
      });
    });
  });

  it("holds the lock past every window, writing no code, and claims the cooldown so the link goes out once per cooldown", async () => {
    const lockedAt = await lock();
    const guesses = [];
    for (const later of [WINDOW_MS, 86_400_000, 30 * 86_400_000]) guesses.push(await guessAt(lockedAt + later));
    const reissues = [
      await issueAt(fixedUserId, lockedAt + 30 * 86_400_000 + 1),
      await issueAt(fixedUserId, lockedAt + 30 * 86_400_000 + 2),
      await issueAt(fixedUserId, lockedAt + 30 * 86_400_000 + 1 + COOLDOWN_MS),
    ];
    const refused = { state: null, ceilingReached: false };
    expect({ guesses, reissues, failed: (await budgetOf(fixedUserId))?.failed_total, codes: await codeRows(fixedUserId) }).toEqual({
      guesses: [refused, refused, refused],
      reissues: [{ status: "locked", lockedAt }, { status: "refused" }, { status: "locked", lockedAt }],
      failed: AUTH_OTP_GUESS_CEILING,
      codes: 0,
    });
  });

  it("records one factor-guesses row when the clear follows at least the floor of wrong guesses, answers their count and still drops the budget", async () => {
    const { next } = await spendAdmitted(5);
    const cleared = await store.clear(fixedUserId, next, 3, NO_ORIGIN);
    expect({
      cleared,
      events: await eventsOf(fixedUserId, "factor-guesses"),
      budget: await budgetOf(fixedUserId),
      reissued: await issueAt(fixedUserId, next),
      fresh: await budgetOf(fixedUserId),
    }).toEqual({
      cleared: { ok: true, data: 4 },
      events: [{ factor_kind: "email-otp", session_id: null, admin_id: null, at: next }],
      budget: null,
      reissued: { status: "issued" },
      fresh: expect.objectContaining({ failed_total: 0, locked_at: null }),
    });
  });

  it("records at exactly the floor of wrong guesses and not one below it", async () => {
    const atFloor = await spendAdmitted(4);
    const recorded = await store.clear(fixedUserId, atFloor.next, 3, NO_ORIGIN);
    const below = await spendAdmitted(3);
    const unrecorded = await store.clear(fixedUserId, below.next + 1, 3, NO_ORIGIN);
    expect({ recorded, unrecorded, events: (await eventsOf(fixedUserId, "factor-guesses")).map((event) => event.at) }).toEqual({
      recorded: { ok: true, data: 3 },
      unrecorded: { ok: true, data: null },
      events: [atFloor.next],
    });
  });

  it("records nothing and answers no count for a clear with no budget row", async () => {
    expect({ cleared: await store.clear(fixedUserId, NOW, 3, NO_ORIGIN), events: await eventsOf(fixedUserId, "factor-guesses") }).toEqual({
      cleared: { ok: true, data: null },
      events: [],
    });
  });

  it("lets a correct code's clear lift the lock, so the next issue writes a code", async () => {
    const lockedAt = await lock();
    await store.clear(fixedUserId, NOW, 3, NO_ORIGIN);
    expect({ budget: await budgetOf(fixedUserId), next: await issueAt(fixedUserId, lockedAt + COOLDOWN_MS) }).toEqual({
      budget: null,
      next: { status: "issued" },
    });
  });

  it("unlocks only for the stamp the lock carries, clearing the count and the lock and recording locks-cleared once, and leaves the cooldown alone", async () => {
    const lockedAt = await lock();
    const window = await budgetOf(fixedUserId);
    const wrong = await store.unlock(fixedUserId, lockedAt - 1, lockedAt + 10);
    const unchanged = await budgetOf(fixedUserId);
    const right = await store.unlock(fixedUserId, lockedAt, lockedAt + 20);
    const again = await store.unlock(fixedUserId, lockedAt, lockedAt + 30);
    expect({
      wrong,
      unchanged,
      right,
      again,
      after: await budgetOf(fixedUserId),
      events: await eventsOf(fixedUserId, "locks-cleared"),
      next: await issueAt(fixedUserId, lockedAt + COOLDOWN_MS),
    }).toEqual({
      wrong: { ok: true, data: false },
      unchanged: window,
      right: { ok: true, data: true },
      again: { ok: true, data: false },
      after: { ...window, failed_total: 0, locked_at: null },
      events: [{ factor_kind: "email-otp", session_id: null, admin_id: null, at: lockedAt + 20 }],
      next: { status: "issued" },
    });
  });

  it("leaves the count and the lock as they were when a code is discarded, locked or not", async () => {
    const { next } = await spendAdmitted(12);
    await issueAt(fixedUserId, next);
    const partway = await budgetOf(fixedUserId);
    await store.discard(fixedUserId, `dG9r${next}`);
    const afterPartway = await budgetOf(fixedUserId);
    await sqlite.d1.reset();
    await sqlite.signUp(fixedUserId);
    await lock();
    const locked = await budgetOf(fixedUserId);
    await store.discard(fixedUserId, "anything");
    expect({
      partway: [partway?.failed_total, partway?.locked_at],
      afterPartway: [afterPartway?.failed_total, afterPartway?.locked_at],
      locked: [locked?.failed_total, typeof locked?.locked_at],
      afterLocked: await budgetOf(fixedUserId),
    }).toEqual({ partway: [12, null], afterPartway: [12, null], locked: [AUTH_OTP_GUESS_CEILING, "number"], afterLocked: locked });
  });

  it("leaves another account's budget row exactly as it was through a lock, an unlock, a clear and an administrator's reset", async () => {
    await issueAt(otherId, NOW);
    await guessAt(NOW + 1, otherId);
    const other = await budgetOf(otherId);
    const lockedAt = await lock();
    await store.unlock(fixedUserId, lockedAt, lockedAt + 1);
    await lock();
    await store.clear(fixedUserId, NOW, 3, NO_ORIGIN);
    await createAdminUserStore(sqlite.client).resetFactors({ id: fixedUserId, at: NOW, adminId: otherId });
    expect({ other: await budgetOf(otherId), events: await eventsOf(otherId, "otp-locked") }).toEqual({ other, events: [] });
  });
});

describe("createOtpStateStore — failures", () => {
  it("surfaces every backend failure as an AuthStoreError, never as a thrown error", async () => {
    const [client] = clientOf(() => [], { failOn: () => new Error("D1 unreachable") });
    const store = createOtpStateStore(client);
    const outcomes = [
      ["otpState.issue", await store.issue(fixedUserId, STATE, COOLDOWN_MS, fixedBinding, BUDGET, NO_ORIGIN)],
      ["otpState.countAttempt", await store.countAttempt(fixedUserId, NOW, BUDGET, fixedBinding)],
      ["otpState.read", await store.read(fixedUserId, NOW, fixedBinding)],
      ["otpState.discard", await store.discard(fixedUserId, STATE.token)],
      ["otpState.clear", await store.clear(fixedUserId, NOW, 3, NO_ORIGIN)],
      ["otpState.unlock", await store.unlock(fixedUserId, NOW, NOW)],
    ] as const;

    for (const [operation, outcome] of outcomes) {
      expect(`${operation}: ${outcome.ok}`).toBe(`${operation}: false`);
      if (outcome.ok) continue;
      expect(outcome.error).toBeInstanceOf(AuthStoreError);
      expect(`${outcome.error.code} ${outcome.error.operation}`).toBe(`unavailable ${operation}`);
    }
  });
});
