import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";

import { bytesToHex } from "../../crypto/primitives/bytes";
import { sha256 } from "../../crypto/primitives/digest";
import { createLogger } from "../../logging/logger";
import type { LogRecord } from "../../logging/types";
import { err, ok } from "../../result/result";
import { generateUuidv7 } from "../../storage/db/uuid";
import { lateLandingLogger } from "../../testing/logs";
import { AuthStoreError } from "../errors";
import { redactSigninReason } from "../flows/signin";
import { importAuthKeyRing } from "../keys/ring";
import { encodeAuthToken } from "../keys/token";
import { createOtpStateStore } from "../stores/otp-state";
import { openAuthSqlite } from "../stores/schema.fixture";
import type { AuthSqlite } from "../stores/schema.fixture";
import type { AuthMessage, AuthNotifier, AuthOtpGuessBudget, NonceStore, OtpState, OtpStateStore } from "../types";
import { createEmailOtpFactor } from "./email-otp";
import { decodeAuthOtpUnlockToken } from "./email-otp-unlock";
import { createFakeFactorCaller, installTimingProbe } from "./factors.fixture";
import type { TimingProbeHandle } from "./factors.fixture";

const SECRET = "17bd3b2b6521b7cfde60fad521de43d2860704680c51641152e6e05aa786d162";
const fixedUserId = generateUuidv7();
const NOW = 1_760_000_000_000;
import {
  AUTH_OTP_COOLDOWN_MS,
  AUTH_OTP_GUESS_CEILING,
  AUTH_OTP_GUESS_WINDOW_MS,
  AUTH_OTP_MAX_ATTEMPTS,
  AUTH_OTP_MAX_PENDING,
  AUTH_OTP_TTL_MS,
  AUTH_OTP_UNLOCK_TTL_MS,
} from "../config";

const TTL_MS = AUTH_OTP_TTL_MS;
const COOLDOWN_MS = 60_000;
const bindingA = await sha256("browser-a");
const UNLOCK_URL = "https://app.test/auth/unlock?token=";
const OTP_BUDGET: AuthOtpGuessBudget = {
  maxAttempts: AUTH_OTP_MAX_ATTEMPTS,
  windowMs: AUTH_OTP_GUESS_WINDOW_MS,
  ceiling: AUTH_OTP_GUESS_CEILING,
  maxPending: AUTH_OTP_MAX_PENDING,
};

function recordingNotifier(): AuthNotifier & { sent: AuthMessage[] } {
  const sent: AuthMessage[] = [];
  return { sent, send: (message) => Promise.resolve(sent.push(message)).then(() => ({ ok: true as const, data: undefined })) };
}

function memoryNonces(): NonceStore {
  const seen = new Set<string>();
  return {
    markConsumed(key) {
      const fresh = !seen.has(key);
      seen.add(key);
      return Promise.resolve(ok(fresh));
    },
  };
}

function memoryOtpState(): OtpStateStore {
  type HeldCode = OtpState & { readonly windowStartedAt: number | null };
  const codes = new Map<string, Map<string, HeldCode>>();
  const budgets = new Map<string, { lastIssuedAt: number; failedTotal: number; lockedAt: number | null }>();
  const codesOf = (userId: string) => codes.get(userId) ?? codes.set(userId, new Map()).get(userId) ?? new Map<string, HeldCode>();
  const live = (userId: string, at: number, binding: Uint8Array) => {
    const code = codes.get(userId)?.get(bytesToHex(binding));
    const budget = budgets.get(userId);
    return code && budget && code.expiresAt > at ? { code, budget } : undefined;
  };
  const shown = ({ token, attempts, issuedAt, expiresAt }: HeldCode): OtpState => ({ token, attempts, issuedAt, expiresAt });
  return {
    issue(userId, state, cooldownMs, binding, { ceiling, maxPending }) {
      const held = codesOf(userId);
      for (const [key, code] of held) if (code.expiresAt <= state.issuedAt) held.delete(key);
      const others = [...held.keys()].filter((key) => key !== bytesToHex(binding)).length;
      const budget = budgets.get(userId);
      if (others >= maxPending || (budget && budget.lastIssuedAt > state.issuedAt - cooldownMs))
        return Promise.resolve(ok({ status: "refused" as const }));
      const atCeiling = budget !== undefined && budget.failedTotal >= ceiling;
      const lockedAt = budget?.lockedAt ?? (atCeiling ? state.issuedAt : null);
      budgets.set(userId, { lastIssuedAt: state.issuedAt, failedTotal: budget?.failedTotal ?? 0, lockedAt });
      if (lockedAt !== null) return Promise.resolve(ok({ status: "locked" as const, lockedAt }));
      const prior = held.get(bytesToHex(binding));
      held.set(bytesToHex(binding), { ...state, attempts: prior?.attempts ?? 0, windowStartedAt: prior?.windowStartedAt ?? null });
      return Promise.resolve(ok({ status: "issued" as const }));
    },
    countAttempt(userId, at, { maxAttempts, windowMs, ceiling, maxPending }, binding) {
      const found = live(userId, at, binding);
      if (!found) return Promise.resolve(ok({ state: null, ceilingReached: false }));
      const { code, budget } = found;
      const open = code.windowStartedAt !== null && code.windowStartedAt > at - windowMs;
      const cap = ceiling + (maxPending + 1) * maxAttempts;
      const renewing = !open && code.windowStartedAt !== null;
      if (budget.failedTotal >= cap || (open && code.attempts >= maxAttempts) || (renewing && budget.failedTotal >= ceiling))
        return Promise.resolve(ok({ state: null, ceilingReached: budget.failedTotal >= ceiling }));
      budgets.set(userId, { ...budget, failedTotal: budget.failedTotal + 1 });
      const spent = open ? { ...code, attempts: code.attempts + 1 } : { ...code, attempts: 1, windowStartedAt: at };
      codesOf(userId).set(bytesToHex(binding), spent);
      return Promise.resolve(ok({ state: shown(spent), ceilingReached: false }));
    },
    read(userId, at, binding) {
      const found = live(userId, at, binding);
      return Promise.resolve(ok(found ? shown(found.code) : null));
    },
    discard(userId, token) {
      const held = codes.get(userId);
      const budget = budgets.get(userId);
      for (const [key, code] of held ?? []) {
        if (code.token !== token) continue;
        if (budget?.lastIssuedAt === code.issuedAt) budgets.set(userId, { ...budget, lastIssuedAt: 0 });
        held?.delete(key);
      }
      return Promise.resolve(ok());
    },
    clear(userId, _at, guessFloor) {
      const wrong = (budgets.get(userId)?.failedTotal ?? 0) - 1;
      codes.delete(userId);
      budgets.delete(userId);
      return Promise.resolve(ok(wrong >= guessFloor ? wrong : null));
    },
    unlock(userId, lockedAt) {
      const budget = budgets.get(userId);
      if (budget?.lockedAt !== lockedAt) return Promise.resolve(ok(false));
      budgets.set(userId, { ...budget, failedTotal: 0, lockedAt: null });
      return Promise.resolve(ok(true));
    },
  };
}

function capturingLogger() {
  const records: { level: string; message: string; data: Record<string, unknown> | undefined }[] = [];
  const logger = createLogger("auth/factors", {
    channels: [{ write: (record: LogRecord) => void records.push({ level: record.level, message: record.message, data: record.data }) }],
  });
  return { logger, records };
}

async function harness(overrides: Partial<Parameters<typeof createEmailOtpFactor>[0]> = {}) {
  const keys = await importAuthKeyRing([SECRET]);
  const state = memoryOtpState();
  const nonces = memoryNonces();
  const notifier = recordingNotifier();
  const { logger, records } = capturingLogger();
  const factor = createEmailOtpFactor({
    keys,
    state,
    nonces,
    notifier,
    address: () => ok("aurora@example.test"),
    logger,
    unlockUrl: (token) => `${UNLOCK_URL}${token}`,
    ...overrides,
  });
  return { factor, keys, state, nonces, notifier, records };
}

function lastCode(notifier: { sent: AuthMessage[] }): string {
  const message = notifier.sent.at(-1);
  if (message?.kind !== "otp") throw new Error("no code was sent");
  return message.code;
}

describe("createEmailOtpFactor — the contract", () => {
  it("declares itself implicit and step-up capable", async () => {
    const { factor } = await harness();
    expect(factor.kind).toBe("email-otp");
    expect(factor.enrollment).toBe("implicit");
    expect(factor.capabilities).toEqual({ stepUp: true });
  });

  it("lists no enrollments, because a verified address is the enrollment", async () => {
    const { factor } = await harness();
    expect(await factor.listEnrollments(fixedUserId)).toEqual({ ok: true, data: [] });
  });
});

