import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { computeByteCapacity, encodeDataCodewords, interleaveCodewords } from "./codewords";
import { buildModuleGrid } from "./matrix";
import { MAX_VERSION, MIN_VERSION } from "./tables";
import type { QrEcc, QrEncodeOptions, QrEncodeRefusal, QrMatrix } from "./types";

/** Builds the symbol for `bytes` at the smallest version that holds them; `mask` forces a pattern instead of the penalty's choice. */
export function encodeQrBytes(bytes: Uint8Array, ecc: QrEcc, mask?: number): Result<QrMatrix, QrEncodeRefusal> {
  let version = MIN_VERSION;
  while (version <= MAX_VERSION && computeByteCapacity(version, ecc) < bytes.length) version++;
  if (version > MAX_VERSION) return err({ reason: "too-long", bytes: bytes.length, maxBytes: computeByteCapacity(MAX_VERSION, ecc) });
  const codewords = interleaveCodewords(encodeDataCodewords(bytes, version, ecc), version, ecc);
  const grid = buildModuleGrid(codewords, version, ecc, mask);
  const size = 17 + 4 * version;
  const modules = Array.from({ length: size }, (_, y) => Array.from(grid.dark.subarray(y * size, (y + 1) * size), (module) => module === 1));
  return ok({ version, ecc, mask: grid.mask, size, modules });
}

/** Encodes `text` as its UTF-8 bytes in one byte-mode QR Code symbol, the smallest version that holds them, or refuses it. @public */
export function encodeQr(text: string, options: QrEncodeOptions = {}): Result<QrMatrix, QrEncodeRefusal> {
  return encodeQrBytes(new TextEncoder().encode(text), options.ecc ?? "M");
}
