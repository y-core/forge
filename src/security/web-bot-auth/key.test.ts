import { describe, expect, it } from "bun:test";

import { deriveJwkThumbprint, importEd25519Jwk, verifyEd25519Signature } from "./key";
import { RFC8037_KEY, TEST_KEY_ED25519, VECTOR_B26 } from "./vectors.fixture";

function decodeSignature(field: string): Uint8Array<ArrayBuffer> {
  const encoded = field.slice(field.indexOf(":") + 1, -1);
  return Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
}

async function importK1(): Promise<CryptoKey> {
  const key = await importEd25519Jwk(TEST_KEY_ED25519.jwk);
  if (!key.ok) throw new Error(key.error);
  return key.data;
}

const refusedKeys: ReadonlyArray<{ name: string; jwk: JsonWebKey }> = [
  { name: "an RSA key", jwk: { kty: "RSA", n: "AQAB", e: "AQAB" } },
  { name: "an EC key", jwk: { kty: "EC", crv: "P-256", x: TEST_KEY_ED25519.jwk.x, y: TEST_KEY_ED25519.jwk.x } },
  { name: "an EC key naming the Ed25519 curve", jwk: { kty: "EC", crv: "Ed25519", x: TEST_KEY_ED25519.jwk.x } },
  { name: "an X25519 OKP key", jwk: { kty: "OKP", crv: "X25519", x: TEST_KEY_ED25519.jwk.x } },
  { name: "an Ed25519 key without x", jwk: { kty: "OKP", crv: "Ed25519" } },
  { name: "an x of 31 bytes", jwk: { kty: "OKP", crv: "Ed25519", x: "A".repeat(42) } },
  { name: "an x of 33 bytes", jwk: { kty: "OKP", crv: "Ed25519", x: "A".repeat(44) } },
  { name: "an x with = padding", jwk: { kty: "OKP", crv: "Ed25519", x: "JrQLj5P_89iXES9-vFgrIy29clF9CC_oPPsw3c5D0bs=" } },
  { name: "an x in the +/ alphabet", jwk: { kty: "OKP", crv: "Ed25519", x: "JrQLj5P/89iXES9+vFgrIy29clF9CC/oPPsw3c5D0bs" } },
  { name: "an x with non-zero trailing bits", jwk: { kty: "OKP", crv: "Ed25519", x: "JrQLj5P_89iXES9-vFgrIy29clF9CC_oPPsw3c5D0bt" } },
];

describe("deriveJwkThumbprint", () => {
  it("derives the RFC 8037 App. A.3 thumbprint", async () => {
    expect(await deriveJwkThumbprint(RFC8037_KEY.jwk)).toEqual({ ok: true, data: "kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k" });
  });

  it("derives the keyid the -01 App. E.2 vectors sign under from RFC 9421 test-key-ed25519", async () => {
    expect(await deriveJwkThumbprint(TEST_KEY_ED25519.jwk)).toEqual({ ok: true, data: "poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U" });
  });

  it("ignores members outside crv, kty and x", async () => {
    const jwk = { ...TEST_KEY_ED25519.jwk, kid: "test-key-ed25519", use: "sig", alg: "EdDSA", key_ops: ["verify"], ext: true };
    expect(await deriveJwkThumbprint(jwk)).toEqual({ ok: true, data: "poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U" });
  });

  for (const { name, jwk } of refusedKeys) {
    it(`refuses ${name} as unsupported-key`, async () => {
      expect(await deriveJwkThumbprint(jwk)).toEqual({ ok: false, error: "unsupported-key" });
    });
  }
});

describe("importEd25519Jwk", () => {
  it("imports the public half as a non-extractable verify-only Ed25519 key", async () => {
    const key = await importK1();
    expect({ type: key.type, algorithm: key.algorithm, extractable: key.extractable, usages: key.usages }).toEqual({
      type: "public",
      algorithm: { name: "Ed25519" },
      extractable: false,
      usages: ["verify"],
    });
  });

  for (const { name, jwk } of refusedKeys) {
    it(`refuses ${name} as unsupported-key`, async () => {
      expect(await importEd25519Jwk(jwk)).toEqual({ ok: false, error: "unsupported-key" });
    });
  }
});

describe("verifyEd25519Signature", () => {
  it("verifies the RFC 9421 B.2.6 signature over its base", async () => {
    expect(await verifyEd25519Signature(await importK1(), decodeSignature(VECTOR_B26.signature), VECTOR_B26.base)).toBe(true);
  });

  it("refuses the B.2.6 signature over a base with one component changed", async () => {
    const changed = VECTOR_B26.base.replace('"@method": POST', '"@method": GET ');
    expect([changed === VECTOR_B26.base, await verifyEd25519Signature(await importK1(), decodeSignature(VECTOR_B26.signature), changed)]).toEqual([
      false,
      false,
    ]);
  });

  for (const { name, signature } of [
    { name: "a 3-byte signature", signature: new Uint8Array([0xff, 0xff, 0xff]) },
    { name: "64 zero bytes", signature: new Uint8Array(64) },
  ]) {
    it(`answers false, without throwing, for ${name}`, async () => {
      expect(await verifyEd25519Signature(await importK1(), signature, VECTOR_B26.base)).toBe(false);
    });
  }

  it("answers false, without throwing, for a key that is not Ed25519", async () => {
    const hmac = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    expect(await verifyEd25519Signature(hmac, decodeSignature(VECTOR_B26.signature), VECTOR_B26.base)).toBe(false);
  });

  it("verifies over the UTF-8 bytes of the base", async () => {
    const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const signature = new Uint8Array(
      await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, new Uint8Array([0x63, 0x61, 0x66, 0xc3, 0xa9])),
    );
    expect(await verifyEd25519Signature(pair.publicKey, signature, "café")).toBe(true);
  });
});
