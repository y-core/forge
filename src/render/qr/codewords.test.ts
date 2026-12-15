import { describe, expect, it } from "bun:test";

import { computeBlockLayout, computeByteCapacity, countDataModules, encodeDataCodewords, interleaveCodewords } from "./codewords";
import { PUBLISHED_BLOCKS, PUBLISHED_BYTE_CAPACITY, QR_LEVELS } from "./qr-vectors.fixture";

const versions = Array.from({ length: 40 }, (_, index) => index + 1);

const REMAINDER_BITS = [0, 7, 7, 7, 7, 7, 0, 0, 0, 0, 0, 0, 0, 3, 3, 3, 3, 3, 3, 3, 4, 4, 4, 4, 4, 4, 4, 3, 3, 3, 3, 3, 3, 3, 0, 0, 0, 0, 0, 0];

const frood = new TextEncoder().encode("There\\'s a frood who really knows where his towel is.");

const FROOD_DATA = [
  67, 85, 70, 134, 87, 38, 85, 194, 119, 50, 6, 18, 6, 103, 38, 246, 246, 66, 7, 118, 134, 242, 7, 38, 86, 22, 198, 199, 146, 6, 182, 230, 247, 119,
  50, 7, 118, 134, 87, 38, 82, 6, 134, 151, 50, 7, 70, 247, 118, 86, 194, 6, 151, 50, 224, 236, 17, 236, 17, 236, 17, 236,
];

const FROOD_MESSAGE = [
  67, 246, 182, 70, 85, 246, 230, 247, 70, 66, 247, 118, 134, 7, 119, 86, 87, 118, 50, 194, 38, 134, 7, 6, 85, 242, 118, 151, 194, 7, 134, 50, 119,
  38, 87, 224, 50, 86, 38, 236, 6, 22, 82, 17, 18, 198, 6, 236, 6, 199, 134, 17, 103, 146, 151, 236, 38, 6, 50, 17, 7, 236, 213, 87, 148, 140, 199,
  204, 116, 100, 11, 96, 177, 250, 45, 60, 212, 247, 115, 202, 76, 108, 247, 182, 133, 131, 241, 124, 75, 37, 223, 157, 242, 104, 229, 200, 238,
  253, 248, 134, 76, 113, 154, 27, 195, 111, 117, 129, 230, 235, 154, 209, 189, 197, 111, 17, 10, 83, 86, 163, 108, 6, 161, 163, 240, 205, 111, 120,
  192, 89, 39, 133, 141, 74,
];

function expandGroups(groups: readonly number[]): number[] {
  const lengths: number[] = [];
  for (let index = 0; index < groups.length; index += 2) lengths.push(...Array.from({ length: groups[index] ?? 0 }, () => groups[index + 1] ?? 0));
  return lengths;
}

describe("countDataModules", () => {
  it("leaves each version's published remainder bits once its codewords are counted", () => {
    expect(versions.map((version) => countDataModules(version) % 8)).toEqual(REMAINDER_BITS);
  });

  it("counts 208 modules for version 1 and 29648 for version 40, per ISO/IEC 18004 Table 1", () => {
    expect([countDataModules(1), countDataModules(40)]).toEqual([208, 29648]);
  });
});

describe("computeBlockLayout", () => {
  it("matches the published block structure of every version and level", () => {
    const derived = versions.map((version) =>
      QR_LEVELS.map((ecc) => {
        const layout = computeBlockLayout(version, ecc);
        return [layout.ecCodewordsPerBlock, ...layout.blockDataLengths];
      }),
    );
    const published = PUBLISHED_BLOCKS.map((row) => row.map(([ec = 0, ...groups]) => [ec, ...expandGroups(groups)]));

    expect(derived).toEqual(published);
  });
});

describe("computeByteCapacity", () => {
  it("matches the published byte-mode capacity of every version and level", () => {
    expect(versions.map((version) => QR_LEVELS.map((ecc) => computeByteCapacity(version, ecc)))).toEqual(PUBLISHED_BYTE_CAPACITY);
  });
});

describe("encodeDataCodewords", () => {
  it("reproduces thonky.com's 5-Q byte-mode data codewords: terminator, no padding bits, alternating pad codewords", () => {
    expect([...encodeDataCodewords(frood, 5, "Q")]).toEqual(FROOD_DATA);
  });

  it("ends on the terminator nibble, with no pad codeword, when the data reaches capacity", () => {
    const bytes = new Uint8Array(14).fill(0x41);

    expect([...encodeDataCodewords(bytes, 1, "M")]).toEqual([0x40, 0xe4, ...Array.from({ length: 13 }, () => 0x14), 0x10]);
  });

  it("writes a 16-bit count from version 10", () => {
    expect([...encodeDataCodewords(Uint8Array.of(0x61), 10, "M").subarray(0, 5)]).toEqual([0x40, 0x00, 0x16, 0x10, 0xec]);
  });
});

describe("interleaveCodewords", () => {
  it("reproduces thonky.com's 5-Q final message: two groups of two blocks, data then error correction, column by column", () => {
    expect([...interleaveCodewords(Uint8Array.from(FROOD_DATA), 5, "Q")]).toEqual(FROOD_MESSAGE);
  });
});
