import { bytesToHex, randomBytes } from "../../../crypto/primitives/bytes";

/** A fresh secret of hex-encoded CSPRNG bytes, 32 unless `bytes` says otherwise. @public */
export function randomSecret(bytes = 32): string {
  return bytesToHex(randomBytes(bytes));
}
