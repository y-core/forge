import { beforeAll, describe, expect, it } from "bun:test";

import { decodeCosePublicKey } from "./cose";
import { createPasskeyKeyPair } from "./passkey.fixture";
import { importMlDsaPublicKey, verifyPasskeySignature } from "./signature";
import type { CosePublicKey } from "./types";
import type { PasskeyKeyPair } from "./types";

const DATA = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) as Uint8Array<ArrayBuffer>;

const KEYS: PasskeyKeyPair[] = [];

beforeAll(async () => {
  for (const algorithm of [-7, -8, -257, -48, -49, -50] as const) KEYS.push(await createPasskeyKeyPair(algorithm));
});

function decoded(pair: PasskeyKeyPair): CosePublicKey {
  return decodeCosePublicKey(pair.cosePublicKey).key;
}

describe("verifyPasskeySignature", () => {
  it("accepts a genuine signature under every supported COSE algorithm", async () => {
    for (const pair of KEYS) {
      const accepted = await verifyPasskeySignature(decoded(pair), await pair.sign(DATA), DATA);
      expect(`${pair.algorithm}: ${accepted}`).toBe(`${pair.algorithm}: true`);
    }
  });

  it("refuses a signature over other data, under every algorithm", async () => {
    for (const pair of KEYS) {
      const accepted = await verifyPasskeySignature(decoded(pair), await pair.sign(DATA), new Uint8Array([9, 9, 9]));
      expect(`${pair.algorithm}: ${accepted}`).toBe(`${pair.algorithm}: false`);
    }
  });

  it("refuses a signature made by another key of the same algorithm", async () => {
    for (const pair of KEYS) {
      const stranger = await createPasskeyKeyPair(pair.algorithm);
      const accepted = await verifyPasskeySignature(decoded(pair), await stranger.sign(DATA), DATA);
      expect(`${pair.algorithm}: ${accepted}`).toBe(`${pair.algorithm}: false`);
    }
  });

  // The bytes are the attacker's, so a DER structure that will not parse has to answer `false`
  // rather than throw past a caller that treats a throw as an outage.
  it("refuses signature bytes that are not parseable at all, without throwing", async () => {
    for (const pair of KEYS) {
      const accepted = await verifyPasskeySignature(decoded(pair), new Uint8Array([0xff, 0xff, 0xff]), DATA);
      expect(`${pair.algorithm}: ${accepted}`).toBe(`${pair.algorithm}: false`);
    }
  });

  it("refuses an ECDSA signature presented in the fixed `r‖s` form instead of DER", async () => {
    const pair = KEYS.find((candidate) => candidate.algorithm === -7);
    if (!pair) throw new Error("no ES256 fixture key");
    expect(await verifyPasskeySignature(decoded(pair), new Uint8Array(64).fill(1), DATA)).toBe(false);
  });
});

describe("verifyPasskeySignature — ML-DSA", () => {
  function pairFor(algorithm: number): PasskeyKeyPair {
    const pair = KEYS.find((candidate) => candidate.algorithm === algorithm);
    if (!pair) throw new Error(`no fixture key for ${algorithm}`);
    return pair;
  }

  it("refuses an ML-DSA-65 signature with one bit flipped", async () => {
    const pair = pairFor(-49);
    const tampered = await pair.sign(DATA);
    tampered[100] = (tampered[100] ?? 0) ^ 0x01;
    expect(await verifyPasskeySignature(decoded(pair), tampered, DATA)).toBe(false);
  });

  it("refuses an ML-DSA-65 signature one byte short, without throwing", async () => {
    const pair = pairFor(-49);
    const genuine = await pair.sign(DATA);
    expect(await verifyPasskeySignature(decoded(pair), genuine.slice(0, genuine.byteLength - 1), DATA)).toBe(false);
  });

  it("refuses an ML-DSA-44 signature checked under an ML-DSA-65 key", async () => {
    const accepted = await verifyPasskeySignature(decoded(pairFor(-49)), await pairFor(-48).sign(DATA), DATA);
    expect(accepted).toBe(false);
  });
});

describe("importMlDsaPublicKey", () => {
  it("imports a genuine ML-DSA-65 public key for verification", async () => {
    const key = decoded(KEYS.find((candidate) => candidate.algorithm === -49) as PasskeyKeyPair) as { pub: Uint8Array<ArrayBuffer> };
    const imported = await importMlDsaPublicKey("ML-DSA-65", key.pub);
    expect([imported.type, imported.algorithm.name, imported.usages.join()]).toEqual(["public", "ML-DSA-65", "verify"]);
  });

  it("rejects a public key one byte short of its parameter set", async () => {
    const key = decoded(KEYS.find((candidate) => candidate.algorithm === -49) as PasskeyKeyPair) as { pub: Uint8Array<ArrayBuffer> };
    await expect(importMlDsaPublicKey("ML-DSA-65", key.pub.slice(0, 1951))).rejects.toMatchObject({ name: "DataError" });
  });
});
