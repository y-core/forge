import { hexToBytes } from "./bytes";

/** Shortest secret any forge key accepts — HMAC-SHA-256's full security margin, and HKDF's input keying material floor. @internal */
export const SECRET_MIN_BYTES = 32;

const SECRET_MIN_DISTINCT_BYTES = 8;

/** Fewest hex characters a key root slot holds — {@link SECRET_MIN_BYTES} spelled in hex. @internal */
export const HEX_KEY_MIN_CHARS = 64;

/** Whether `secret` carries at least eight distinct byte values, the variety every forge secret is held to. @internal */
export function hasSecretVariety(secret: Uint8Array): boolean {
  return new Set(secret).size >= SECRET_MIN_DISTINCT_BYTES;
}

/** Whether `value` is one even-length hex key of at least {@link HEX_KEY_MIN_CHARS} characters whose bytes pass {@link hasSecretVariety}. @internal */
export function isHexKey(value: string): boolean {
  return value.length >= HEX_KEY_MIN_CHARS && value.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(value) && hasSecretVariety(hexToBytes(value));
}

/** Refuses a secret too short or too uniform to have come from a CSPRNG, naming `operation` in the refusal. @internal */
export function assertSecretStrength(operation: string, secret: Uint8Array): void {
  if (secret.byteLength < SECRET_MIN_BYTES) {
    throw new Error(`${operation}: each secret must be at least ${SECRET_MIN_BYTES} bytes (got ${secret.byteLength})`);
  }
  if (hasSecretVariety(secret)) return;
  const distinct = new Set(secret).size;
  if (distinct === 1) {
    throw new Error(`${operation}: a secret whose bytes are all the same value is not a secret — generate one with a CSPRNG`);
  }
  throw new Error(
    `${operation}: a secret carrying only ${distinct} distinct byte values is not one a CSPRNG produced — at least ${SECRET_MIN_DISTINCT_BYTES} are required`,
  );
}
