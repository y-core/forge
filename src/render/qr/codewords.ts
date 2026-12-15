import { computeErrorCorrection, computeGeneratorPolynomial } from "./reed-solomon";
import { EC_BLOCK_COUNTS, EC_CODEWORDS_PER_BLOCK } from "./tables";
import type { QrBlockLayout, QrEcc } from "./types";

const BYTE_MODE_INDICATOR = 0b0100;
const MODE_INDICATOR_BITS = 4;
const PAD_FIRST = 0xec;
const PAD_SECOND = 0x11;

/** Modules left for codewords once every function pattern and both format and version areas are drawn, ISO/IEC 18004:2015 Table 1. */
export function countDataModules(version: number): number {
  let modules = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const alignments = Math.floor(version / 7) + 2;
    modules -= (25 * alignments - 10) * alignments - 55;
    if (version >= 7) modules -= 36;
  }
  return modules;
}

/** How the codewords of a version and level fall into blocks: equal shares, the remainder going to the last blocks. */
export function computeBlockLayout(version: number, ecc: QrEcc): QrBlockLayout {
  const ecCodewordsPerBlock = EC_CODEWORDS_PER_BLOCK[ecc][version - 1] ?? 0;
  const blocks = EC_BLOCK_COUNTS[ecc][version - 1] ?? 0;
  const totalCodewords = Math.floor(countDataModules(version) / 8);
  const shortBlockLength = Math.floor(totalCodewords / blocks);
  const longBlocks = totalCodewords % blocks;
  const blockDataLengths = Array.from(
    { length: blocks },
    (_, index) => shortBlockLength - ecCodewordsPerBlock + (index >= blocks - longBlocks ? 1 : 0),
  );
  return { dataCodewords: totalCodewords - ecCodewordsPerBlock * blocks, ecCodewordsPerBlock, blockDataLengths };
}

function countLengthBits(version: number): number {
  return version <= 9 ? 8 : 16;
}

/** The most bytes a byte-mode segment carries in one symbol of this version and level, ISO/IEC 18004:2015 Table 7. */
export function computeByteCapacity(version: number, ecc: QrEcc): number {
  const { dataCodewords } = computeBlockLayout(version, ecc);
  return Math.floor((dataCodewords * 8 - MODE_INDICATOR_BITS - countLengthBits(version)) / 8);
}

function appendBits(bits: number[], value: number, length: number): void {
  for (let bit = length - 1; bit >= 0; bit--) bits.push((value >>> bit) & 1);
}

/** One byte-mode segment, its terminator and the pad codewords filling the version's data capacity, ISO/IEC 18004:2015 §7.4. */
export function encodeDataCodewords(bytes: Uint8Array, version: number, ecc: QrEcc): Uint8Array {
  const capacity = computeBlockLayout(version, ecc).dataCodewords;
  const bits: number[] = [];
  appendBits(bits, BYTE_MODE_INDICATOR, MODE_INDICATOR_BITS);
  appendBits(bits, bytes.length, countLengthBits(version));
  for (const byte of bytes) appendBits(bits, byte, 8);
  appendBits(bits, 0, Math.min(4, capacity * 8 - bits.length));
  appendBits(bits, 0, (8 - (bits.length % 8)) % 8);
  const codewords = new Uint8Array(capacity);
  for (let index = 0; index < bits.length / 8; index++) {
    let codeword = 0;
    for (let bit = 0; bit < 8; bit++) codeword = (codeword << 1) | (bits[index * 8 + bit] ?? 0);
    codewords[index] = codeword;
  }
  for (let index = bits.length / 8; index < capacity; index++) codewords[index] = (index - bits.length / 8) % 2 === 0 ? PAD_FIRST : PAD_SECOND;
  return codewords;
}

/** Splits the data codewords into blocks, appends each block's error correction, and interleaves both, ISO/IEC 18004:2015 §7.6. */
export function interleaveCodewords(data: Uint8Array, version: number, ecc: QrEcc): Uint8Array {
  const { ecCodewordsPerBlock, blockDataLengths } = computeBlockLayout(version, ecc);
  const generator = computeGeneratorPolynomial(ecCodewordsPerBlock);
  const dataBlocks: Uint8Array[] = [];
  let offset = 0;
  for (const length of blockDataLengths) {
    dataBlocks.push(data.subarray(offset, offset + length));
    offset += length;
  }
  const ecBlocks = dataBlocks.map((block) => computeErrorCorrection(block, generator));
  const message: number[] = [];
  const longest = Math.max(...blockDataLengths);
  for (let column = 0; column < longest; column++) {
    for (const block of dataBlocks) if (column < block.length) message.push(block[column] ?? 0);
  }
  for (let column = 0; column < ecCodewordsPerBlock; column++) {
    for (const block of ecBlocks) message.push(block[column] ?? 0);
  }
  return Uint8Array.from(message);
}
