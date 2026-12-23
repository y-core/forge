import { err, ok } from "../../result/result";
import { inflate, scanInflated } from "./inflate";
import { MAX_PDF_IMAGE_BYTES, MAX_PDF_IMAGE_PIXELS } from "./limits";
import type { PdfImage, PdfNode, PdfPage, PdfResult } from "./types";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SIGNATURE = [0xff, 0xd8];

const CHANNELS: Readonly<Record<number, { color: number; alpha: number; space: string; depths: readonly number[] }>> = {
  0: { color: 1, alpha: 0, space: "/DeviceGray", depths: [1, 2, 4, 8, 16] },
  2: { color: 3, alpha: 0, space: "/DeviceRGB", depths: [8, 16] },
  3: { color: 1, alpha: 0, space: "", depths: [1, 2, 4, 8] },
  4: { color: 1, alpha: 1, space: "/DeviceGray", depths: [8, 16] },
  6: { color: 3, alpha: 1, space: "/DeviceRGB", depths: [8, 16] },
};

const PNG_FILTERS = 5;
const MAX_PALETTE_ENTRIES = 256;

const JPEG_SPACES: Readonly<Record<number, string>> = { 1: "/DeviceGray", 3: "/DeviceRGB", 4: "/DeviceCMYK" };
const ADOBE_ID = [0x41, 0x64, 0x6f, 0x62, 0x65];
const INVERTED_CMYK = "[1 0 1 0 1 0 1 0]";
const JPEG_SCAN_START = 0xda;
const JPEG_PRECISION = 8;

function refuse(message: string): PdfResult<never> {
  return err({ kind: "image", message });
}

function starts(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((byte, at) => bytes[at] === byte);
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function be32(bytes: Uint8Array, at: number): number {
  return (((bytes[at] ?? 0) << 24) | ((bytes[at + 1] ?? 0) << 16) | ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0)) >>> 0;
}

async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function paeth(a: number, b: number, c: number): number {
  const estimate = a + b - c;
  const da = Math.abs(estimate - a);
  const db = Math.abs(estimate - b);
  const dc = Math.abs(estimate - c);
  if (da <= db && da <= dc) return a;
  return db <= dc ? b : c;
}

function unfilter(rows: Uint8Array, stride: number, height: number, sample: number): Uint8Array {
  let at = 0;
  for (let row = 0; row < height; row += 1) {
    const filter = rows[at] ?? 0;
    at += 1;
    const from = row * stride;
    for (let index = 0; index < stride; index += 1) {
      const left = index >= sample ? (rows[from + index - sample] ?? 0) : 0;
      const above = row === 0 ? 0 : (rows[from - stride + index] ?? 0);
      const corner = row === 0 || index < sample ? 0 : (rows[from - stride + index - sample] ?? 0);
      const guess = filter === 1 ? left : filter === 2 ? above : filter === 3 ? (left + above) >> 1 : filter === 4 ? paeth(left, above, corner) : 0;
      rows[from + index] = ((rows[at + index] ?? 0) + guess) & 0xff;
    }
    at += stride;
  }
  return rows.subarray(0, stride * height);
}

function chunksOf(bytes: Uint8Array): { type: string; data: Uint8Array }[] | undefined {
  const chunks: { type: string; data: Uint8Array }[] = [];
  let at = PNG_SIGNATURE.length;
  while (at + 8 <= bytes.length) {
    const length = be32(bytes, at);
    if (length > bytes.length - at - 8) return undefined;
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    chunks.push({ type, data: bytes.subarray(at + 8, at + 8 + length) });
    at += length + 12;
  }
  return chunks;
}

function unknownFilter(slice: Uint8Array, at: number, rowLength: number): number | undefined {
  for (let index = (rowLength - (at % rowLength)) % rowLength; index < slice.length; index += rowLength) {
    const filter = slice[index] ?? 0;
    if (filter >= PNG_FILTERS) return filter;
  }
  return undefined;
}

function unknownFilterRefusal(filter: number): string {
  return `png: a row names filter type ${filter}, and PNG defines types 0 to ${PNG_FILTERS - 1} only — the file is corrupt`;
}

function shortRefusal(length: number, declared: number): string {
  return `png: the IDAT data inflates to ${length} bytes, short of the ${declared} the header declares — the file is truncated`;
}

const CORRUPT = "png: the IDAT data does not inflate to the rows the header declares — the file is truncated or corrupt";

function bombRefusal(declared: number): string {
  return `png: the IDAT data inflates past the ${declared} bytes the header declares, so it is refused rather than inflated in full`;
}