describe("createEmailOtpFactor — issuing", () => {
  it("sends a code of the configured length to the resolved address, with the expiry", async () => {
    const { factor, notifier } = await harness();
    const issued = await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    expect(issued).toEqual({ ok: true, data: { kind: "email-otp", expiresAt: NOW + TTL_MS } });
    expect(notifier.sent).toEqual([{ to: "aurora@example.test", kind: "otp", code: lastCode(notifier), expiresAt: NOW + TTL_MS }]);
    expect(lastCode(notifier)).toMatch(/^\d{6}$/);
  });

  it("draws every code of the configured length with equal chance, redrawing a value past the last whole multiple", async () => {
    const draws = [4_294_000_000, 4_293_999_999];
    const fill = crypto.getRandomValues.bind(crypto);
    const drawn = spyOn(crypto, "getRandomValues").mockImplementation((array) => {
      const next = array instanceof Uint8Array && array.byteLength === 4 ? draws.shift() : undefined;
      if (next === undefined) return fill(array);
      new DataView(array.buffer as ArrayBuffer).setUint32(0, next, false);
      return array;
    });
    try {
      const { factor, notifier } = await harness();
      await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
      expect([lastCode(notifier), draws]).toEqual(["999999", []]);
    } finally {
      drawn.mockRestore();
    }
  });

  it("honors a configured digit count", async () => {
    const { factor, notifier } = await harness({ digits: 8 });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    expect(lastCode(notifier)).toMatch(/^\d{8}$/);
  });

  it("does not store the code in the clear — only the sealed token", async () => {
    const { factor, state, notifier } = await harness();
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const stored = await state.read(fixedUserId, NOW, bindingA);
    expect(stored.ok && stored.data?.token).toBeTruthy();
    expect(JSON.stringify(stored)).not.toContain(lastCode(notifier));
  });

  it("spaces issues by the cooldown and lets the next one through the moment it lapses", async () => {
    const { factor } = await harness({ cooldownMs: COOLDOWN_MS });
    expect((await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller())).ok).toBe(true);
    expect(await factor.createChallenge(fixedUserId, NOW + COOLDOWN_MS - 1, createFakeFactorCaller())).toEqual({ ok: false, error: "too-soon" });
    expect((await factor.createChallenge(fixedUserId, NOW + COOLDOWN_MS, createFakeFactorCaller())).ok).toBe(true);
  });

  it("never leaves an identity without a code for longer than the cooldown, however many were requested", async () => {
    const { factor, notifier } = await harness({ cooldownMs: COOLDOWN_MS });
    for (const attacker of [NOW, NOW + COOLDOWN_MS, NOW + 2 * COOLDOWN_MS])
      await factor.createChallenge(fixedUserId, attacker, createFakeFactorCaller());
    expect(notifier.sent).toHaveLength(3);

    const victim = await factor.createChallenge(fixedUserId, NOW + 3 * COOLDOWN_MS, createFakeFactorCaller());
    expect(victim).toEqual({ ok: true, data: { kind: "email-otp", expiresAt: NOW + 3 * COOLDOWN_MS + TTL_MS } });
  });

  it("sends one mail between parallel requests for one identity, not one each", async () => {
    const { factor, notifier } = await harness({ cooldownMs: COOLDOWN_MS });
    const outcomes = await Promise.all(Array.from({ length: 8 }, () => factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller())));
    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
    expect(notifier.sent).toHaveLength(1);
  });

  it("spaces per identity, so one user's issue does not delay another's", async () => {
    const { factor } = await harness({ cooldownMs: COOLDOWN_MS });
    const other = generateUuidv7();
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    expect(await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller())).toEqual({ ok: false, error: "too-soon" });
    expect((await factor.createChallenge(other, NOW, createFakeFactorCaller())).ok).toBe(true);
  });

  it("gives the cooldown back when delivery fails, so a second issue is not refused as too-soon", async () => {
    const failing: AuthNotifier = { send: () => Promise.resolve({ ok: false, error: new AuthStoreError("unavailable", "notify.send") }) };
    const { factor, state } = await harness({ notifier: failing, cooldownMs: COOLDOWN_MS });
    expect(await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller())).toEqual({ ok: false, error: "unavailable" });
    expect(await state.read(fixedUserId, NOW, bindingA)).toEqual({ ok: true, data: null });
    expect(await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller())).toEqual({ ok: false, error: "unavailable" });
  });

  it("hands the notifier a live abort signal with the code", async () => {
    const signals: AbortSignal[] = [];
    const notifier: AuthNotifier = {
      send: (_message, signal) => {
        signals.push(signal);
        return Promise.resolve(ok());
      },
    };
    const { factor } = await harness({ notifier });
    expect((await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller())).ok).toBe(true);
    expect(signals.map((signal) => [signal instanceof AbortSignal, signal.aborted])).toEqual([[true, false]]);
  });

  it("answers unavailable and gives the cooldown back when the notifier rejects", async () => {
    let sends = 0;
    const flaky: AuthNotifier = {
      send: () => {
        sends += 1;
        return sends === 1 ? Promise.reject(new Error("SMTP relay timed out")) : Promise.resolve(ok());
      },
    };
    const { factor, state } = await harness({ notifier: flaky, cooldownMs: COOLDOWN_MS });
    expect(await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller())).toEqual({ ok: false, error: "unavailable" });
    expect(await state.read(fixedUserId, NOW, bindingA)).toEqual({ ok: true, data: null });
    expect(await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller())).toEqual({
      ok: true,
      data: { kind: "email-otp", expiresAt: NOW + TTL_MS },
    });
  });

  it("rolls the failed issue back by its own token, never with an unconditional clear", async () => {
    const inner = memoryOtpState();
    const calls: string[] = [];
    const state: OtpStateStore = {
      ...inner,
      discard: (userId, token) => {
        calls.push(`discard:${token}`);
        return inner.discard(userId, token);
      },
      clear: (userId, at, guessFloor, origin) => {
        calls.push("clear");
        return inner.clear(userId, at, guessFloor, origin);
      },
    };
    const failing: AuthNotifier = { send: () => Promise.resolve({ ok: false, error: new AuthStoreError("unavailable", "notify.send") }) };
    const { factor } = await harness({ notifier: failing, state });

    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const issued = await inner.read(fixedUserId, NOW, bindingA);
    expect(issued.ok && issued.data).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toStartWith("discard:");
  });
});

