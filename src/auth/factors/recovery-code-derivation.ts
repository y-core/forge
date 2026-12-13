import { base32Decode } from "../../crypto/primitives/base32";
import { hmacSign, importHmacKey } from "../../crypto/primitives/hmac";
import { AUTH_RECOVERY_CODE_BYTES, AUTH_RECOVERY_CODE_COUNT } from "../config";
import { formatRecoveryCode } from "./recovery-code";

const LABEL = "forge-fixture-recovery-code";

/** An authenticator secret as a person writes it, whitespace and case folded away, as bytes; throws on non-base32. @internal */
export function decodeWrittenTotpSecret(written: string): Uint8Array<ArrayBuffer> {
  return base32Decode(written.replace(/\s+/g, "").toUpperCase());
}

/** The recovery codes a provisioned fixture account holds, derived from its decoded authenticator secret. @internal */
export async function deriveRecoveryCodesFromSecret(secret: Uint8Array<ArrayBuffer>): Promise<readonly string[]> {
  if (secret.byteLength === 0) throw new Error("deriveRecoveryCodes: the secret is empty");
  const key = await importHmacKey(secret);
  const indices = Array.from({ length: AUTH_RECOVERY_CODE_COUNT }, (_, index) => index);
  const macs = await Promise.all(indices.map((index) => hmacSign(key, `${LABEL}:${index}`)));
  return macs.map((mac) => formatRecoveryCode(mac.slice(0, AUTH_RECOVERY_CODE_BYTES)));
}
