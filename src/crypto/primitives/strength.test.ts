import { describe, expect, it } from "bun:test";

import { hexToBytes, randomBytes, utf8Encode } from "./bytes";
import { assertSecretStrength, isHexKey, SECRET_MIN_BYTES } from "./strength";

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

describe("isHexKey", () => {
  // A key root slot is one 32-byte key, so 64 hex characters is the floor and every byte takes two.
  const cases: { name: string; value: string; expected: boolean }[] = [
    { name: "64 hex characters, the 32-byte floor", value: "ab".repeat(32), expected: true },
    { name: "66 hex characters, a byte over the floor", value: "ab".repeat(33), expected: true },
    { name: "upper-case hex", value: "AB".repeat(32), expected: true },
    { name: "mixed-case hex", value: "aB".repeat(32), expected: true },
    { name: "62 hex characters, a byte under the floor", value: "ab".repeat(31), expected: false },
    { name: "63 hex characters, half a byte under", value: "a".repeat(63), expected: false },
    { name: "65 hex characters, an odd half byte over", value: "a".repeat(65), expected: false },
    { name: "64 characters with one that is not hex", value: `${"a".repeat(63)}g`, expected: false },
    { name: "a 0x-prefixed key", value: `0x${"ab".repeat(32)}`, expected: false },
    { name: "a key wrapped in whitespace", value: ` ${"ab".repeat(32)} `, expected: false },
    { name: "an even-length key carrying a trailing newline", value: `${"ab".repeat(32)}a\n`, expected: false },
    { name: "the empty string", value: "", expected: false },
  ];

  for (const { name, value, expected } of cases) {
    it(`answers ${expected} for ${name}`, () => {
      expect(isHexKey(value)).toBe(expected);
    });
  }
});