describe("createEmailOtpFactor — verifying", () => {
  it("accepts the right code once, then has nothing left to verify it against", async () => {
    const { factor, notifier } = await harness();
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const code = lastCode(notifier);
    expect(await factor.verifyChallenge(fixedUserId, code, NOW, createFakeFactorCaller())).toEqual({
      ok: true,
      data: { kind: "email-otp", userId: fixedUserId, verifiedAt: NOW },
    });
    expect(await factor.verifyChallenge(fixedUserId, code, NOW, createFakeFactorCaller())).toEqual({ ok: false, error: "expired" });
  });

  it("refuses a code the nonce store has already seen, even with its state row intact", async () => {
    const spent: NonceStore = { markConsumed: () => Promise.resolve(ok(false)) };
    const { factor, notifier, state } = await harness({ nonces: spent });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    expect(await factor.verifyChallenge(fixedUserId, lastCode(notifier), NOW, createFakeFactorCaller())).toEqual({ ok: false, error: "consumed" });
    expect(await state.read(fixedUserId, NOW, bindingA)).toMatchObject({ ok: true, data: { attempts: 1 } });
  });

  it("refuses a code issued for one identity when presented for another", async () => {
    const { factor, notifier, state } = await harness();
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const stolen = await state.read(fixedUserId, NOW, bindingA);
    const other = generateUuidv7();
    if (!stolen.ok || !stolen.data) throw new Error("no state");
    await state.issue(other, stolen.data, 0, bindingA, OTP_BUDGET, { sessionTokenHash: null });
    expect(await factor.verifyChallenge(other, lastCode(notifier), NOW, createFakeFactorCaller())).toEqual({ ok: false, error: "unrecognized" });
  });

  it("refuses once the code's own lifetime has passed, and not the instant before", async () => {
    const { factor, notifier } = await harness();
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    expect(await factor.verifyChallenge(fixedUserId, lastCode(notifier), NOW + TTL_MS, createFakeFactorCaller())).toEqual({
      ok: false,
      error: "expired",
    });

    const { factor: second, notifier: sent } = await harness();
    await second.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    expect(await second.verifyChallenge(fixedUserId, lastCode(sent), NOW + TTL_MS - 1, createFakeFactorCaller())).toMatchObject({ ok: true });
  });

  it("refuses when nothing was ever issued", async () => {
    const { factor } = await harness();
    expect(await factor.verifyChallenge(fixedUserId, "000000", NOW, createFakeFactorCaller())).toEqual({ ok: false, error: "expired" });
  });

  it("refuses at exactly the attempt after the limit, and not before", async () => {
    const { factor, notifier } = await harness({ maxAttempts: 3 });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const wrong = lastCode(notifier) === "000000" ? "111111" : "000000";
    const outcomes: string[] = [];
    for (let ordinal = 1; ordinal <= 4; ordinal++) {
      const attempt = await factor.verifyChallenge(fixedUserId, wrong, NOW, createFakeFactorCaller());
      outcomes.push(`${ordinal}: ${attempt.ok ? "accepted" : attempt.error}`);
    }
    expect(outcomes).toEqual(["1: unrecognized", "2: unrecognized", "3: unrecognized", "4: too-many-attempts"]);
  });

  it("spends exactly the attempt budget under parallel guesses, however many arrive at once", async () => {
    const { factor, notifier } = await harness({ maxAttempts: 3 });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const wrong = lastCode(notifier) === "000000" ? "111111" : "000000";

    const outcomes = await Promise.all(Array.from({ length: 12 }, () => factor.verifyChallenge(fixedUserId, wrong, NOW, createFakeFactorCaller())));
    const reasons = outcomes.map((outcome) => (outcome.ok ? "accepted" : outcome.error));
    expect(reasons.filter((reason) => reason === "unrecognized")).toHaveLength(3);
    expect(reasons.filter((reason) => reason === "too-many-attempts")).toHaveLength(9);
  });

  it("refuses the right code once the attempt budget is spent", async () => {
    const { factor, notifier } = await harness({ maxAttempts: 2 });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const code = lastCode(notifier);
    const wrong = code === "000000" ? "111111" : "000000";
    await factor.verifyChallenge(fixedUserId, wrong, NOW, createFakeFactorCaller());
    await factor.verifyChallenge(fixedUserId, wrong, NOW, createFakeFactorCaller());
    expect(await factor.verifyChallenge(fixedUserId, code, NOW, createFakeFactorCaller())).toEqual({ ok: false, error: "too-many-attempts" });
  });

  it("keeps a spent budget across a reissue, refusing the right new code without spending it", async () => {
    const consumed: string[] = [];
    const nonces: NonceStore = { markConsumed: (key) => (consumed.push(key), Promise.resolve(ok(true))) };
    const { factor, notifier } = await harness({ maxAttempts: 3, nonces });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const wrong = lastCode(notifier) === "000000" ? "111111" : "000000";
    for (let ordinal = 1; ordinal <= 3; ordinal++) await factor.verifyChallenge(fixedUserId, wrong, NOW, createFakeFactorCaller());

    expect((await factor.createChallenge(fixedUserId, NOW + COOLDOWN_MS, createFakeFactorCaller())).ok).toBe(true);
    expect(await factor.verifyChallenge(fixedUserId, lastCode(notifier), NOW + COOLDOWN_MS, createFakeFactorCaller())).toEqual({
      ok: false,
      error: "too-many-attempts",
    });
    expect(consumed).toEqual([]);
  });

  it("starts the browser's next code on a fresh window once the code that spent it has expired", async () => {
    const { factor, notifier } = await harness({ maxAttempts: 3 });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const wrong = lastCode(notifier) === "000000" ? "111111" : "000000";
    for (let ordinal = 1; ordinal <= 3; ordinal++) await factor.verifyChallenge(fixedUserId, wrong, NOW, createFakeFactorCaller());

    expect((await factor.createChallenge(fixedUserId, NOW + TTL_MS, createFakeFactorCaller())).ok).toBe(true);
    expect(await factor.verifyChallenge(fixedUserId, lastCode(notifier), NOW + TTL_MS, createFakeFactorCaller())).toEqual({
      ok: true,
      data: { kind: "email-otp", userId: fixedUserId, verifiedAt: NOW + TTL_MS, guessed: { factorKind: "email-otp", guesses: 3 } },
    });
  });

  it("runs the guess window fifteen minutes from the first guess when none is configured, longer than any code lives", async () => {
    const { factor, notifier } = await harness({ maxAttempts: 3, ttlMs: 600_000 });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const code = lastCode(notifier);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let ordinal = 1; ordinal <= 3; ordinal++) await factor.verifyChallenge(fixedUserId, wrong, NOW, createFakeFactorCaller());

    const lastLive = await factor.verifyChallenge(fixedUserId, code, NOW + 600_000 - 1, createFakeFactorCaller());
    expect({ stated: factor.attemptWindowMs, lastLive }).toEqual({ stated: 900_000, lastLive: { ok: false, error: "too-many-attempts" } });
  });

  it("states its configured guess window as the attempt window, the span from the first guess that a spent budget refuses", async () => {
    const { factor, notifier } = await harness({ maxAttempts: 3, guessWindowMs: 120_000 });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const code = lastCode(notifier);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let ordinal = 1; ordinal <= 3; ordinal++) await factor.verifyChallenge(fixedUserId, wrong, NOW, createFakeFactorCaller());

    const stated = factor.attemptWindowMs ?? 0;
    const before = await factor.verifyChallenge(fixedUserId, code, NOW + stated - 1, createFakeFactorCaller());
    const lapsed = await factor.verifyChallenge(fixedUserId, code, NOW + stated, createFakeFactorCaller());
    expect({ stated, before, lapsed }).toEqual({
      stated: 120_000,
      before: { ok: false, error: "too-many-attempts" },
      lapsed: {
        ok: true,
        data: { kind: "email-otp", userId: fixedUserId, verifiedAt: NOW + 120_000, guessed: { factorKind: "email-otp", guesses: 3 } },
      },
    });
  });

  it("counts guesses spent on an earlier code against the next one, so a reissue mid-budget buys no guesses", async () => {
    const { factor, notifier } = await harness({ maxAttempts: 3 });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const first = lastCode(notifier);
    await factor.verifyChallenge(fixedUserId, first === "000000" ? "111111" : "000000", NOW, createFakeFactorCaller());

    await factor.createChallenge(fixedUserId, NOW + COOLDOWN_MS, createFakeFactorCaller());
    const second = lastCode(notifier);
    const wrong = second === "000000" ? "111111" : "000000";
    const outcomes = [];
    for (const presented of [wrong, wrong, second]) {
      const outcome = await factor.verifyChallenge(fixedUserId, presented, NOW + COOLDOWN_MS, createFakeFactorCaller());
      outcomes.push(outcome.ok ? "accepted" : outcome.error);
    }
    expect(outcomes).toEqual(["unrecognized", "unrecognized", "too-many-attempts"]);
  });

  it("ends a browser's spent window with the code an undelivered resend discards, so the redelivery starts a fresh one", async () => {
    const recorded = recordingNotifier();
    let sends = 0;
    const flaky: AuthNotifier = {
      send: (message, signal) => {
        sends += 1;
        return sends === 2
          ? Promise.resolve({ ok: false, error: new AuthStoreError("unavailable", "notify.send") })
          : recorded.send(message, signal);
      },
    };
    const { factor } = await harness({ maxAttempts: 3, notifier: flaky });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const wrong = lastCode(recorded) === "000000" ? "111111" : "000000";
    for (let ordinal = 1; ordinal <= 3; ordinal++) await factor.verifyChallenge(fixedUserId, wrong, NOW, createFakeFactorCaller());

    const undelivered = await factor.createChallenge(fixedUserId, NOW + COOLDOWN_MS, createFakeFactorCaller());
    const redelivered = await factor.createChallenge(fixedUserId, NOW + COOLDOWN_MS, createFakeFactorCaller());
    const guessed = await factor.verifyChallenge(fixedUserId, lastCode(recorded), NOW + COOLDOWN_MS, createFakeFactorCaller());
    expect({ undelivered, redelivered: redelivered.ok, guessed, mailed: recorded.sent.length }).toEqual({
      undelivered: { ok: false, error: "unavailable" },
      redelivered: true,
      guessed: {
        ok: true,
        data: { kind: "email-otp", userId: fixedUserId, verifiedAt: NOW + COOLDOWN_MS, guessed: { factorKind: "email-otp", guesses: 3 } },
      },
      mailed: 2,
    });
  });

  it("admits one of two guesses racing for the last attempt of the budget and refuses the other without consuming the code", async () => {
    const consumed: string[] = [];
    const nonces: NonceStore = { markConsumed: (key) => (consumed.push(key), Promise.resolve(ok(true))) };
    const { factor, notifier } = await harness({ maxAttempts: 3, nonces });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const code = lastCode(notifier);
    const wrong = code === "000000" ? "111111" : "000000";
    await factor.verifyChallenge(fixedUserId, wrong, NOW, createFakeFactorCaller());
    await factor.verifyChallenge(fixedUserId, wrong, NOW, createFakeFactorCaller());

    const raced = await Promise.all([
      factor.verifyChallenge(fixedUserId, code, NOW, createFakeFactorCaller()),
      factor.verifyChallenge(fixedUserId, code, NOW, createFakeFactorCaller()),
    ]);
    expect({ outcomes: raced.map((outcome) => (outcome.ok ? "accepted" : outcome.error)).sort(), consumed: consumed.length }).toEqual({
      outcomes: ["accepted", "too-many-attempts"],
      consumed: 1,
    });
  });

  it("clears the code on a success, so the next one starts on a full guess budget", async () => {
    const { factor, notifier, state } = await harness({ maxAttempts: 3 });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const wrong = lastCode(notifier) === "000000" ? "111111" : "000000";
    await factor.verifyChallenge(fixedUserId, wrong, NOW, createFakeFactorCaller());
    expect(await factor.verifyChallenge(fixedUserId, lastCode(notifier), NOW, createFakeFactorCaller())).toMatchObject({ ok: true });
    expect(await state.read(fixedUserId, NOW, bindingA)).toEqual({ ok: true, data: null });
    expect((await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller())).ok).toBe(true);
    const second = lastCode(notifier);
    const otherWrong = second === "000000" ? "111111" : "000000";
    for (let ordinal = 1; ordinal <= 3; ordinal++) {
      expect(`${ordinal}: ${(await factor.verifyChallenge(fixedUserId, otherWrong, NOW, createFakeFactorCaller())).ok}`).toBe(`${ordinal}: false`);
    }
  });

  it("separates an expired code from a wrong one at the store layer", async () => {
    const { factor, notifier } = await harness();
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const code = lastCode(notifier);
    const wrong = code === "000000" ? "111111" : "000000";
    const expired = await factor.verifyChallenge(fixedUserId, code, NOW + TTL_MS, createFakeFactorCaller());
    const { factor: second } = await harness();
    await second.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const incorrect = await second.verifyChallenge(fixedUserId, wrong, NOW, createFakeFactorCaller());
    expect(expired.ok === false && expired.error).toBe("expired");
    expect(incorrect.ok === false && incorrect.error).toBe("unrecognized");
    expect(expired).not.toEqual(incorrect);
  });

  it("refuses a live code whose token lapsed before its row, was sealed under a ring this one replaced, or names no code", async () => {
    const replaced = await importAuthKeyRing(["9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"]);
    const current = await importAuthKeyRing([SECRET]);
    const payload = [fixedUserId, "123456"].join("\0");
    const outcomes = [];
    for (const token of [
      await encodeAuthToken(current, "verify", payload, TTL_MS, { now: NOW - TTL_MS }),
      await encodeAuthToken(replaced, "verify", payload, TTL_MS, { now: NOW }),
      await encodeAuthToken(current, "verify", fixedUserId, TTL_MS, { now: NOW }),
      await encodeAuthToken(current, "verify", payload, TTL_MS, { now: NOW }),
    ]) {
      const { factor, state } = await harness();
      await state.issue(fixedUserId, { token, attempts: 0, issuedAt: NOW, expiresAt: NOW + TTL_MS }, COOLDOWN_MS, bindingA, OTP_BUDGET, {
        sessionTokenHash: null,
      });
      const outcome = await factor.verifyChallenge(fixedUserId, "123456", NOW, createFakeFactorCaller());
      outcomes.push(outcome.ok ? "accepted" : outcome.error);
    }
    expect(outcomes).toEqual(["expired", "unrecognized", "unrecognized", "accepted"]);
  });
});

