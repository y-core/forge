import { describe, expect, it, test } from "bun:test";

import { decodeReferenceSymbol, parseSymbolRows } from "../qr/qr-decoder.fixture";
import { REFERENCE_SYMBOLS } from "../qr/qr-vectors.fixture";
import { auditPdf } from "./audit/audit";
import { Stack, Text } from "./components";
import { createCursor } from "./cursor";
import { place } from "./elements";
import { MARGIN, PAGE_WIDTH } from "./geometry";
import { Panel, Path } from "./graphics";
import { describePdfLayout } from "./layout";
import { createPdfPen } from "./path";
import { QrCode } from "./qr-code";
import { createPdfRenderer } from "./renderer";
import { openPdfElement } from "./tree";
import type { PdfBox, PdfDocument, PdfElement, PdfEmbeddedFont, PdfNode, PdfPathCommand, QrCodeProps } from "./types";

const MEASURE: PdfBox = { x: MARGIN, width: PAGE_WIDTH - MARGIN * 2, height: 700 };

const REFERENCE = REFERENCE_SYMBOLS[0]!;

const INVOICE_URL = "https://example.org/invoices/42";

const FACE: PdfEmbeddedFont = {
  name: "body",
  postScriptName: "Body",
  sfnt: new Uint8Array([0, 1, 0, 0]),
  glyphs: new Map(),
  metrics: { unitsPerEm: 1000, ascent: 800, descent: -200, bbox: [0, 0, 1000, 1000], advances: new Map() },
};

interface Point {
  x: number;
  y: number;
}

function nodesOf(element: PdfElement): PdfNode[] {
  const cursor = createCursor(undefined);
  cursor.newPage();
  const from = cursor.pages.at(-1)?.nodes.length ?? 0;
  place(cursor, element, MEASURE);
  return (cursor.pages.at(-1)?.nodes ?? []).slice(from);
}

function pathCommandsOf(nodes: readonly PdfNode[]): readonly PdfPathCommand[] {
  return nodes.flatMap((node) => (node.kind === "path" ? [node.commands] : [])).at(-1) ?? [];
}

function rects(commands: readonly PdfPathCommand[]): Extract<PdfPathCommand, { op: "rect" }>[] {
  return commands.flatMap((command) => (command.op === "rect" ? [command] : []));
}

function originAfter(above: readonly PdfElement[]): Point {
  const probe = Path({ commands: createPdfPen().move(0, 0).commands(), height: 1 });
  const [first] = pathCommandsOf(nodesOf(Stack({ children: [...above, probe] })));
  return first?.op === "move" ? { x: first.x, y: first.y } : { x: Number.NaN, y: Number.NaN };
}

function rasterize(commands: readonly PdfPathCommand[], origin: Point, module: number, side: number): boolean[][] {
  const modules = Array.from({ length: side }, () => Array.from({ length: side }, () => false));
  for (const rect of rects(commands)) {
    modules[Math.round((rect.y - origin.y) / module)]![Math.round((rect.x - origin.x) / module)] = true;
  }
  return modules;
}

function stripQuietZone(modules: boolean[][]): boolean[][] {
  return modules.slice(4, -4).map((row) => row.slice(4, -4));
}

function drawnModules(element: PdfElement, module: number): boolean[][] {
  const side = Math.round(openPdfElement(element).measure(MEASURE.width).height / module);
  return rasterize(pathCommandsOf(nodesOf(element)), originAfter([]), module, side);
}

