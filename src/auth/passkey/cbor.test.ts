import { describe, expect, it } from "bun:test";

import { hexToBytes } from "../../crypto/primitives/bytes";
import { cborDecodeFirst } from "./cbor";
import type { CborValue } from "./types";

const RFC_8949_VECTORS: readonly { hex: string; value: CborValue }[] = [
  { hex: "00", value: 0 },
  { hex: "01", value: 1 },
  { hex: "17", value: 23 },
  { hex: "1818", value: 24 },
  { hex: "1903e8", value: 1000 },
  { hex: "1a000f4240", value: 1_000_000 },
  { hex: "1b000000e8d4a51000", value: 1_000_000_000_000 },
  { hex: "1bffffffffffffffff", value: 18_446_744_073_709_551_615n },
  { hex: "20", value: -1 },
  { hex: "29", value: -10 },
  { hex: "3903e7", value: -1000 },
  { hex: "f4", value: false },
  { hex: "f5", value: true },
  { hex: "f6", value: null },
  { hex: "f7", value: undefined },
  { hex: "f90000", value: 0 },
  { hex: "f93c00", value: 1 },
  { hex: "f9c400", value: -4 },
  { hex: "fa47c35000", value: 100_000 },
  { hex: "fb3ff199999999999a", value: 1.1 },
  { hex: "6161", value: "a" },
  { hex: "6449455446", value: "IETF" },
];

describe("cborDecodeFirst — scalars", () => {
  it("decodes every covered RFC 8949 Appendix A vector to the exact value", () => {
    for (const { hex, value } of RFC_8949_VECTORS) {
      expect(cborDecodeFirst(hexToBytes(hex)).value).toEqual(value);
    }
  });

  it("consumes exactly the item's bytes", () => {
    for (const { hex } of RFC_8949_VECTORS) {
      expect(cborDecodeFirst(hexToBytes(hex)).bytesRead).toBe(hex.length / 2);
    }
  });
});

describe("cborDecodeFirst — containers", () => {
  it("decodes a byte string to its exact bytes", () => {
    const decoded = cborDecodeFirst(hexToBytes("4401020304"));
    expect(decoded.value).toBeInstanceOf(Uint8Array);
    expect([...(decoded.value as Uint8Array)]).toEqual([1, 2, 3, 4]);
    expect(decoded.bytesRead).toBe(5);
  });

  it("decodes an array of arrays", () => {
    expect(cborDecodeFirst(hexToBytes("8301820203820405")).value).toEqual([1, [2, 3], [4, 5]]);
  });

  it("decodes a map as a Map, so an integer label stays an integer key", () => {
    const decoded = cborDecodeFirst(hexToBytes("a201022003")).value;
    expect(decoded).toBeInstanceOf(Map);
    const entries = decoded as Map<CborValue, CborValue>;
    expect(entries.get(1)).toBe(2);
    expect(entries.get(-1)).toBe(3);
    expect(entries.get("1")).toBeUndefined();
    expect(entries.get("-1")).toBeUndefined();
  });
});

function decodeOutcome(hex: string): string {
  try {
    cborDecodeFirst(hexToBytes(hex));
    return "accepted";
  } catch (error) {
    return (error as Error).message;
  }
}

describe("cborDecodeFirst — map keys", () => {
  const NOT_A_KEY = "cborDecodeFirst: a map key must be an integer or a text string";

  it("refuses the A-1 map, whose float 3.0 key would alias the integer key 3 and override its value", () => {
    // {3: -7, 3.0 (half-float): -257}
    expect(() => cborDecodeFirst(hexToBytes("a2" + "03" + "26" + "f94200" + "390100"))).toThrow(NOT_A_KEY);
  });

  it("refuses every key that is neither an integer nor a text string, wherever it sits in the map", () => {
    const rows: readonly { name: string; hex: string }[] = [
      { name: "half-float", hex: "a1" + "f94200" + "01" },
      { name: "single-precision float", hex: "a1" + "fa40400000" + "01" },
      { name: "double-precision float", hex: "a1" + "fb4008000000000000" + "01" },
      { name: "byte string", hex: "a1" + "4103" + "01" },
      { name: "tagged integer", hex: "a1" + "c103" + "01" },
      { name: "array", hex: "a1" + "8103" + "01" },
      { name: "map", hex: "a1" + "a0" + "01" },
      { name: "true", hex: "a1" + "f5" + "01" },
      { name: "null", hex: "a1" + "f6" + "01" },
      { name: "float after a valid key", hex: "a2" + "6161" + "01" + "f93c00" + "02" },
      { name: "float key in a nested map", hex: "a1" + "01" + "a1" + "f94200" + "01" },
    ];
    for (const { name, hex } of rows) {
      expect(`${name}: ${decodeOutcome(hex)}`).toBe(`${name}: ${NOT_A_KEY}`);
    }
  });

  it('accepts unsigned, negative and text keys, keeping the integer 3 and the text "3" apart', () => {
    const decoded = cborDecodeFirst(hexToBytes("a4" + "03" + "26" + "20" + "01" + "6161" + "02" + "6133" + "03")).value;
    expect(decoded).toEqual(
      new Map<CborValue, CborValue>([
        [3, -7],
        [-1, 1],
        ["a", 2],
        ["3", 3],
      ]),
    );
  });

  it("refuses a repeated key of each admitted kind, the 64-bit one compared by value", () => {
    const rows: readonly { name: string; hex: string }[] = [
      { name: "unsigned", hex: "a2" + "03" + "01" + "03" + "02" },
      { name: "negative", hex: "a2" + "20" + "01" + "20" + "02" },
      { name: "text", hex: "a2" + "6161" + "01" + "6161" + "02" },
      { name: "64-bit", hex: "a2" + "1bffffffffffffffff" + "01" + "1bffffffffffffffff" + "02" },
    ];
    for (const { name, hex } of rows) {
      expect(`${name}: ${decodeOutcome(hex)}`).toBe(`${name}: cborDecodeFirst: map repeats a key`);
    }
  });
});