async function rowsFault(idat: Uint8Array<ArrayBuffer>, rowBytes: number, height: number): Promise<string | undefined> {
  const declared = height * (1 + rowBytes);
  const bomb = bombRefusal(declared);
  let filter: number | undefined;
  let length: number;
  try {
    length = await scanInflated(idat, declared, bomb, (slice, at) => {
      filter ??= unknownFilter(slice, at, 1 + rowBytes);
    });
  } catch (error) {
    return error instanceof Error && error.message === bomb ? bomb : CORRUPT;
  }
  if (filter !== undefined) return unknownFilterRefusal(filter);
  return length < declared ? shortRefusal(length, declared) : undefined;
}

function parms(colors: number, depth: number, width: number): string {
  return `<< /Predictor 15 /Colors ${colors} /BitsPerComponent ${depth} /Columns ${width} >>`;
}

async function withAlpha(
  idat: Uint8Array<ArrayBuffer>,
  head: { width: number; height: number; depth: number; color: number; alpha: number; space: string },
): Promise<PdfResult<PdfImage>> {
  const { width, height, depth, color, alpha, space } = head;
  const bytes = depth / 8;
  const sample = (color + alpha) * bytes;
  // The header fixes the inflated size exactly, so a crafted stream expanding past it is canceled, not followed.
  const declared = height * (1 + width * sample);
  if (declared > MAX_PDF_IMAGE_BYTES) {
    return refuse(
      `png: ${width}×${height} at ${depth} bits inflates to ${declared} bytes, past the ${MAX_PDF_IMAGE_BYTES}-byte ceiling a decode is bounded by`,
    );
  }
  const bomb = bombRefusal(declared);
  // A truncated or corrupt IDAT throws inside the runtime's own decompressor.
  let rows: Uint8Array;
  try {
    rows = await inflate(idat, declared, bomb);
  } catch (error) {
    if (error instanceof Error && error.message === bomb) return refuse(bomb);
    return refuse(CORRUPT);
  }
  if (rows.length < declared) return refuse(shortRefusal(rows.length, declared));
  const filter = unknownFilter(rows, 0, 1 + width * sample);
  if (filter !== undefined) return refuse(unknownFilterRefusal(filter));
  const pixels = unfilter(rows, width * sample, height, sample);
  const [colorWidth, alphaWidth] = [color * bytes, alpha * bytes];
  const colorBytes = new Uint8Array(width * height * colorWidth);
  const alphaBytes = new Uint8Array(width * height * alphaWidth);
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const from = pixel * sample;
    for (let at = 0; at < colorWidth; at += 1) colorBytes[pixel * colorWidth + at] = pixels[from + at] ?? 0;
    for (let at = 0; at < alphaWidth; at += 1) alphaBytes[pixel * alphaWidth + at] = pixels[from + colorWidth + at] ?? 0;
  }
  return ok({
    width,
    height,
    bytes: await deflate(colorBytes),
    bitsPerComponent: depth,
    colorSpace: space,
    filter: "FlateDecode",
    mask: { width, height, bytes: await deflate(alphaBytes), bitsPerComponent: depth, colorSpace: "/DeviceGray", filter: "FlateDecode" },
  });
}

