import { describe, expect, it } from "bun:test";

import { bytesToHex, hexToBytes } from "../../crypto/primitives/bytes";
import { decodeCoseKey, decodeCosePublicKey, isCoseMlDsaAlgorithm } from "./cose";
import type { CborValue } from "./types";

const X_HEX = "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20";
const Y_HEX = "2122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f40";
const ED_X_HEX = "65666768696a6b6c6d6e6f707172737475767778797a7b7c7d7e7f8081828384";

const ES256_KEY_HEX = `a5010203262001215820${X_HEX}225820${Y_HEX}`;
const ED25519_KEY_HEX = `a4010103272006215820${ED_X_HEX}`;

function coseMap(entries: readonly (readonly [CborValue, CborValue])[]): Map<CborValue, CborValue> {
  return new Map(entries);
}

const MODULUS_HEX = "c3".repeat(256);

function rsaMap(): Map<CborValue, CborValue> {
  return coseMap([
    [1, 3],
    [3, -257],
    [-1, hexToBytes(MODULUS_HEX)],
    [-2, hexToBytes("010001")],
  ]);
}

function es256Map(): Map<CborValue, CborValue> {
  return coseMap([
    [1, 2],
    [3, -7],
    [-1, 1],
    [-2, hexToBytes(X_HEX)],
    [-3, hexToBytes(Y_HEX)],
  ]);
}

describe("decodeCoseKey — ES256", () => {
  it("returns the uncompressed SEC1 point, 0x04 then x then y", () => {
    const key = decodeCoseKey(es256Map());
    expect(key.algorithm).toBe(-7);
    expect(key).toMatchObject({ algorithm: -7, curve: "P-256" });
    expect(bytesToHex((key as { point: Uint8Array }).point)).toBe(`04${X_HEX}${Y_HEX}`);
  });

  it("refuses a key type other than EC2", () => {
    const key = es256Map();
    key.set(1, 3);
    expect(() => decodeCoseKey(key)).toThrow("decodeCoseKey: algorithm -7 requires an EC2 key");
  });

  it("refuses a curve other than P-256", () => {
    const key = es256Map();
    key.set(-1, 2);
    expect(() => decodeCoseKey(key)).toThrow("decodeCoseKey: algorithm -7 requires curve P-256");
  });

  it("refuses a coordinate that is not 32 bytes", () => {
    const key = es256Map();
    key.set(-3, hexToBytes(Y_HEX.slice(0, 62)));
    expect(() => decodeCoseKey(key)).toThrow("decodeCoseKey: label -3 must be 32 bytes, got 31");
  });

  it("refuses a coordinate that is not a byte string", () => {
    const key = es256Map();
    key.set(-2, "not bytes");
    expect(() => decodeCoseKey(key)).toThrow("decodeCoseKey: label -2 is missing or not a byte string");
  });
});

