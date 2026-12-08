import { base64urlEncode, randomBytes } from "../../crypto/primitives/mod";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { AUTH_PASSKEY_ASSERTION_ID_MAX, AUTH_PASSKEY_ASSERTION_ID_SHAPE } from "../config";
import { AuthStoreError } from "../errors";
import { verifyPasskeyAuthentication } from "../passkey/authenticate";
import { createPasskeyRegistrationOptions, createPasskeyRequestOptions, passkeyAlgorithms, passkeyTtlSeconds } from "../passkey/options";
import { verifyPasskeyRegistration } from "../passkey/register";
import type { PasskeyAssertionCredential, PasskeyAuthenticationReason } from "../passkey/types";
import type { PasskeyCeremonyOptions } from "../passkey/types";
import type { PasskeyRegistrationCredential, PasskeyRegistrationReason } from "../passkey/types";
import type { AuthFactor, AuthStoreResult } from "../types";
import type { AuthFactorCaller, AuthFactorChallenge, AuthFactorReason, AuthFactorVerified, EnrollableFactorService } from "./types";
import type { PasskeyFactorOptions } from "./types";

const WEBAUTHN_HANDLE_BYTES = 64;

function jsonObject(presented: string): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = JSON.parse(presented);
  } catch {
    return null;
  }
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function ceremonyFields(value: unknown): { id: string; response: Record<string, unknown> } | null {
  const parsed = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  const id = parsed?.id;
  const response = parsed?.response;
  if (typeof id !== "string" || typeof response !== "object" || response === null) return null;
  return { id, response: response as Record<string, unknown> };
}

function parseRegistrationCredential(presented: unknown): PasskeyRegistrationCredential | null {
  const fields = ceremonyFields(presented);
  if (!fields) return null;
  const { clientDataJSON, attestationObject, transports } = fields.response;
  if (typeof clientDataJSON !== "string" || typeof attestationObject !== "string") return null;
  return {
    id: fields.id,
    response: {
      clientDataJSON,
      attestationObject,
      ...(Array.isArray(transports) ? { transports: transports.filter((value): value is string => typeof value === "string") } : {}),
    },
  };
}

// The name the visitor typed rides in the factor's own opaque payload rather than in a fourth
// parameter on `completeEnrollment`, which every other factor would then carry for nothing.
function parseEnrollment(presented: string): { credential: PasskeyRegistrationCredential; label: string | null } | null {
  const envelope = jsonObject(presented);
  const credential = parseRegistrationCredential(envelope?.credential);
  if (credential === null) return null;
  const nickname = envelope?.nickname;
  const label = typeof nickname === "string" ? nickname.trim() : "";
  return { credential, label: label === "" ? null : label };
}

function parseAssertionCredential(presented: string): PasskeyAssertionCredential | null {
  const fields = ceremonyFields(jsonObject(presented));
  if (!fields) return null;
  // Bounded and shaped before the store: an id of any length and any alphabet otherwise reaches
  // `findByCredentialId` as a bind parameter.
  if (fields.id.length === 0 || fields.id.length > AUTH_PASSKEY_ASSERTION_ID_MAX) return null;
  if (!AUTH_PASSKEY_ASSERTION_ID_SHAPE.test(fields.id)) return null;
  const { clientDataJSON, authenticatorData, signature, userHandle } = fields.response;
  if (typeof clientDataJSON !== "string" || typeof authenticatorData !== "string" || typeof signature !== "string") return null;
  return { id: fields.id, response: { clientDataJSON, authenticatorData, signature, ...(typeof userHandle === "string" ? { userHandle } : {}) } };
}

function prfSalt(hook: "registration" | "stepUp", salt: Uint8Array<ArrayBuffer>): string {
  if (!(salt instanceof Uint8Array) || salt.byteLength === 0) {
    const returned = salt instanceof Uint8Array ? "an empty salt" : "a value that is not a Uint8Array";
    throw new Error(`createPasskeyFactor: prf.${hook} returned ${returned} — a PRF salt is a non-empty Uint8Array.`);
  }
  return base64urlEncode(salt);
}

function ceremonyReason(error: PasskeyAuthenticationReason | PasskeyRegistrationReason | AuthStoreError): AuthFactorReason {
  if (error instanceof AuthStoreError) return "unavailable";
  return error === "challenge-not-found" ? "expired" : "unrecognized";
}

