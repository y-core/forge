import { randomBytes } from "../../crypto/primitives/bytes";
import { sha256 } from "../../crypto/primitives/digest";
import { timingSafeEqual } from "../../crypto/primitives/timing";
import { createLogger } from "../../logging/logger";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import {
  AUTH_NOTIFY_TIMEOUT_MS,
  AUTH_OTP_COOLDOWN_MS,
  AUTH_OTP_DIGITS,
  AUTH_OTP_GUESS_CEILING,
  AUTH_OTP_GUESS_WINDOW_MS,
  AUTH_OTP_MAX_ATTEMPTS,
  AUTH_OTP_MAX_PENDING,
  AUTH_OTP_TTL_MS,
  AUTH_OTP_UNLOCK_TTL_MS,
} from "../config";
import { summarizeAuthFailure } from "../errors";
import { deriveAuthNonceKey, deriveAuthNonceTtlSeconds, sealAuthStandInToken, decodeAuthToken, encodeAuthToken } from "../keys/token";
import { resolveAuthLimit } from "../limits";
import type { AuthOtpGuessBudget, AuthStoreResult } from "../types";
import { encodeAuthOtpUnlockToken } from "./email-otp-unlock";
import type { AuthFactorCaller, AuthFactorChallenge, AuthFactorReason, AuthFactorVerified, ImplicitFactorService } from "./types";
import type { EmailOtpOptions } from "./types";

const MIN_DIGITS = 6;
const MAX_DIGITS = 8;
const MIN_TTL_MS = 60_000;
const MAX_TTL_MS = 600_000;
const MIN_MAX_ATTEMPTS = 1;
const MAX_MAX_ATTEMPTS = 10;
const MIN_COOLDOWN_MS = 1_000;
const MAX_COOLDOWN_MS = 3_600_000;
const MIN_GUESS_WINDOW_MS = 60_000;
const MAX_GUESS_WINDOW_MS = 86_400_000;

const PAYLOAD_SEPARATOR = "\0";

function randomCode(digits: number): string {
  const ceiling = 10 ** digits;
  // Rejection sampling: a plain modulo of a 32-bit draw would make the low codes more likely.
  const limit = Math.floor(0x1_0000_0000 / ceiling) * ceiling;
  for (;;) {
    const value = new DataView(randomBytes(4).buffer).getUint32(0, false);
    if (value < limit) return (value % ceiling).toString().padStart(digits, "0");
  }
}

