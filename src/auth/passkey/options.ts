import { base64urlEncode, randomBytes } from "../../crypto/primitives/mod";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import {
  AUTH_PASSKEY_CHALLENGE_BYTES,
  AUTH_PASSKEY_CHALLENGE_MAX_BYTES,
  AUTH_PASSKEY_CHALLENGE_MIN_BYTES,
  AUTH_PASSKEY_TTL_MAX_SECONDS,
  AUTH_PASSKEY_TTL_MIN_SECONDS,
  AUTH_PASSKEY_TTL_SECONDS,
  AUTH_SUPPORTED_ALGORITHMS,
} from "../config";
import type { AuthStoreError } from "../errors";
import { authLimit } from "../limits";
import type { AuthAlgorithm, AuthChallenge } from "../types";
import type {
  PasskeyCeremonyOptions,
  PasskeyRegistrationOptions,
  PasskeyRegistrationSubject,
  PasskeyRequestOptions,
  PublicKeyCredentialDescriptor,
} from "./types";

function descriptorsOf(credentials: readonly { credentialId: string; transports: readonly string[] }[]): PublicKeyCredentialDescriptor[] {
  return credentials.map((credential) =>
    credential.transports.length > 0
      ? { type: "public-key" as const, id: credential.credentialId, transports: credential.transports }
      : { type: "public-key" as const, id: credential.credentialId },
  );
}

function challengeBytes(operation: string, requested: number | undefined): number {
  return authLimit(operation, "challengeBytes", requested, {
    fallback: AUTH_PASSKEY_CHALLENGE_BYTES,
    min: AUTH_PASSKEY_CHALLENGE_MIN_BYTES,
    max: AUTH_PASSKEY_CHALLENGE_MAX_BYTES,
    unit: "byte",
    floor: "the floor WebAuthn states for a ceremony challenge",
    ceiling: "a challenge is stored and sent on every ceremony, and no authenticator asks for more",
  });
}

/** Seconds a ceremony this deployment starts stays answerable, refused outside the range a ceremony can use. @internal */
export function passkeyTtlSeconds(operation: string, requested: number | undefined): number {
  return authLimit(operation, "ttlSeconds", requested, {
    fallback: AUTH_PASSKEY_TTL_SECONDS,
    min: AUTH_PASSKEY_TTL_MIN_SECONDS,
    max: AUTH_PASSKEY_TTL_MAX_SECONDS,
    unit: "second",
    floor: "less time than an authenticator prompt takes to answer, so a slow one would lose the race",
    ceiling: "a replayable ceremony challenge must not stay live longer than an emailed code",
  });
}

/** The COSE algorithms a ceremony offers and accepts, refused when the configured list is empty. @internal */
export function passkeyAlgorithms(operation: string, requested: readonly AuthAlgorithm[] | undefined): readonly AuthAlgorithm[] {
  if (requested?.length === 0) {
    throw new Error(`${operation}: \`algorithms\` is empty — name at least one COSE algorithm, or omit it for AUTH_SUPPORTED_ALGORITHMS`);
  }
  return requested ?? AUTH_SUPPORTED_ALGORITHMS;
}

/** The key a ceremony's challenge is stored under, bound to the session that started it. @internal */
export function passkeyChallengeKey(ceremony: "register" | "authenticate", sessionId: string): string {
  return `passkey:${ceremony}:${sessionId}`;
}

/** Builds the registration options, storing the challenge against the session that asked for it. @public */
export async function createPasskeyRegistrationOptions(
  options: PasskeyCeremonyOptions,
  subject: PasskeyRegistrationSubject,
): Promise<Result<PasskeyRegistrationOptions, AuthStoreError>> {
  const algorithms = passkeyAlgorithms("createPasskeyRegistrationOptions", options.algorithms);
  const existing = await options.credentials.listByUser(subject.userId);
  if (!existing.ok) return err(existing.error);

  const challenge = base64urlEncode(randomBytes(challengeBytes("createPasskeyRegistrationOptions", options.challengeBytes)));
  const ttlSeconds = passkeyTtlSeconds("createPasskeyRegistrationOptions", options.ttlSeconds);
  const record: AuthChallenge = { challenge, sessionId: subject.sessionId, userId: subject.userId };
  const stored = await options.challenges.put(passkeyChallengeKey("register", subject.sessionId), record, ttlSeconds);
  if (!stored.ok) return err(stored.error);

  return ok({
    rp: { id: options.rpId, name: options.rpName },
    user: { id: subject.userHandle, name: subject.name, displayName: subject.displayName },
    challenge,
    // Built from the configured set, so the browser is never offered an algorithm this deployment
    // cannot verify — enrolling one would lock the user out of the account they just created.
    pubKeyCredParams: algorithms.map((alg) => ({ type: "public-key" as const, alg })),
    timeout: ttlSeconds * 1000,
    // `none` only: every attestation format forge would otherwise have to parse is a verification
    // path it does not implement, and a format it cannot check is one it must not claim to.
    attestation: "none",
    // The browser refuses a re-enrollment of an authenticator already registered here, so the
    // conflict surfaces in the ceremony rather than as a unique-constraint failure afterwards.
    excludeCredentials: descriptorsOf(existing.data),
    // `required`, matching the verifier's own default: a ceremony that only prefers UV can produce a
    // presence-only assertion the browser accepts and `verifyPasskeyRegistration` then refuses.
    authenticatorSelection: { residentKey: options.residentKey ?? "preferred", userVerification: options.userVerification ?? "required" },
  });
}

/** Builds the authentication options for the user `subject.userId` names, allowing only their credentials and storing the challenge against the session that asked for it. @public */
export async function createPasskeyRequestOptions(
  options: PasskeyCeremonyOptions,
  subject: { readonly sessionId: string; readonly userId: string },
): Promise<Result<PasskeyRequestOptions, AuthStoreError>> {
  const allow = await options.credentials.listByUser(subject.userId);
  if (!allow.ok) return err(allow.error);

  const challenge = base64urlEncode(randomBytes(challengeBytes("createPasskeyRequestOptions", options.challengeBytes)));
  const ttlSeconds = passkeyTtlSeconds("createPasskeyRequestOptions", options.ttlSeconds);
  const record: AuthChallenge = { challenge, sessionId: subject.sessionId, userId: subject.userId };
  const stored = await options.challenges.put(passkeyChallengeKey("authenticate", subject.sessionId), record, ttlSeconds);
  if (!stored.ok) return err(stored.error);

  return ok({
    rpId: options.rpId,
    challenge,
    timeout: ttlSeconds * 1000,
    userVerification: options.userVerification ?? "required",
    allowCredentials: descriptorsOf(allow.data),
  });
}