// A passkey only ever steps up, and a step-up exists to demand a fresh human gesture — so
// verification is required, with no role left to weaken it.
/** Runs the passkey ceremonies behind the factor contract, always requiring the authenticator to verify the user. @public */
export function createPasskeyFactor(options: PasskeyFactorOptions): EnrollableFactorService<"passkey"> {
  const userVerification = "required";
  const requireUserVerification = true;
  const ttlSeconds = passkeyTtlSeconds("createPasskeyFactor", options.ttlSeconds);
  const algorithms = passkeyAlgorithms("createPasskeyFactor", options.algorithms);

  function ceremonyOptions(): PasskeyCeremonyOptions {
    return {
      rpId: options.rpId,
      rpName: options.rpName,
      challenges: options.challenges,
      credentials: options.credentials,
      userVerification,
      ttlSeconds,
      algorithms,
    };
  }

  function verifyOptions() {
    return {
      rpId: options.rpId,
      origin: options.origin,
      challenges: options.challenges,
      credentials: options.credentials,
      requireUserVerification,
      algorithms,
    };
  }

  async function resolveUserHandle(userId: string, at: number): Promise<Result<Uint8Array<ArrayBuffer>, AuthFactorReason>> {
    const found = await options.users.findById(userId);
    if (!found.ok) return err("unavailable");
    if (!found.data) return err("unrecognized");
    if (found.data.webauthnId) return ok(found.data.webauthnId);
    // Minted lazily and set only if absent, so a request that lost the race reads back the handle
    // the winner minted rather than failing on a conflict it can do nothing about.
    const minted = await options.users.setWebAuthnIdIfAbsent(userId, randomBytes(WEBAUTHN_HANDLE_BYTES), at);
    if (!minted.ok) return err("unavailable");
    const handle = minted.data?.webauthnId;
    return handle ? ok(handle) : err("unrecognized");
  }

  async function stepUpSalts(userId: string, ids: readonly string[]): Promise<Record<string, { first: string }> | null> {
    const stepUp = options.prf?.stepUp;
    if (!stepUp || ids.length === 0) return null;
    const salts = await stepUp(userId, ids);
    const entries = ids.flatMap((id) => {
      const salt = salts.get(id);
      return salt === undefined ? [] : [[id, { first: prfSalt("stepUp", salt) }] as const];
    });
    return entries.length > 0 ? Object.fromEntries(entries) : null;
  }

  async function createChallenge(userId: string, at: number): Promise<Result<AuthFactorChallenge, AuthFactorReason>> {
    const built = await createPasskeyRequestOptions(ceremonyOptions(), { sessionId: options.sessionId, userId });
    if (!built.ok) return err("unavailable");
    const evalByCredential = await stepUpSalts(
      userId,
      built.data.allowCredentials.map((descriptor) => descriptor.id),
    );
    const challengeOptions = evalByCredential ? { ...built.data, extensions: { prf: { evalByCredential } } } : { ...built.data };
    return ok({ kind: "passkey", expiresAt: at + ttlSeconds * 1000, options: challengeOptions });
  }

  async function verifyChallenge(
    userId: string,
    presented: string,
    at: number,
    caller: AuthFactorCaller,
  ): Promise<Result<AuthFactorVerified, AuthFactorReason>> {
    const credential = parseAssertionCredential(presented);
    if (!credential) return err("unrecognized");
    const verified = await verifyPasskeyAuthentication(
      { ...verifyOptions(), users: options.users },
      { sessionId: options.sessionId, credential, origin: { keep: caller.keep } },
      at,
    );
    if (!verified.ok) return err(ceremonyReason(verified.error));
    if (verified.data.user.id !== userId) return err("unrecognized");
    const { guesses } = verified.data;
    return ok({ kind: "passkey", userId, verifiedAt: at, ...(guesses === null ? {} : { guessed: { factorKind: "totp-app", guesses } }) });
  }

  async function beginEnrollment(userId: string, at: number): Promise<Result<AuthFactorChallenge, AuthFactorReason>> {
    const handle = await resolveUserHandle(userId, at);
    if (!handle.ok) return err(handle.error);
    const subject = await options.subject(userId);
    const registrationSalt = await options.prf?.registration?.(userId);
    const prf = registrationSalt == null ? null : { eval: { first: prfSalt("registration", registrationSalt) } };
    const built = await createPasskeyRegistrationOptions(ceremonyOptions(), {
      userId,
      userHandle: base64urlEncode(handle.data),
      name: subject.name,
      displayName: subject.displayName,
      sessionId: options.sessionId,
    });
    if (!built.ok) return err("unavailable");
    const enrollmentOptions = prf ? { ...built.data, extensions: { prf } } : { ...built.data };
    return ok({ kind: "passkey", expiresAt: at + ttlSeconds * 1000, options: enrollmentOptions });
  }

  async function completeEnrollment(
    userId: string,
    presented: string,
    at: number,
    caller: AuthFactorCaller,
  ): Promise<Result<AuthFactor, AuthFactorReason>> {
    const enrollment = parseEnrollment(presented);
    if (!enrollment) return err("unrecognized");
    const origin = { keep: caller.keep };
    const verified = await verifyPasskeyRegistration(
      verifyOptions(),
      { sessionId: options.sessionId, userId, credential: enrollment.credential, label: enrollment.label, origin },
      at,
    );
    if (!verified.ok) return err(ceremonyReason(verified.error));

    // The ceremony is the confirmation: the user held the authenticator and answered its prompt,
    // which is the same proof a later step-up would ask for.
    const existing = await options.factors.find(userId, "passkey");
    if (!existing.ok) return err("unavailable");
    if (existing.data?.confirmedAt != null) return ok(existing.data);
    if (existing.data) {
      const confirmed = await options.factors.confirm(existing.data.id, userId, at, origin);
      if (!confirmed.ok) return err("unavailable");
      return ok({ ...existing.data, confirmedAt: at, updatedAt: at });
    }
    const enrolled = await options.factors.enroll({ userId, kind: "passkey", confirmedAt: at }, at);
    // A concurrent enrollment raced the `find` above and reached the unique index first, which is the
    // account's own second attempt rather than an outage.
    if (!enrolled.ok) return err(enrolled.error.code === "conflict" ? "already-enrolled" : "unavailable");
    return ok(enrolled.data);
  }

  async function listEnrollments(userId: string): Promise<AuthStoreResult<readonly AuthFactor[]>> {
    const found = await options.factors.find(userId, "passkey");
    return found.ok ? ok(found.data ? [found.data] : []) : err(found.error);
  }

  return {
    kind: "passkey",
    enrollment: "explicit",
    capabilities: { stepUp: true },
    challengeTtlMs: ttlSeconds * 1000,
    // A ceremony, not a code: there is no field for a page to size.
    codeDigits: null,
    codePeriodSeconds: null,
    reissueAfterMs: null,
    createChallenge,
    verifyChallenge,
    beginEnrollment,
    completeEnrollment,
    listEnrollments,
  };
}