describe("createEmailOtpFactor — the requesting browser", () => {
  const ISSUER = createFakeFactorCaller("browser-a");
  const STRANGER = createFakeFactorCaller("browser-b");

  it("refuses another browser's guesses without spending any of the issuing browser's budget", async () => {
    const { factor, notifier } = await harness();
    await factor.createChallenge(fixedUserId, NOW, ISSUER);
    const code = lastCode(notifier);
    const wrong = code === "000000" ? "111111" : "000000";

    const foreign: string[] = [];
    for (let ordinal = 0; ordinal <= AUTH_OTP_MAX_ATTEMPTS; ordinal++) {
      const outcome = await factor.verifyChallenge(fixedUserId, code, NOW, STRANGER);
      foreign.push(outcome.ok ? "accepted" : redactSigninReason(outcome.error));
    }
    const own: string[] = [];
    for (let ordinal = 1; ordinal < AUTH_OTP_MAX_ATTEMPTS; ordinal++) {
      const outcome = await factor.verifyChallenge(fixedUserId, wrong, NOW, ISSUER);
      own.push(outcome.ok ? "accepted" : outcome.error);
    }
    const right = await factor.verifyChallenge(fixedUserId, code, NOW, ISSUER);

    expect({ foreign, own, right }).toEqual({
      foreign: Array.from({ length: AUTH_OTP_MAX_ATTEMPTS + 1 }, () => "unrecognized"),
      own: Array.from({ length: AUTH_OTP_MAX_ATTEMPTS - 1 }, () => "unrecognized"),
      right: { ok: true, data: { kind: "email-otp", userId: fixedUserId, verifiedAt: NOW } },
    });
  });

  it("issues nothing and verifies nothing for a caller with no binding", async () => {
    const inner = memoryOtpState();
    const touched: string[] = [];
    const state: OtpStateStore = {
      ...inner,
      issue: (...args) => (touched.push("issue"), inner.issue(...args)),
      countAttempt: (...args) => (touched.push("countAttempt"), inner.countAttempt(...args)),
      read: (...args) => (touched.push("read"), inner.read(...args)),
    };
    const { factor, notifier } = await harness({ state });
    const issued = await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller(null));
    const verified = await factor.verifyChallenge(fixedUserId, "000000", NOW, createFakeFactorCaller(null));
    expect({ issued, verified, touched, sent: notifier.sent }).toEqual({
      issued: { ok: false, error: "unavailable" },
      verified: { ok: false, error: "unavailable" },
      touched: [],
      sent: [],
    });
  });

  it("leaves the first browser's pending code valid when another browser asks after the cooldown", async () => {
    const { factor, notifier } = await harness({ cooldownMs: COOLDOWN_MS });
    await factor.createChallenge(fixedUserId, NOW, ISSUER);
    const first = lastCode(notifier);
    const asked = await factor.createChallenge(fixedUserId, NOW + COOLDOWN_MS, STRANGER);
    const second = lastCode(notifier);

    const owner = await factor.verifyChallenge(fixedUserId, first, NOW + COOLDOWN_MS, ISSUER);
    const otherAfterOwnerSignedIn = await factor.verifyChallenge(fixedUserId, second, NOW + COOLDOWN_MS, STRANGER);
    expect({ asked: asked.ok, owner, otherAfterOwnerSignedIn }).toEqual({
      asked: true,
      owner: { ok: true, data: { kind: "email-otp", userId: fixedUserId, verifiedAt: NOW + COOLDOWN_MS } },
      otherAfterOwnerSignedIn: { ok: false, error: "expired" },
    });
  });

  it("refuses another browser's request inside the cooldown as too-soon, and mails nothing", async () => {
    const { factor, notifier } = await harness({ cooldownMs: COOLDOWN_MS });
    await factor.createChallenge(fixedUserId, NOW, ISSUER);
    const refused = await factor.createChallenge(fixedUserId, NOW + COOLDOWN_MS - 1, STRANGER);
    expect({ refused, mailed: notifier.sent.length }).toEqual({ refused: { ok: false, error: "too-soon" }, mailed: 1 });
  });

  it("refuses a new browser while AUTH_OTP_MAX_PENDING other browsers hold live codes, and admits a holder's own resend", async () => {
    const { factor, notifier } = await harness({ cooldownMs: 1_000, ttlMs: 600_000 });
    const holders = Array.from({ length: AUTH_OTP_MAX_PENDING }, (_, index) => createFakeFactorCaller(`holder-${index}`));
    const held = [];
    for (const [index, holder] of holders.entries()) held.push((await factor.createChallenge(fixedUserId, NOW + index * 1_000, holder)).ok);
    const after = NOW + AUTH_OTP_MAX_PENDING * 1_000;
    const newcomer = await factor.createChallenge(fixedUserId, after, createFakeFactorCaller("newcomer"));
    const resend = await factor.createChallenge(fixedUserId, after, holders[0] ?? ISSUER);
    expect({ held, newcomer, resend: resend.ok, mailed: notifier.sent.length }).toEqual({
      held: holders.map(() => true),
      newcomer: { ok: false, error: "too-soon" },
      resend: true,
      mailed: AUTH_OTP_MAX_PENDING + 1,
    });
  });

  it("under the default lifetime and cooldown, the pending cap never refuses a request the cooldown admits", async () => {
    const { factor } = await harness();
    const outcomes = [];
    for (let index = 0; index < AUTH_OTP_MAX_PENDING + 2; index++) {
      const outcome = await factor.createChallenge(fixedUserId, NOW + index * AUTH_OTP_COOLDOWN_MS, createFakeFactorCaller(`browser-${index}`));
      outcomes.push(outcome.ok ? "ok" : outcome.error);
    }
    expect(outcomes).toEqual(Array.from({ length: AUTH_OTP_MAX_PENDING + 2 }, () => "ok"));
  });

  it("leaves the owner's right code accepted after another browser spends every guess of its own", async () => {
    const { factor, notifier } = await harness({ cooldownMs: COOLDOWN_MS });
    await factor.createChallenge(fixedUserId, NOW, ISSUER);
    const owned = lastCode(notifier);
    await factor.createChallenge(fixedUserId, NOW + COOLDOWN_MS, STRANGER);
    const sent = [owned, lastCode(notifier)];
    const wrong = ["000000", "111111", "222222"].find((code) => !sent.includes(code)) ?? "";
    const spent: string[] = [];
    for (let ordinal = 0; ordinal <= AUTH_OTP_MAX_ATTEMPTS; ordinal++) {
      const outcome = await factor.verifyChallenge(fixedUserId, wrong, NOW + COOLDOWN_MS, STRANGER);
      spent.push(outcome.ok ? "accepted" : outcome.error);
    }
    expect({ spent, owner: await factor.verifyChallenge(fixedUserId, owned, NOW + COOLDOWN_MS, ISSUER) }).toEqual({
      spent: [...Array.from({ length: AUTH_OTP_MAX_ATTEMPTS }, () => "unrecognized"), "too-many-attempts"],
      owner: {
        ok: true,
        data: { kind: "email-otp", userId: fixedUserId, verifiedAt: NOW + COOLDOWN_MS, guessed: { factorKind: "email-otp", guesses: 3 } },
      },
    });
  });
});

