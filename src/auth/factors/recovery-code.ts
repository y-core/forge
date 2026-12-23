import { base32Encode } from "../../crypto/primitives/base32";
import { randomBytes } from "../../crypto/primitives/bytes";
import { sha256 } from "../../crypto/primitives/digest";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { AUTH_RECOVERY_CODE_BYTES, AUTH_RECOVERY_CODE_COUNT, AUTH_TOTP_LOCKOUT_MS, AUTH_TOTP_MAX_ATTEMPTS } from "../config";
import { resolveAuthLimit } from "../limits";
import type { AuthChallenge, AuthFactor, AuthStoreResult } from "../types";
import type { AuthFactorCaller, AuthFactorChallenge, AuthFactorReason, AuthFactorVerified } from "./types";
import type { RecoveryCodeFactorOptions, RecoveryCodeFactorService } from "./types";

const codeLength = Math.ceil((AUTH_RECOVERY_CODE_BYTES * 8) / 5);
const GROUP_LENGTH = 4;
const BASE32_CODE = /^[A-Z2-7]+$/;
const DEFAULT_MAX_ATTEMPTS = 5;
const MIN_MAX_ATTEMPTS = 1;
const MAX_MAX_ATTEMPTS = 20;
const MIN_LOCKOUT_MS = 60_000;
const MAX_LOCKOUT_MS = 86_400_000;
const STAGED_KEY_PREFIX = "recovery-stage:";
const STAGED_SET_TTL_MS = 3_600_000;

interface StagedBudget {
  readonly attempts: number;
  readonly expiresAt: number;
}

function stagedKey(userId: string): string {
  return `${STAGED_KEY_PREFIX}${userId}`;
}

function readStagedBudget(record: AuthChallenge, userId: string): StagedBudget | null {
  if (record.userId !== userId) return null;
  const [expiresAt, attempts, ...rest] = record.challenge.split(".");
  const budget = { attempts: Number(attempts), expiresAt: Number(expiresAt) };
  return rest.length === 0 && Number.isSafeInteger(budget.attempts) && Number.isSafeInteger(budget.expiresAt) ? budget : null;
}

/** A presented code with its separators and case folded away, or `null` when it cannot be a recovery code. @internal */
export function normalizeRecoveryCode(presented: string): string | null {
  const folded = presented.replace(/[\s-]/g, "").toUpperCase();
  return folded.length === codeLength && BASE32_CODE.test(folded) ? folded : null;
}

/** Spells recovery-code bytes as base32 in dash-separated groups of four. @internal */
export function formatRecoveryCode(bytes: Uint8Array): string {
  const raw = base32Encode(bytes);
  return (raw.match(new RegExp(`.{1,${GROUP_LENGTH}}`, "g")) ?? []).join("-");
}

/** The digest a recovery code is stored and looked up under: SHA-256 of the code with its separators and case folded away. @internal */
export async function hashRecoveryCode(code: string): Promise<Uint8Array<ArrayBuffer>> {
  return sha256(code.replace(/[\s-]/g, "").toUpperCase());
}

function mintRecoveryCode(): string {
  return formatRecoveryCode(randomBytes(AUTH_RECOVERY_CODE_BYTES));
}

