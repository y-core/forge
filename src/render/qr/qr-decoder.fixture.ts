import {
  PUBLISHED_ALIGNMENT_CENTERS,
  PUBLISHED_BLOCKS,
  PUBLISHED_FORMAT_STRINGS,
  PUBLISHED_VERSION_STRINGS,
  QR_LEVELS,
} from "./qr-vectors.fixture";
import type { QrEcc } from "./types";

interface DecodedSymbol {
  version: number;
  ecc: QrEcc;
  mask: number;
  bytes: Uint8Array;
}

type Modules = readonly (readonly boolean[])[];

const PAD_PATTERN = [0xec, 0x11];

function at<T>(list: ArrayLike<T> | undefined, index: number): T {
  const value = list?.[index];
  if (value === undefined) throw new Error(`nothing at ${index}`);
  return value;
}

function readBits(modules: Modules, cells: readonly (readonly [row: number, column: number])[]): string {
  return cells.map(([row, column]) => (modules[row]?.[column] ? "1" : "0")).join("");
}

function assertFinder(modules: Modules, top: number, left: number): void {
  for (let row = -1; row <= 7; row++) {
    for (let column = -1; column <= 7; column++) {
      const y = top + row;
      const x = left + column;
      if (y < 0 || x < 0 || y >= modules.length || x >= modules.length) continue;
      const ring = Math.max(Math.abs(row - 3), Math.abs(column - 3));
      if (modules[y]?.[x] !== (ring !== 2 && ring !== 4)) throw new Error(`finder at ${top},${left} broken at ${y},${x}`);
    }
  }
}

function readFormat(modules: Modules): { ecc: QrEcc; mask: number } {
  const n = modules.length;
  const nearTopLeft = readBits(modules, [
    ...[0, 1, 2, 3, 4, 5, 7, 8].map((column) => [8, column] as const),
    ...[7, 5, 4, 3, 2, 1, 0].map((row) => [row, 8] as const),
  ]);
  const split = readBits(modules, [
    ...Array.from({ length: 7 }, (_, index) => [n - 1 - index, 8] as const),
    ...Array.from({ length: 8 }, (_, index) => [8, n - 8 + index] as const),
  ]);
  if (nearTopLeft !== split) throw new Error(`format copies disagree: ${nearTopLeft} / ${split}`);
  for (const ecc of QR_LEVELS) {
    const mask = PUBLISHED_FORMAT_STRINGS[ecc].indexOf(nearTopLeft);
    if (mask >= 0) return { ecc, mask };
  }
  throw new Error(`no published format string is ${nearTopLeft}`);
}

function assertVersion(modules: Modules, version: number): void {
  if (version < 7) return;
  const n = modules.length;
  const topRight: [number, number][] = [];
  const bottomLeft: [number, number][] = [];
  for (let bit = 17; bit >= 0; bit--) {
    topRight.push([Math.floor(bit / 3), n - 11 + (bit % 3)]);
    bottomLeft.push([n - 11 + (bit % 3), Math.floor(bit / 3)]);
  }
  const expected = PUBLISHED_VERSION_STRINGS[version - 7];
  if (readBits(modules, topRight) !== expected || readBits(modules, bottomLeft) !== expected)
    throw new Error(`version ${version} information wrong`);
}

function mapFunctionModules(n: number, version: number): boolean[][] {
  const reserved = Array.from({ length: n }, () => Array.from({ length: n }, () => false));
  const fill = (top: number, left: number, height: number, width: number) => {
    for (let row = top; row < top + height; row++) for (let column = left; column < left + width; column++) at(reserved, row)[column] = true;
  };
  fill(0, 0, 9, 9);
  fill(0, n - 8, 9, 8);
  fill(n - 8, 0, 8, 9);
  fill(6, 0, 1, n);
  fill(0, 6, n, 1);
  const centers = version === 1 ? [] : (PUBLISHED_ALIGNMENT_CENTERS[version - 2] ?? []);
  for (const row of centers) {
    for (const column of centers) {
      const inFinder = (row < 9 && column < 9) || (row < 9 && column > n - 9) || (row > n - 9 && column < 9);
      if (!inFinder) fill(row - 2, column - 2, 5, 5);
    }
  }
  if (version >= 7) {
    fill(0, n - 11, 6, 3);
    fill(n - 11, 0, 3, 6);
  }
  return reserved;
}

