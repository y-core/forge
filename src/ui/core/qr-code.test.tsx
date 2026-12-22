/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import { describe, expect, it } from "bun:test";

import { decodeReferenceSymbol, parseSymbolRows } from "../../render/qr/qr-decoder.fixture";
import { REFERENCE_SYMBOLS } from "../../render/qr/qr-vectors.fixture";
import { readAttribute, readClasses } from "../../testing/markup";
import { render } from "../../testing/render";
import { QrCode } from "./qr-code";

const SHORT_URI = "otpauth://totp/A?secret=AB";

const SHORT_URI_PATH =
  "M4 4h7v1h-7zM12 4h2v1h-2zM15 4h1v1h-1zM17 4h1v1h-1zM19 4h2v1h-2zM22 4h7v1h-7zM4 5h1v1h-1zM10 5h1v1h-1zM13 5h1v1h-1zM18 5h1v1h-1zM20 5h1v1h-1zM22 5h1v1h-1zM28 5h1v1h-1zM4 6h1v1h-1zM6 6h3v1h-3zM10 6h1v1h-1zM13 6h1v1h-1zM15 6h2v1h-2zM18 6h1v1h-1zM22 6h1v1h-1zM24 6h3v1h-3zM28 6h1v1h-1zM4 7h1v1h-1zM6 7h3v1h-3zM10 7h1v1h-1zM12 7h1v1h-1zM14 7h5v1h-5zM22 7h1v1h-1zM24 7h3v1h-3zM28 7h1v1h-1zM4 8h1v1h-1zM6 8h3v1h-3zM10 8h1v1h-1zM12 8h2v1h-2zM15 8h1v1h-1zM17 8h3v1h-3zM22 8h1v1h-1zM24 8h3v1h-3zM28 8h1v1h-1zM4 9h1v1h-1zM10 9h1v1h-1zM12 9h1v1h-1zM15 9h3v1h-3zM20 9h1v1h-1zM22 9h1v1h-1zM28 9h1v1h-1zM4 10h7v1h-7zM12 10h1v1h-1zM14 10h1v1h-1zM16 10h1v1h-1zM18 10h1v1h-1zM20 10h1v1h-1zM22 10h7v1h-7zM12 11h1v1h-1zM16 11h1v1h-1zM18 11h3v1h-3zM4 12h1v1h-1zM8 12h1v1h-1zM10 12h5v1h-5zM21 12h5v1h-5zM28 12h1v1h-1zM5 13h1v1h-1zM7 13h1v1h-1zM15 13h1v1h-1zM17 13h2v1h-2zM20 13h1v1h-1zM23 13h2v1h-2zM27 13h1v1h-1zM4 14h1v1h-1zM6 14h8v1h-8zM15 14h3v1h-3zM19 14h1v1h-1zM22 14h5v1h-5zM7 15h1v1h-1zM11 15h1v1h-1zM16 15h1v1h-1zM18 15h1v1h-1zM22 15h3v1h-3zM26 15h2v1h-2zM5 16h3v1h-3zM9 16h2v1h-2zM14 16h1v1h-1zM16 16h1v1h-1zM19 16h1v1h-1zM21 16h3v1h-3zM26 16h3v1h-3zM4 17h1v1h-1zM8 17h1v1h-1zM11 17h2v1h-2zM14 17h1v1h-1zM16 17h2v1h-2zM19 17h1v1h-1zM21 17h1v1h-1zM23 17h2v1h-2zM27 17h1v1h-1zM6 18h1v1h-1zM10 18h2v1h-2zM15 18h1v1h-1zM17 18h1v1h-1zM19 18h2v1h-2zM24 18h1v1h-1zM26 18h1v1h-1zM6 19h1v1h-1zM9 19h1v1h-1zM19 19h3v1h-3zM24 19h1v1h-1zM26 19h1v1h-1zM28 19h1v1h-1zM4 20h2v1h-2zM7 20h1v1h-1zM10 20h2v1h-2zM14 20h1v1h-1zM16 20h1v1h-1zM20 20h8v1h-8zM12 21h2v1h-2zM17 21h4v1h-4zM24 21h2v1h-2zM4 22h7v1h-7zM12 22h5v1h-5zM18 22h1v1h-1zM20 22h1v1h-1zM22 22h1v1h-1zM24 22h1v1h-1zM26 22h1v1h-1zM4 23h1v1h-1zM10 23h1v1h-1zM13 23h3v1h-3zM18 23h1v1h-1zM20 23h1v1h-1zM24 23h1v1h-1zM26 23h3v1h-3zM4 24h1v1h-1zM6 24h3v1h-3zM10 24h1v1h-1zM12 24h1v1h-1zM14 24h1v1h-1zM16 24h1v1h-1zM20 24h7v1h-7zM4 25h1v1h-1zM6 25h3v1h-3zM10 25h1v1h-1zM13 25h1v1h-1zM17 25h1v1h-1zM21 25h2v1h-2zM25 25h1v1h-1zM27 25h2v1h-2zM4 26h1v1h-1zM6 26h3v1h-3zM10 26h1v1h-1zM13 26h1v1h-1zM15 26h2v1h-2zM18 26h1v1h-1zM20 26h3v1h-3zM25 26h3v1h-3zM4 27h1v1h-1zM10 27h1v1h-1zM13 27h4v1h-4zM22 27h1v1h-1zM26 27h2v1h-2zM4 28h7v1h-7zM12 28h1v1h-1zM15 28h1v1h-1zM18 28h2v1h-2zM21 28h1v1h-1zM23 28h1v1h-1zM26 28h3v1h-3z";