async function readPng(bytes: Uint8Array): Promise<PdfResult<PdfImage>> {
  const chunks = chunksOf(bytes);
  if (chunks === undefined) return refuse("png: a chunk declares a length past the end of the file, so its chunks cannot be walked");
  const header = chunks.find((chunk) => chunk.type === "IHDR")?.data;
  if (header === undefined) return refuse("png: the file carries no IHDR chunk, so it is not a PNG this engine can read");
  const [width, height, depth, color] = [be32(header, 0), be32(header, 4), header[8] ?? 0, header[9] ?? 0];
  if ((header[12] ?? 0) !== 0) {
    return refuse("png: an interlaced PNG is not embedded — Adam7 would mean a full decode, and re-saving it without interlacing is one step");
  }
  const channels = CHANNELS[color];
  if (channels === undefined) return refuse(`png: color type ${color} is not one this engine reads`);
  if (width < 1 || height < 1 || width * height > MAX_PDF_IMAGE_PIXELS) {
    return refuse(`png: ${width}×${height} is past the ${MAX_PDF_IMAGE_PIXELS}-pixel ceiling a decode is bounded by`);
  }
  if (!channels.depths.includes(depth)) {
    const allowed = `${channels.depths.slice(0, -1).join(", ")} or ${channels.depths.at(-1)}`;
    return refuse(`png: color type ${color} at ${depth} bits is not a PNG — re-save it at ${allowed} bits a channel`);
  }
  if (chunks.some((chunk) => chunk.type === "tRNS")) {
    return refuse("png: a tRNS chunk is color-key transparency, which is not embedded — re-save it as RGBA and its alpha becomes a soft mask");
  }
  const idat = chunks.filter((chunk) => chunk.type === "IDAT");
  const data = new Uint8Array(idat.reduce((total, chunk) => total + chunk.data.length, 0));
  idat.reduce((at, chunk) => {
    data.set(chunk.data, at);
    return at + chunk.data.length;
  }, 0);

  if (channels.alpha > 0) return withAlpha(data, { width, height, depth, color: channels.color, alpha: channels.alpha, space: channels.space });

  if (color !== 3) {
    const fault = await rowsFault(data, Math.ceil((width * channels.color * depth) / 8), height);
    if (fault !== undefined) return refuse(fault);
    return ok({
      width,
      height,
      bytes: data,
      bitsPerComponent: depth,
      colorSpace: channels.space,
      filter: "FlateDecode",
      decodeParms: parms(channels.color, depth, width),
    });
  }

  const palette = chunks.find((chunk) => chunk.type === "PLTE")?.data;
  if (palette === undefined) return refuse("png: an indexed PNG with no PLTE chunk carries no colors to index");
  if (palette.length === 0 || palette.length % 3 !== 0 || palette.length / 3 > MAX_PALETTE_ENTRIES) {
    return refuse(`png: a PLTE chunk of ${palette.length} bytes is not 1 to ${MAX_PALETTE_ENTRIES} RGB entries of 3 bytes each`);
  }
  const fault = await rowsFault(data, Math.ceil((width * depth) / 8), height);
  if (fault !== undefined) return refuse(fault);
  return ok({
    width,
    height,
    bytes: data,
    bitsPerComponent: depth,
    colorSpace: `[/Indexed /DeviceRGB ${palette.length / 3 - 1} <${hex(palette)}>]`,
    filter: "FlateDecode",
    decodeParms: parms(1, depth, width),
  });
}

function isAdobeSegment(bytes: Uint8Array, at: number): boolean {
  return bytes[at + 1] === 0xee && ADOBE_ID.every((byte, offset) => bytes[at + 4 + offset] === byte);
}

function readJpegFrame(bytes: Uint8Array, at: number): PdfResult<PdfImage> {
  const components = bytes[at + 9] ?? 0;
  const space = JPEG_SPACES[components];
  if (space === undefined) return refuse(`jpeg: a frame of ${components} components is not one PDF names a color space for`);
  const width = ((bytes[at + 7] ?? 0) << 8) | (bytes[at + 8] ?? 0);
  const height = ((bytes[at + 5] ?? 0) << 8) | (bytes[at + 6] ?? 0);
  if (width < 1 || height < 1) return refuse(`jpeg: the frame header declares ${width}×${height}, and an image needs at least one pixel`);
  const precision = bytes[at + 4] ?? 0;
  if (precision !== JPEG_PRECISION)
    return refuse(`jpeg: a frame of ${precision}-bit samples is not one DCTDecode carries — re-save the JPEG with 8-bit samples`);
  return ok({ width, height, bytes, bitsPerComponent: JPEG_PRECISION, colorSpace: space, filter: "DCTDecode" });
}

function readJpeg(bytes: Uint8Array): PdfResult<PdfImage> {
  let at = 2;
  let adobe = false;
  let frame: PdfImage | undefined;
  while (at + 3 < bytes.length) {
    if (bytes[at] !== 0xff) return refuse("jpeg: the file's marker segments do not line up, so its frame header cannot be read");
    const marker = bytes[at + 1] ?? 0;
    // Any number of 0xFF bytes may pad a marker.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const next = at + 2 + (((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0));
    if (marker === JPEG_SCAN_START) {
      if (frame === undefined) return refuse("jpeg: the image data has no frame header before it, so its size is unknown");
      if (next >= bytes.length) break;
      return ok(adobe && frame.colorSpace === JPEG_SPACES[4] ? { ...frame, decode: INVERTED_CMYK } : frame);
    }
    adobe ||= isAdobeSegment(bytes, at);
    if (marker === 0xc0 || marker === 0xc1) {
      if (at + 9 >= bytes.length) break;
      const read = readJpegFrame(bytes, at);
      if (!read.ok) return read;
      frame = read.data;
    }
    if (marker >= 0xc2 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return refuse("jpeg: only a baseline or extended sequential frame is embedded — re-save a progressive JPEG as baseline");
    }
    at = next;
  }
  if (frame === undefined) return refuse("jpeg: the file ends before a frame header, so it carries no image");
  return refuse("jpeg: the file ends before its image data — it was cut off, so load the whole file");
}

