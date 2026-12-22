import { cachePendingUntilRejected } from "../../context/env-memo";
import { KEY_RING_KEY_ID_LENGTH, KEY_RING_KID_BYTES } from "../../crypto/keyring/ring";
import { resolveKeyRingKey } from "../../crypto/keyring/subkey";
import type { KeyRing } from "../../crypto/keyring/types";
import { AEAD_NONCE_BYTES, aeadNonce, aeadOpen, aeadSeal } from "../../crypto/primitives/aead";
import { base64urlDecode, base64urlEncode } from "../../crypto/primitives/base64";
import { concatBytes, randomBytes, utf8Decode, utf8Encode } from "../../crypto/primitives/bytes";
import { hmacSign } from "../../crypto/primitives/hmac";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { AUTH_STAND_IN_TTL_MS } from "../config";
import { AUTH_KEY_DOMAIN } from "./ring";
import type { AuthKeyPurpose, AuthTokenClaims, AuthTokenOptions, AuthTokenPurpose, AuthTokenReason } from "./types";

/** The only frame version this codec writes or accepts. @internal */
export const AUTH_TOKEN_VERSION = 1;

const TIMESTAMP_BYTES = 8;
const HEADER_BYTES = 1 + KEY_RING_KID_BYTES + AEAD_NONCE_BYTES + TIMESTAMP_BYTES * 2;

function resolveAeadKey(ring: KeyRing, kid: string, purpose: AuthKeyPurpose): Promise<CryptoKey> | undefined {
  return resolveKeyRingKey(ring, { domain: AUTH_KEY_DOMAIN, kid, purpose }, "aead");
}

function resolveHmacKey(ring: KeyRing, kid: string, purpose: AuthKeyPurpose): Promise<CryptoKey> | undefined {
  return resolveKeyRingKey(ring, { domain: AUTH_KEY_DOMAIN, kid, purpose }, "hmac");
}

function writeTimestamp(view: DataView, offset: number, value: number): void {
  view.setBigUint64(offset, BigInt(Math.trunc(value)), false);
}

/** Refuses a key id that is not the shape `importAuthKeyRing` derives, naming the caller that was handed it. @internal */
export function assertAuthKeyId(operation: string, kid: string): void {
  if (kid.length !== KEY_RING_KEY_ID_LENGTH || !/^[A-Za-z0-9_-]+$/.test(kid)) {
    throw new Error(`${operation}: key id "${kid}" must be ${KEY_RING_KEY_ID_LENGTH} base64url characters — use importAuthKeyRing to derive one`);
  }
}

const TOKEN_PURPOSES: ReadonlySet<string> = new Set<AuthTokenPurpose>(["identity", "verify"]);

function assertTokenPurpose(operation: string, purpose: string): void {
  // The type alone does not hold an untyped caller off forge's own subkeys: a token sealed under one
  // would reuse the key that wraps TOTP secrets, or the nonce-store HMAC key, as a token key.
  if (!TOKEN_PURPOSES.has(purpose)) {
    throw new Error(`${operation}: purpose "${purpose}" is not a token purpose — use "identity" or "verify"`);
  }
}

/** Seals a payload into a versioned, authenticated, base64url token bound to one purpose. @internal */
export async function encodeAuthToken(
  ring: KeyRing,
  purpose: AuthTokenPurpose,
  payload: string,
  ttlMs: number,
  options: AuthTokenOptions = {},
): Promise<string> {
  assertTokenPurpose("encodeAuthToken", purpose);
  return await sealAuthToken(ring, purpose, payload, ttlMs, options);
}

/** Seals a token under any auth purpose, forge's own included, which `encodeAuthToken` refuses a caller. @internal */
export async function sealAuthToken(
  ring: KeyRing,
  purpose: AuthKeyPurpose,
  payload: string,
  ttlMs: number,
  options: AuthTokenOptions,
): Promise<string> {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new Error("encodeAuthToken: ttlMs must be a positive number of milliseconds");
  const kid = ring.activeKeyId;
  assertAuthKeyId("encodeAuthToken", kid);
  const key = resolveAeadKey(ring, kid, purpose);
  if (!key) throw new Error(`encodeAuthToken: the key ring has no key for its active key id "${kid}"`);

  const issuedAt = options.now ?? Date.now();
  if (!Number.isSafeInteger(issuedAt) || issuedAt < 0) throw new Error("encodeAuthToken: now must be a non-negative whole number of milliseconds");
  const frame = new Uint8Array(HEADER_BYTES);
  const view = new DataView(frame.buffer);
  frame[0] = AUTH_TOKEN_VERSION;
  frame.set(base64urlDecode(kid), 1);
  frame.set(aeadNonce(), 1 + KEY_RING_KID_BYTES);
  writeTimestamp(view, 1 + KEY_RING_KID_BYTES + AEAD_NONCE_BYTES, issuedAt);
  writeTimestamp(view, 1 + KEY_RING_KID_BYTES + AEAD_NONCE_BYTES + TIMESTAMP_BYTES, issuedAt + ttlMs);

  // The whole header is the associated data, so a flipped byte in any field fails the tag rather
  // than silently moving the expiry or the key id.
  const sealed = await aeadSeal(
    await key,
    frame.slice(1 + KEY_RING_KID_BYTES, 1 + KEY_RING_KID_BYTES + AEAD_NONCE_BYTES),
    utf8Encode(payload),
    utf8Encode(`${purpose}\0${base64urlEncode(frame)}`),
  );

  return base64urlEncode(concatBytes(frame, sealed));
}