function rasterize(path: string, side: number): boolean[][] {
  const modules = Array.from({ length: side }, () => Array.from({ length: side }, () => false));
  for (const subpath of path.split(/(?=M)/)) {
    const tokens = subpath.match(/[MmHhVvZz]|-?\d+(?:\.\d+)?/g) ?? [];
    const corners: [number, number][] = [];
    let x = 0;
    let y = 0;
    for (let index = 0; index < tokens.length; index++) {
      const command = tokens[index];
      if (command === "M") [x, y] = [Number(tokens[++index]), Number(tokens[++index])];
      else if (command === "h") x += Number(tokens[++index]);
      else if (command === "v") y += Number(tokens[++index]);
      else if (command !== "z") throw new Error(`unexpected path command ${command}`);
      corners.push([x, y]);
    }
    const xs = corners.map(([cornerX]) => cornerX);
    const ys = corners.map(([, cornerY]) => cornerY);
    for (let row = Math.min(...ys); row < Math.max(...ys); row++) {
      for (let column = Math.min(...xs); column < Math.max(...xs); column++) modules[row]![column] = true;
    }
  }
  return modules;
}

function stripQuietZone(modules: boolean[][]): boolean[][] {
  return modules.slice(4, -4).map((row) => row.slice(4, -4));
}

describe("QrCode", () => {
  it("renders one svg holding one currentColor path on a plate pinned to the light scheme, label and forwarded attributes escaped", async () => {
    expect(await render(<QrCode value={SHORT_URI} label={`R&D's "key"`} id='q1' />)).toBe(
      '<svg data-slot="qr-code" role="img" aria-label="R&amp;D&#39;s &quot;key&quot;" viewBox="0 0 33 33" ' +
        'class="block size-48 bg-background text-foreground scheme-light [shape-rendering:crispEdges]" id="q1">' +
        `<path fill="currentColor" d="${SHORT_URI_PATH}"></path></svg>`,
    );
  });

  it("draws exactly the modules the reference encoders draw, inside a four-module light margin", async () => {
    const reference = REFERENCE_SYMBOLS[0]!;
    const side = reference.rows.length + 8;
    const light = ".".repeat(side);
    const framed = [
      ...Array.from({ length: 4 }, () => light),
      ...reference.rows.map((row) => `....${row}....`),
      ...Array.from({ length: 4 }, () => light),
    ];
    const html = await render(<QrCode value={reference.text} label='Authenticator setup code' />);

    expect(rasterize(readAttribute(html, "d", "d"), side)).toEqual(parseSymbolRows(framed));
  });

  it.each(REFERENCE_SYMBOLS.map(({ text }) => ({ text, length: text.length })))(
    "draws a $length-byte otpauth:// URI that reads back to itself",
    async ({ text }) => {
      const html = await render(<QrCode value={text} label='Authenticator setup code' />);
      const side = Number(readAttribute(html, "viewBox").split(" ")[2]);

      expect(new TextDecoder().decode(decodeReferenceSymbol(stripQuietZone(rasterize(readAttribute(html, "d", "d"), side))).bytes)).toBe(text);
    },
  );

  it("encodes at the level asked for", async () => {
    const html = await render(<QrCode value={SHORT_URI} label='Setup code' ecc='H' />);
    const side = Number(readAttribute(html, "viewBox").split(" ")[2]);

    expect(decodeReferenceSymbol(stripQuietZone(rasterize(readAttribute(html, "d", "d"), side))).ecc).toBe("H");
  });

  it("appends a caller class after its own, so the caller's wins a conflict", async () => {
    expect(readClasses(await render(<QrCode value={SHORT_URI} label='Setup code' class='size-64' />)).at(-1)).toBe("size-64");
  });

  it("throws on a value past version 40's capacity, naming both sizes", () => {
    expect(() => QrCode({ value: "x".repeat(2332), label: "Too long" })).toThrow(
      new RangeError("<QrCode> value is 2332 UTF-8 bytes; level M holds at most 2331."),
    );
  });

  it("renders the fallback instead of throwing when the value does not fit", async () => {
    const html = await render(<QrCode value={"x".repeat(2332)} label='Too long' fallback={<p>Code unavailable</p>} />);
    expect(html).toBe("<p>Code unavailable</p>");
  });

  it("ignores the fallback when the value fits", async () => {
    const html = await render(<QrCode value={SHORT_URI} label='Setup code' fallback={<p>Code unavailable</p>} />);
    expect(html).toBe(await render(<QrCode value={SHORT_URI} label='Setup code' />));
  });
});