/** Prepares an image for embedding, decoding only what PDF cannot carry as it stands. @public */
export async function createPdfImage(bytes: Uint8Array): Promise<PdfResult<PdfImage>> {
  if (starts(bytes, PNG_SIGNATURE)) return readPng(bytes);
  if (starts(bytes, JPEG_SIGNATURE)) return readJpeg(bytes);
  return refuse("the bytes begin with neither a PNG nor a JPEG signature; those are the two this engine embeds");
}

/** Every image a document draws, in the order it first reaches for one. @internal */
export function collectPdfImages(pages: readonly PdfPage[]): readonly PdfImage[] {
  const seen = new Set<PdfImage>();
  const isImage = (node: PdfNode): node is Extract<PdfNode, { kind: "image" }> => node.kind === "image";
  for (const page of pages) for (const node of page.nodes.filter(isImage)) seen.add(node.image);
  return [...seen];
}

const DEVICE_SPACES: ReadonlySet<string> = new Set(Object.values(JPEG_SPACES));
const INDEXED_SPACE = /^\[\/Indexed \/DeviceRGB (\d{1,3}) <([0-9a-f]*)>\]$/;
const PREDICTOR_PARMS = /^<< \/Predictor 15 \/Colors [13] \/BitsPerComponent (?:1|2|4|8|16) \/Columns [1-9]\d* >>$/;
const WRITTEN_DEPTHS: ReadonlySet<number> = new Set([1, 2, 4, 8, 16]);
const WRITTEN_FILTERS: ReadonlySet<string> = new Set(["FlateDecode", "DCTDecode"]);

function isWrittenSpace(space: string): boolean {
  if (DEVICE_SPACES.has(space)) return true;
  const indexed = INDEXED_SPACE.exec(space);
  const last = Number(indexed?.[1]);
  return indexed !== null && last <= 255 && indexed[2]?.length === (last + 1) * 6;
}

function unwrittenSampleField(image: PdfImage): string | undefined {
  if (!Number.isInteger(image.width) || image.width < 1) return "width";
  if (!Number.isInteger(image.height) || image.height < 1) return "height";
  if (!WRITTEN_FILTERS.has(image.filter)) return "filter";
  const depth = image.bitsPerComponent;
  if (image.filter === "DCTDecode" ? depth !== JPEG_PRECISION : !WRITTEN_DEPTHS.has(depth)) return "bitsPerComponent";
  if (!isWrittenSpace(image.colorSpace)) return "colorSpace";
  if (image.decodeParms !== undefined && !PREDICTOR_PARMS.test(image.decodeParms)) return "decodeParms";
  if (image.decode !== undefined && image.decode !== INVERTED_CMYK) return "decode";
  return undefined;
}

function unwrittenMaskField(mask: PdfImage): string | undefined {
  if (mask.filter !== "FlateDecode") return "filter";
  if (mask.colorSpace !== "/DeviceGray") return "colorSpace";
  if (mask.decodeParms !== undefined) return "decodeParms";
  if (mask.decode !== undefined) return "decode";
  if (mask.mask !== undefined) return "mask";
  return unwrittenSampleField(mask);
}

/** The first field of an image or its mask that `createPdfImage` would never write, or nothing where every one is a form it writes. @internal */
export function unwrittenImageField(image: PdfImage): string | undefined {
  return unwrittenSampleField(image) ?? (image.mask === undefined ? undefined : unwrittenMaskField(image.mask));
}

/** One image as the object a page's resources point at, with its soft mask already numbered. @internal */
export function imageObject(image: PdfImage, mask: number | undefined): { head: string; bytes: Uint8Array; tail: string } {
  const entries = [
    "/Type /XObject /Subtype /Image",
    `/Width ${image.width} /Height ${image.height}`,
    `/ColorSpace ${image.colorSpace} /BitsPerComponent ${image.bitsPerComponent}`,
    `/Filter /${image.filter}`,
    ...(image.decodeParms === undefined ? [] : [`/DecodeParms ${image.decodeParms}`]),
    ...(image.decode === undefined ? [] : [`/Decode ${image.decode}`]),
    ...(mask === undefined ? [] : [`/SMask ${mask} 0 R`]),
    `/Length ${image.bytes.length}`,
  ];
  return { head: `<< ${entries.join(" ")} >>\nstream\n`, bytes: image.bytes, tail: "\nendstream" };
}
