import { ECC_FORMAT_BITS } from "./tables";
import type { QrEcc } from "./types";

const FORMAT_GENERATOR = 0x537;
const FORMAT_XOR_MASK = 0x5412;
const VERSION_GENERATOR = 0x1f25;
const FIRST_VERSION_WITH_INFO = 7;
const MASK_COUNT = 8;

const PENALTY_RUN = 3;
const PENALTY_BLOCK = 3;
const PENALTY_FINDER_LIKE = 40;
const PENALTY_BALANCE = 10;
const FINDER_LIKE = [1, 0, 1, 1, 1, 0, 1] as const;
const FINDER_LIKE_LIGHT_MARGIN = 4;

interface Grid {
  readonly size: number;
  readonly dark: Uint8Array;
  readonly reserved: Uint8Array;
}

function isMasked(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0:
      return (x + y) % 2 === 0;
    case 1:
      return y % 2 === 0;
    case 2:
      return x % 3 === 0;
    case 3:
      return (x + y) % 3 === 0;
    case 4:
      return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6:
      return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default:
      return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

function setFunctionModule(grid: Grid, x: number, y: number, dark: boolean): void {
  grid.dark[y * grid.size + x] = dark ? 1 : 0;
  grid.reserved[y * grid.size + x] = 1;
}

/** Row and column centers of the alignment patterns, ISO/IEC 18004:2015 Annex E. */
export function listAlignmentCenters(version: number): readonly number[] {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const step = Math.floor((version * 8 + count * 3 + 5) / (count * 4 - 4)) * 2;
  const centers = [6];
  for (let center = 17 + 4 * version - 7; centers.length < count; center -= step) centers.splice(1, 0, center);
  return centers;
}

/** The 15-bit format information for a level and mask: BCH(15,5) with generator 0x537, XORed with 0x5412, ISO/IEC 18004:2015 §7.9. */
export function encodeFormatBits(ecc: QrEcc, mask: number): number {
  const data = (ECC_FORMAT_BITS[ecc] << 3) | mask;
  let remainder = data;
  for (let step = 0; step < 10; step++) remainder = (remainder << 1) ^ ((remainder >>> 9) * FORMAT_GENERATOR);
  return ((data << 10) | remainder) ^ FORMAT_XOR_MASK;
}

/** The 18-bit version information: BCH(18,6) with generator 0x1F25, ISO/IEC 18004:2015 §7.10. */
export function encodeVersionBits(version: number): number {
  let remainder = version;
  for (let step = 0; step < 12; step++) remainder = (remainder << 1) ^ ((remainder >>> 11) * VERSION_GENERATOR);
  return (version << 12) | remainder;
}

function drawFinder(grid: Grid, centerX: number, centerY: number): void {
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      const x = centerX + dx;
      const y = centerY + dy;
      if (x < 0 || y < 0 || x >= grid.size || y >= grid.size) continue;
      const ring = Math.max(Math.abs(dx), Math.abs(dy));
      setFunctionModule(grid, x, y, ring !== 2 && ring !== 4);
    }
  }
}

function drawAlignment(grid: Grid, centerX: number, centerY: number): void {
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) setFunctionModule(grid, centerX + dx, centerY + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
}

function drawFormatBits(grid: Grid, bits: number): void {
  const { size } = grid;
  const bit = (index: number): boolean => ((bits >>> index) & 1) === 1;
  for (let index = 0; index <= 5; index++) setFunctionModule(grid, 8, index, bit(index));
  setFunctionModule(grid, 8, 7, bit(6));
  setFunctionModule(grid, 8, 8, bit(7));
  setFunctionModule(grid, 7, 8, bit(8));
  for (let index = 9; index < 15; index++) setFunctionModule(grid, 14 - index, 8, bit(index));
  for (let index = 0; index < 8; index++) setFunctionModule(grid, size - 1 - index, 8, bit(index));
  for (let index = 8; index < 15; index++) setFunctionModule(grid, 8, size - 15 + index, bit(index));
  setFunctionModule(grid, 8, size - 8, true);
}

function drawVersionBits(grid: Grid, version: number): void {
  if (version < FIRST_VERSION_WITH_INFO) return;
  const bits = encodeVersionBits(version);
  for (let index = 0; index < 18; index++) {
    const dark = ((bits >>> index) & 1) === 1;
    const across = grid.size - 11 + (index % 3);
    const down = Math.floor(index / 3);
    setFunctionModule(grid, across, down, dark);
    setFunctionModule(grid, down, across, dark);
  }
}

