// Generated from src/testing/form.ts by `bun run gen:bundles` — do not edit.

// src/form/constants.ts
var CSRF_FIELD_DEFAULT = "_csrf";
var CSRF_HEADER_DEFAULT = "X-CSRF-Token";

// src/validation/validation.ts
import * as v from "valibot";

// src/form/config.ts
var FORM_MAX_BYTES_DEFAULT = 100 * 1024;
var TurnstileConfigSchema = v.object({ secretKey: v.string(), siteKey: v.string() });

// src/form/turnstile-testing-secrets.ts
var TURNSTILE_TESTING_SECRETS = Object.freeze({
  pass: "1x0000000000000000000000000000000AA",
  fail: "2x0000000000000000000000000000000AA",
  spent: "3x0000000000000000000000000000000AA"
});

// src/form/turnstile-keys.dev.ts
var TURNSTILE_TEST_KEYS = Object.freeze({
  site: Object.freeze({
    pass: "1x00000000000000000000AA",
    block: "2x00000000000000000000AB",
    invisible: "1x00000000000000000000BB",
    interactive: "3x00000000000000000000FF"
  }),
  secret: TURNSTILE_TESTING_SECRETS,
  token: "XXXX.DUMMY.TOKEN.XXXX"
});

// src/crypto/primitives/base64.ts
function bytesFromBinary(binary) {
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
function base64Encode(data) {
  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function base64urlEncode(data) {
  return base64Encode(data).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}
function base64urlDecode(str) {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/");
  const remainder = padded.length % 4;
  return bytesFromBinary(atob(remainder ? padded + "=".repeat(4 - remainder) : padded));
}
function base64urlDecodeOrNull(str) {
  try {
    return base64urlDecode(str);
  } catch {
    return null;
  }
}
function base64urlDecodeCanonicalOrNull(str) {
  const bytes = base64urlDecodeOrNull(str);
  if (bytes === null) return null;
  return base64urlEncode(bytes) === str ? bytes : null;
}

// src/crypto/primitives/bytes.ts
var textEncoder = new TextEncoder();
var textDecoder = new TextDecoder();
function utf8Encode(s) {
  return textEncoder.encode(s);
}
function utf8Decode(bytes) {
  return textDecoder.decode(bytes);
}
function bytesToHex(bytes) {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}
function hexToBytes(hex) {
  const pairs = hex.match(/.{2}/g) ?? [];
  return new Uint8Array(pairs.map((h) => Number.parseInt(h, 16)));
}
function randomBytes(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}
function concatBytes(...parts) {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.byteLength;
  }
  return joined;
}

// src/crypto/primitives/digest.ts
async function sha256(data) {
  const bytes = typeof data === "string" ? utf8Encode(data) : data;
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

// src/crypto/primitives/strength.ts
var SECRET_MIN_BYTES = 32;
var SECRET_MIN_DISTINCT_BYTES = 8;
function hasSecretVariety(secret) {
  return new Set(secret).size >= SECRET_MIN_DISTINCT_BYTES;
}
function assertSecretStrength(operation, secret) {
  if (secret.byteLength < SECRET_MIN_BYTES) {
    throw new Error(`${operation}: each secret must be at least ${SECRET_MIN_BYTES} bytes (got ${secret.byteLength})`);
  }
  if (hasSecretVariety(secret)) return;
  const distinct = new Set(secret).size;
  if (distinct === 1) {
    throw new Error(`${operation}: a secret whose bytes are all the same value is not a secret \u2014 generate one with a CSPRNG`);
  }
  throw new Error(
    `${operation}: a secret carrying only ${distinct} distinct byte values is not one a CSPRNG produced \u2014 at least ${SECRET_MIN_DISTINCT_BYTES} are required`
  );
}

// src/crypto/keyring/ring.ts
var KEY_RING_KEY_ID_LENGTH = 8;
var KEY_RING_DOMAIN = { keyIdLabel: "y-core/forge/keyring/kid", subkeyLabel: "y-core/forge/keyring/v1" };
var HMAC_DOMAIN = { keyIdLabel: KEY_RING_DOMAIN.keyIdLabel, subkeyLabel: "y-core/forge/keyring/hmac/v1" };
function lookupKeyRingKey(ring, kid) {
  return Object.hasOwn(ring.keys, kid) ? ring.keys[kid] : void 0;
}
async function keyRingKeyId(domain, key) {
  return base64urlEncode(await sha256(concatBytes(utf8Encode(domain.keyIdLabel), key))).slice(0, KEY_RING_KEY_ID_LENGTH);
}
var appKeyRingVerdicts = /* @__PURE__ */ new WeakMap();
function isAppKeyRing(ring) {
  const held = appKeyRingVerdicts.get(ring);
  if (held) return held;
  const key = lookupKeyRingKey(ring, ring.activeKeyId);
  const verdict = key ? keyRingKeyId(KEY_RING_DOMAIN, key).then((kid) => kid === ring.activeKeyId) : Promise.resolve(false);
  appKeyRingVerdicts.set(ring, verdict);
  return verdict;
}
async function assertAppKeyRing(operation, ring) {
  if (await isAppKeyRing(ring)) return;
  throw new Error(
    `${operation}: active key id "${ring.activeKeyId}" is not one importKeyRing derives \u2014 use only a ring importKeyRing built, never the auth key ring`
  );
}
async function importKeyRingUnder(operation, domain, secrets) {
  const keys = {};
  let activeKeyId;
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
function importKeyRing(secrets) {
  return importKeyRingUnder("importKeyRing", KEY_RING_DOMAIN, secrets);
}

// src/context/accessor.ts
import { createContextKey } from "@remix-run/fetch-router";

// src/context/request-scope.node.ts
var RequestFreeBundleError = class extends Error {
  name = "RequestFreeBundleError";
  constructor() {
    super(
      "forge's `node` export condition loads a request-free bundle, which holds no request state of its own \u2014 serve requests through the TypeScript source (docs/TEST_RUNNERS.md \xA77f)"
    );
  }
};
var requestScope = {
  // A bundle-built middleware would otherwise keep request state apart from the source module's.
  read: () => {
    throw new RequestFreeBundleError();
  },
  write: () => {
    throw new RequestFreeBundleError();
  }
};

// src/context/accessor.ts
function createContextVar(name) {
  const key = createContextKey();
  return {
    key,
    // eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for context-variable access
    get(c, message) {
      const value = requestScope.read(c, key);
      if (value === void 0) {
        throw new Error(message ?? `Context variable "${name}" is not set`);
      }
      return value;
    },
    // eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for context-variable access
    set(c, value) {
      requestScope.write(c, key, value);
    },
    // eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for context-variable access
    getOptional(c) {
      return requestScope.read(c, key);
    }
  };
}

// src/context/env-memo.ts
function cachePendingUntilRejected(cache, key, pending) {
  cache.set(key, pending);
  pending.catch(() => {
    if (cache.get(key) === pending) cache.delete(key);
  });
  return pending;
}

// src/crypto/primitives/hmac.ts
function importHmacKey(raw) {
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
async function hmacSign(key, data) {
  const bytes = typeof data === "string" ? utf8Encode(data) : data;
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes));
}

// src/crypto/primitives/aead.ts
function importAeadKey(raw) {
  if (raw.byteLength !== 32) throw new Error("importAeadKey: AES-256-GCM requires a 32-byte key");
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

// src/crypto/primitives/hkdf.ts
var HASH_LENGTH = 32;
function importHkdfHmac(raw) {
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}
async function hkdfExtract(ikm, salt) {
  const saltKey = await importHkdfHmac(salt.byteLength > 0 ? salt : new Uint8Array(HASH_LENGTH));
  return new Uint8Array(await crypto.subtle.sign("HMAC", saltKey, ikm));
}
async function hkdfExpand(prk, info, length) {
  if (length < 1 || length > HASH_LENGTH * 255) throw new Error(`hkdfExpand: length must be between 1 and ${HASH_LENGTH * 255}`);
  const prkKey = await importHkdfHmac(prk);
  const okm = new Uint8Array(length);
  let block = new Uint8Array(0);
  for (let counter = 1, written = 0; written < length; counter++) {
    const input = new Uint8Array(block.byteLength + info.byteLength + 1);
    input.set(block, 0);
    input.set(info, block.byteLength);
    input[input.length - 1] = counter;
    block = new Uint8Array(await crypto.subtle.sign("HMAC", prkKey, input));
    okm.set(block.subarray(0, Math.min(block.byteLength, length - written)), written);
    written += block.byteLength;
  }
  return okm;
}

// src/crypto/keyring/subkey.ts
var SUBKEY_BYTES = 32;
var ringMemos = /* @__PURE__ */ new WeakMap();
var IMPORTERS = {
  aead: importAeadKey,
  hmac: importHmacKey
};
function deriveSubkey(root, subkeyLabel, purpose) {
  return hkdfExtract(root, utf8Encode(subkeyLabel)).then((prk) => hkdfExpand(prk, utf8Encode(`${subkeyLabel}/${purpose}`), SUBKEY_BYTES));
}
function memoFor(ring) {
  const held = ringMemos.get(ring);
  if (held) return held;
  const fresh = { subkeys: /* @__PURE__ */ new Map(), imported: /* @__PURE__ */ new Map(), uses: /* @__PURE__ */ new Map() };
  ringMemos.set(ring, fresh);
  return fresh;
}
function resolveKeyRingSubkey(ring, request) {
  const root = lookupKeyRingKey(ring, request.kid);
  if (!root) return void 0;
  const { subkeys } = memoFor(ring);
  const cacheKey = `${request.domain.subkeyLabel}\0${request.kid}\0${request.purpose}`;
  const hit = subkeys.get(cacheKey);
  if (hit) return hit;
  return cachePendingUntilRejected(subkeys, cacheKey, deriveSubkey(root, request.domain.subkeyLabel, request.purpose));
}
function claimUse(ring, request, use) {
  const { uses } = memoFor(ring);
  const claimKey = `${request.domain.subkeyLabel}\0${request.purpose}`;
  const claimed = uses.get(claimKey);
  if (claimed === void 0) uses.set(claimKey, use);
  else if (claimed !== use) {
    throw new Error(
      `resolveKeyRingKey: purpose "${request.purpose}" under ${request.domain.subkeyLabel} is already keyed for ${claimed}, so it cannot also key ${use} \u2014 name a separate purpose for each use (CRYPTOGRAPHY.md \xA77a).`
    );
  }
}
function resolveKeyRingKey(ring, request, use) {
  const subkey = resolveKeyRingSubkey(ring, request);
  if (!subkey) return void 0;
  claimUse(ring, request, use);
  const { imported } = memoFor(ring);
  const cacheKey = `${request.domain.subkeyLabel}\0${request.kid}\0${request.purpose}`;
  const hit = imported.get(cacheKey);
  if (hit) return hit;
  return cachePendingUntilRejected(imported, cacheKey, subkey.then(IMPORTERS[use]));
}

// src/crypto/keyring/sign.ts
async function hmacUnderKeyRing(operation, ring, domain, purpose, data) {
  await assertAppKeyRing(operation, ring);
  const kid = ring.activeKeyId;
  const key = resolveKeyRingKey(ring, { domain, kid, purpose }, "hmac");
  if (!key) throw new Error(`${operation}: the key ring has no key for its active key id "${kid}"`);
  return { kid, mac: await hmacSign(await key, data) };
}
function signWithKeyRing(operation, ring, purpose, data) {
  return hmacUnderKeyRing(operation, ring, HMAC_DOMAIN, purpose, data);
}

// src/form/csrf.ts
var CSRF_PURPOSE = "csrf";
var CSRF_MINTER_KEY = "csrf";
var csrfMinterCtx = createContextVar(CSRF_MINTER_KEY);
async function createCsrfToken(ring, path, options = {}) {
  assertCsrfInstant("createCsrfToken", options.at);
  const kid = ring.activeKeyId;
  const subject = options.subject ?? "";
  if (subject.includes("|")) throw new Error("CSRF subject must not contain '|'");
  const timestamp = (options.at ?? Date.now()).toString();
  const nonce = bytesToHex(randomBytes(16));
  const payload = `${kid}|${path}|${subject}|${timestamp}|${nonce}`;
  const payloadEncoded = base64urlEncode(utf8Encode(payload));
  const { mac } = await signWithKeyRing("createCsrfToken", ring, CSRF_PURPOSE, payload);
  const sigEncoded = base64urlEncode(mac);
  return `${payloadEncoded}.${sigEncoded}`;
}
function parseCsrfToken(token) {
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0 || dotIdx === token.length - 1) return null;
  const signature = base64urlDecodeCanonicalOrNull(token.slice(dotIdx + 1));
  const payloadBytes = base64urlDecodeCanonicalOrNull(token.slice(0, dotIdx));
  if (signature === null || payloadBytes === null) return null;
  let payload;
  try {
    payload = utf8Decode(payloadBytes);
  } catch {
    return null;
  }
  const parts = payload.split("|");
  if (parts.length < 5) return null;
  const [subject, timestamp] = parts.slice(-3);
  return { payload, signature, kid: parts[0], path: parts.slice(1, -3).join("|"), subject, timestamp };
}
function assertCsrfInstant(operation, at) {
  if (at !== void 0 && !Number.isInteger(at)) throw new Error(`${operation}: at is ${at}, which is not a whole number of epoch milliseconds.`);
}
var csrfArmedCtx = createContextVar("csrfArmed");
var csrfVerifyAheadCtx = createContextVar("csrfVerifyAhead");
var csrfPolicyRequiredCtx = createContextVar("csrfPolicyRequired");
function targetUrl(path, base) {
  return path.startsWith("/") ? new URL(`${base.origin}${path}`) : new URL(path, base);
}

// src/testing/csrf.ts
var ANY_ORIGIN = "http://localhost";
async function issueTestCsrfToken(hexSecret, path, options) {
  return createCsrfToken(await importKeyRing([hexSecret]), targetUrl(path, new URL(ANY_ORIGIN)).pathname, options ?? {});
}
function readCsrfSubject(token) {
  const parsed = parseCsrfToken(token);
  if (parsed === null) throw new Error("readCsrfSubject: not a CSRF token");
  return parsed.subject;
}
export {
  CSRF_FIELD_DEFAULT,
  CSRF_HEADER_DEFAULT,
  FORM_MAX_BYTES_DEFAULT,
  TURNSTILE_TEST_KEYS,
  issueTestCsrfToken,
  readCsrfSubject
};