const STAND_IN_PAYLOAD_BYTES = 24;

// warden-allow code-rules-module-state — a memo keyed by the ring it derives from, which a ring never outlives
const standInCache = new WeakMap<KeyRing, Map<AuthKeyPurpose, Promise<string>>>();

/** A frame to open where a cost-constant path found no stored token to open. @internal */
export function sealAuthStandInToken(ring: KeyRing, purpose: AuthKeyPurpose): Promise<string> {
  let perRing = standInCache.get(ring);
  if (!perRing) {
    perRing = new Map();
    standInCache.set(ring, perRing);
  }
  const hit = perRing.get(purpose);
  if (hit) return hit;
  return cachePendingUntilRejected(
    perRing,
    purpose,
    sealAuthToken(ring, purpose, base64urlEncode(randomBytes(STAND_IN_PAYLOAD_BYTES)), AUTH_STAND_IN_TTL_MS, {}),
  );
}

function frameOf(token: string): Uint8Array<ArrayBuffer> | undefined {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = base64urlDecode(token);
  } catch {
    return undefined;
  }
  // Canonical form only: padding, `+`/`/` and non-zero trailing bits all decode to the same frame,
  // and every alias would otherwise pass the tag and derive a fresh nonce key for a spent token.
  if (base64urlEncode(bytes) !== token) return undefined;
  return bytes.byteLength > HEADER_BYTES ? bytes : undefined;
}

/** Reads the key id a token names, without trusting anything else about it. @internal */
export function readTokenKeyId(token: string): string | undefined {
  const bytes = frameOf(token);
  if (!bytes || bytes[0] !== AUTH_TOKEN_VERSION) return undefined;
  return base64urlEncode(bytes.subarray(1, 1 + KEY_RING_KID_BYTES));
}

/** Opens a token under one purpose, authenticating it before it is judged expired. @internal */
export async function decodeAuthToken(
  ring: KeyRing,
  purpose: AuthTokenPurpose,
  token: string,
  options: AuthTokenOptions = {},
): Promise<Result<AuthTokenClaims, AuthTokenReason>> {
  assertTokenPurpose("decodeAuthToken", purpose);
  return openAuthToken(ring, purpose, token, options);
}

/** Opens a token under any auth purpose, forge's own included, which `decodeAuthToken` refuses a caller. @internal */
export async function openAuthToken(
  ring: KeyRing,
  purpose: AuthKeyPurpose,
  token: string,
  options: AuthTokenOptions = {},
): Promise<Result<AuthTokenClaims, AuthTokenReason>> {
  const bytes = frameOf(token);
  if (!bytes) return err("malformed");
  if (bytes[0] !== AUTH_TOKEN_VERSION) return err("unsupported-version");

  const kid = base64urlEncode(bytes.subarray(1, 1 + KEY_RING_KID_BYTES));
  const key = resolveAeadKey(ring, kid, purpose);
  if (!key) return err("unknown-key");

  const frame = bytes.slice(0, HEADER_BYTES);
  const opened = await aeadOpen(
    await key,
    frame.slice(1 + KEY_RING_KID_BYTES, 1 + KEY_RING_KID_BYTES + AEAD_NONCE_BYTES),
    bytes.slice(HEADER_BYTES),
    utf8Encode(`${purpose}\0${base64urlEncode(frame)}`),
  );
  if (!opened) return err("not-authentic");

  const view = new DataView(frame.buffer);
  const issuedAt = Number(view.getBigUint64(1 + KEY_RING_KID_BYTES + AEAD_NONCE_BYTES, false));
  const expiresAt = Number(view.getBigUint64(1 + KEY_RING_KID_BYTES + AEAD_NONCE_BYTES + TIMESTAMP_BYTES, false));
  if ((options.now ?? Date.now()) >= expiresAt) return err("expired");

  return ok({ payload: utf8Decode(opened), issuedAt, expiresAt });
}

/** The nonce-store lifetime covering a token of `ttlMs`, in whole seconds. @internal */
export function deriveAuthNonceTtlSeconds(ttlMs: number): number {
  return Math.max(0, Math.ceil(ttlMs / 1000));
}

/** Derives the store key a token is marked consumed under, keyed on the token's own key id. @internal */
export async function deriveAuthNonceKey(ring: KeyRing, token: string): Promise<Result<string, AuthTokenReason>> {
  const bytes = frameOf(token);
  if (!bytes || bytes[0] !== AUTH_TOKEN_VERSION) return err("malformed");
  const key = resolveHmacKey(ring, base64urlEncode(bytes.subarray(1, 1 + KEY_RING_KID_BYTES)), "nonce");
  if (!key) return err("unknown-key");
  // HMAC under a secret subkey, not a bare hash: a bare hash is computable by anyone holding the
  // token, handing a reader of the nonce store a consumed-or-not oracle for one seen in a log.
  return ok(base64urlEncode(await hmacSign(await key, bytes)));
}
