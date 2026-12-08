import { describe, expect, test } from "bun:test";

import { inflatedDuring } from "./attachments/inflate.fixture";
import { collectPdfImages, createPdfImage, imageObject } from "./image";
import { ADOBE_APP14, jpegBytes, pngBytes, pngDeclaringLength, pngRawIdat } from "./image.fixture";
import { MAX_PDF_IMAGE_PIXELS } from "./limits";
import type { PdfImage, PdfPage, PdfResult } from "./types";
import { deflate } from "./writer/deflate";

const latin1 = new TextDecoder("latin1");

async function inflate(bytes: Uint8Array): Promise<number[]> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate"));
  return [...new Uint8Array(await new Response(stream).arrayBuffer())];
}

function embedded(result: PdfResult<PdfImage>): PdfImage {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

function refusal(result: PdfResult<PdfImage>): string {
  if (result.ok) throw new Error("expected the image to be refused");
  return result.error.message;
}

function carries(file: Uint8Array, stream: Uint8Array): boolean {
  return latin1.decode(file).includes(latin1.decode(stream));
}

describe("a JPEG goes in as it stands", () => {
  test("hands PDF the file's own bytes under /DCTDecode, having only read its frame header", async () => {
    const file = jpegBytes(640, 480, 3);
    const image = embedded(await createPdfImage(file));
    expect(image).toMatchObject({ width: 640, height: 480, colorSpace: "/DeviceRGB", filter: "DCTDecode", bitsPerComponent: 8 });
    expect(image.bytes).toBe(file);
  });

  test("reads its color space off the component count", async () => {
    expect(embedded(await createPdfImage(jpegBytes(8, 8, 1))).colorSpace).toBe("/DeviceGray");
    expect(embedded(await createPdfImage(jpegBytes(8, 8, 4))).colorSpace).toBe("/DeviceCMYK");
  });

  test("writes the /Decode array that undoes an Adobe CMYK JPEG's inverted inks, and none for an ordinary one", async () => {
    const head = async (file: Uint8Array) => imageObject(embedded(await createPdfImage(file)), undefined).head;
    expect(await head(jpegBytes(8, 8, 4, 0xc0, ADOBE_APP14))).toContain(
      "/ColorSpace /DeviceCMYK /BitsPerComponent 8 /Filter /DCTDecode /Decode [1 0 1 0 1 0 1 0] ",
    );
    expect(await head(jpegBytes(8, 8, 4))).not.toContain("/Decode ");
    expect(await head(jpegBytes(8, 8, 3, 0xc0, ADOBE_APP14))).not.toContain("/Decode ");
  });

  test("declines a progressive frame by name rather than writing a stream a reader may not open", async () => {
    expect(refusal(await createPdfImage(jpegBytes(8, 8, 3, 0xc2)))).toContain("progressive");
  });
});

describe("an opaque PNG goes in as it stands too, because its filtering is PDF's predictor", () => {
  test("carries the source's own IDAT bytes, re-encoding nothing", async () => {
    const file = await pngBytes({ width: 2, height: 1, depth: 8, color: 2, rows: [[255, 0, 0, 0, 0, 255]] });
    const image = embedded(await createPdfImage(file));
    expect(image.filter).toBe("FlateDecode");
    expect(carries(file, image.bytes)).toBe(true);
  });

  test("describes PNG's own filtering as the predictor it is", async () => {
    const file = await pngBytes({ width: 2, height: 1, depth: 8, color: 2, rows: [[255, 0, 0, 0, 0, 255]] });
    expect(embedded(await createPdfImage(file)).decodeParms).toBe("<< /Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns 2 >>");
  });

  test("a grayscale PNG keeps one component per pixel", async () => {
    const file = await pngBytes({ width: 2, height: 1, depth: 8, color: 0, rows: [[10, 20]] });
    const image = embedded(await createPdfImage(file));
    expect(image.colorSpace).toBe("/DeviceGray");
    expect(image.decodeParms).toContain("/Colors 1");
  });
});

describe("a palette PNG stays a palette", () => {
  const palette = [255, 0, 0, 0, 0, 255];

  test("indexes into the palette the file already carries rather than expanding to RGB", async () => {
    const file = await pngBytes({ width: 2, height: 1, depth: 8, color: 3, rows: [[0, 1]], palette });
    const image = embedded(await createPdfImage(file));
    expect(image.colorSpace).toBe("[/Indexed /DeviceRGB 1 <ff00000000ff>]");
    expect(carries(file, image.bytes)).toBe(true);
  });

  test("refuses a palette with no colors in it", async () => {
    const file = await pngBytes({ width: 1, height: 1, depth: 8, color: 3, rows: [[0]] });
    expect(refusal(await createPdfImage(file))).toContain("PLTE");
  });

  test("declines a palette carrying transparency, and names the re-save that embeds it", async () => {
    const file = await pngBytes({ width: 2, height: 1, depth: 8, color: 3, rows: [[0, 1]], palette, transparency: [0, 255] });
    expect(refusal(await createPdfImage(file))).toContain("RGBA");
  });
});

describe("color-key transparency is refused wherever it is declared, not only on a palette", () => {
  // A grayscale or truecolor PNG takes the passthrough, which reads the header and the pixel run
  // and nothing else — so a `tRNS` chunk there would embed its key solid rather than clear.
  for (const [description, color, rows, transparency] of [
    ["a grayscale PNG", 0, [[10, 20]], [0, 10]],
    ["a truecolor PNG", 2, [[255, 0, 0, 0, 0, 255]], [0, 255, 0, 0, 0, 0]],
  ] as const) {
    test(`declines ${description} carrying a tRNS chunk rather than painting the key solid`, async () => {
      const file = await pngBytes({ width: 2, height: 1, depth: 8, color, rows, transparency });
      expect(refusal(await createPdfImage(file))).toContain("tRNS");
    });
  }
});

describe("alpha is the one channel PDF cannot carry interleaved", () => {
  const rgba = { width: 2, height: 1, depth: 8, color: 6, rows: [[255, 0, 0, 128, 0, 255, 0, 64]] };

  test("splits the color out, and it inflates back to the pixels the file described", async () => {
    const image = embedded(await createPdfImage(await pngBytes(rgba)));
    expect(image.colorSpace).toBe("/DeviceRGB");
    expect(await inflate(image.bytes)).toEqual([255, 0, 0, 0, 255, 0]);
  });

  test("carries the alpha as a grayscale soft mask of its own", async () => {
    const mask = embedded(await createPdfImage(await pngBytes(rgba))).mask;
    expect(mask).toMatchObject({ width: 2, height: 1, colorSpace: "/DeviceGray", filter: "FlateDecode" });
    expect(await inflate(mask?.bytes ?? new Uint8Array())).toEqual([128, 64]);
  });

  test("the split leaves no predictor behind, since the samples are no longer filtered", async () => {
    expect(embedded(await createPdfImage(await pngBytes(rgba))).decodeParms).toBeUndefined();
  });

  test("undoes the row filters first, so a predicted row splits on its true samples", async () => {
    // The second row is stored as its difference from the first, which is PNG's `Up` filter: split
    // without undoing it and the mask would carry the difference rather than the alpha.
    const file = await pngBytes({
      width: 1,
      height: 2,
      depth: 8,
      color: 4,
      rows: [
        [200, 100],
        [10, 10],
      ],
      filters: [0, 2],
    });
    const image = embedded(await createPdfImage(file));
    expect(await inflate(image.bytes)).toEqual([200, 210]);
    expect(await inflate(image.mask?.bytes ?? new Uint8Array())).toEqual([100, 110]);
  });

  test("declines an interlaced PNG by name rather than reassembling seven passes", async () => {
    const file = await pngBytes({ width: 2, height: 1, depth: 8, color: 2, rows: [[1, 2, 3, 4, 5, 6]], interlaced: true });
    expect(refusal(await createPdfImage(file))).toContain("interlaced");
  });
});

// A PNG is untrusted input, and every number a decode is sized by comes out of its own header — so
// the claim is that each of these leaves as a refusal rather than a hang, a throw or an allocation.
describe("a crafted PNG is refused rather than acted on", () => {
  test("a chunk declaring a length past the end of the file is refused, not walked forever", async () => {
    expect(refusal(await createPdfImage(pngDeclaringLength(0xfffffff4)))).toContain("past the end of the file");
  });

  test("a header declaring more pixels than a decode is bounded by is refused before anything is sized", async () => {
    const file = pngRawIdat({ width: 60_000, height: 60_000, depth: 8, color: 6, data: [] });
    expect(refusal(await createPdfImage(file))).toContain(`${MAX_PDF_IMAGE_PIXELS}-pixel ceiling`);
  });

  test("an IDAT that does not inflate is refused rather than throwing past the Result", async () => {
    const file = pngRawIdat({ width: 2, height: 1, depth: 8, color: 6, data: [1, 2, 3, 4] });
    expect(refusal(await createPdfImage(file))).toContain("truncated or corrupt");
  });

  // A 2×1 RGBA image at 8 bits is one row of a filter byte and two 4-byte pixels: 1 × (1 + 2 × 4) = 9 bytes.
  const DECLARED_RGBA_2X1 = 9;
  const BOMB_REFUSAL = {
    ok: false,
    error: {
      kind: "image",
      message: `png: the IDAT data inflates past the ${DECLARED_RGBA_2X1} bytes the header declares, so it is refused rather than inflated in full`,
    },
  };

  for (const { name, inflated, expected } of [
    { name: "one byte past the size the header declares", inflated: DECLARED_RGBA_2X1 + 1, expected: BOMB_REFUSAL },
    { name: "a mebibyte past the size the header declares", inflated: 1024 * 1024, expected: BOMB_REFUSAL },
  ]) {
    test(`an IDAT inflating ${name} is refused as a decompression bomb`, async () => {
      const file = pngRawIdat({ width: 2, height: 1, depth: 8, color: 6, data: [...(await deflate(new Uint8Array(inflated)))] });
      expect(await createPdfImage(file)).toEqual(expected);
    });
  }

  test("an IDAT inflating to exactly the size the header declares embeds, with its alpha as a mask", async () => {
    const row = [0, 10, 20, 30, 40, 50, 60, 70, 80];
    const file = pngRawIdat({ width: 2, height: 1, depth: 8, color: 6, data: [...(await deflate(new Uint8Array(row)))] });
    const image = embedded(await createPdfImage(file));
    expect([await inflate(image.bytes), await inflate(image.mask?.bytes ?? new Uint8Array())]).toEqual([
      [10, 20, 30, 50, 60, 70],
      [40, 80],
    ]);
  });

  test("stops inflating a bomb once past the declared size rather than inflating it whole", async () => {
    const whole = 16 * 1024 * 1024;
    const file = pngRawIdat({ width: 2, height: 1, depth: 8, color: 6, data: [...(await deflate(new Uint8Array(whole)))] });
    const { settled, produced } = await inflatedDuring(() => createPdfImage(file));
    expect({ settled, stoppedEarly: produced < whole }).toEqual({ settled: BOMB_REFUSAL, stoppedEarly: true });
  });

  test("an alpha color type below eight bits is refused, since its sample stride is fractional", async () => {
    const file = pngRawIdat({ width: 2, height: 1, depth: 1, color: 6, data: [] });
    expect(refusal(await createPdfImage(file))).toContain("8 or 16 bits");
  });
});

// One 16-bit RGBA row is a filter byte and eight bytes a pixel, so 2000×2000 declares 2000 × (1 + 2000 × 8) bytes, nearly
// twice what a 16 MiB decode admits; Paeth rows of zero deflate to almost nothing, which is what makes the file small.
async function zeroRowsPng(width: number, height: number, depth: number): Promise<Uint8Array> {
  const stride = 1 + width * 4 * (depth / 8);
  const rows = new Uint8Array(stride * height);
  for (let row = 0; row < height; row += 1) rows[row * stride] = 4;
  return pngRawIdat({ width, height, depth, color: 6, data: [...(await deflate(rows))] });
}

describe("a PNG is refused by the bytes it decodes to, not only by its pixels", () => {
  test("a 2000×2000 16-bit RGBA PNG of a few kilobytes is refused before a decompressor is opened", async () => {
    const file = await zeroRowsPng(2000, 2000, 16);
    expect(file.length).toBeLessThan(64 * 1024);
    const { settled, opened } = await inflatedDuring(() => createPdfImage(file));
    expect({ settled, opened }).toEqual({
      settled: {
        ok: false,
        error: {
          kind: "image",
          message: "png: 2000×2000 at 16 bits inflates to 32002000 bytes, past the 16777216-byte ceiling a decode is bounded by",
        },
      },
      opened: 0,
    });
  });

  test("a 2000×2000 8-bit RGBA PNG, the pixel ceiling's square at its narrowest alpha depth, still embeds whole", async () => {
    // Every row is Sub over one opening pixel, so each pixel decodes to that one.
    const [width, height, stride] = [2000, 2000, 1 + 2000 * 4];
    const rows = new Uint8Array(stride * height);
    for (let row = 0; row < height; row += 1) rows.set([1, 10, 20, 30, 40], row * stride);
    const file = pngRawIdat({ width, height, depth: 8, color: 6, data: [...(await deflate(rows))] });
    const image = embedded(await createPdfImage(file));
    const color = new Uint8Array(width * height * 3);
    for (let at = 0; at < color.length; at += 3) color.set([10, 20, 30], at);
    expect({
      width: image.width,
      height: image.height,
      color: new Uint8Array(await inflate(image.bytes)),
      mask: new Uint8Array(await inflate(image.mask?.bytes ?? new Uint8Array())),
    }).toEqual({ width, height, color, mask: new Uint8Array(width * height).fill(40) });
  });

  // 16-bit RGBA declares height × (1 + 8 × width) bytes against 16 MiB = 16777216. The IDAT is empty, so a header the
  // ceiling admits reaches the decompressor, which finds no rows and refuses the file as corrupt instead.
  const CORRUPT = "png: the IDAT data does not inflate to the rows the header declares — the file is truncated or corrupt";
  for (const { name, width, height, message, opened } of [
    {
      name: "one row declaring one byte past the ceiling",
      width: 2_097_152,
      height: 1,
      message: "png: 2097152×1 at 16 bits inflates to 16777217 bytes, past the 16777216-byte ceiling a decode is bounded by",
      opened: 0,
    },
    {
      name: "two rows declaring two bytes past the ceiling",
      width: 1_048_576,
      height: 2,
      message: "png: 1048576×2 at 16 bits inflates to 16777218 bytes, past the 16777216-byte ceiling a decode is bounded by",
      opened: 0,
    },
    { name: "one row declaring seven bytes under the ceiling", width: 2_097_151, height: 1, message: CORRUPT, opened: 1 },
    { name: "two rows declaring fourteen bytes under the ceiling", width: 1_048_575, height: 2, message: CORRUPT, opened: 1 },
  ]) {
    test(`a header of ${name} is ${opened === 0 ? "refused unread" : "admitted to the decompressor"}`, async () => {
      const file = pngRawIdat({ width, height, depth: 16, color: 6, data: [] });
      const { settled, opened: streams } = await inflatedDuring(() => createPdfImage(file));
      expect({ settled, opened: streams }).toEqual({ settled: { ok: false, error: { kind: "image", message } }, opened });
    });
  }
});

// PNG's filters as the specification defines them, run forward: each byte is stored as its difference from a prediction
// made from the left, above and upper-left samples, which the decoder has to rebuild from rows it has already decoded.
function predict(filter: number, left: number, above: number, corner: number): number {
  if (filter === 1) return left;
  if (filter === 2) return above;
  if (filter === 3) return Math.floor((left + above) / 2);
  if (filter === 4) {
    const p = left + above - corner;
    const [pa, pb, pc] = [Math.abs(p - left), Math.abs(p - above), Math.abs(p - corner)];
    if (pa <= pb && pa <= pc) return left;
    return pb <= pc ? above : corner;
  }
  return 0;
}

function filtered(pixels: readonly (readonly number[])[], filters: readonly number[], sample: number): number[][] {
  return pixels.map((row, y) =>
    row.map((byte, x) => {
      const left = x >= sample ? (row[x - sample] ?? 0) : 0;
      const above = y > 0 ? (pixels[y - 1]?.[x] ?? 0) : 0;
      const corner = y > 0 && x >= sample ? (pixels[y - 1]?.[x - sample] ?? 0) : 0;
      return (byte - predict(filters[y] ?? 0, left, above, corner) + 256) & 0xff;
    }),
  );
}

// Three RGBA pixels a row, varied enough that a Paeth prediction picks left, above and upper-left in turn and the stored
// differences wrap past 255.
const RGBA_3X3 = [
  [200, 10, 250, 128, 3, 255, 17, 64, 90, 90, 90, 0],
  [12, 240, 33, 7, 250, 1, 128, 255, 60, 200, 5, 99],
  [255, 0, 128, 64, 30, 30, 220, 180, 1, 2, 254, 77],
];

function split(pixels: readonly (readonly number[])[], sample: number, alphaWidth: number): { color: number[]; mask: number[] } {
  const flat = pixels.flat();
  const color: number[] = [];
  const mask: number[] = [];
  for (let at = 0; at < flat.length; at += sample) {
    color.push(...flat.slice(at, at + sample - alphaWidth));
    mask.push(...flat.slice(at + sample - alphaWidth, at + sample));
  }
  return { color, mask };
}

describe("an alpha PNG's rows are unfiltered back to the samples they were filtered from", () => {
  for (const { name, filters } of [
    { name: "None on every row", filters: [0, 0, 0] },
    { name: "Sub on every row", filters: [1, 1, 1] },
    { name: "Up on every row", filters: [2, 2, 2] },
    { name: "Average on every row", filters: [3, 3, 3] },
    { name: "Paeth on every row", filters: [4, 4, 4] },
    { name: "a different filter on each row", filters: [4, 3, 1] },
    { name: "Up, Average and Paeth each over the row before", filters: [1, 2, 4] },
  ]) {
    test(`3×3 8-bit RGBA stored under ${name}`, async () => {
      const file = await pngBytes({ width: 3, height: 3, depth: 8, color: 6, rows: filtered(RGBA_3X3, filters, 4), filters });
      const image = embedded(await createPdfImage(file));
      expect({ color: await inflate(image.bytes), mask: await inflate(image.mask?.bytes ?? new Uint8Array()) }).toEqual(split(RGBA_3X3, 4, 1));
    });
  }

  test("Paeth breaks a tie between above and upper-left toward above, as the specification orders them", async () => {
    // Row 2 stored under Paeth, worked by hand. Its third byte has left 105, above 90, upper-left 100: the estimate is 95,
    // 5 from above and 5 from upper-left, so it predicts above's 90 and 110 decodes to 200, where upper-left would give 210.
    const file = await pngBytes({
      width: 2,
      height: 2,
      depth: 8,
      color: 4,
      rows: [
        [100, 50, 90, 60],
        [5, 246, 110, 20],
      ],
      filters: [0, 4],
    });
    const image = embedded(await createPdfImage(file));
    expect({ color: await inflate(image.bytes), mask: await inflate(image.mask?.bytes ?? new Uint8Array()) }).toEqual({
      color: [100, 90, 105, 200],
      mask: [50, 60, 40, 70],
    });
  });

  test("16-bit RGBA under Paeth predicts from the whole eight-byte pixel to the left, not the byte beside it", async () => {
    const pixels = [
      [200, 10, 250, 128, 3, 255, 17, 64, 90, 90, 90, 0, 12, 240, 33, 7],
      [250, 1, 128, 255, 60, 200, 5, 99, 255, 0, 128, 64, 30, 30, 220, 180],
      [1, 2, 254, 77, 200, 10, 250, 128, 3, 255, 17, 64, 90, 90, 90, 0],
    ];
    const filters = [4, 4, 4];
    const file = await pngBytes({ width: 2, height: 3, depth: 16, color: 6, rows: filtered(pixels, filters, 8), filters });
    const image = embedded(await createPdfImage(file));
    expect({ color: await inflate(image.bytes), mask: await inflate(image.mask?.bytes ?? new Uint8Array()) }).toEqual(split(pixels, 8, 2));
  });
});

describe("what the file is", () => {
  test("bytes that are neither a PNG nor a JPEG are refused before anything is parsed", async () => {
    expect(refusal(await createPdfImage(new Uint8Array([0x47, 0x49, 0x46, 0x38])))).toContain("signature");
  });
});

describe("the objects an embedded image becomes", () => {
  const image: PdfImage = {
    width: 2,
    height: 1,
    bytes: new Uint8Array([1, 2]),
    bitsPerComponent: 8,
    colorSpace: "/DeviceRGB",
    filter: "FlateDecode",
  };

  test("declares what it is, how big it is, and how long its stream runs", () => {
    expect(imageObject(image, undefined).head).toContain("/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB");
    expect(imageObject(image, undefined).head).toContain("/Length 2");
  });

  test("points at its soft mask by number where it has one", () => {
    expect(imageObject(image, 9).head).toContain("/SMask 9 0 R");
  });

  test("an image drawn twice is one object, and two images are two", () => {
    const other = { ...image };
    const page = (drawn: PdfImage[]): PdfPage => ({
      nodes: drawn.map((of) => ({ kind: "image", tag: "artwork", x: 0, y: 0, width: 1, height: 1, image: of })),
      y: 0,
      letterheadNodes: 0,
    });
    expect(collectPdfImages([page([image, image]), page([other])])).toEqual([image, other]);
  });
});