describe("QrCode", () => {
  test("draws exactly the modules the reference encoders draw, inside a four-module light margin", () => {
    const side = REFERENCE.rows.length + 8;
    const light = ".".repeat(side);
    const framed = [
      ...Array.from({ length: 4 }, () => light),
      ...REFERENCE.rows.map((row) => `....${row}....`),
      ...Array.from({ length: 4 }, () => light),
    ];

    expect(drawnModules(QrCode({ value: REFERENCE.text, alt: "Setup code", moduleSize: 1 }), 1)).toEqual(parseSymbolRows(framed));
  });

  it.each(REFERENCE_SYMBOLS.map(({ text }) => ({ text, length: text.length })))(
    "draws a $length-byte value that reads back to itself",
    ({ text }) => {
      const modules = stripQuietZone(drawnModules(QrCode({ value: text, alt: "Setup code", moduleSize: 1 }), 1));

      expect(new TextDecoder().decode(decodeReferenceSymbol(modules).bytes)).toBe(text);
    },
  );

  test("takes size as the whole side, quiet zone included", () => {
    const element = QrCode({ value: REFERENCE.text, alt: "Setup code", size: 72 });
    const module = 72 / (REFERENCE.rows.length + 8);

    expect(openPdfElement(element).measure(MEASURE.width).height).toBe(72);
    expect(rects(pathCommandsOf(nodesOf(element))).every((rect) => rect.width === module && rect.height === module)).toBe(true);
  });

  test("scales every module to moduleSize, so the side grows with the symbol", () => {
    const element = QrCode({ value: REFERENCE.text, alt: "Setup code", moduleSize: 2 });

    expect(openPdfElement(element).measure(MEASURE.width).height).toBe((REFERENCE.rows.length + 8) * 2);
    expect(rects(pathCommandsOf(nodesOf(element))).every((rect) => rect.width === 2 && rect.height === 2)).toBe(true);
  });

  test("sits at its box's top-left, with the finder pattern four modules in", () => {
    const above = Text({ children: "Scan to pay" });
    const origin = originAfter([above]);
    const [first] = rects(pathCommandsOf(nodesOf(Stack({ children: [above, QrCode({ value: INVOICE_URL, alt: "Pay", moduleSize: 3 })] }))));

    expect(origin.y).toBeGreaterThan(originAfter([]).y);
    expect(first).toMatchObject({ x: MARGIN + 4 * 3, y: origin.y + 4 * 3 });
  });

  test("encodes at the level asked for, and at M where it says nothing", () => {
    const modules = (ecc?: "H" | "M"): boolean[][] =>
      stripQuietZone(drawnModules(QrCode({ value: INVOICE_URL, alt: "Pay", moduleSize: 1, ...(ecc === undefined ? {} : { ecc }) }), 1));

    expect(decodeReferenceSymbol(modules("H")).ecc).toBe("H");
    expect(modules()).toEqual(modules("M"));
    expect(decodeReferenceSymbol(modules()).ecc).toBe("M");
  });

  test("fills black whatever ink is current around it", () => {
    const nodes = nodesOf(Panel({ fill: [1, 0, 0], children: [QrCode({ value: INVOICE_URL, alt: "Pay", moduleSize: 1 })] }));
    const at = nodes.findLastIndex((node) => node.kind === "path");

    expect(nodes[at]).toMatchObject({ kind: "path", paint: "fill" });
    expect(nodes.slice(0, at).findLast((node) => node.kind === "ink")).toMatchObject({ kind: "ink", channel: "fill", ink: [0, 0, 0] });
  });

  test("refuses a value too long for the level's largest symbol as a failed render, and draws it at a level that holds it", async () => {
    const value = "x".repeat(2332);
    const refusal = {
      kind: "qr-code",
      message: "QrCode: value is 2332 UTF-8 bytes; level M holds at most 2331 — shorten the value, or pass a lower ecc",
    };
    const tooLong = QrCode({ value, alt: "Too long", moduleSize: 1 });

    expect(describePdfLayout({ title: "Invoice", content: [Stack({ children: [tooLong] })] })).toEqual({ ok: false, error: refusal });
    expect(describePdfLayout({ title: "Invoice", content: [], footer: [tooLong] })).toEqual({ ok: false, error: refusal });
    await expect(createPdfRenderer().render({ title: "Invoice", content: [tooLong] })).resolves.toEqual({ ok: false, error: refusal });
    expect(describePdfLayout({ title: "Invoice", content: [QrCode({ value, alt: "Long", moduleSize: 1, ecc: "L" })] }).ok).toBe(true);
  });

  it.each([
    { props: { size: 0 }, message: "QrCode: size is 0; give a finite number above 0" },
    { props: { size: -10 }, message: "QrCode: size is -10; give a finite number above 0" },
    { props: { moduleSize: Number.NaN }, message: "QrCode: moduleSize is NaN; give a finite number above 0" },
    { props: { moduleSize: Number.POSITIVE_INFINITY }, message: "QrCode: moduleSize is Infinity; give a finite number above 0" },
  ])("throws on $message", ({ props, message }) => {
    expect(() => QrCode({ value: INVOICE_URL, alt: "Bad size", ...props } as QrCodeProps)).toThrow(new RangeError(message));
  });

  test("draws at a fractional size above 0", () => {
    expect(() => QrCode({ value: INVOICE_URL, alt: "Tiny", size: 0.5 })).not.toThrow();
  });

  test("lays out as one artwork drawing that announces its alt", () => {
    const described = describePdfLayout({ title: "Invoice", content: [QrCode({ value: INVOICE_URL, alt: "QR code for invoice 42", size: 72 })] });
    if (!described.ok) throw new Error(described.error.message);

    expect(described.data.pages[0]?.nodes.filter((node) => node.tag === "artwork")).toEqual([
      { kind: "path", tag: "artwork", alt: "QR code for invoice 42" },
    ]);
  });

  test("audits clean for alt, since its alt is never optional", () => {
    const document: PdfDocument = { title: "Invoice", content: [QrCode({ value: INVOICE_URL, alt: "QR code for invoice 42", size: 72 })] };
    const findings = auditPdf(document, { tagged: true, lang: "en", fonts: [FACE], defaultFont: { regular: "body", bold: "body" } });

    expect(findings.filter((finding) => finding.rule === "alt")).toEqual([]);
  });

  test("takes exactly one of size and moduleSize, and always an alt", () => {
    // @ts-expect-error both size and moduleSize
    expect(() => QrCode({ value: "a", alt: "A", size: 72, moduleSize: 2 })).not.toThrow();
    // @ts-expect-error neither size nor moduleSize
    expect(() => QrCode({ value: "a", alt: "A" })).toThrow(new RangeError("QrCode: moduleSize is undefined; give a finite number above 0"));
    // @ts-expect-error no alt
    expect(() => QrCode({ value: "a", size: 72 })).not.toThrow();
    // @ts-expect-error moduleSize: undefined beside size
    expect(() => QrCode({ value: "a", alt: "A", size: 72, moduleSize: undefined })).not.toThrow();
  });
});
