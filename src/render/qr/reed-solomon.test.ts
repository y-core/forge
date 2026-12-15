import { describe, expect, it } from "bun:test";

import { computeErrorCorrection, computeFieldProduct, computeGeneratorPolynomial } from "./reed-solomon";

function raiseAlpha(power: number): number {
  let value = 1;
  for (let step = 0; step < power; step++) {
    value <<= 1;
    if (value & 0x100) value ^= 0x11d;
  }
  return value;
}

describe("computeFieldProduct", () => {
  it.each([
    { left: 0, right: 0x53, expected: 0 },
    { left: 1, right: 0x53, expected: 0x53 },
    { left: 2, right: 0x80, expected: 0x1d },
    { left: raiseAlpha(200), right: raiseAlpha(100), expected: raiseAlpha(45) },
  ])("multiplies $left by $right in GF(256) modulo 0x11d", ({ left, right, expected }) => {
    expect(computeFieldProduct(left, right)).toBe(expected);
  });
});

describe("computeGeneratorPolynomial", () => {
  it("builds the degree-10 generator thonky.com lists as α exponents 251 67 46 61 118 70 64 94 32 45", () => {
    expect([...computeGeneratorPolynomial(10)]).toEqual([251, 67, 46, 61, 118, 70, 64, 94, 32, 45].map(raiseAlpha));
  });

  it("builds the degree-7 generator thonky.com lists as α exponents 87 229 146 149 238 102 21", () => {
    expect([...computeGeneratorPolynomial(7)]).toEqual([87, 229, 146, 149, 238, 102, 21].map(raiseAlpha));
  });
});

describe("computeErrorCorrection", () => {
  it("reproduces ISO/IEC 18004 Annex I: 01234567 as 1-M", () => {
    const data = Uint8Array.from([0x10, 0x20, 0x0c, 0x56, 0x61, 0x80, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11]);

    expect([...computeErrorCorrection(data, computeGeneratorPolynomial(10))]).toEqual([0xa5, 0x24, 0xd4, 0xc1, 0xed, 0x36, 0xc7, 0x87, 0x2c, 0x55]);
  });

  it("reproduces thonky.com's HELLO WORLD 1-M error correction codewords", () => {
    const data = Uint8Array.from([32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17]);

    expect([...computeErrorCorrection(data, computeGeneratorPolynomial(10))]).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  });
});