describe("createEmailOtpFactor — the guess budget across browsers, against SQLite", () => {
  let sqlite: AuthSqlite;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  it("gives each browser holding a code its own window, so one browser's spent guesses refuse no other", async () => {
    await sqlite.d1.reset();
    await sqlite.signUp(fixedUserId);
    const { factor, notifier } = await harness({ state: createOtpStateStore(sqlite.client) });
    const callers = Array.from({ length: AUTH_OTP_MAX_PENDING }, (_, index) => createFakeFactorCaller(`browser-${index}`));
    for (const [index, caller] of callers.entries()) await factor.createChallenge(fixedUserId, NOW + index * AUTH_OTP_COOLDOWN_MS, caller);
    const sent = new Set(notifier.sent.map((message) => (message.kind === "otp" ? message.code : "")));
    const wrong = Array.from({ length: callers.length + 1 }, (_, index) => String(index).repeat(6)).find((code) => !sent.has(code)) ?? "";
    const at = NOW + (callers.length - 1) * AUTH_OTP_COOLDOWN_MS;
    const outcomes: string[] = [];
    for (let round = 0; round < (AUTH_OTP_MAX_ATTEMPTS + 1) * callers.length; round++) {
      const outcome = await factor.verifyChallenge(fixedUserId, wrong, at, callers[round % callers.length] ?? createFakeFactorCaller());
      outcomes.push(outcome.ok ? "accepted" : outcome.error);
    }
    expect(outcomes).toEqual(
      Array.from({ length: (AUTH_OTP_MAX_ATTEMPTS + 1) * callers.length }, (_, round) =>
        round < AUTH_OTP_MAX_ATTEMPTS * callers.length ? "unrecognized" : "too-many-attempts",
      ),
    );
  });
});

