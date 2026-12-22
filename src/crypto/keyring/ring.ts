import { base64urlEncode } from "../primitives/base64";
import { concatBytes, hexToBytes, utf8Encode } from "../primitives/bytes";
import { sha256 } from "../primitives/digest";
import { assertSecretStrength } from "../primitives/strength";
import type { KeyRing, KeyRingDomain } from "./types";

/** Characters in a key id — the base64url spelling of the kid bytes a frame begins with. @internal */
export const KEY_RING_KEY_ID_LENGTH = 8;

/** Bytes of key id every at-rest frame begins with. @internal */
export const KEY_RING_KID_BYTES = 6;

/** The labels `importKeyRing`, `sealAtRest` and `openAtRest` work under. @internal */
export const KEY_RING_DOMAIN: KeyRingDomain = { keyIdLabel: "y-core/forge/keyring/kid", subkeyLabel: "y-core/forge/keyring/v1" };

/** The labels forge's own HMAC signing works under — the ring's key ids, and subkeys no `sealAtRest` purpose can reach. @internal */
export const HMAC_DOMAIN: KeyRingDomain = { keyIdLabel: KEY_RING_DOMAIN.keyIdLabel, subkeyLabel: "y-core/forge/keyring/hmac/v1" };

// `Object.hasOwn` and not `ring.keys[kid]`: an attacker-supplied kid of `constructor` resolves to a
// function through a bare property read, which turns a key lookup into a type confusion.
/** Reads one key out of a ring by id, resolving only ids the ring actually declares. @internal */
export function lookupKeyRingKey(ring: KeyRing, kid: string): Uint8Array<ArrayBuffer> | undefined {
  return Object.hasOwn(ring.keys, kid) ? ring.keys[kid] : undefined;
}

/** Derives the fingerprint a key is known by under one domain. @internal */
export async function keyRingKeyId(domain: KeyRingDomain, key: Uint8Array<ArrayBuffer>): Promise<string> {
  return base64urlEncode(await sha256(concatBytes(utf8Encode(domain.keyIdLabel), key))).slice(0, KEY_RING_KEY_ID_LENGTH);
}

// warden-allow code-rules-module-state — a memo keyed by the ring it judges, which a ring never outlives
const appKeyRingVerdicts = new WeakMap<KeyRing, Promise<boolean>>();

function isAppKeyRing(ring: KeyRing): Promise<boolean> {
  const held = appKeyRingVerdicts.get(ring);
  if (held) return held;
  const key = lookupKeyRingKey(ring, ring.activeKeyId);
  const verdict = key ? keyRingKeyId(KEY_RING_DOMAIN, key).then((kid) => kid === ring.activeKeyId) : Promise.resolve(false);
  appKeyRingVerdicts.set(ring, verdict);
  return verdict;
}

/** Throws, naming `operation`, unless `importKeyRing` built the ring. @internal */
export async function assertAppKeyRing(operation: string, ring: KeyRing): Promise<void> {
  if (await isAppKeyRing(ring)) return;
  throw new Error(
    `${operation}: active key id "${ring.activeKeyId}" is not one importKeyRing derives — use only a ring importKeyRing built, never the auth key ring`,
  );
}

/** Builds a key ring under one domain from hex-encoded root secrets, naming `operation` in every refusal. @internal */
export async function importKeyRingUnder(operation: string, domain: KeyRingDomain, secrets: readonly string[]): Promise<KeyRing> {
  const keys: Record<string, Uint8Array<ArrayBuffer>> = {};
  let activeKeyId: string | undefined;
  for (const hex of secrets) {
    if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) throw new Error(`${operation}: each secret must be an even-length hex string`);
    const key = hexToBytes(hex);
    assertSecretStrength(operation, key);
    const kid = await keyRingKeyId(domain, key);
    keys[kid] = key;
    activeKeyId ??= kid;
  }
  if (!activeKeyId) throw new Error(`${operation}: at least one secret is required`);
  return { activeKeyId, keys };
}

/** Builds a key ring from hex-encoded root secrets, the first becoming the active key. @public */
export function importKeyRing(secrets: readonly [string, ...string[]]): Promise<KeyRing> {
  return importKeyRingUnder("importKeyRing", KEY_RING_DOMAIN, secrets);
}
