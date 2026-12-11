import { base64urlDecodeOrNull } from "../../crypto/primitives/base64";
import { concatBytes } from "../../crypto/primitives/bytes";
import { sha256 } from "../../crypto/primitives/digest";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { AUTH_PASSKEY_ASSERTION_ID_MAX, AUTH_PASSKEY_ASSERTION_ID_SHAPE, AUTH_TOTP_MAX_ATTEMPTS } from "../config";
import type { AuthStoreError } from "../errors";
import type { AuthCredential, AuthStoreResult, AuthUser } from "../types";
import { verifyAuthData } from "./auth-data";
import { verifyClientData } from "./client-data";
import { decodeCosePublicKey } from "./cose";
import { resolvePasskeyAlgorithms, derivePasskeyChallengeKey } from "./options";
import { verifyPasskeySignature } from "./signature";
import type { CosePublicKey } from "./types";
import type { PasskeyAuthentication, PasskeyAuthenticationInput, PasskeyAuthenticationReason, PasskeyAuthenticationVerifyOptions } from "./types";

function isAssertionId(id: string): boolean {
  return id.length > 0 && id.length <= AUTH_PASSKEY_ASSERTION_ID_MAX && AUTH_PASSKEY_ASSERTION_ID_SHAPE.test(id);
}

function storedKey(credential: AuthCredential): CosePublicKey | null {
  try {
    return decodeCosePublicKey(credential.publicKey).key;
  } catch {
    return null;
  }
}

async function signedBytes(authenticatorData: Uint8Array<ArrayBuffer>, clientData: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return concatBytes(authenticatorData, await sha256(clientData));
}

function resolveSubject(options: PasskeyAuthenticationVerifyOptions, credential: AuthCredential, handle: string | undefined) {
  if (handle === undefined) return options.users.findById(credential.userId);
  const bytes = base64urlDecodeOrNull(handle);
  // A user handle the authenticator sends must name the credential's own account (WebAuthn L3 §7.2). It is
  // a BLOB column, so it is decoded once here rather than compared in the base64url the wire uses.
  if (!bytes) return Promise.resolve(ok(null) as AuthStoreResult<AuthUser | null>);
  return options.users.findByWebAuthnId(bytes);
}

/** Verifies an authentication ceremony, refreshing the credential's counter and backup flag on success. @public */
export async function verifyPasskeyAuthentication(
  options: PasskeyAuthenticationVerifyOptions,
  input: PasskeyAuthenticationInput,
  at: number,
): Promise<Result<PasskeyAuthentication, PasskeyAuthenticationReason | AuthStoreError>> {
  const allowed = resolvePasskeyAlgorithms("verifyPasskeyAuthentication", options.algorithms);
  // Taken before anything is judged, for the reason registration takes it first: a challenge that
  // survives a refusal is a challenge an attacker may keep guessing against.
  const taken = await options.challenges.take(derivePasskeyChallengeKey("authenticate", input.sessionId));
  if (!taken.ok) return err(taken.error);
  if (taken.data === null) return err("challenge-not-found");
  if (taken.data.sessionId !== input.sessionId) return err("session-mismatch");
  if (!isAssertionId(input.credential.id)) return err("unrecognized");

  const response = input.credential.response;
  const clientDataBytes = base64urlDecodeOrNull(response.clientDataJSON);
  if (!clientDataBytes) return err("malformed");
  const clientData = verifyClientData(clientDataBytes, { ceremony: "authenticate", challenge: taken.data.challenge, origin: options.origin });
  if (!clientData.ok) return err(clientData.error);

  const authenticatorDataBytes = base64urlDecodeOrNull(response.authenticatorData);
  const signature = base64urlDecodeOrNull(response.signature);
  if (!authenticatorDataBytes || !signature) return err("malformed");

  const authData = await verifyAuthData(authenticatorDataBytes, {
    rpId: options.rpId,
    requireUserVerification: options.requireUserVerification ?? true,
    requireAttestedCredential: false,
  });
  if (!authData.ok) return err(authData.error);

  const found = await options.credentials.findByCredentialId(input.credential.id);
  if (!found.ok) return err(found.error);
  // The same reason a bad signature answers with, so the response never distinguishes a credential
  // this deployment has never seen from one whose signature simply did not check out.
  if (found.data === null) return err("unrecognized");
  const credential = found.data;

  const key = storedKey(credential);
  if (!key) return err("unsupported-key");
  // Judged off the decoded key rather than the `algorithm` column, because the key bytes are what
  // actually verifies the signature. A column disagreeing with its own blob is refused with them.
  if (!allowed.includes(key.algorithm) || key.algorithm !== credential.algorithm) return err("unsupported-algorithm");
  if (!(await verifyPasskeySignature(key, signature, await signedBytes(authenticatorDataBytes, clientDataBytes)))) return err("unrecognized");

  // WebAuthn L3 §6.1.3 fixes BE for the life of a credential, so a presented value differing from
  // the enrolled one is an authenticator misreporting its own state.
  if (authData.data.flags.backupEligible !== credential.backupEligible) return err("invalid-backup-state");

  const subject = await resolveSubject(options, credential, response.userHandle);
  if (!subject.ok) return err(subject.error);
  const user = subject.data;
  if (!user || user.id !== credential.userId) return err("unrecognized");
  if (taken.data.userId !== user.id) return err("unrecognized");
  // Held however the credential row came to exist: a passkey enrolled during an abandoned signup
  // must not pass the email verification it skipped, and a disabled account must not still sign in.
  if (user.deactivatedAt !== null) return err("account-deactivated");
  if (user.emailVerifiedAt === null) return err("account-unverified");

  const presented = authData.data.signCount;
  // Both zero means the authenticator keeps no counter at all, which is legal and common. Anything
  // else must strictly advance, because a counter that repeats is the cloned-authenticator signal.
  if (!(credential.signCount === 0 && presented === 0) && presented <= credential.signCount) return err("sign-count-reused");

  const backedUp = authData.data.flags.backedUp;
  const recorded = await options.credentials.recordUse(credential.id, presented, backedUp, at, AUTH_TOTP_MAX_ATTEMPTS, input.origin);
  if (!recorded.ok) return err(recorded.error);
  // The statement's own counter guard is where the race is decided. The rarer no-row case — the
  // credential deleted mid-ceremony — reads as this too, mis-naming one rather than losing both.
  if (!recorded.data.used) return err("sign-count-reused");

  const userVerified = authData.data.flags.userVerified;
  return ok({ user, credential, signCount: presented, backedUp, userVerified, guesses: recorded.data.guesses });
}
