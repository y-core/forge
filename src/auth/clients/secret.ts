import { base64urlDecodeCanonicalOrNull, base64urlEncode } from "../../crypto/primitives/base64";
import { randomBytes } from "../../crypto/primitives/bytes";
import { sha256 } from "../../crypto/primitives/digest";
import { timingSafeEqualBytes } from "../../crypto/primitives/timing";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import type { ClientSecretReason, ClientSecretSlot, ClientSecretSlots } from "./types";

/** 256 bits, the floor `SECURITY_HARDENING.md` §8 sets for a secret. @internal */
export const CLIENT_SECRET_BYTES = 32;

/** A fresh client secret, the unpadded base64url of `CLIENT_SECRET_BYTES` random bytes. */
export function generateClientSecret(): string {
  return base64urlEncode(randomBytes(CLIENT_SECRET_BYTES));
}

/** The SHA-256 of `secret`, the only form a client's slot stores. */
export function hashClientSecret(secret: string): Promise<Uint8Array<ArrayBuffer>> {
  return sha256(secret);
}

/** Names the slot `presented` matches, comparing both in constant time so the answer's timing names neither. */
export async function verifyClientSecret(presented: string, slots: ClientSecretSlots): Promise<Result<ClientSecretSlot, ClientSecretReason>> {
  if (base64urlDecodeCanonicalOrNull(presented)?.byteLength !== CLIENT_SECRET_BYTES) return err("malformed");
  const hash = await hashClientSecret(presented);
  const current = timingSafeEqualBytes(hash, slots.secretHash);
  const previous = timingSafeEqualBytes(hash, slots.previousSecretHash ?? slots.secretHash);
  if (current) return ok("current");
  return previous && slots.previousSecretHash !== null ? ok("previous") : err("mismatch");
}