describe("cborDecodeFirst — tags", () => {
  it("refuses a tag wherever it appears, whatever its number", () => {
    const rows: readonly { name: string; hex: string }[] = [
      { name: "epoch time at the top", hex: "c1" + "1a514b67b0" },
      { name: "inside an array", hex: "82" + "01" + "c103" },
      { name: "as a map value", hex: "a1" + "01" + "c103" },
      { name: "bignum on a byte string", hex: "a1" + "21" + "c2" + "4101" },
      { name: "encoded CBOR, a one-byte tag number", hex: "d818" + "4100" },
      { name: "self-describe, a two-byte tag number", hex: "d9d9f7" + "a0" },
    ];
    for (const { name, hex } of rows) {
      expect(`${name}: ${decodeOutcome(hex)}`).toBe(`${name}: cborDecodeFirst: tags are not supported`);
    }
  });
});

describe("cborDecodeFirst — a negative integer past the safe range", () => {
  it("reads -1 - n exactly, as a bigint", () => {
    expect(cborDecodeFirst(hexToBytes("3b0020000000000000")).value).toBe(-9_007_199_254_740_993n);
  });
});

describe("cborDecodeFirst — boundary reporting", () => {
  it("reports bytesRead below the input length when the item is followed by trailing bytes", () => {
    const input = hexToBytes("a201022003" + "deadbeef");
    const decoded = cborDecodeFirst(input);
    expect(decoded.bytesRead).toBe(5);
    expect(decoded.bytesRead).toBeLessThan(input.length);
    expect([...input.subarray(decoded.bytesRead)]).toEqual([0xde, 0xad, 0xbe, 0xef]);
  });
});

describe("cborDecodeFirst — refusals", () => {
  it("refuses an indefinite-length item, which CTAP2 canonical CBOR forbids", () => {
    expect(() => cborDecodeFirst(hexToBytes("5f42010243030405ff"))).toThrow("cborDecodeFirst: unsupported additional information 31");
    expect(() => cborDecodeFirst(hexToBytes("9f018202039f0203ffff"))).toThrow("cborDecodeFirst: unsupported additional information 31");
  });

  it("refuses input that ends inside a value", () => {
    expect(() => cborDecodeFirst(hexToBytes("4401"))).toThrow("cborDecodeFirst: input ended inside a value");
    expect(() => cborDecodeFirst(hexToBytes("a20102"))).toThrow("cborDecodeFirst: input ended inside a value");
  });

  it("refuses a length past what a number holds, for a byte string, a text, an array and a map alike", () => {
    for (const initial of ["5b", "7b", "9b", "bb"]) {
      expect(() => cborDecodeFirst(hexToBytes(`${initial}0020000000000000`))).toThrow(
        "cborDecodeFirst: length exceeds what this decoder will allocate",
      );
    }
  });

  it("refuses a text string that is not UTF-8", () => {
    expect(() => cborDecodeFirst(hexToBytes("62c328"))).toThrow(TypeError);
  });

  it("refuses a reserved additional-information value", () => {
    expect(() => cborDecodeFirst(hexToBytes("1c"))).toThrow("cborDecodeFirst: unsupported additional information 28");
  });

  it("refuses nesting past the depth limit while accepting the limit itself", () => {
    expect(cborDecodeFirst(hexToBytes("81".repeat(16) + "00")).bytesRead).toBe(17);
    expect(() => cborDecodeFirst(hexToBytes("81".repeat(17) + "00"))).toThrow("cborDecodeFirst: nesting deeper than 16 items");
    expect(cborDecodeFirst(hexToBytes("a101".repeat(16) + "00")).bytesRead).toBe(33);
  });

  it("refuses a map that repeats a key, and a byte-string key before it could repeat", () => {
    expect(() => cborDecodeFirst(hexToBytes("a201020103"))).toThrow("cborDecodeFirst: map repeats a key");
    expect(() => cborDecodeFirst(hexToBytes("a2" + "4101" + "02" + "4101" + "03"))).toThrow(
      "cborDecodeFirst: a map key must be an integer or a text string",
    );
    expect(cborDecodeFirst(hexToBytes("a2" + "6161" + "02" + "6162" + "03")).bytesRead).toBe(7);
  });

  it("refuses an argument encoded wider than the value needs", () => {
    expect(() => cborDecodeFirst(hexToBytes("1805"))).toThrow("cborDecodeFirst: 5 is not in its shortest form");
    expect(() => cborDecodeFirst(hexToBytes("190018"))).toThrow("cborDecodeFirst: 24 is not in its shortest form");
    expect(() => cborDecodeFirst(hexToBytes("1a000003e8"))).toThrow("cborDecodeFirst: 1000 is not in its shortest form");
    expect(() => cborDecodeFirst(hexToBytes("1b00000000000f4240"))).toThrow("cborDecodeFirst: 1000000 is not in its shortest form");
  });
});
