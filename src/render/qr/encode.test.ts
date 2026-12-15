import { describe, expect, it } from "bun:test";

import { encodeQr, encodeQrBytes } from "./encode";
import { decodeReferenceSymbol } from "./qr-decoder.fixture";
import { PUBLISHED_BYTE_CAPACITY, QR_LEVELS, REFERENCE_SYMBOLS } from "./qr-vectors.fixture";
import type { QrEcc, QrMatrix } from "./types";

function picture(matrix: QrMatrix): string[] {
  return matrix.modules.map((row) => row.map((dark) => (dark ? "#" : ".")).join(""));
}

function encodeOrFail(text: string, ecc?: QrEcc): QrMatrix {
  const result = encodeQr(text, ecc ? { ecc } : undefined);
  if (!result.ok) throw new Error(`refused ${text.length} characters`);
  return result.data;
}

function capacityOf(version: number, ecc: QrEcc): number {
  return PUBLISHED_BYTE_CAPACITY[version - 1]?.[QR_LEVELS.indexOf(ecc)] ?? 0;
}

describe("encodeQr", () => {
  it.each(REFERENCE_SYMBOLS.map((symbol) => ({ ...symbol, length: symbol.text.length })))(
    "draws the $length-byte otpauth:// symbol module for module as $source does: version $version, mask $mask",
    ({ text, version, mask, rows }) => {
      const matrix = encodeOrFail(text);

      expect({ version: matrix.version, mask: matrix.mask, ecc: matrix.ecc, rows: picture(matrix) }).toEqual({ version, mask, ecc: "M", rows });
    },
  );

  it("encodes at level M when no level is asked for", () => {
    expect(encodeOrFail("otpauth://totp/A?secret=AB").ecc).toBe("M");
  });

  it.each(QR_LEVELS)("reads back at level %s what it was given, from the smallest to the largest symbol", (ecc) => {
    const texts = [1, 20, 40].map((version) => "q".repeat(capacityOf(version, ecc)));
    const decoded = texts.map((text) => new TextDecoder().decode(decodeReferenceSymbol(encodeOrFail(text, ecc).modules).bytes));

    expect(decoded).toEqual(texts);
  });

  it("encodes text as its UTF-8 bytes", () => {
    const text = "otpauth://totp/Zoë:zoë@例え.jp?secret=JBSWY3DPEHPK3PXP";

    expect([...decodeReferenceSymbol(encodeOrFail(text).modules).bytes]).toEqual([...new TextEncoder().encode(text)]);
  });

  it("picks the smallest version whose published byte capacity holds the input, at every version and level", () => {
    const chosen = QR_LEVELS.map((ecc) =>
      Array.from({ length: 40 }, (_, index) => {
        const capacity = capacityOf(index + 1, ecc);
        return [encodeOrFail("x".repeat(capacity), ecc).version, index === 39 ? 41 : encodeOrFail("x".repeat(capacity + 1), ecc).version];
      }),
    );

    expect(chosen).toEqual(QR_LEVELS.map(() => Array.from({ length: 40 }, (_, index) => [index + 1, index + 2])));
  });

  it("sizes the symbol 17 + 4 × version modules a side", () => {
    const sides = [1, 7, 40].map((version) => {
      const matrix = encodeOrFail("x".repeat(capacityOf(version, "M")));
      return [matrix.size, matrix.modules.length, ...new Set(matrix.modules.map((row) => row.length))];
    });

    expect(sides).toEqual([
      [21, 21, 21],
      [45, 45, 45],
      [177, 177, 177],
    ]);
  });

  it.each(QR_LEVELS.map((ecc) => ({ ecc, maxBytes: capacityOf(40, ecc) })))(
    "refuses one byte past version 40's $maxBytes at level $ecc",
    ({ ecc, maxBytes }) => {
      expect(encodeQr("x".repeat(maxBytes + 1), { ecc })).toEqual({ ok: false, error: { reason: "too-long", bytes: maxBytes + 1, maxBytes } });
    },
  );

  it("counts the refusal in UTF-8 bytes, not characters", () => {
    expect(encodeQr("é".repeat(1166))).toEqual({ ok: false, error: { reason: "too-long", bytes: 2332, maxBytes: 2331 } });
  });
});

describe("encodeQrBytes", () => {
  it("draws the mask it is told to, and the format information names it", () => {
    const bytes = new TextEncoder().encode("otpauth://totp/A?secret=AB");
    const masks = Array.from({ length: 8 }, (_, mask) => {
      const result = encodeQrBytes(bytes, "M", mask);
      return result.ok ? [result.data.mask, decodeReferenceSymbol(result.data.modules).mask] : [];
    });

    expect(masks).toEqual(Array.from({ length: 8 }, (_, mask) => [mask, mask]));
  });
});