describe("createEmailOtpFactor — the guess ceiling and the unlock link, against SQLite", () => {
  let sqlite: AuthSqlite;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  beforeEach(async () => {
    await sqlite.d1.reset();
    await sqlite.signUp(fixedUserId);
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  const wrongFor = (code: string) => (code === "000000" ? "111111" : "000000");

  async function wrongCodes(count: number, notifier: AuthNotifier & { sent: AuthMessage[] } = recordingNotifier()) {
    const scene = { ...(await harness({ state: createOtpStateStore(sqlite.client), notifier })), notifier };
    let spent = 0;
    let opened = NOW;
    while (spent < count) {
      await scene.factor.createChallenge(fixedUserId, opened, createFakeFactorCaller());
      for (let guess = 0; guess < AUTH_OTP_MAX_ATTEMPTS && spent < count; guess++, spent++) {
        await scene.factor.verifyChallenge(fixedUserId, wrongFor(lastCode(scene.notifier)), opened + guess + 1, createFakeFactorCaller());
      }
      opened += AUTH_OTP_GUESS_WINDOW_MS;
    }
    return { ...scene, next: opened };
  }

  const budgetRow = () =>
    sqlite.d1.binding.prepare("SELECT failed_total, locked_at FROM auth_otp_budget").first<{ failed_total: number; locked_at: number | null }>();

  it("accepts the right code after twenty-nine wrong ones and drops the count with the budget row", async () => {
    const { factor, notifier, next } = await wrongCodes(AUTH_OTP_GUESS_CEILING - 1);
    await factor.createChallenge(fixedUserId, next, createFakeFactorCaller());
    const accepted = await factor.verifyChallenge(fixedUserId, lastCode(notifier), next + 1, createFakeFactorCaller());
    expect({ accepted: accepted.ok, budget: await budgetRow() }).toEqual({ accepted: true, budget: null });
  });

  it("accepts the right code from a browser whose code is live after thirty wrong ones, and drops the count with the budget row", async () => {
    const owner = createFakeFactorCaller("browser-owner");
    const { factor, notifier, next } = await wrongCodes(AUTH_OTP_GUESS_CEILING - AUTH_OTP_MAX_ATTEMPTS);
    await factor.createChallenge(fixedUserId, next, createFakeFactorCaller());
    const attacked = lastCode(notifier);
    await factor.createChallenge(fixedUserId, next + AUTH_OTP_COOLDOWN_MS, owner);
    const owned = lastCode(notifier);
    for (let guess = 0; guess < AUTH_OTP_MAX_ATTEMPTS; guess++)
      await factor.verifyChallenge(fixedUserId, wrongFor(attacked), next + AUTH_OTP_COOLDOWN_MS + guess, createFakeFactorCaller());
    const atCeiling = await budgetRow();
    const accepted = await factor.verifyChallenge(fixedUserId, owned, next + AUTH_OTP_COOLDOWN_MS + AUTH_OTP_MAX_ATTEMPTS, owner);
    expect({ atCeiling, accepted: accepted.ok, budget: await budgetRow() }).toEqual({
      atCeiling: { failed_total: AUTH_OTP_GUESS_CEILING, locked_at: null },
      accepted: true,
      budget: null,
    });
  });

  it("answers the wrong guess that brings the count to the ceiling as unrecognized and the next as expired, mailing nothing and stamping no lock", async () => {
    const { factor, notifier, next } = await wrongCodes(AUTH_OTP_GUESS_CEILING - AUTH_OTP_MAX_ATTEMPTS);
    await factor.createChallenge(fixedUserId, next, createFakeFactorCaller());
    const wrong = wrongFor(lastCode(notifier));
    const mailed = notifier.sent.length;
    const outcomes: string[] = [];
    for (let guess = 1; guess <= AUTH_OTP_MAX_ATTEMPTS + 1; guess++) {
      const outcome = await factor.verifyChallenge(fixedUserId, wrong, next + guess, createFakeFactorCaller());
      outcomes.push(outcome.ok ? "accepted" : outcome.error);
    }
    expect({ outcomes, mails: notifier.sent.slice(mailed), budget: await budgetRow() }).toEqual({
      outcomes: ["unrecognized", "unrecognized", "unrecognized", "expired"],
      mails: [],
      budget: { failed_total: AUTH_OTP_GUESS_CEILING, locked_at: null },
    });
  });

  it("answers a live code's full window below the ceiling as too-many-attempts, and the same code's lapsed window past the ceiling as expired", async () => {
    const guessWindowMs = 60_000;
    const { factor, notifier } = await harness({ state: createOtpStateStore(sqlite.client), ttlMs: 600_000, guessWindowMs });
    const owner = createFakeFactorCaller("browser-owner");
    await factor.createChallenge(fixedUserId, NOW, owner);
    const wrong = wrongFor(lastCode(notifier));
    await sqlite.d1.binding
      .prepare("UPDATE auth_otp_budget SET failed_total = ?")
      .bind(AUTH_OTP_GUESS_CEILING - 2 * AUTH_OTP_MAX_ATTEMPTS)
      .run();
    for (let guess = 1; guess <= AUTH_OTP_MAX_ATTEMPTS; guess++) await factor.verifyChallenge(fixedUserId, wrong, NOW + guess, owner);
    const windowFull = await factor.verifyChallenge(fixedUserId, wrong, NOW + AUTH_OTP_MAX_ATTEMPTS + 1, owner);
    await factor.createChallenge(fixedUserId, NOW + AUTH_OTP_COOLDOWN_MS, createFakeFactorCaller());
    const other = wrongFor(lastCode(notifier));
    for (let guess = 1; guess <= AUTH_OTP_MAX_ATTEMPTS; guess++)
      await factor.verifyChallenge(fixedUserId, other, NOW + AUTH_OTP_COOLDOWN_MS + guess, createFakeFactorCaller());
    const windowLapsed = await factor.verifyChallenge(fixedUserId, wrong, NOW + AUTH_OTP_COOLDOWN_MS + guessWindowMs, owner);
    expect({ windowFull, windowLapsed, budget: await budgetRow() }).toEqual({
      windowFull: { ok: false, error: "too-many-attempts" },
      windowLapsed: { ok: false, error: "expired" },
      budget: { failed_total: AUTH_OTP_GUESS_CEILING, locked_at: null },
    });
  });

  it("answers the first request at the ceiling as locked, mailing the unlock link minted for the account and the request's own stamp, and no code", async () => {
    const { factor, notifier, keys, next } = await wrongCodes(AUTH_OTP_GUESS_CEILING);
    const before = notifier.sent.length;
    const claimed = await factor.createChallenge(fixedUserId, next, createFakeFactorCaller());
    const mails = notifier.sent.slice(before);
    const mail = mails[0];
    const token = mail?.kind === "otp-unlock" ? mail.url.slice(UNLOCK_URL.length) : "";
    expect({ claimed, mails, budget: await budgetRow(), link: await decodeAuthOtpUnlockToken(keys, token, next) }).toEqual({
      claimed: { ok: false, error: "locked" },
      mails: [
        {
          to: "aurora@example.test",
          kind: "otp-unlock",
          url: expect.stringMatching(/^https:\/\/app\.test\/auth\/unlock\?token=[\w-]+$/),
          expiresAt: next + AUTH_OTP_UNLOCK_TTL_MS,
        },
      ],
      budget: { failed_total: AUTH_OTP_GUESS_CEILING, locked_at: next },
      link: { ok: true, data: { userId: fixedUserId, lockedAt: next } },
    });
  });

  it("logs nothing when the unlock link is sent, and settles a failed one only once its log write has landed", async () => {
    const sent = await wrongCodes(AUTH_OTP_GUESS_CEILING);
    await sent.factor.createChallenge(fixedUserId, sent.next, createFakeFactorCaller());
    const late = lateLandingLogger();
    const { factor } = await harness({
      state: createOtpStateStore(sqlite.client),
      logger: late.logger,
      notifier: { send: () => Promise.resolve(err(new AuthStoreError("unavailable", "mail"))) },
    });
    await factor.createChallenge(fixedUserId, sent.next + AUTH_OTP_COOLDOWN_MS, createFakeFactorCaller());
    expect({ sent: sent.records, failed: late.landed }).toEqual({ sent: [], failed: ["auth.email-otp.unlock.failed"] });
  });

  it("answers a locked account as locked, logging the failure, when the notifier throws on the unlock link", async () => {
    const { next } = await wrongCodes(AUTH_OTP_GUESS_CEILING);
    const { factor, records } = await harness({
      state: createOtpStateStore(sqlite.client),
      notifier: { send: () => Promise.reject(new Error("mail is down")) },
    });
    const outcome = await factor.createChallenge(fixedUserId, next, createFakeFactorCaller());
    expect([outcome, records.map((record) => record.message)]).toEqual([{ ok: false, error: "locked" }, ["auth.email-otp.unlock.failed"]]);
  });

  it("answers a locked account's request with the unlock link in place of a code, once per cooldown, writing no code", async () => {
    const { factor, notifier, next } = await wrongCodes(AUTH_OTP_GUESS_CEILING);
    const before = notifier.sent.length;
    const outcomes = [
      await factor.createChallenge(fixedUserId, next, createFakeFactorCaller()),
      await factor.createChallenge(fixedUserId, next + 1, createFakeFactorCaller()),
      await factor.createChallenge(fixedUserId, next + AUTH_OTP_COOLDOWN_MS, createFakeFactorCaller()),
    ];
    const codes = await sqlite.d1.binding
      .prepare("SELECT COUNT(*) AS held FROM auth_otp_state WHERE issued_at >= ?")
      .bind(next)
      .first<{ held: number }>();
    expect({ outcomes, kinds: notifier.sent.slice(before).map((message) => message.kind), codes: codes?.held }).toEqual({
      outcomes: [
        { ok: false, error: "locked" },
        { ok: false, error: "too-soon" },
        { ok: false, error: "locked" },
      ],
      kinds: ["otp-unlock", "otp-unlock"],
      codes: 0,
    });
  });

  it("accepts the owner's right code after every other browser the pending cap admits guesses past the ceiling across lapsed windows, since no live code renews its window there", async () => {
    const guessWindowMs = 60_000;
    const { factor, notifier } = await harness({ state: createOtpStateStore(sqlite.client), ttlMs: 600_000, guessWindowMs });
    const owner = createFakeFactorCaller("browser-owner");
    const attackers = Array.from({ length: AUTH_OTP_MAX_PENDING - 1 }, (_, index) => createFakeFactorCaller(`attacker-${index}`));
    await factor.createChallenge(fixedUserId, NOW, owner);
    const owned = lastCode(notifier);
    for (const [index, caller] of attackers.entries()) await factor.createChallenge(fixedUserId, NOW + (index + 1) * AUTH_OTP_COOLDOWN_MS, caller);
    await sqlite.d1.binding
      .prepare("UPDATE auth_otp_budget SET failed_total = ?")
      .bind(AUTH_OTP_GUESS_CEILING - attackers.length)
      .run();
    const sent = new Set(notifier.sent.map((message) => (message.kind === "otp" ? message.code : "")));
    const wrong = Array.from({ length: sent.size + 1 }, (_, index) => String(index).repeat(6)).find((code) => !sent.has(code)) ?? "";
    const opened = NOW + attackers.length * AUTH_OTP_COOLDOWN_MS;
    for (const lapse of [0, 1, 2])
      for (const caller of attackers)
        for (let guess = 0; guess < AUTH_OTP_MAX_ATTEMPTS; guess++)
          await factor.verifyChallenge(fixedUserId, wrong, opened + lapse * guessWindowMs + guess, caller);
    const beforeOwner = await budgetRow();
    const accepted = await factor.verifyChallenge(fixedUserId, owned, opened + 3 * guessWindowMs, owner);
    expect({ beforeOwner, accepted: accepted.ok, budget: await budgetRow() }).toEqual({
      beforeOwner: { failed_total: AUTH_OTP_GUESS_CEILING + attackers.length * (AUTH_OTP_MAX_ATTEMPTS - 1), locked_at: null },
      accepted: true,
      budget: null,
    });
  });

  it("logs an unlock mail that could not be sent, on the locking request and on a later one alike", async () => {
    const recorder = recordingNotifier();
    const refusing = {
      sent: recorder.sent,
      send: (message: AuthMessage, signal: AbortSignal) =>
        message.kind === "otp-unlock" ? Promise.resolve(err(new AuthStoreError("unavailable", "mail"))) : recorder.send(message, signal),
    };
    const { factor, records, next } = await wrongCodes(AUTH_OTP_GUESS_CEILING, refusing);
    const locking = await factor.createChallenge(fixedUserId, next, createFakeFactorCaller());
    const locked = await factor.createChallenge(fixedUserId, next + AUTH_OTP_COOLDOWN_MS, createFakeFactorCaller());
    expect({ locking, locked, logged: records.map((record) => record.message) }).toEqual({
      locking: { ok: false, error: "locked" },
      locked: { ok: false, error: "locked" },
      logged: ["auth.email-otp.unlock.failed", "auth.email-otp.unlock.failed"],
    });
  });
});

describe("createEmailOtpFactor — the wrong codes before a correct one", () => {
  const KEEP = new Uint8Array(32).fill(4);

  async function recordingClear(answer?: number | null) {
    const inner = memoryOtpState();
    const cleared: [string, number, number, Uint8Array | null][] = [];
    const state: OtpStateStore = {
      ...inner,
      clear: async (userId, at, guessFloor, origin) => {
        cleared.push([userId, at, guessFloor, origin.sessionTokenHash]);
        const outcome = await inner.clear(userId, at, guessFloor, origin);
        return answer === undefined ? outcome : ok(answer);
      },
    };
    return { state, cleared };
  }

  it("clears with the factor's maxAttempts and the caller's session, and answers the count clear recorded", async () => {
    const { state, cleared } = await recordingClear(7);
    const { factor, notifier } = await harness({ state, maxAttempts: 4 });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const verified = await factor.verifyChallenge(fixedUserId, lastCode(notifier), NOW + 1, createFakeFactorCaller("browser-a", KEEP));
    expect({ verified, cleared }).toEqual({
      verified: {
        ok: true,
        data: { kind: "email-otp", userId: fixedUserId, verifiedAt: NOW + 1, guessed: { factorKind: "email-otp", guesses: 7 } },
      },
      cleared: [[fixedUserId, NOW + 1, 4, KEEP]],
    });
  });

  it("answers no count, and no key for one, where clear recorded none", async () => {
    const { state } = await recordingClear(null);
    const { factor, notifier } = await harness({ state });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const verified = await factor.verifyChallenge(fixedUserId, lastCode(notifier), NOW + 1, createFakeFactorCaller());
    expect(verified.ok && "guessed" in verified.data).toBe(false);
  });

  it("answers no count after fewer wrong codes than maxAttempts, and the count after exactly that many", async () => {
    const outcomes = [];
    for (const wrongs of [2, 3]) {
      const { factor, notifier } = await harness({ maxAttempts: 3 });
      await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
      const code = lastCode(notifier);
      const wrong = code === "000000" ? "111111" : "000000";
      for (let ordinal = 0; ordinal < wrongs; ordinal++) await factor.verifyChallenge(fixedUserId, wrong, NOW, createFakeFactorCaller());
      await factor.createChallenge(fixedUserId, NOW + AUTH_OTP_GUESS_WINDOW_MS, createFakeFactorCaller());
      const verified = await factor.verifyChallenge(fixedUserId, lastCode(notifier), NOW + AUTH_OTP_GUESS_WINDOW_MS, createFakeFactorCaller());
      outcomes.push(verified.ok ? (verified.data.guessed ?? "none") : verified.error);
    }
    expect(outcomes).toEqual(["none", { factorKind: "email-otp", guesses: 3 }]);
  });
});

describe("createEmailOtpFactor — store failures", () => {
  function brokenState(failing: keyof OtpStateStore): OtpStateStore {
    const inner = memoryOtpState();
    const refuse = (): Promise<never> =>
      Promise.resolve({ ok: false, error: new AuthStoreError("unavailable", `otpState.${failing}`) }) as Promise<never>;
    return { ...inner, [failing]: refuse } as OtpStateStore;
  }

  it("settles a failed issue only once the failure's log write has landed on an asynchronous channel", async () => {
    const landed: string[][] = [];
    const failing = {
      address: { address: () => err(new AuthStoreError("unavailable", "users.findById")) },
      issue: { state: brokenState("issue") },
      deliver: { notifier: { sent: [], send: () => Promise.resolve(err(new AuthStoreError("unavailable", "mail"))) } },
    };
    for (const overrides of Object.values(failing)) {
      const late = lateLandingLogger();
      const { factor } = await harness({ ...overrides, logger: late.logger });
      await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
      landed.push([...late.landed]);
    }
    expect(landed).toEqual([["auth.email-otp.address.failed"], ["auth.email-otp.issue.failed"], ["auth.email-otp.deliver.failed"]]);
  });

  const failingAddresses = [
    { label: "synchronously", address: () => err(new AuthStoreError("unavailable", "users.findById")) },
    { label: "asynchronously", address: () => Promise.resolve(err(new AuthStoreError("unavailable", "users.findById"))) },
  ];

  for (const { label, address } of failingAddresses) {
    it(`answers an address lookup that fails ${label} as unavailable, sending nothing and storing no code`, async () => {
      const state = memoryOtpState();
      const { factor, notifier } = await harness({ state, address, cooldownMs: COOLDOWN_MS });
      expect(await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller())).toEqual({ ok: false, error: "unavailable" });
      expect(notifier.sent).toEqual([]);
      expect(await state.read(fixedUserId, NOW, bindingA)).toEqual({ ok: true, data: null });
    });

    it(`claims no cooldown on an address lookup that fails ${label}, so an issue at the same instant goes through`, async () => {
      const state = memoryOtpState();
      const { factor: failing } = await harness({ state, address, cooldownMs: COOLDOWN_MS });
      await failing.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
      const { factor: working, notifier } = await harness({ state, cooldownMs: COOLDOWN_MS });
      expect(await working.createChallenge(fixedUserId, NOW, createFakeFactorCaller())).toEqual({
        ok: true,
        data: { kind: "email-otp", expiresAt: NOW + TTL_MS },
      });
      expect(notifier.sent.map((message) => message.to)).toEqual(["aurora@example.test"]);
    });
  }

  it("reads the address before it claims the cooldown, so a failed lookup never reaches the state store", async () => {
    const inner = memoryOtpState();
    const issued: string[] = [];
    const state: OtpStateStore = {
      ...inner,
      issue: (userId, row, cooldownMs, binding, budget, origin) => {
        issued.push(userId);
        return inner.issue(userId, row, cooldownMs, binding, budget, origin);
      },
    };
    const { factor } = await harness({ state, address: () => err(new AuthStoreError("unavailable", "users.findById")) });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    expect(issued).toEqual([]);
  });

  it("rejects when the address resolver throws, without sending or claiming the cooldown", async () => {
    const state = memoryOtpState();
    const { factor, notifier } = await harness({ state, address: () => Promise.reject(new Error("users table offline")), cooldownMs: COOLDOWN_MS });
    await expect(factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller())).rejects.toThrow("users table offline");
    expect(notifier.sent).toEqual([]);
    expect(await state.read(fixedUserId, NOW, bindingA)).toEqual({ ok: true, data: null });
  });

  it("resolves the address for the identity the code is issued to", async () => {
    const asked: string[] = [];
    const { factor } = await harness({
      address: (userId) => {
        asked.push(userId);
        return ok("aurora@example.test");
      },
    });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    expect(asked).toEqual([fixedUserId]);
  });

  it("reports a failure to spend the guess as unavailable rather than as a wrong code", async () => {
    const { factor } = await harness({ state: brokenState("countAttempt") });
    expect(await factor.verifyChallenge(fixedUserId, "000000", NOW, createFakeFactorCaller())).toEqual({ ok: false, error: "unavailable" });
  });

  it("reports a failure to claim the cooldown as unavailable, and sends nothing", async () => {
    const { factor, notifier } = await harness({ state: brokenState("issue") });
    expect(await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller())).toEqual({ ok: false, error: "unavailable" });
    expect(notifier.sent).toEqual([]);
  });

  it("reports a failure to classify a refused guess as unavailable, not as expired", async () => {
    const inner = memoryOtpState();
    const state: OtpStateStore = {
      ...inner,
      read: () => Promise.resolve({ ok: false as const, error: new AuthStoreError("unavailable", "otpState.read") }),
    };
    const { factor } = await harness({ state });
    expect(await factor.verifyChallenge(fixedUserId, "000000", NOW, createFakeFactorCaller())).toEqual({ ok: false, error: "unavailable" });
  });

  it("reports a failure to clear on success as unavailable, rather than reporting a success it did not record", async () => {
    const { factor, notifier } = await harness({ state: brokenState("clear") });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    expect(await factor.verifyChallenge(fixedUserId, lastCode(notifier), NOW, createFakeFactorCaller())).toEqual({
      ok: false,
      error: "unavailable",
    });
  });
});