describe("decodeCoseKey — EdDSA and RS256", () => {
  it("returns the 32-byte Ed25519 point", () => {
    const key = decodeCoseKey(
      coseMap([
        [1, 1],
        [3, -8],
        [-1, 6],
        [-2, hexToBytes(ED_X_HEX)],
      ]),
    );
    expect(key).toMatchObject({ algorithm: -8, curve: "Ed25519" });
    expect(bytesToHex((key as { point: Uint8Array }).point)).toBe(ED_X_HEX);
  });

  it("refuses a key whose type or curve contradicts its algorithm", () => {
    const ed25519 = (kty: number, crv: number) =>
      coseMap([
        [1, kty],
        [3, -8],
        [-1, crv],
        [-2, hexToBytes(ED_X_HEX)],
      ]);
    const X25519 = 4;
    const rsa = rsaMap();
    rsa.set(1, 1);
    expect(() => decodeCoseKey(ed25519(2, 6))).toThrow("decodeCoseKey: algorithm -8 requires an OKP key");
    expect(() => decodeCoseKey(ed25519(1, X25519))).toThrow("decodeCoseKey: algorithm -8 requires curve Ed25519");
    expect(() => decodeCoseKey(rsa)).toThrow("decodeCoseKey: algorithm -257 requires an RSA key");
  });

  it("reads a modulus of 1024 bytes, an exponent of eight and an exponent of three, each at its bound", () => {
    const read = (modulusBytes: number, exponent: string) => {
      const key = rsaMap();
      key.set(-1, hexToBytes("c3".repeat(modulusBytes)));
      key.set(-2, hexToBytes(exponent));
      const decoded = decodeCoseKey(key) as { modulus: Uint8Array; exponent: Uint8Array };
      return [decoded.modulus.byteLength, bytesToHex(decoded.exponent)];
    };
    expect([read(1024, "0100000000000001"), read(256, "03")]).toEqual([
      [1024, "0100000000000001"],
      [256, "03"],
    ]);
  });

  it("returns the RSA modulus and exponent separately, each in its shortest unsigned form", () => {
    const key = decodeCoseKey(rsaMap());
    expect(key.algorithm).toBe(-257);
    expect((key as { modulus: Uint8Array }).modulus.byteLength).toBe(256);
    expect(bytesToHex((key as { exponent: Uint8Array }).exponent)).toBe("010001");

    const padded = rsaMap();
    padded.set(-1, hexToBytes("00" + MODULUS_HEX));
    expect((decodeCoseKey(padded) as { modulus: Uint8Array }).modulus.byteLength).toBe(256);
  });

  it("refuses a modulus below 2048 bits and one past the ceiling", () => {
    for (const [bytes, length] of [[8, 8] as const, [1025, 1025] as const]) {
      const key = rsaMap();
      key.set(-1, hexToBytes("c3".repeat(bytes)));
      expect(() => decodeCoseKey(key)).toThrow(`decodeCoseKey: an RSA modulus must be 256 to 1024 bytes, got ${length}`);
    }
  });

  it("refuses an even exponent, an exponent of one and one past eight bytes", () => {
    for (const exponent of ["010002", "01", "010000000000000001"]) {
      const key = rsaMap();
      key.set(-2, hexToBytes(exponent));
      expect(() => decodeCoseKey(key)).toThrow("decodeCoseKey: an RSA exponent must be an odd integer above one, of at most eight bytes");
    }
  });

  it("refuses an algorithm outside those it can verify", () => {
    expect(() =>
      decodeCoseKey(
        coseMap([
          [1, 2],
          [3, -35],
        ]),
      ),
    ).toThrow("decodeCoseKey: unsupported COSE algorithm -35");
  });

  it("refuses a key with no algorithm label", () => {
    expect(() => decodeCoseKey(coseMap([[1, 2]]))).toThrow("decodeCoseKey: label 3 is missing or not an integer");
  });
});

describe("decodeCosePublicKey", () => {
  it("decodes an ES256 key from CBOR bytes and reports the bytes it consumed", () => {
    const bytes = hexToBytes(ES256_KEY_HEX);
    const decoded = decodeCosePublicKey(bytes);
    expect(decoded.bytesRead).toBe(bytes.length);
    expect(bytesToHex((decoded.key as { point: Uint8Array }).point)).toBe(`04${X_HEX}${Y_HEX}`);
  });

  it("decodes an Ed25519 key from CBOR bytes", () => {
    expect(decodeCosePublicKey(hexToBytes(ED25519_KEY_HEX)).key).toMatchObject({ algorithm: -8, curve: "Ed25519" });
  });

  it("stops at the key's end so the extension bytes after it stay reachable", () => {
    const bytes = hexToBytes(`${ES256_KEY_HEX}a16b6372656450726f7465637402`);
    const decoded = decodeCosePublicKey(bytes);
    expect(decoded.bytesRead).toBe(ES256_KEY_HEX.length / 2);
    expect(decoded.bytesRead).toBeLessThan(bytes.length);
  });

  it("refuses a key whose second `alg` hides behind a float label", () => {
    // The A-1 key: `alg` -50 under label 3, then -7 under a half-float 3.0, which read last-wins decodes as ES256.
    const bytes = hexToBytes(`a6` + `0102` + `033831` + `f9420026` + `2001` + `215820${X_HEX}` + `225820${Y_HEX}`);
    expect(() => decodeCosePublicKey(bytes)).toThrow("cborDecodeFirst: a map key must be an integer or a text string");
  });

  it("refuses CBOR that is not a map", () => {
    expect(() => decodeCosePublicKey(hexToBytes("83010203"))).toThrow("decodeCosePublicKey: a COSE_Key must be a CBOR map");
  });
});

