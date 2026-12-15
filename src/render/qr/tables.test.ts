import { describe, expect, it } from "bun:test";

import { PUBLISHED_BLOCKS, PUBLISHED_FORMAT_STRINGS, QR_LEVELS } from "./qr-vectors.fixture";
import { EC_BLOCK_COUNTS, EC_CODEWORDS_PER_BLOCK, ECC_FORMAT_BITS } from "./tables";

function publishedColumn(level: number, pick: (row: readonly number[]) => number): number[] {
  return PUBLISHED_BLOCKS.map((row) => pick(row[level] ?? []));
}

describe("EC_CODEWORDS_PER_BLOCK and EC_BLOCK_COUNTS", () => {
  it.each(QR_LEVELS.map((ecc, level) => ({ ecc, level })))("transcribe the published level $ecc column of every version", ({ ecc, level }) => {
    expect({ ec: EC_CODEWORDS_PER_BLOCK[ecc], blocks: EC_BLOCK_COUNTS[ecc] }).toEqual({
      ec: publishedColumn(level, ([ec = 0]) => ec),
      blocks: publishedColumn(level, ([, first = 0, , second = 0]) => first + second),
    });
  });
});

describe("ECC_FORMAT_BITS", () => {
  it("is the level indicator the published mask-0 format strings carry under the 0x5412 mask", () => {
    const indicators = Object.fromEntries(
      QR_LEVELS.map((ecc) => [ecc, (Number.parseInt(PUBLISHED_FORMAT_STRINGS[ecc][0] ?? "", 2) ^ 0x5412) >>> 13]),
    );

    expect(indicators).toEqual(ECC_FORMAT_BITS);
  });
});
