import { describe, expect, it } from "bun:test";

import { computeMaskPenalty, encodeFormatBits, encodeVersionBits, listAlignmentCenters } from "./matrix";
import {
  PUBLISHED_ALIGNMENT_CENTERS,
  PUBLISHED_FORMAT_STRINGS,
  PUBLISHED_VERSION_STRINGS,
  QR_LEVELS,
  REFERENCE_SYMBOLS,
} from "./qr-vectors.fixture";

function paint(rows: readonly string[]): Uint8Array {
  return Uint8Array.from(rows.join(""), (cell) => (cell === "#" ? 1 : 0));
}

function checkerboard(size: number): string[] {
  return Array.from({ length: size }, (_row, y) => Array.from({ length: size }, (_column, x) => ((x + y) % 2 === 0 ? "#" : ".")).join(""));
}

describe("encodeFormatBits", () => {
  it("matches all 32 published format information strings", () => {
    const derived = Object.fromEntries(
      QR_LEVELS.map((ecc) => [ecc, Array.from({ length: 8 }, (_, mask) => encodeFormatBits(ecc, mask).toString(2).padStart(15, "0"))]),
    );

    expect(derived).toEqual(PUBLISHED_FORMAT_STRINGS);
  });
});

describe("encodeVersionBits", () => {
  it("matches the published version information string of versions 7 to 40", () => {
    const derived = Array.from({ length: 34 }, (_, index) =>
      encodeVersionBits(index + 7)
        .toString(2)
        .padStart(18, "0"),
    );

    expect(derived).toEqual(PUBLISHED_VERSION_STRINGS);
  });
});

describe("listAlignmentCenters", () => {
  it("places no alignment pattern in version 1", () => {
    expect(listAlignmentCenters(1)).toEqual([]);
  });

  it("matches the published alignment centers of versions 2 to 40", () => {
    expect(Array.from({ length: 39 }, (_, index) => listAlignmentCenters(index + 2))).toEqual(PUBLISHED_ALIGNMENT_CENTERS);
  });
});

describe("computeMaskPenalty", () => {
  it.each([
    {
      name: "an all-light 21 × 21 symbol: 42 runs of 21, 400 blocks, no dark module",
      rows: Array.from({ length: 21 }, () => ".".repeat(21)),
      expected: 42 * (3 + 16) + 400 * 3 + 100,
    },
    { name: "a 21 × 21 checkerboard: no run, no block, no finder-like pattern, 221 of 441 dark", rows: checkerboard(21), expected: 0 },
  ])("scores $name", ({ rows, expected }) => {
    expect(computeMaskPenalty(paint(rows), rows.length)).toBe(expected);
  });

  it("scores each reference symbol as segno 1.6.6's evaluate_mask does, rule by rule (216+165+720, 430+441+880, 560+690+840, 664+711+1000)", () => {
    expect(REFERENCE_SYMBOLS.map(({ rows }) => computeMaskPenalty(paint(rows), rows.length))).toEqual([1101, 1751, 2090, 2375]);
  });

  it("scores a symbol and its transpose alike, because every rule reads rows and columns the same way", () => {
    const transposed = REFERENCE_SYMBOLS.map(({ rows }) => rows.map((_, x) => rows.map((row) => row[x]).join("")));

    expect(transposed.map((rows) => computeMaskPenalty(paint(rows), rows.length))).toEqual([1101, 1751, 2090, 2375]);
  });
});
