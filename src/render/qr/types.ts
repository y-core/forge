/** An error correction level: about 7, 15, 25 or 30 percent of the codewords recoverable. @public */
export type QrEcc = "L" | "M" | "Q" | "H";

/** How {@link encodeQr} builds the symbol. @public */
export interface QrEncodeOptions {
  /** The error correction level; `"M"` when absent. */
  ecc?: QrEcc | undefined;
}

/** A finished QR Code symbol, without its quiet zone. @public */
export interface QrMatrix {
  /** 1 to 40; the side is `17 + 4 × version` modules. */
  readonly version: number;
  readonly ecc: QrEcc;
  /** The data mask pattern reference, 0 to 7, that the penalty score chose. */
  readonly mask: number;
  readonly size: number;
  /** `modules[y][x]` is `true` for a dark module, row by row from the top-left corner. */
  readonly modules: readonly (readonly boolean[])[];
}

/** Why {@link encodeQr} refused its input: the UTF-8 bytes exceed version 40's byte-mode capacity at the level asked for. @public */
export interface QrEncodeRefusal {
  readonly reason: "too-long";
  readonly bytes: number;
  readonly maxBytes: number;
}

/** How one version and level split their codewords into Reed–Solomon blocks. */
export interface QrBlockLayout {
  readonly dataCodewords: number;
  readonly ecCodewordsPerBlock: number;
  /** Data codewords in each block, shorter blocks first. */
  readonly blockDataLengths: readonly number[];
}