function drawFunctionPatterns(grid: Grid, version: number): void {
  const { size } = grid;
  for (let index = 0; index < size; index++) {
    setFunctionModule(grid, 6, index, index % 2 === 0);
    setFunctionModule(grid, index, 6, index % 2 === 0);
  }
  drawFinder(grid, 3, 3);
  drawFinder(grid, size - 4, 3);
  drawFinder(grid, 3, size - 4);
  const centers = listAlignmentCenters(version);
  const last = centers.length - 1;
  centers.forEach((centerY, row) => {
    centers.forEach((centerX, column) => {
      const overlapsFinder = (row === 0 && column === 0) || (row === 0 && column === last) || (row === last && column === 0);
      if (!overlapsFinder) drawAlignment(grid, centerX, centerY);
    });
  });
  drawFormatBits(grid, 0);
  drawVersionBits(grid, version);
}

function placeCodewords(grid: Grid, codewords: Uint8Array): void {
  const { size } = grid;
  const totalBits = codewords.length * 8;
  let bitIndex = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < size; step++) {
      const y = upward ? size - 1 - step : step;
      for (let offset = 0; offset < 2; offset++) {
        const cell = y * size + right - offset;
        if (grid.reserved[cell] === 1 || bitIndex >= totalBits) continue;
        grid.dark[cell] = ((codewords[bitIndex >>> 3] ?? 0) >>> (7 - (bitIndex & 7))) & 1;
        bitIndex++;
      }
    }
  }
}

function applyMask(grid: Grid, mask: number): void {
  for (let y = 0; y < grid.size; y++) {
    for (let x = 0; x < grid.size; x++) {
      const cell = y * grid.size + x;
      if (grid.reserved[cell] === 0 && isMasked(mask, x, y)) grid.dark[cell] = (grid.dark[cell] ?? 0) ^ 1;
    }
  }
}

function scoreLine(line: Uint8Array): number {
  let score = 0;
  let run = 1;
  for (let index = 1; index <= line.length; index++) {
    if (index < line.length && line[index] === line[index - 1]) {
      run++;
      continue;
    }
    if (run >= 5) score += PENALTY_RUN + run - 5;
    run = 1;
  }
  const isLightSpan = (from: number, to: number): boolean => {
    for (let index = Math.max(from, 0); index < Math.min(to, line.length); index++) if (line[index] === 1) return false;
    return true;
  };
  for (let start = 0; start + FINDER_LIKE.length <= line.length; start++) {
    if (!FINDER_LIKE.every((module, offset) => line[start + offset] === module)) continue;
    const end = start + FINDER_LIKE.length;
    if (isLightSpan(start - FINDER_LIKE_LIGHT_MARGIN, start) || isLightSpan(end, end + FINDER_LIKE_LIGHT_MARGIN)) score += PENALTY_FINDER_LIKE;
  }
  return score;
}

/** The data-masking penalty of ISO/IEC 18004:2015 §7.8.3 Table 11, modules beyond the symbol counting as light. */
export function computeMaskPenalty(dark: Uint8Array, size: number): number {
  let score = 0;
  const column = new Uint8Array(size);
  for (let index = 0; index < size; index++) {
    score += scoreLine(dark.subarray(index * size, (index + 1) * size));
    for (let y = 0; y < size; y++) column[y] = dark[y * size + index] ?? 0;
    score += scoreLine(column);
  }
  let darkCount = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const cell = y * size + x;
      darkCount += dark[cell] ?? 0;
      if (x === 0 || y === 0) continue;
      const color = dark[cell];
      if (dark[cell - 1] === color && dark[cell - size] === color && dark[cell - size - 1] === color) score += PENALTY_BLOCK;
    }
  }
  const total = size * size;
  score += Math.floor((Math.abs(darkCount * 2 - total) * 10) / total) * PENALTY_BALANCE;
  return score;
}

/** The symbol's modules with the codewords placed and every mask tried; `mask` forces one instead of the lowest penalty. */
export function buildModuleGrid(codewords: Uint8Array, version: number, ecc: QrEcc, mask?: number): { dark: Uint8Array; mask: number } {
  const size = 17 + 4 * version;
  const grid: Grid = { size, dark: new Uint8Array(size * size), reserved: new Uint8Array(size * size) };
  drawFunctionPatterns(grid, version);
  placeCodewords(grid, codewords);
  let chosen = mask ?? 0;
  if (mask === undefined) {
    let lowest = Number.POSITIVE_INFINITY;
    for (let candidate = 0; candidate < MASK_COUNT; candidate++) {
      applyMask(grid, candidate);
      drawFormatBits(grid, encodeFormatBits(ecc, candidate));
      const penalty = computeMaskPenalty(grid.dark, size);
      if (penalty < lowest) {
        lowest = penalty;
        chosen = candidate;
      }
      applyMask(grid, candidate);
    }
  }
  applyMask(grid, chosen);
  drawFormatBits(grid, encodeFormatBits(ecc, chosen));
  return { dark: grid.dark, mask: chosen };
}
