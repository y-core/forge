import { base64urlEncode } from "../../crypto/primitives/base64";
import { randomBytes } from "../../crypto/primitives/bytes";
import { sha256 } from "../../crypto/primitives/digest";
import { timingSafeEqual } from "../../crypto/primitives/timing";
import { err, ok } from "../../result/result";
import type { GuardResult } from "../../result/types";
import type { PkceMethod, PkceProof, PkceReason } from "./types";

/** The method an authorize request names; RFC 7636 §4.2's `plain` is refused. @internal */
export const PKCE_METHOD: PkceMethod = "S256";

// 256 bits, which spell the 43-character minimum of RFC 7636 §4.1.
const PKCE_VERIFIER_BYTES = 32;

// RFC 7636 §4.1: 43 to 128 unreserved characters.
const PKCE_VERIFIER_SHAPE = /^[A-Za-z0-9._~-]{43,128}$/;

/** The unpadded base64url of a SHA-256 digest is always 43 characters. @internal */
export const PKCE_CHALLENGE_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** A fresh verifier for an app to keep until it redeems the code. */
export function generatePkceVerifier(): string {
  return base64urlEncode(randomBytes(PKCE_VERIFIER_BYTES));
}

/** The `S256` challenge an app sends in place of `verifier`: the base64url of its SHA-256. */
export async function derivePkceChallenge(verifier: string): Promise<string> {
  return base64urlEncode(await sha256(verifier));
}

/** Checks that `proof.verifier` hashes to `proof.challenge` under `S256`, refusing any other method. */
export async function verifyPkceProof(proof: PkceProof): Promise<GuardResult<PkceReason>> {
  if (proof.method !== PKCE_METHOD) return err("method-unsupported");
  if (!PKCE_VERIFIER_SHAPE.test(proof.verifier)) return err("malformed-verifier");
  return timingSafeEqual(await derivePkceChallenge(proof.verifier), proof.challenge) ? ok() : err("mismatch");
}
