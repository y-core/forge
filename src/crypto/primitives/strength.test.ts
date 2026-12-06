import { describe, expect, it } from "bun:test";

import { hexToBytes, randomBytes, utf8Encode } from "./bytes";
import { assertSecretStrength, hasSecretVariety, isHexKey, SECRET_MIN_BYTES } from "./strength";

describe("assertSecretStrength", () => {
  it("accepts a CSPRNG secret at the floor", () => {
    expect(() => assertSecretStrength("op", randomBytes(SECRET_MIN_BYTES))).not.toThrow();
  });

  it("accepts a typed passphrase of at least 32 bytes", () => {
    expect(() => assertSecretStrength("op", utf8Encode("correct horse battery staple, v2!"))).not.toThrow();
  });

  it("refuses a secret one byte under the floor, naming its length", () => {
    expect(() => assertSecretStrength("op", randomBytes(SECRET_MIN_BYTES - 1))).toThrow("op: each secret must be at least 32 bytes (got 31)");
  });

  it("refuses a secret whose bytes are all the same value", () => {
    expect(() => assertSecretStrength("op", new Uint8Array(64).fill(0x61))).toThrow(
      "op: a secret whose bytes are all the same value is not a secret",
    );
  });

  it("refuses a secret carrying fewer than eight distinct byte values, naming the count it found", () => {
    expect(() => assertSecretStrength("op", hexToBytes("01020304050607".repeat(5)))).toThrow(
      "op: a secret carrying only 7 distinct byte values is not one a CSPRNG produced — at least 8 are required",
    );
  });

  it("accepts a secret carrying exactly eight distinct byte values", () => {
    expect(() => assertSecretStrength("op", hexToBytes("0123456789abcdef".repeat(4)))).not.toThrow();
  });
});

describe("hasSecretVariety", () => {
  // A CSPRNG's 32 bytes all but never repeat a value often enough to fall under eight distinct ones.
  const cases: { name: string; secret: Uint8Array; expected: boolean }[] = [
    { name: "a CSPRNG secret at the floor", secret: randomBytes(SECRET_MIN_BYTES), expected: true },
    { name: "exactly eight distinct byte values", secret: hexToBytes("0123456789abcdef".repeat(4)), expected: true },
    { name: "seven distinct byte values", secret: hexToBytes("01020304050607".repeat(5)), expected: false },
    { name: "one repeated byte", secret: new Uint8Array(64).fill(0x61), expected: false },
    { name: "no bytes at all", secret: new Uint8Array(0), expected: false },
  ];

  for (const { name, secret, expected } of cases) {
    it(`answers ${expected} for ${name}`, () => {
      expect(hasSecretVariety(secret)).toBe(expected);
    });
  }
});

describe("isHexKey", () => {
  // A key root slot is one 32-byte key over at least eight distinct byte values, so 64 hex characters is the floor and every byte takes two.
  const KEY = "0123456789abcdef".repeat(4);
  const cases: { name: string; value: string; expected: boolean }[] = [
    { name: "64 hex characters, the 32-byte floor", value: KEY, expected: true },
    { name: "66 hex characters, a byte over the floor", value: `${KEY}ab`, expected: true },
    { name: "upper-case hex", value: KEY.toUpperCase(), expected: true },
    { name: "mixed-case hex", value: "0123456789ABCDEF0123456789abcdef".repeat(2), expected: true },
    { name: "62 hex characters, a byte under the floor", value: KEY.slice(2), expected: false },
    { name: "63 hex characters, half a byte under", value: KEY.slice(1), expected: false },
    { name: "65 hex characters, an odd half byte over", value: `${KEY}a`, expected: false },
    { name: "64 characters with one that is not hex", value: `${KEY.slice(0, 63)}g`, expected: false },
    { name: "a 0x-prefixed key", value: `0x${KEY}`, expected: false },
    { name: "a key wrapped in whitespace", value: ` ${KEY} `, expected: false },
    { name: "an even-length key carrying a trailing newline", value: `${KEY}a\n`, expected: false },
    { name: "the empty string", value: "", expected: false },
    { name: "64 zeros, one repeated byte", value: "0".repeat(64), expected: false },
    { name: "a key of seven distinct byte values", value: "01020304050607".repeat(5), expected: false },
    { name: "a key whose letter case varies but whose bytes do not", value: "abAB".repeat(16), expected: false },
  ];

  for (const { name, value, expected } of cases) {
    it(`answers ${expected} for ${name}`, () => {
      expect(isHexKey(value)).toBe(expected);
    });
  }
});