/** Verifies a single-use recovery code, issued as a set the user confirms before it replaces the last. @public */
export function createRecoveryCodeFactor(options: RecoveryCodeFactorOptions): RecoveryCodeFactorService {
  const maxAttempts = resolveAuthLimit("createRecoveryCodeFactor", "maxAttempts", options.maxAttempts, {
    fallback: DEFAULT_MAX_ATTEMPTS,
    min: MIN_MAX_ATTEMPTS,
    max: MAX_MAX_ATTEMPTS,
    unit: "attempt",
    floor: "a single mistyped character would otherwise lock the factor out",
    ceiling: "beyond it a spent budget stops slowing anyone who is guessing",
  });
  const lockoutMs = resolveAuthLimit("createRecoveryCodeFactor", "lockoutMs", options.lockoutMs, {
    fallback: AUTH_TOTP_LOCKOUT_MS,
    min: MIN_LOCKOUT_MS,
    max: MAX_LOCKOUT_MS,
    unit: "millisecond",
    floor: "a shorter window hands the spent budget back before an attacker has to slow down",
    ceiling: "a window past a day is the permanent lock this exists to prevent",
  });

  async function spendAttempt(userId: string, at: number, caller: AuthFactorCaller): Promise<Result<AuthFactor, AuthFactorReason>> {
    const budget = { maxAttempts, lockoutMs, ceiling: null };
    const spent = await options.factors.countAttempt(userId, "recovery-code", at, budget, { sessionTokenHash: caller.sessionTokenHash });
    if (!spent.ok) return err("unavailable");
    if (spent.data.factor) return ok(spent.data.factor);
    const found = await options.factors.find(userId, "recovery-code");
    if (!found.ok) return err("unavailable");
    return err(found.data ? "too-many-attempts" : "not-enrolled");
  }

  async function holdStagedBudget(userId: string, budget: StagedBudget, at: number): Promise<boolean> {
    const ttlSeconds = Math.max(1, Math.ceil((budget.expiresAt - at) / 1000));
    const record: AuthChallenge = { challenge: `${budget.expiresAt}.${budget.attempts}`, sessionId: "", userId };
    return (await options.challenges.put(stagedKey(userId), record, ttlSeconds)).ok;
  }

  async function takeStagedBudget(userId: string, at: number): Promise<Result<StagedBudget | null, AuthFactorReason>> {
    const taken = await options.challenges.take(stagedKey(userId));
    if (!taken.ok) return err("unavailable");
    const budget = taken.data === null ? null : readStagedBudget(taken.data, userId);
    return ok(budget !== null && at < budget.expiresAt ? budget : null);
  }

  async function spendStagedGuess(userId: string, budget: StagedBudget, at: number): Promise<Result<never, AuthFactorReason>> {
    const attempts = budget.attempts + 1;
    if (attempts >= maxAttempts) {
      return (await options.codes.stage(userId, [], at)).ok ? err("too-many-attempts") : err("unavailable");
    }
    return (await holdStagedBudget(userId, { ...budget, attempts }, at)) ? err("unrecognized") : err("unavailable");
  }

  async function createChallenge(userId: string, at: number): Promise<Result<AuthFactorChallenge, AuthFactorReason>> {
    const found = await options.factors.find(userId, "recovery-code");
    if (!found.ok) return err("unavailable");
    if (!found.data || found.data.confirmedAt === null) return err("not-enrolled");
    return ok({ kind: "recovery-code", expiresAt: at + lockoutMs });
  }

  async function verifyChallenge(
    userId: string,
    presented: string,
    at: number,
    caller: AuthFactorCaller,
  ): Promise<Result<AuthFactorVerified, AuthFactorReason>> {
    const spent = await spendAttempt(userId, at, caller);
    if (!spent.ok) return err(spent.error);
    if (spent.data.confirmedAt === null) return err("not-enrolled");
    const code = normalizeRecoveryCode(presented);
    if (code === null) return err("unrecognized");
    const consumed = await options.codes.consume(userId, spent.data.id, await hashRecoveryCode(code), at, AUTH_TOTP_MAX_ATTEMPTS, {
      sessionTokenHash: caller.sessionTokenHash,
    });
    if (!consumed.ok) return err("unavailable");
    if (!consumed.data.consumed) return err("unrecognized");
    const { guesses } = consumed.data;
    return ok({ kind: "recovery-code", userId, verifiedAt: at, ...(guesses === null ? {} : { guessed: { factorKind: "totp-app", guesses } }) });
  }

  async function beginEnrollment(userId: string, at: number): Promise<Result<AuthFactorChallenge, AuthFactorReason>> {
    const found = await options.factors.find(userId, "recovery-code");
    if (!found.ok) return err("unavailable");
    if (!found.data) {
      const enrolled = await options.factors.enroll({ userId, kind: "recovery-code", confirmedAt: null }, at);
      if (!enrolled.ok && enrolled.error.code !== "conflict") return err("unavailable");
    }
    const codes = Array.from({ length: AUTH_RECOVERY_CODE_COUNT }, mintRecoveryCode);
    const hashes = await Promise.all(codes.map(hashRecoveryCode));
    const staged = await options.codes.stage(userId, hashes, at);
    if (!staged.ok) return err("unavailable");
    if (!(await holdStagedBudget(userId, { attempts: 0, expiresAt: at + STAGED_SET_TTL_MS }, at))) return err("unavailable");
    return ok({ kind: "recovery-code", expiresAt: at + STAGED_SET_TTL_MS, options: { codes } });
  }

  async function completeEnrollment(
    userId: string,
    presented: string,
    at: number,
    caller: AuthFactorCaller,
  ): Promise<Result<AuthFactor, AuthFactorReason>> {
    if (caller.sessionTokenHash === null) return err("unavailable");
    const found = await options.factors.find(userId, "recovery-code");
    if (!found.ok) return err("unavailable");
    if (!found.data) return err("not-enrolled");
    // Taken out of the store for the comparison, so two confirmations racing cannot both hold it.
    const taken = await takeStagedBudget(userId, at);
    if (!taken.ok) return err(taken.error);
    const budget = taken.data;
    if (budget === null) return err("expired");

    const code = normalizeRecoveryCode(presented);
    if (code === null) return spendStagedGuess(userId, budget, at);
    const hash = await hashRecoveryCode(code);
    const held = await options.codes.holdsStaged(userId, hash);
    if (!held.ok) {
      await holdStagedBudget(userId, budget, at);
      return err("unavailable");
    }
    if (!held.data) return spendStagedGuess(userId, budget, at);
    const committed = await options.codes.commit(userId, found.data.id, hash, at, { sessionTokenHash: caller.sessionTokenHash });
    if (!committed.ok) {
      await holdStagedBudget(userId, budget, at);
      return err("unavailable");
    }
    if (!committed.data) return err("unrecognized");
    return ok({ ...found.data, failedAttempts: 0, confirmedAt: found.data.confirmedAt ?? at, updatedAt: at });
  }

  async function listEnrollments(userId: string): Promise<AuthStoreResult<readonly AuthFactor[]>> {
    const found = await options.factors.find(userId, "recovery-code");
    return found.ok ? ok(found.data ? [found.data] : []) : err(found.error);
  }

  return {
    kind: "recovery-code",
    enrollment: "explicit",
    capabilities: { stepUp: true },
    challengeTtlMs: lockoutMs,
    codeDigits: null,
    codePeriodSeconds: null,
    reissueAfterMs: null,
    attemptWindowMs: lockoutMs,
    createChallenge,
    verifyChallenge,
    beginEnrollment,
    completeEnrollment,
    listEnrollments,
    remaining: (userId) => options.codes.remaining(userId),
  };
}