/** Issues, delivers and verifies an emailed one-time code. @public */
export function createEmailOtpFactor(options: EmailOtpOptions): ImplicitFactorService<"email-otp"> {
  const digits = resolveAuthLimit("createEmailOtpFactor", "digits", options.digits, {
    fallback: AUTH_OTP_DIGITS,
    min: MIN_DIGITS,
    max: MAX_DIGITS,
    unit: "digit",
    floor: "the shortest code that is not trivially guessable",
    ceiling: "the widest code the one-time-code field renders, which is also where the authenticator app's own range ends",
  });
  const ttlMs = resolveAuthLimit("createEmailOtpFactor", "ttlMs", options.ttlMs, {
    fallback: AUTH_OTP_TTL_MS,
    min: MIN_TTL_MS,
    max: MAX_TTL_MS,
    unit: "millisecond",
    floor: "below a minute a mailed code can lapse before it arrives and is typed",
    ceiling: "the ten minutes NIST SP 800-63B §5.1.3.2 allows an out-of-band secret",
  });
  const maxAttempts = resolveAuthLimit("createEmailOtpFactor", "maxAttempts", options.maxAttempts, {
    fallback: AUTH_OTP_MAX_ATTEMPTS,
    min: MIN_MAX_ATTEMPTS,
    max: MAX_MAX_ATTEMPTS,
    unit: "attempt",
    floor: "a factor that admits no guess refuses the right code too",
    ceiling: "every further guess is one an attacker spends against a six-digit code",
  });
  const guessWindowMs = resolveAuthLimit("createEmailOtpFactor", "guessWindowMs", options.guessWindowMs, {
    fallback: AUTH_OTP_GUESS_WINDOW_MS,
    min: MIN_GUESS_WINDOW_MS,
    max: MAX_GUESS_WINDOW_MS,
    unit: "millisecond",
    floor: "below a minute the window renews the budget faster than a person can type a code",
    ceiling: "a spent budget is a lockout an attacker holds on the user's behalf for the whole window",
  });
  const cooldownMs = resolveAuthLimit("createEmailOtpFactor", "cooldownMs", options.cooldownMs, {
    fallback: AUTH_OTP_COOLDOWN_MS,
    min: MIN_COOLDOWN_MS,
    max: MAX_COOLDOWN_MS,
    unit: "millisecond",
    floor: "the cooldown is the only bound on how much mail one address can be sent",
    ceiling: "a wait longer than an hour locks a user out of their own sign-in",
  });

  const budget: AuthOtpGuessBudget = { maxAttempts, windowMs: guessWindowMs, ceiling: AUTH_OTP_GUESS_CEILING };

  const logger = options.logger ?? createLogger("auth/factors");

  async function deliverCode(to: string, code: string, expiresAt: number): Promise<Result<void, unknown>> {
    try {
      return await options.notifier.send({ to, kind: "otp", code, expiresAt }, AbortSignal.timeout(AUTH_NOTIFY_TIMEOUT_MS));
    } catch (error) {
      return err(error);
    }
  }

  async function mailUnlockLink(to: string, userId: string, lockedAt: number, at: number): Promise<Result<void, unknown>> {
    try {
      const token = await encodeAuthOtpUnlockToken(options.keys, { userId, lockedAt }, at);
      const message = { to, kind: "otp-unlock", url: options.unlockUrl(token), expiresAt: at + AUTH_OTP_UNLOCK_TTL_MS } as const;
      return await options.notifier.send(message, AbortSignal.timeout(AUTH_NOTIFY_TIMEOUT_MS));
    } catch (error) {
      return err(error);
    }
  }

  function mailUnlockLater(userId: string, lockedAt: number, at: number): void {
    const work = Promise.resolve()
      .then(async () => {
        const to = await options.address(userId);
        return to.ok ? mailUnlockLink(to.data, userId, lockedAt, at) : err(to.error);
      })
      .then(
        (mailed) => {
          if (!mailed.ok) logger.error("auth.email-otp.unlock.failed", { thrown: summarizeAuthFailure(mailed.error) });
        },
        (error: unknown) => logger.error("auth.email-otp.unlock.failed", { thrown: summarizeAuthFailure(error) }),
      )
      .then(() => logger.flush());
    options.defer(work);
  }

  function unavailable(event: string, error: unknown): Result<never, AuthFactorReason> {
    logger.error(event, { thrown: summarizeAuthFailure(error) });
    return err("unavailable");
  }

  async function createChallenge(userId: string, at: number, caller: AuthFactorCaller): Promise<Result<AuthFactorChallenge, AuthFactorReason>> {
    const issued = await issueChallenge(userId, at, caller);
    if (issued.logged) await logger.flush();
    return issued.outcome;
  }

  async function issueChallenge(
    userId: string,
    at: number,
    caller: AuthFactorCaller,
  ): Promise<{ readonly outcome: Result<AuthFactorChallenge, AuthFactorReason>; readonly logged: boolean }> {
    const settled = (outcome: Result<AuthFactorChallenge, AuthFactorReason>, logged = false) => ({ outcome, logged });
    if (caller.binding === null) return settled(err("unavailable"));
    const binding = await sha256(caller.binding);
    const to = await options.address(userId);
    if (!to.ok) return settled(unavailable("auth.email-otp.address.failed", to.error), true);
    const code = randomCode(digits);
    const token = await encodeAuthToken(options.keys, "verify", `${userId}${PAYLOAD_SEPARATOR}${code}`, ttlMs, { now: at });
    const expiresAt = at + ttlMs;

    const claimed = await options.state.issue(userId, { token, attempts: 0, issuedAt: at, expiresAt }, cooldownMs, binding, AUTH_OTP_MAX_PENDING);
    if (!claimed.ok) return settled(unavailable("auth.email-otp.issue.failed", claimed.error), true);
    if (claimed.data.status === "refused") return settled(err("too-soon"));
    if (claimed.data.status === "locked") {
      const mailed = await mailUnlockLink(to.data, userId, claimed.data.lockedAt, at);
      if (!mailed.ok) logger.error("auth.email-otp.unlock.failed", { thrown: summarizeAuthFailure(mailed.error) });
      return settled(err("locked"), !mailed.ok);
    }

    const delivered = await deliverCode(to.data, code, expiresAt);
    if (!delivered.ok) {
      const failure = unavailable("auth.email-otp.deliver.failed", delivered.error);
      const discarded = await options.state.discard(userId, token);
      if (!discarded.ok) unavailable("auth.email-otp.discard.failed", discarded.error);
      return settled(failure, true);
    }
    return settled(ok({ kind: "email-otp", expiresAt }));
  }

  async function verifyChallenge(
    userId: string,
    presented: string,
    at: number,
    caller: AuthFactorCaller,
  ): Promise<Result<AuthFactorVerified, AuthFactorReason>> {
    if (caller.binding === null) return err("unavailable");
    const binding = await sha256(caller.binding);
    const counted = await options.state.countAttempt(userId, at, budget, binding, { sessionTokenHash: caller.sessionTokenHash });
    if (!counted.ok) return unavailable("auth.email-otp.count.failed", counted.error);

    // Read and opened on every outcome, not only where the answer needs them: a refusal that
    // short-circuited past either told an attacker, by its cost, which refusal it was.
    const live = await options.state.read(userId, at, binding);
    if (!live.ok) return unavailable("auth.email-otp.read.failed", live.error);
    const spent = counted.data.state;
    const token = spent === null ? await sealAuthStandInToken(options.keys, "verify") : spent.token;
    const decoded = await decodeAuthToken(options.keys, "verify", token, { now: at });
    if (counted.data.lockStarted) {
      mailUnlockLater(userId, at, at);
      return err("lock-started");
    }
    if (spent === null) return err(counted.data.lockedAt !== null ? "locked" : live.data === null ? "expired" : "too-many-attempts");
    if (!decoded.ok) return err(decoded.error === "expired" ? "expired" : "unrecognized");

    const [subject, code] = decoded.data.payload.split(PAYLOAD_SEPARATOR);
    if (subject !== userId || code === undefined || !timingSafeEqual(code, presented)) return err("unrecognized");

    const nonce = await deriveAuthNonceKey(options.keys, spent.token);
    if (!nonce.ok) return err("unrecognized");
    const fresh = await options.nonces.markConsumed(nonce.data, deriveAuthNonceTtlSeconds(ttlMs));
    if (!fresh.ok) return unavailable("auth.email-otp.consume.failed", fresh.error);
    if (!fresh.data) return err("consumed");

    const cleared = await options.state.clear(userId, at, maxAttempts, { sessionTokenHash: caller.sessionTokenHash });
    if (!cleared.ok) return unavailable("auth.email-otp.clear.failed", cleared.error);
    const guesses = cleared.data;
    return ok({ kind: "email-otp", userId, verifiedAt: at, ...(guesses === null ? {} : { guessed: { factorKind: "email-otp", guesses } }) });
  }

  return {
    kind: "email-otp",
    enrollment: "implicit",
    capabilities: { stepUp: true },
    challengeTtlMs: ttlMs,
    codeDigits: digits,
    codePeriodSeconds: null,
    reissueAfterMs: cooldownMs,
    attemptWindowMs: guessWindowMs,
    createChallenge,
    verifyChallenge,
    listEnrollments: (): Promise<AuthStoreResult<readonly never[]>> => Promise.resolve(ok([])),
  };
}
