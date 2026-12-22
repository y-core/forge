import { cachePendingUntilRejected } from "../../context/env-memo";
import { importAeadKey } from "../primitives/aead";
import { utf8Encode } from "../primitives/bytes";
import { hkdfExpand, hkdfExtract } from "../primitives/hkdf";
import { importHmacKey } from "../primitives/hmac";
import { lookupKeyRingKey } from "./ring";
import type { KeyRing, KeyRingKeyUse, KeyRingSubkeyRequest } from "./types";

const SUBKEY_BYTES = 32;

interface RingMemo {
  readonly subkeys: Map<string, Promise<Uint8Array<ArrayBuffer>>>;
  readonly imported: Map<string, Promise<CryptoKey>>;
  readonly uses: Map<string, KeyRingKeyUse>;
}

// warden-allow code-rules-module-state — a memo keyed by the ring it derives from, which a ring never outlives
const ringMemos = new WeakMap<KeyRing, RingMemo>();

const IMPORTERS: Readonly<Record<KeyRingKeyUse, (bytes: Uint8Array<ArrayBuffer>) => Promise<CryptoKey>>> = {
  aead: importAeadKey,
  hmac: importHmacKey,
};

function deriveSubkey(root: Uint8Array<ArrayBuffer>, subkeyLabel: string, purpose: string): Promise<Uint8Array<ArrayBuffer>> {
  return hkdfExtract(root, utf8Encode(subkeyLabel)).then((prk) => hkdfExpand(prk, utf8Encode(`${subkeyLabel}/${purpose}`), SUBKEY_BYTES));
}

function memoFor(ring: KeyRing): RingMemo {
  const held = ringMemos.get(ring);
  if (held) return held;
  const fresh: RingMemo = { subkeys: new Map(), imported: new Map(), uses: new Map() };
  ringMemos.set(ring, fresh);
  return fresh;
}

/** Resolves one purpose's HKDF subkey under one key id and domain, or `undefined` where the ring holds no such key. @internal */
export function resolveKeyRingSubkey(ring: KeyRing, request: KeyRingSubkeyRequest): Promise<Uint8Array<ArrayBuffer>> | undefined {
  const root = lookupKeyRingKey(ring, request.kid);
  if (!root) return undefined;
  const { subkeys } = memoFor(ring);
  const cacheKey = `${request.domain.subkeyLabel}\0${request.kid}\0${request.purpose}`;
  const hit = subkeys.get(cacheKey);
  if (hit) return hit;
  return cachePendingUntilRejected(subkeys, cacheKey, deriveSubkey(root, request.domain.subkeyLabel, request.purpose));
}

function claimUse(ring: KeyRing, request: KeyRingSubkeyRequest, use: KeyRingKeyUse): void {
  const { uses } = memoFor(ring);
  const claimKey = `${request.domain.subkeyLabel}\0${request.purpose}`;
  const claimed = uses.get(claimKey);
  if (claimed === undefined) uses.set(claimKey, use);
  else if (claimed !== use) {
    throw new Error(
      `resolveKeyRingKey: purpose "${request.purpose}" under ${request.domain.subkeyLabel} is already keyed for ${claimed}, so it cannot also key ${use} — name a separate purpose for each use (CRYPTOGRAPHY.md §7a).`,
    );
  }
}

/** Resolves one purpose's subkey imported for `use`, caching the import as well as the derivation; a purpose keys one use per ring, and a second throws. @internal */
export function resolveKeyRingKey(ring: KeyRing, request: KeyRingSubkeyRequest, use: KeyRingKeyUse): Promise<CryptoKey> | undefined {
  const subkey = resolveKeyRingSubkey(ring, request);
  if (!subkey) return undefined;
  claimUse(ring, request, use);
  const { imported } = memoFor(ring);
  const cacheKey = `${request.domain.subkeyLabel}\0${request.kid}\0${request.purpose}`;
  const hit = imported.get(cacheKey);
  if (hit) return hit;
  return cachePendingUntilRejected(imported, cacheKey, subkey.then(IMPORTERS[use]));
}
