import type { KeyRing } from "../../crypto/keyring/types";
import { base64urlDecodeCanonicalOrNull, base64urlEncode } from "../../crypto/primitives/base64";
import { utf8Decode, utf8Encode } from "../../crypto/primitives/bytes";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { AUTH_OTP_UNLOCK_TTL_MS } from "../config";
import { openAuthToken, sealAuthToken } from "../keys/token";
import type { AuthOtpUnlockLink } from "./types";

const PAYLOAD_TAG = "otp-unlock";
const PAYLOAD_SEPARATOR = ".";
const PAYLOAD_FIELDS = 3;
const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Seals the link that unlocks `link.userId`'s emailed codes while the lock stamped `link.lockedAt` holds. @internal */
export function encodeAuthOtpUnlockToken(keys: KeyRing, link: AuthOtpUnlockLink, at: number): Promise<string> {
  const payload = [PAYLOAD_TAG, link.userId, String(link.lockedAt)].map((field) => base64urlEncode(utf8Encode(field))).join(PAYLOAD_SEPARATOR);
  return sealAuthToken(keys, "unlock", payload, AUTH_OTP_UNLOCK_TTL_MS, { now: at });
}

function readPayload(payload: string): AuthOtpUnlockLink | undefined {
  const fields: string[] = [];
  for (const encoded of payload.split(PAYLOAD_SEPARATOR)) {
    const bytes = base64urlDecodeCanonicalOrNull(encoded);
    if (bytes === null) return undefined;
    fields.push(utf8Decode(bytes));
  }
  if (fields.length !== PAYLOAD_FIELDS) return undefined;
  const [tag = "", userId = "", stamp = ""] = fields;
  if (tag !== PAYLOAD_TAG || !CANONICAL_UUID.test(userId)) return undefined;
  const lockedAt = Number(stamp);
  if (!Number.isSafeInteger(lockedAt) || String(lockedAt) !== stamp) return undefined;
  return { userId, lockedAt };
}

/** Opens an unlock link's token, refusing a token sealed under any other purpose, or an `unlock` payload of another shape, as unrecognized. @internal */
export async function decodeAuthOtpUnlockToken(
  keys: KeyRing,
  token: string,
  at: number,
): Promise<Result<AuthOtpUnlockLink, "expired" | "unrecognized">> {
  const decoded = await openAuthToken(keys, "unlock", token, { now: at });
  if (!decoded.ok) return err(decoded.error === "expired" ? "expired" : "unrecognized");
  const link = readPayload(decoded.data.payload);
  return link === undefined ? err("unrecognized") : ok(link);
}