function isMaskedModule(mask: number, i: number, j: number): boolean {
  return (
    [
      (i + j) % 2 === 0,
      i % 2 === 0,
      j % 3 === 0,
      (i + j) % 3 === 0,
      (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
      ((i * j) % 2) + ((i * j) % 3) === 0,
      (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
      (((i + j) % 2) + ((i * j) % 3)) % 2 === 0,
    ][mask] === true
  );
}

function readCodewordBits(modules: Modules, reserved: boolean[][], mask: number): number[] {
  const n = modules.length;
  const bits: number[] = [];
  let upward = true;
  for (let right = n - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < n; step++) {
      const row = upward ? n - 1 - step : step;
      for (const column of [right, right - 1]) {
        if (at(reserved, row)[column]) continue;
        bits.push((at(modules, row)[column] ? 1 : 0) ^ (isMaskedModule(mask, row, column) ? 1 : 0));
      }
    }
    upward = !upward;
  }
  return bits;
}

function createFieldTables(): { exp: number[]; log: number[] } {
  const exp: number[] = [];
  const log: number[] = Array.from({ length: 256 }, () => 0);
  let value = 1;
  for (let power = 0; power < 255; power++) {
    exp.push(value);
    log[value] = power;
    value <<= 1;
    if (value & 0x100) value ^= 0x11d;
  }
  return { exp, log };
}

function assertNoErrors(block: readonly number[], ecLength: number): void {
  const { exp, log } = createFieldTables();
  for (let power = 0; power < ecLength; power++) {
    let syndrome = 0;
    for (const codeword of block) syndrome = (syndrome === 0 ? 0 : at(exp, (at(log, syndrome) + power) % 255)) ^ codeword;
    if (syndrome !== 0) throw new Error(`block fails syndrome ${power}`);
  }
}

function deinterleave(codewords: readonly number[], version: number, ecc: QrEcc): number[] {
  const row = at(at(PUBLISHED_BLOCKS, version - 1), QR_LEVELS.indexOf(ecc));
  const [ecLength, ...groups] = row as [number, ...number[]];
  const dataLengths: number[] = [];
  for (let index = 0; index < groups.length; index += 2)
    for (let count = 0; count < at(groups, index); count++) dataLengths.push(at(groups, index + 1));
  const blocks = dataLengths.map(() => [] as number[]);
  let cursor = 0;
  for (let column = 0; column < Math.max(...dataLengths); column++) {
    dataLengths.forEach((length, block) => {
      if (column < length) at(blocks, block).push(at(codewords, cursor++));
    });
  }
  const data = blocks.flatMap((block) => [...block]);
  for (let column = 0; column < ecLength; column++) for (const block of blocks) block.push(at(codewords, cursor++));
  if (cursor !== codewords.length) throw new Error(`read ${codewords.length} codewords, blocks hold ${cursor}`);
  for (const block of blocks) assertNoErrors(block, ecLength);
  return data;
}

function readSegment(data: readonly number[], version: number): Uint8Array {
  const bits = data.flatMap((codeword) => Array.from({ length: 8 }, (_, bit) => (codeword >>> (7 - bit)) & 1));
  let cursor = 0;
  const take = (length: number): number => {
    let value = 0;
    for (let bit = 0; bit < length; bit++) value = (value << 1) | at(bits, cursor++);
    return value;
  };
  if (take(4) !== 0b0100) throw new Error("not a byte-mode segment");
  const length = take(version <= 9 ? 8 : 16);
  const bytes = Uint8Array.from({ length }, () => take(8));
  const terminator = Math.min(4, bits.length - cursor);
  if (take(terminator) !== 0) throw new Error("terminator is not zero");
  const padding = (8 - (cursor % 8)) % 8;
  if (take(padding) !== 0) throw new Error("padding bits are not zero");
  for (let index = cursor / 8; index < data.length; index++) {
    if (data[index] !== PAD_PATTERN[(index - cursor / 8) % 2]) throw new Error(`pad codeword ${index} is ${data[index]}`);
  }
  return bytes;
}

/** Reads a symbol back from the published tables alone, strictly, throwing at the first departure from ISO/IEC 18004. */
export function decodeReferenceSymbol(modules: Modules): DecodedSymbol {
  const n = modules.length;
  const version = (n - 17) / 4;
  if (!Number.isInteger(version) || version < 1 || version > 40 || modules.some((row) => row.length !== n)) throw new Error(`not a symbol: ${n}`);
  assertFinder(modules, 0, 0);
  assertFinder(modules, 0, n - 7);
  assertFinder(modules, n - 7, 0);
  for (let index = 8; index < n - 8; index++) {
    if (at(modules, 6)[index] !== (index % 2 === 0) || at(modules, index)[6] !== (index % 2 === 0)) throw new Error(`timing broken at ${index}`);
  }
  if (!at(modules, n - 8)[8]) throw new Error("dark module missing");
  const { ecc, mask } = readFormat(modules);
  assertVersion(modules, version);
  const bits = readCodewordBits(modules, mapFunctionModules(n, version), mask);
  const codewordCount = Math.floor(bits.length / 8);
  if (bits.slice(codewordCount * 8).some((bit) => bit !== 0)) throw new Error("remainder bits are not zero");
  const codewords = Array.from({ length: codewordCount }, (_, index) =>
    bits.slice(index * 8, index * 8 + 8).reduce((acc, bit) => (acc << 1) | bit, 0),
  );
  return { version, ecc, mask, bytes: readSegment(deinterleave(codewords, version, ecc), version) };
}

/** Turns a `#`/`.` picture into modules. */
export function parseSymbolRows(rows: readonly string[]): boolean[][] {
  return rows.map((row) => Array.from(row, (cell) => cell === "#"));
}