const ML_DSA_SETS = [
  { algorithm: -48, name: "ML-DSA-44", bytes: 1312 },
  { algorithm: -49, name: "ML-DSA-65", bytes: 1952 },
  { algorithm: -50, name: "ML-DSA-87", bytes: 2592 },
] as const;

function akpMap(algorithm: number, pub: CborValue, kty = 7): Map<CborValue, CborValue> {
  return coseMap([
    [1, kty],
    [3, algorithm],
    [-1, pub],
  ]);
}

describe("decodeCoseKey — ML-DSA", () => {
  it("decodes the AKP key of each parameter set from its wire bytes, consuming all of them", () => {
    const vectors = [
      { prefix: "a3010703382f20590520", algorithm: -48, name: "ML-DSA-44", bytes: 1312 },
      { prefix: "a30107033830205907a0", algorithm: -49, name: "ML-DSA-65", bytes: 1952 },
      { prefix: "a3010703383120590a20", algorithm: -50, name: "ML-DSA-87", bytes: 2592 },
    ];
    for (const vector of vectors) {
      const pubHex = "a5".repeat(vector.bytes);
      const input = hexToBytes(`${vector.prefix}${pubHex}`);
      const decoded = decodeCosePublicKey(input);
      const key = decoded.key as { algorithm: number; name: string; pub: Uint8Array };
      expect(`${vector.algorithm}: ${key.algorithm} ${key.name} ${bytesToHex(key.pub) === pubHex} ${decoded.bytesRead}`).toBe(
        `${vector.algorithm}: ${vector.algorithm} ${vector.name} true ${input.length}`,
      );
    }
  });

  it("refuses a public key one byte short of and one byte past each parameter set's length", () => {
    for (const set of ML_DSA_SETS) {
      for (const length of [set.bytes - 1, set.bytes + 1]) {
        expect(() => decodeCoseKey(akpMap(set.algorithm, new Uint8Array(length)))).toThrow(
          `decodeCoseKey: label -1 must be ${set.bytes} bytes, got ${length}`,
        );
      }
    }
  });

  it("refuses an ML-DSA algorithm under an EC2 or OKP key type", () => {
    for (const kty of [2, 1]) {
      expect(() => decodeCoseKey(akpMap(-49, new Uint8Array(1952), kty))).toThrow("decodeCoseKey: algorithm -49 requires an AKP key");
    }
  });

  it("refuses an AKP key type carrying a classical algorithm", () => {
    expect(() => decodeCoseKey(akpMap(-7, new Uint8Array(1952)))).toThrow("decodeCoseKey: algorithm -7 requires an EC2 key");
  });

  it("refuses an AKP key whose public key is missing or a text string", () => {
    const missing = coseMap([
      [1, 7],
      [3, -49],
    ]);
    expect(() => decodeCoseKey(missing)).toThrow("decodeCoseKey: label -1 is missing or not a byte string");
    expect(() => decodeCoseKey(akpMap(-49, "a5".repeat(1952)))).toThrow("decodeCoseKey: label -1 is missing or not a byte string");
  });
});

describe("isCoseMlDsaAlgorithm", () => {
  it("names exactly the three ML-DSA ids, and neither the classical ones nor their neighbors", () => {
    const rows = [
      { input: -48, expected: true },
      { input: -49, expected: true },
      { input: -50, expected: true },
      { input: -7, expected: false },
      { input: -8, expected: false },
      { input: -257, expected: false },
      { input: -47, expected: false },
      { input: -51, expected: false },
    ];
    for (const row of rows) expect(`${row.input}: ${isCoseMlDsaAlgorithm(row.input)}`).toBe(`${row.input}: ${row.expected}`);
  });
});