describe("createEmailOtpFactor — failure logs", () => {
  const outage = new AuthStoreError("unavailable", "d1.query");

  function failingOtpState(failing: keyof OtpStateStore): OtpStateStore {
    return { ...memoryOtpState(), [failing]: () => Promise.resolve(err(outage)) } as OtpStateStore;
  }

  function logged(event: string, error: Error) {
    return [{ level: "error", message: event, data: { thrown: { type: error.name } } }];
  }

  it("logs the store error when the address read fails", async () => {
    const { factor, records } = await harness({ address: () => err(outage) });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    expect(records).toEqual(logged("auth.email-otp.address.failed", outage));
  });

  it("logs the store error when claiming the cooldown fails", async () => {
    const { factor, records } = await harness({ state: failingOtpState("issue") });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    expect(records).toEqual(logged("auth.email-otp.issue.failed", outage));
  });

  it("logs the notifier's error when delivery is refused", async () => {
    const refused = new AuthStoreError("unavailable", "notify.send");
    const { factor, records } = await harness({ notifier: { send: () => Promise.resolve(err(refused)) } });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    expect(records).toEqual(logged("auth.email-otp.deliver.failed", refused));
  });

  it("logs the thrown error when the notifier rejects", async () => {
    const thrown = new Error("SMTP relay timed out");
    const { factor, records } = await harness({ notifier: { send: () => Promise.reject(thrown) } });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    expect(records).toEqual(logged("auth.email-otp.deliver.failed", thrown));
  });

  // A mail provider's message routinely echoes the recipient, and a stack repeats the message.
  class ProviderError extends Error {}
  const RECIPIENT = "aurora@example.test";
  const echoing = () => new ProviderError(`550 5.1.1 <${RECIPIENT}>: recipient mailbox unavailable`);

  for (const { name, overrides, event, type } of [
    {
      name: "a notifier rejecting",
      overrides: { notifier: { send: () => Promise.reject(echoing()) } },
      event: "auth.email-otp.deliver.failed",
      type: "ProviderError",
    },
    {
      name: "a notifier refusing",
      overrides: { notifier: { send: () => Promise.resolve(err(new AuthStoreError("unavailable", "notify.send", { cause: echoing() }))) } },
      event: "auth.email-otp.deliver.failed",
      type: "AuthStoreError",
    },
    {
      name: "an address lookup failing",
      overrides: { address: () => err(new AuthStoreError("unavailable", "users.findById", { cause: echoing() })) },
      event: "auth.email-otp.address.failed",
      type: "AuthStoreError",
    },
  ] satisfies { name: string; overrides: Partial<Parameters<typeof createEmailOtpFactor>[0]>; event: string; type: string }[]) {
    it(`logs ${name} with an error naming the recipient by event and type alone, the address nowhere in the record`, async () => {
      const { factor, records } = await harness(overrides);
      expect(await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller())).toEqual({ ok: false, error: "unavailable" });
      expect({ records, addressed: JSON.stringify(records).includes(RECIPIENT) }).toEqual({
        records: [{ level: "error", message: event, data: { thrown: { type } } }],
        addressed: false,
      });
    });
  }

  it("logs the delivery failure, then the store error, when rolling back an undelivered code fails", async () => {
    const refused = new AuthStoreError("unavailable", "notify.send");
    const { factor, records } = await harness({ notifier: { send: () => Promise.resolve(err(refused)) }, state: failingOtpState("discard") });
    expect(await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller())).toEqual({ ok: false, error: "unavailable" });
    expect(records).toEqual([...logged("auth.email-otp.deliver.failed", refused), ...logged("auth.email-otp.discard.failed", outage)]);
  });

  it("logs the store error when spending a guess fails", async () => {
    const { factor, records } = await harness({ state: failingOtpState("countAttempt") });
    await factor.verifyChallenge(fixedUserId, "000000", NOW, createFakeFactorCaller());
    expect(records).toEqual(logged("auth.email-otp.count.failed", outage));
  });

  it("logs the store error when reading the live code fails", async () => {
    const { factor, records } = await harness({ state: failingOtpState("read") });
    await factor.verifyChallenge(fixedUserId, "000000", NOW, createFakeFactorCaller());
    expect(records).toEqual(logged("auth.email-otp.read.failed", outage));
  });

  it("logs the store error when consuming the nonce fails", async () => {
    const { factor, notifier, records } = await harness({ nonces: { markConsumed: () => Promise.resolve(err(outage)) } });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    await factor.verifyChallenge(fixedUserId, lastCode(notifier), NOW, createFakeFactorCaller());
    expect(records).toEqual(logged("auth.email-otp.consume.failed", outage));
  });

  it("logs the store error when clearing a verified code fails", async () => {
    const { factor, notifier, records } = await harness({ state: failingOtpState("clear") });
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    await factor.verifyChallenge(fixedUserId, lastCode(notifier), NOW, createFakeFactorCaller());
    expect(records).toEqual(logged("auth.email-otp.clear.failed", outage));
  });

  it("logs nothing on an issue and a verification that succeed", async () => {
    const { factor, notifier, records } = await harness();
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    await factor.verifyChallenge(fixedUserId, lastCode(notifier), NOW, createFakeFactorCaller());
    expect(records).toEqual([]);
  });
});

