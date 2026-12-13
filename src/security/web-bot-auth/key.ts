import { base64urlDecodeCanonicalOrNull, base64urlEncode } from "../../crypto/primitives/base64";
import { utf8Encode } from "../../crypto/primitives/bytes";
import { sha256 } from "../../crypto/primitives/digest";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";

const ED25519_PUBLIC_KEY_BYTES = 32;

interface Ed25519PublicKey {
  readonly x: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

function readEd25519Jwk(jwk: JsonWebKey): Result<Ed25519PublicKey, "unsupported-key"> {
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.x !== "string") return err("unsupported-key");
  const bytes = base64urlDecodeCanonicalOrNull(jwk.x);
  if (bytes?.length !== ED25519_PUBLIC_KEY_BYTES) return err("unsupported-key");
  return ok({ x: jwk.x, bytes });
}

/** Derives the RFC 7638 SHA-256 thumbprint of an Ed25519 OKP JWK (RFC 8037), the keyid Web Bot Auth signs under. @public */
export async function deriveJwkThumbprint(jwk: JsonWebKey): Promise<Result<string, "unsupported-key">> {
  const key = readEd25519Jwk(jwk);
  if (!key.ok) return key;
  const canonical = JSON.stringify({ crv: "Ed25519", kty: "OKP", x: key.data.x });
  return ok(base64urlEncode(await sha256(utf8Encode(canonical))));
}

/** Imports an Ed25519 OKP JWK's public half as a verify-only WebCrypto key. @internal */
export async function importEd25519Jwk(jwk: JsonWebKey): Promise<Result<CryptoKey, "unsupported-key">> {
  const key = readEd25519Jwk(jwk);
  if (!key.ok) return key;
  try {
    return ok(await crypto.subtle.importKey("raw", key.data.bytes, { name: "Ed25519" }, false, ["verify"]));
  } catch {
    return err("unsupported-key");
  }
}

/** Whether `signature` is a valid Ed25519 signature by `key` over the UTF-8 bytes of `base`. @internal */
export async function verifyEd25519Signature(key: CryptoKey, signature: Uint8Array<ArrayBuffer>, base: string): Promise<boolean> {
  try {
    return await crypto.subtle.verify({ name: "Ed25519" }, key, signature, utf8Encode(base));
  } catch {
    return false;
  }
}
