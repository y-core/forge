import { decodeReferenceSymbol } from "../../render/qr/qr-decoder.fixture";

// `QrCode` draws each run of dark modules as `M{x} {y}h{w}v1h-{w}z`, offset by the quiet zone.
const RUN = /M(\d+) (\d+)h(\d+)v1h-\d+z/g;
const QUIET_ZONE = 4;

/** Reads the text a rendered `QrCode` encodes back out of its markup: the first `<svg data-slot~="qr-code">` in `html`. */
export function readQrCode(html: string): string {
  const svg = /<svg[^>]*data-slot="[^"]*\bqr-code\b[^"]*"[^>]*viewBox="0 0 (\d+) \d+"[^>]*>\s*<path[^>]* d="([^"]*)"/.exec(html);
  if (svg === null) throw new Error("readQrCode: no QrCode svg in the markup");
  return readQrCodePath(Number(svg[1]), svg[2] ?? "");
}

function readQrCodePath(side: number, path: string): string {
  const size = side - QUIET_ZONE * 2;
  const modules = Array.from({ length: size }, () => Array.from({ length: size }, () => false));
  for (const [, x, y, width] of path.matchAll(RUN)) {
    const row = modules[Number(y) - QUIET_ZONE];
    if (row === undefined) throw new Error(`readQrCode: a run at row ${y} lies outside the symbol`);
    for (let column = Number(x) - QUIET_ZONE; column < Number(x) - QUIET_ZONE + Number(width); column++) row[column] = true;
  }
  return new TextDecoder().decode(decodeReferenceSymbol(modules).bytes);
}