describe("createEmailOtpFactor — the ranges it holds at construction", () => {
  async function factory(overrides: Partial<Parameters<typeof createEmailOtpFactor>[0]>) {
    const keys = await importAuthKeyRing([SECRET]);
    return () =>
      createEmailOtpFactor({
        keys,
        state: memoryOtpState(),
        nonces: memoryNonces(),
        notifier: recordingNotifier(),
        address: () => ok("aurora@example.test"),
        unlockUrl: (token) => token,
        ...overrides,
      });
  }

  it("refuses a code wider than eight digits at construction", async () => {
    expect(await factory({ digits: 9 })).toThrow(
      "createEmailOtpFactor: digits is 9, above the 8-digit ceiling — the widest code the one-time-code field renders, which is also where the authenticator app's own range ends.",
    );
  });

  it("refuses a code narrower than six digits", async () => {
    expect(await factory({ digits: 5 })).toThrow(
      "createEmailOtpFactor: digits is 5, below the 6-digit floor — the shortest code that is not trivially guessable.",
    );
  });

  it("accepts both code widths themselves", async () => {
    expect(await factory({ digits: 6 })).not.toThrow();
    expect(await factory({ digits: 8 })).not.toThrow();
  });

  it("refuses a code lifetime below the nonce store's own floor", async () => {
    expect(await factory({ ttlMs: 1_000 })).toThrow(
      "createEmailOtpFactor: ttlMs is 1000, below the 60000-millisecond floor — below a minute a mailed code can lapse before it arrives and is typed.",
    );
  });

  it("refuses a code lifetime longer than an out-of-band secret may have", async () => {
    expect(await factory({ ttlMs: 900_000 })).toThrow(
      "createEmailOtpFactor: ttlMs is 900000, above the 600000-millisecond ceiling — the ten minutes NIST SP 800-63B §5.1.3.2 allows an out-of-band secret.",
    );
  });

  it("accepts both lifetime bounds themselves", async () => {
    expect(await factory({ ttlMs: 60_000 })).not.toThrow();
    expect(await factory({ ttlMs: 600_000 })).not.toThrow();
  });

  it("refuses a budget of no guesses, which would refuse the right code too", async () => {
    expect(await factory({ maxAttempts: 0 })).toThrow(
      "createEmailOtpFactor: maxAttempts is 0, below the 1-attempt floor — a factor that admits no guess refuses the right code too.",
    );
  });

  it("refuses a budget wider than an attacker should be given", async () => {
    expect(await factory({ maxAttempts: 11 })).toThrow(
      "createEmailOtpFactor: maxAttempts is 11, above the 10-attempt ceiling — every further guess is one an attacker spends against a six-digit code.",
    );
  });

  it("accepts both budget bounds themselves", async () => {
    expect(await factory({ maxAttempts: 1 })).not.toThrow();
    expect(await factory({ maxAttempts: 10 })).not.toThrow();
  });

  it("refuses a cooldown that would leave mail volume per address unbounded", async () => {
    expect(await factory({ cooldownMs: 0 })).toThrow(
      "createEmailOtpFactor: cooldownMs is 0, below the 1000-millisecond floor — the cooldown is the only bound on how much mail one address can be sent.",
    );
  });

  it("refuses a cooldown that would lock a user out of their own sign-in", async () => {
    expect(await factory({ cooldownMs: 7_200_000 })).toThrow(
      "createEmailOtpFactor: cooldownMs is 7200000, above the 3600000-millisecond ceiling — a wait longer than an hour locks a user out of their own sign-in.",
    );
  });

  it("accepts both cooldown bounds themselves", async () => {
    expect(await factory({ cooldownMs: 1_000 })).not.toThrow();
    expect(await factory({ cooldownMs: 3_600_000 })).not.toThrow();
  });

  it("refuses a guess window a millisecond under a minute, which renews the budget faster than a code can be typed", async () => {
    expect(await factory({ guessWindowMs: 59_999 })).toThrow(
      "createEmailOtpFactor: guessWindowMs is 59999, below the 60000-millisecond floor — below a minute the window renews the budget faster than a person can type a code.",
    );
  });

  it("refuses a guess window a millisecond over a day, which holds a browser's owner out for a day", async () => {
    expect(await factory({ guessWindowMs: 86_400_001 })).toThrow(
      "createEmailOtpFactor: guessWindowMs is 86400001, above the 86400000-millisecond ceiling — a spent budget is a lockout the browser's owner waits out for the whole window.",
    );
  });

  it("accepts both guess-window bounds themselves", async () => {
    expect(await factory({ guessWindowMs: 60_000 })).not.toThrow();
    expect(await factory({ guessWindowMs: 86_400_000 })).not.toThrow();
  });

  it("refuses a fraction", async () => {
    expect(await factory({ ttlMs: 60_000.5 })).toThrow("createEmailOtpFactor: ttlMs is 60000.5, which is not a whole number.");
  });

  it("accepts every knob omitted", async () => {
    expect(await factory({})).not.toThrow();
  });
});

describe("createEmailOtpFactor — the code comparison is constant-time", () => {
  let handle: TimingProbeHandle;

  beforeEach(() => {
    handle = installTimingProbe();
  });

  afterEach(() => {
    handle.restore();
  });

  it("asks the constant-time primitive, and is told no, for a wrong code", async () => {
    const { factor, notifier } = await harness();
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const wrong = lastCode(notifier) === "000000" ? "111111" : "000000";
    const outcome = await factor.verifyChallenge(fixedUserId, wrong, NOW, createFakeFactorCaller());
    expect({ compared: handle.probe.compared, outcome }).toEqual({ compared: [false], outcome: { ok: false, error: "unrecognized" } });
  });

  it("asks the constant-time primitive, and is told yes, for the right code", async () => {
    const { factor, notifier } = await harness();
    await factor.createChallenge(fixedUserId, NOW, createFakeFactorCaller());
    const outcome = await factor.verifyChallenge(fixedUserId, lastCode(notifier), NOW, createFakeFactorCaller());
    expect({ compared: handle.probe.compared, accepted: outcome.ok }).toEqual({ compared: [true], accepted: true });
  });
});
