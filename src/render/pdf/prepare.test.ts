import { describe, expect, test } from "bun:test";

import { Box, PageBreak, PageNumber, Row, Spacer, Stack, Text } from "./components";
import { Field } from "./form";
import { Image, Panel, Path } from "./graphics";
import { DEFAULT_PDF_MAX_PAGES, LINK_SCHEMES } from "./limits";
import { Link } from "./link";
import { resolvePdfPage } from "./page";
import { createPdfPalette } from "./palette";
import { createPdfPen } from "./path";
import { attachmentFaults, preparePdfRender } from "./prepare";
import { createPdfRenderer } from "./renderer";
import type {
  Ink,
  PdfAttachment,
  PdfAttachmentRelationship,
  PdfDocument,
  PdfElement,
  PdfEmbeddedFont,
  PdfImage,
  PdfRendererOptions,
  PdfShadingStops,
} from "./types";

function pagesOfRows(breaks: number): PdfElement[] {
  const row = (): PdfElement => Field({ fields: [{ label: "Surname", value: "Du Toit" }] });
  const content: PdfElement[] = [row()];
  for (let at = 0; at < breaks; at += 1) content.push(PageBreak(), row());
  return content;
}

function documentOf(breaks: number): PdfDocument {
  return { title: "Declaration", content: pagesOfRows(breaks) };
}

describe("a document and its options settle to the pages they lay out to", () => {
  test("answers the paginated pages and the paper they were laid out on", () => {
    const prepared = preparePdfRender(documentOf(2), {});
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.data.pages).toHaveLength(3);
    expect(prepared.data.paper.width).toBeGreaterThan(0);
  });

  test("lays out on the paper the options name rather than on the default", () => {
    const prepared = preparePdfRender(documentOf(0), { page: { size: "a5" } });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.data.paper.width).toBeLessThan(500);
  });
});

describe("every refusal a render answers with, in the order it meets them", () => {
  test("refuses a character the base-14 faces cannot set, by the code point itself", () => {
    const doc: PdfDocument = { title: "Declaration", content: [Field({ fields: [{ label: "Name", value: "Du Toit 価" }] })] };
    const prepared = preparePdfRender(doc, {});
    expect(prepared.ok).toBe(false);
    if (prepared.ok) return;
    expect(prepared.error.kind).toBe("encoding");
    expect(prepared.error.message).toContain("U+4FA1");
  });

  test("refuses a document over the page ceiling, naming the ceiling it was held to", () => {
    const prepared = preparePdfRender(documentOf(4), { maxPages: 2 });
    expect(prepared.ok).toBe(false);
    if (prepared.ok) return;
    expect(prepared.error.kind).toBe("max-pages");
    expect(prepared.error.message).toContain("2-page ceiling");
  });

  test("holds a document to DEFAULT_PDF_MAX_PAGES where the caller names no ceiling", () => {
    const prepared = preparePdfRender(documentOf(DEFAULT_PDF_MAX_PAGES + 1), {});
    expect(prepared.ok).toBe(false);
    if (prepared.ok) return;
    expect(prepared.error.message).toContain(`${DEFAULT_PDF_MAX_PAGES}-page ceiling`);
  });

  test("takes a document exactly at the ceiling, which is the boundary an off-by-one moves", () => {
    expect(preparePdfRender(documentOf(2), { maxPages: 3 }).ok).toBe(true);
  });

  test("meets the unsettable character before the ceiling, over the pages it did lay out", () => {
    const doc: PdfDocument = { title: "Declaration", content: [Field({ fields: [{ label: "Name", value: "価" }] })] };
    const prepared = preparePdfRender(doc, { maxPages: 1 });
    expect(prepared.ok).toBe(false);
    if (prepared.ok) return;
    expect(prepared.error.kind).toBe("encoding");
  });

  test("answers the ceiling where it forbids laying out the character in the first place", () => {
    const doc: PdfDocument = { title: "Declaration", content: [Field({ fields: [{ label: "Name", value: "価" }] })] };
    const prepared = preparePdfRender(doc, { maxPages: 0 });
    expect(prepared.ok).toBe(false);
    if (prepared.ok) return;
    expect(prepared.error.kind).toBe("max-pages");
  });
});

describe("a page ceiling that is no page count is refused, never read as no ceiling", () => {
  for (const maxPages of [Number.NaN, 0, -1]) {
    test(`refuses maxPages ${maxPages}`, () => {
      const prepared = preparePdfRender(documentOf(0), { maxPages });
      expect(prepared.ok ? undefined : prepared.error).toEqual({
        kind: "max-pages",
        message: `maxPages is ${maxPages} — pass a page count of 1 or more, or leave it unset`,
      });
    });
  }
});

describe("two fonts under one name are refused, since a run names its face by that name alone", () => {
  const named = (name: string): PdfEmbeddedFont => ({
    name,
    postScriptName: "Body-Regular",
    sfnt: new Uint8Array([0, 1, 0, 0]),
    glyphs: new Map(Array.from({ length: 95 }, (_glyph, at) => [at + 32, at + 3] as const)),
    metrics: { unitsPerEm: 1000, ascent: 800, descent: -200, bbox: [0, 0, 1000, 1000], advances: new Map() },
  });

  test("names the name both carry, and takes two fonts named apart", () => {
    const prepared = preparePdfRender(documentOf(0), { fonts: [named("bold"), named("body"), named("body")] });
    expect(prepared.ok ? undefined : prepared.error).toEqual({
      kind: "font",
      message: "`fonts` carries two faces named `body` — give each face a name of its own",
    });
    expect(preparePdfRender(documentOf(0), { fonts: [named("bold"), named("body")] }).ok).toBe(true);
  });
});

describe("a page number is checked as the digits the file will carry, not the zeros it reserved", () => {
  const faceLacking = (characters: string): PdfEmbeddedFont => ({
    name: "body",
    postScriptName: "Body-Regular",
    sfnt: new Uint8Array([0, 1, 0, 0]),
    glyphs: new Map(
      Array.from({ length: 95 }, (_glyph, at) => [at + 32, at + 3] as const).filter(([code]) => !characters.includes(String.fromCodePoint(code))),
    ),
    metrics: { unitsPerEm: 1000, ascent: 800, descent: -200, bbox: [0, 0, 1000, 1000], advances: new Map() },
  });
  const numbered: PdfDocument = { title: "Declaration", content: [Stack({ children: [Text({ children: "x" }), PageNumber()] })] };
  const options = (characters: string): PdfRendererOptions => ({
    fonts: [faceLacking(characters)],
    defaultFont: { regular: "body", bold: "body" },
  });

  test("refuses a face lacking the 1 that page one is numbered with, rather than letting the writer throw", () => {
    const prepared = preparePdfRender(numbered, options("1"));
    expect(prepared.ok).toBe(false);
    if (prepared.ok) return;
    expect(prepared.error.kind).toBe("encoding");
    expect(prepared.error.message).toContain("U+0031");
  });

  test("takes a face lacking only a digit no page number on this document needs", () => {
    expect(preparePdfRender(numbered, options("9")).ok).toBe(true);
  });
});

describe("a tagged document takes no link in its page furniture", () => {
  const terms = Link({ to: { uri: "https://example.org/terms" }, children: [Text({ children: "Terms" })] });
  const nested = Stack({ children: [Row({ children: [Text({ children: "Page" }), terms] })] });

  for (const band of ["header", "footer"] as const) {
    test(`refuses a link in a tagged ${band}, however deep, and takes it untagged`, () => {
      const doc: PdfDocument = { title: "Declaration", content: [Text({ children: "Body" })], [band]: nested };
      const prepared = preparePdfRender(doc, { tagged: true });
      expect(prepared.ok ? undefined : prepared.error).toEqual({
        kind: "link",
        message: "a Link in the header or footer of a tagged document has no structure element — move it into content, or set tagged: false",
      });
      expect(preparePdfRender(doc, {}).ok).toBe(true);
    });
  }

  test("takes a link in tagged content beside a header with none", () => {
    expect(preparePdfRender({ title: "Declaration", header: Text({ children: "Body" }), content: nested }, { tagged: true }).ok).toBe(true);
  });
});

describe("a link target is judged by its scheme, since a PDF annotation is what a reader opens", () => {
  const linking = (uri: string): PdfDocument => ({
    title: "Declaration",
    content: [Stack({ children: [Link({ to: { uri }, children: [Text({ children: "Terms" })] })] })],
  });

  for (const uri of ["https://example.org/terms", "http://example.org", "mailto:clerk@example.org"]) {
    test(`takes \`${uri}\`, which is one of the schemes a link may target`, () => {
      expect(preparePdfRender(linking(uri), {}).ok).toBe(true);
    });
  }

  for (const uri of ["javascript:alert(1)", "file:///etc/passwd", "example.org/terms", "terms https://example.org"]) {
    test(`refuses \`${uri}\`, naming the link by its place rather than quoting its target`, () => {
      const prepared = preparePdfRender(linking(uri), {});
      expect(prepared.ok).toBe(false);
      if (prepared.ok) return;
      expect(prepared.error).toEqual({
        kind: "link",
        message: "link 1 on page 1 targets a URI outside the http, https, mailto schemes — rewrite it to one of them or drop it",
      });
    });
  }

  for (const uri of ["https://example.org/\u0007", "https://example.org/\n", "https://example.org/\u007f", "https://example.org/\ud800"]) {
    test(`refuses ${JSON.stringify(uri)}, which holds a control character a URI may not carry or a lone surrogate with no UTF-8 form`, () => {
      const prepared = preparePdfRender(linking(uri), {});
      expect(prepared.ok).toBe(false);
      if (prepared.ok) return;
      expect(prepared.error).toEqual({
        kind: "link",
        message: "link 1 on page 1 targets a URI holding a control character or lone surrogate — remove it from the target",
      });
    });
  }

  test("takes an address past ASCII, which the writer percent-encodes", () => {
    expect(preparePdfRender(linking("https://example.com/中"), {}).ok).toBe(true);
  });

  test("judges a URI that follows a link to a page of the document", () => {
    const text = Text({ children: "Terms" });
    const links = [Link({ to: { page: 0 }, children: [text] }), Link({ to: { uri: "javascript:alert(1)" }, children: [text] })];
    expect(preparePdfRender({ title: "Declaration", content: links }, {})).toEqual({
      ok: false,
      error: {
        kind: "link",
        message: "link 2 on page 1 targets a URI outside the http, https, mailto schemes — rewrite it to one of them or drop it",
      },
    });
  });

  test("cannot be widened from outside: pushing to the exported list refuses the target still", () => {
    expect(() => (LINK_SCHEMES as string[]).push("javascript")).toThrow();
    expect(LINK_SCHEMES).toEqual(["http", "https", "mailto"]);
    expect(preparePdfRender(linking("javascript:alert(1)"), {}).ok).toBe(false);
  });

  test("says nothing about a destination inside the document, which carries no scheme at all", () => {
    const doc: PdfDocument = {
      title: "Declaration",
      content: [Stack({ children: [Link({ to: { page: 0 }, children: [Text({ children: "Part B" })] })] })],
    };
    expect(preparePdfRender(doc, {}).ok).toBe(true);
  });
});

describe("a page link target is a 0-based index that must name a laid-out page", () => {
  const linkingPage = (page: number, breaks: number): PdfDocument => ({
    title: "Declaration",
    content: [Stack({ children: [Link({ to: { page }, children: [Text({ children: "Part C" })] })] }), ...pagesOfRows(breaks)],
  });

  test("takes the last page of a three-page document, index 2", () => {
    expect(preparePdfRender(linkingPage(2, 2), {}).ok).toBe(true);
  });

  for (const page of [3, -1, 1.5, Number.NaN]) {
    test(`refuses page ${page} on a three-page document rather than pointing the link at another object`, () => {
      const prepared = preparePdfRender(linkingPage(page, 2), {});
      expect(prepared.ok).toBe(false);
      if (prepared.ok) return;
      expect(prepared.error.kind).toBe("link");
      expect(prepared.error.message).toContain("from 0 to 2");
    });
  }

  test("answers the ceiling, not the link, when the page it names was cut by maxPages", () => {
    const prepared = preparePdfRender(linkingPage(2, 2), { maxPages: 2 });
    expect(prepared.ok).toBe(false);
    if (prepared.ok) return;
    expect(prepared.error.kind).toBe("max-pages");
  });
});

describe("an attachment is refused where it cannot be written as a well-formed embedded file, at any level", () => {
  const INVOICE: PdfAttachment = {
    name: "invoice.xml",
    mime: "application/xml",
    bytes: new TextEncoder().encode("<invoice/>"),
    relationship: "Source",
    modified: new Date(Date.UTC(2026, 8, 21)),
  };

  const FAULTS: { fault: string; attachments: PdfAttachment[]; named: string }[] = [
    { fault: "an attachment with a blank name", attachments: [{ ...INVOICE, name: "   " }], named: "attachment 1" },
    {
      fault: "a second attachment under a name the first already took",
      attachments: [INVOICE, { ...INVOICE, mime: "text/plain" }],
      named: "invoice.xml",
    },
    { fault: "an attachment with a blank MIME type", attachments: [{ ...INVOICE, mime: " " }], named: "invoice.xml" },
    {
      fault: "an attachment whose modification date is an invalid Date",
      attachments: [{ ...INVOICE, modified: new Date(Number.NaN) }],
      named: "invoice.xml",
    },
    {
      fault: "an attachment with no modification date at all",
      attachments: [{ ...INVOICE, modified: undefined as unknown as Date }],
      named: "invoice.xml",
    },
    {
      fault: "an attachment whose modification date is a string rather than a Date",
      attachments: [{ ...INVOICE, modified: "2026-09-21" as unknown as Date }],
      named: "invoice.xml",
    },
    {
      fault: "an attachment whose relationship would open a further PDF name",
      attachments: [{ ...INVOICE, relationship: "Source /JS (app.alert(1))" as PdfAttachmentRelationship }],
      named: "invoice.xml",
    },
    {
      fault: "an attachment whose relationship is a PDF/A-3 name in the wrong case",
      attachments: [{ ...INVOICE, relationship: "source" as PdfAttachmentRelationship }],
      named: "invoice.xml",
    },
    {
      fault: "an attachment with an empty relationship",
      attachments: [{ ...INVOICE, relationship: "" as PdfAttachmentRelationship }],
      named: "invoice.xml",
    },
  ];

  const FACE: PdfEmbeddedFont = {
    name: "body",
    postScriptName: "Body-Regular",
    sfnt: new Uint8Array([0, 1, 0, 0]),
    glyphs: new Map(Array.from({ length: 96 }, (_glyph, at) => [at + 32, at + 3] as const)),
    metrics: { unitsPerEm: 1000, ascent: 800, descent: -200, bbox: [0, 0, 1000, 1000], advances: new Map() },
  };

  const LEVELS: { level: string; options: PdfRendererOptions }[] = [
    { level: "no archival level", options: {} },
    {
      level: "a-3b",
      options: {
        archival: "a-3b",
        metadata: "standard",
        tagged: true,
        fonts: [FACE],
        defaultFont: { regular: "body", bold: "body" },
        info: { title: "Declaration", created: new Date(Date.UTC(2026, 8, 21)) },
      },
    },
  ];

  for (const { level, options } of LEVELS) {
    test(`admits a complete attachment under ${level}`, () => {
      expect(attachmentFaults([INVOICE])).toEqual([]);
      expect(preparePdfRender(documentOf(0), { ...options, attachments: [INVOICE] }).ok).toBe(true);
    });

    for (const { fault, attachments, named } of FAULTS) {
      test(`refuses ${fault} on the attachment kind, under ${level}`, () => {
        const found = attachmentFaults(attachments);
        expect(found).toHaveLength(1);
        expect(found[0]).toContain(named);
        const prepared = preparePdfRender(documentOf(0), { ...options, attachments });
        expect(prepared.ok).toBe(false);
        if (prepared.ok) return;
        expect(prepared.error).toEqual({ kind: "attachment", message: found[0] ?? "" });
      });
    }
  }

  test("admits each relationship PDF/A-3 defines for an associated file", () => {
    for (const relationship of ["Source", "Data", "Alternative", "Supplement", "Unspecified"] as const) {
      expect(attachmentFaults([{ ...INVOICE, relationship }])).toEqual([]);
    }
  });

  test("names the refused relationship and the ones a reader accepts", () => {
    expect(attachmentFaults([{ ...INVOICE, relationship: "Source /JS" as PdfAttachmentRelationship }])).toEqual([
      "`invoice.xml` has relationship `Source /JS` — set it to one of Source, Data, Alternative, Supplement, Unspecified",
    ]);
  });

  test("answers nothing for no attachments at all", () => {
    expect(attachmentFaults([])).toEqual([]);
  });

  test("numbers a blank-named attachment by its place in the list, counting from one", () => {
    const found = attachmentFaults([INVOICE, { ...INVOICE, name: "" }]);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("attachment 2");
  });

  test("treats two blank names as two missing names, never as a duplicate", () => {
    const found = attachmentFaults([
      { ...INVOICE, name: "" },
      { ...INVOICE, name: "" },
    ]);
    expect(found).toHaveLength(2);
    expect(found[0]).toContain("attachment 1");
    expect(found[1]).toContain("attachment 2");
  });

  test("reports every later use of a taken name, and never the first", () => {
    const found = attachmentFaults([INVOICE, { ...INVOICE, name: "ledger.csv" }, INVOICE, INVOICE]);
    expect(found).toHaveLength(2);
    for (const message of found) expect(message).toContain("invoice.xml");
  });

  test("lists every fault one attachment carries, while the render refuses on the first", () => {
    const broken = [{ ...INVOICE, mime: "", modified: new Date(Number.NaN) }];
    const found = attachmentFaults(broken);
    expect(found).toHaveLength(2);
    const prepared = preparePdfRender(documentOf(0), { attachments: broken });
    expect(prepared.ok).toBe(false);
    if (prepared.ok) return;
    expect(prepared.error.message).toBe(found[0] ?? "");
  });
});

describe("an element that cannot break and that no page could hold is refused rather than printed past the page", () => {
  const image = { width: 1, height: 1, bytes: new Uint8Array(), bitsPerComponent: 8, colorSpace: "/DeviceGray", filter: "FlateDecode" } as const;
  const lines = Array.from({ length: 120 }, (_value, at) => Text({ children: `line ${at}` }));
  const CASES: [string, PdfElement][] = [
    ["a Panel", Panel({ children: lines })],
    ["an Image", Image({ image, width: 100, height: 2000 })],
    ["a Path", Path({ commands: [], height: 2000 })],
    ["a Spacer", Spacer({ height: 2000 })],
  ];

  for (const [name, element] of CASES) {
    test(`${name} taller than a page answers kind "overflow"`, () => {
      const prepared = preparePdfRender({ title: "Declaration", content: [Text({ children: "before" }), element] }, {});
      expect(prepared.ok).toBe(false);
      if (prepared.ok) return;
      expect(prepared.error.kind).toBe("overflow");
      expect(prepared.error.message).toContain("cannot break");
    });
  }

  test("a Panel a page can hold still renders", () => {
    expect(preparePdfRender({ title: "Declaration", content: [Panel({ children: lines.slice(0, 5) })] }, {}).ok).toBe(true);
  });
});

describe("a page whose margins leave no room is refused rather than laid out", () => {
  for (const [name, margin] of [
    ["left and right", { left: 400, right: 300 }],
    ["top and bottom", { top: 500, bottom: 400 }],
  ] as const) {
    test(`margins past the page's ${name} answer kind "overflow"`, () => {
      const prepared = preparePdfRender(documentOf(0), { page: { margin } });
      expect(prepared.ok).toBe(false);
      if (prepared.ok) return;
      expect(prepared.error.kind).toBe("overflow");
      expect(prepared.error.message).toContain("content box");
    });
  }

  test("margins that leave a content box of 0 still lay out", () => {
    expect(preparePdfRender({ title: "Declaration", content: [Text({ children: "x" })] }, { page: { margin: { left: 300, right: 295 } } }).ok).toBe(
      true,
    );
  });
});

describe("a number that is not finite is refused before it reaches the file", () => {
  const CASES: [string, PdfElement, string][] = [
    ["a Text size", Text({ children: "x", size: Number.NaN }), ".size is NaN"],
    ["a Text tracking", Text({ children: "x", tracking: Number.POSITIVE_INFINITY }), ".tracking is Infinity"],
    ["a Box padding", Box({ padding: Number.NaN, children: Text({ children: "x" }) }), ".x is NaN"],
    ["a Row track", Row({ tracks: [{ points: Number.NaN }, 1], children: [Text({ children: "a" }), Text({ children: "b" })] }), ".x is NaN"],
    ["a Path point", Path({ commands: createPdfPen().move(0, 0).line(Number.NaN, 5).commands(), height: 10, stroke: [0, 0, 0] }), ".x is NaN"],
  ];

  for (const [name, element, field] of CASES) {
    test(`${name} answers kind "geometry", and render resolves with it rather than rejecting`, async () => {
      const doc: PdfDocument = { title: "Declaration", content: [element] };
      const prepared = preparePdfRender(doc, {});
      expect(prepared.ok).toBe(false);
      if (prepared.ok) return;
      expect(prepared.error.kind).toBe("geometry");
      expect(prepared.error.message).toContain(field);
      await expect(createPdfRenderer().render(doc)).resolves.toEqual({ ok: false, error: prepared.error });
    });
  }

  test('a page margin that is not a number answers kind "geometry"', () => {
    const prepared = preparePdfRender(documentOf(0), { page: { margin: { left: Number.NaN } } });
    expect(prepared.ok ? undefined : prepared.error).toEqual({
      kind: "geometry",
      message: "the page.margin.left is NaN, not a finite number — pass finite widths, offsets and sizes in the document's props",
    });
  });
});

describe("a PdfImage carrying a dictionary string createPdfImage never writes is refused", () => {
  const WRITTEN: PdfImage = { width: 1, height: 1, bytes: new Uint8Array(), bitsPerComponent: 8, colorSpace: "/DeviceGray", filter: "FlateDecode" };
  const refusalOf = (image: PdfImage): string | undefined => {
    const prepared = preparePdfRender({ title: "Declaration", content: [Image({ image, width: 10 })] }, {});
    return prepared.ok ? undefined : `${prepared.error.kind}: ${prepared.error.message}`;
  };

  test("passes every form createPdfImage writes", () => {
    const written: PdfImage[] = [
      WRITTEN,
      { ...WRITTEN, colorSpace: "/DeviceCMYK", filter: "DCTDecode", decode: "[1 0 1 0 1 0 1 0]" },
      {
        ...WRITTEN,
        colorSpace: "[/Indexed /DeviceRGB 1 <ff000000ff00>]",
        decodeParms: "<< /Predictor 15 /Colors 1 /BitsPerComponent 4 /Columns 7 >>",
      },
      { ...WRITTEN, colorSpace: "/DeviceRGB", mask: WRITTEN },
    ];
    expect(written.map(refusalOf)).toEqual(written.map(() => undefined));
  });

  for (const [field, image] of [
    ["colorSpace", { ...WRITTEN, colorSpace: "/DeviceRGB /Interpolate true" }],
    ["colorSpace", { ...WRITTEN, colorSpace: "[/Indexed /DeviceRGB 1 <ff0000>]" }],
    ["decodeParms", { ...WRITTEN, decodeParms: "<< /Predictor 15 >> /Foo (x)" }],
    ["decode", { ...WRITTEN, decode: "[0 1] /Interpolate true" }],
    ["colorSpace", { ...WRITTEN, mask: { ...WRITTEN, colorSpace: "/Pattern" } }],
    ["filter", { ...WRITTEN, filter: "FlateDecode /Interpolate true" as PdfImage["filter"] }],
    ["filter", { ...WRITTEN, mask: { ...WRITTEN, filter: "LZWDecode" as PdfImage["filter"] } }],
    ["filter", { ...WRITTEN, mask: { ...WRITTEN, filter: "DCTDecode" } }],
    ["colorSpace", { ...WRITTEN, mask: { ...WRITTEN, colorSpace: "/DeviceRGB" } }],
    ["colorSpace", { ...WRITTEN, mask: { ...WRITTEN, colorSpace: "/DeviceCMYK" } }],
    ["colorSpace", { ...WRITTEN, mask: { ...WRITTEN, colorSpace: "[/Indexed /DeviceRGB 0 <ff0000>]" } }],
    ["decodeParms", { ...WRITTEN, mask: { ...WRITTEN, decodeParms: "<< /Predictor 15 /Colors 1 /BitsPerComponent 8 /Columns 1 >>" } }],
    ["decode", { ...WRITTEN, mask: { ...WRITTEN, decode: "[1 0 1 0 1 0 1 0]" } }],
    ["mask", { ...WRITTEN, mask: { ...WRITTEN, mask: WRITTEN } }],
    ["bitsPerComponent", { ...WRITTEN, bitsPerComponent: 12 }],
    ["bitsPerComponent", { ...WRITTEN, filter: "DCTDecode", bitsPerComponent: 16 }],
    ["width", { ...WRITTEN, width: 1.5 }],
    ["height", { ...WRITTEN, height: 0 }],
  ] as const) {
    test(`refuses a hand-built ${field} of ${JSON.stringify(image.mask?.[field] ?? image[field] ?? "")} with kind "image"`, () => {
      expect(refusalOf(image)).toBe(`image: an image's ${field} is not one createPdfImage writes — build every PdfImage through createPdfImage`);
    });
  }
});

describe("an info date that holds no time is refused", () => {
  for (const field of ["created", "modified"] as const) {
    test(`an invalid info.${field} answers kind "metadata"`, () => {
      const prepared = preparePdfRender(documentOf(0), { metadata: "standard", info: { title: "Declaration", [field]: new Date("garbage") } });
      expect(prepared.ok).toBe(false);
      if (prepared.ok) return;
      expect(prepared.error).toEqual({
        kind: "metadata",
        message: `info.${field} is not a valid date — pass a Date that holds a time, or leave it unset`,
      });
    });
  }
});

describe("a gradient's stops each sit at their own point from 0 to 1", () => {
  const shaded = (stops: PdfShadingStops): PdfDocument => ({
    title: "Declaration",
    content: [
      Path({ commands: createPdfPen().rect(0, 0, 10, 10).commands(), height: 10, fill: { kind: "axial", from: [0, 0], to: [10, 0], stops } }),
    ],
  });
  const RED: Ink = [1, 0, 0];

  test("takes stops off the ends, which hold their inks out to them", () => {
    expect(
      preparePdfRender(
        shaded([
          { at: 0.25, ink: RED },
          { at: 0.75, ink: RED },
        ]),
        {},
      ).ok,
    ).toBe(true);
  });

  for (const [name, stops, listed] of [
    [
      "two stops at one point",
      [
        { at: 0, ink: RED },
        { at: 0.5, ink: RED },
        { at: 0.5, ink: RED },
        { at: 1, ink: RED },
      ],
      "0, 0.5, 0.5, 1",
    ],
    [
      "a stop past 1",
      [
        { at: 0, ink: RED },
        { at: 1.5, ink: RED },
      ],
      "0, 1.5",
    ],
    [
      "a stop before 0",
      [
        { at: -0.5, ink: RED },
        { at: 1, ink: RED },
      ],
      "-0.5, 1",
    ],
  ] as const) {
    test(`refuses ${name} with kind "geometry"`, () => {
      const prepared = preparePdfRender(shaded(stops as unknown as PdfShadingStops), {});
      expect(prepared).toEqual({
        ok: false,
        error: { kind: "geometry", message: `a gradient on page 1 has stops at ${listed} — place each stop at its own point from 0 to 1` },
      });
    });
  }
});

describe("the options that shape a page reach the page", () => {
  const lines = (count: number): PdfElement => Text({ children: Array.from({ length: count }, (_line, at) => `x${at}`).join("\n") });
  const counts = (content: PdfElement[], options: PdfRendererOptions): number[] => {
    const prepared = preparePdfRender({ title: "Declaration", content }, options);
    if (!prepared.ok) throw new Error(prepared.error.message);
    return prepared.data.pages.map((page) => page.nodes.filter((node) => node.kind === "text" && node.run.startsWith("x")).length);
  };

  test("a palette's heading color is set before the title it paints", () => {
    const palette = createPdfPalette({ heading: "#ff0000" });
    if (!palette.ok) throw new Error(palette.error.message);
    const inksWith = (options: PdfRendererOptions) => {
      const prepared = preparePdfRender({ title: "Declaration", content: null }, options);
      return prepared.ok ? prepared.data.pages[0]?.nodes.flatMap((node) => (node.kind === "ink" ? [node.ink] : [])) : undefined;
    };
    expect(inksWith({ palette: palette.data })?.[0]).toEqual([1, 0, 0]);
    expect(inksWith({})).toEqual([]);
  });

  test("widows sets how many lines a break carries over, two where it is unset", () => {
    const [full = 0] = counts([lines(200)], {});
    expect(counts([lines(full + 1)], {})).toEqual([full - 1, 2]);
    expect(counts([lines(full + 1)], { widows: 10 })).toEqual([full - 9, 10]);
  });

  test("orphans sets how many lines a break must leave behind, two where it is unset", () => {
    const [full = 0] = counts([lines(200)], {});
    const paragraphs = [Spacer({ height: 13 * (full - 3) }), lines(20)];
    expect(counts(paragraphs, {})).toEqual([3, 17]);
    expect(counts(paragraphs, { orphans: 5 })).toEqual([0, 20]);
  });

  test("margins may leave a content box with no width, and no less", () => {
    const { width } = resolvePdfPage();
    const between = (left: number) => preparePdfRender({ title: "", content: null }, { page: { margin: { left, right: 0 } } });
    expect(between(width).ok).toBe(true);
    expect(between(width + 1)).toMatchObject({ ok: false, error: { kind: "overflow" } });
  });

  test("a content box with no height is refused for the element it cannot hold, and one with less for its margins", () => {
    const { height } = resolvePdfPage();
    const refusal = (top: number) => {
      const prepared = preparePdfRender({ title: "", content: null }, { page: { margin: { left: 0, right: 0, top, bottom: 0 } } });
      return prepared.ok ? null : prepared.error.message;
    };
    expect([refusal(height), refusal(height + 1)]).toEqual([
      "an element that cannot break is 18 pt tall, and a page holds 0 pt — make it shorter or split it into several",
      "the page's margins leave a 595 × -1 pt content box — make each pair of opposite margins narrower than the page",
    ]);
  });

  test("a number that is not finite is named by its place on a later page, on a node or on a link", () => {
    const refusal = (last: PdfElement) => preparePdfRender({ title: "Declaration", content: [lines(1), PageBreak(), last] }, {});
    const after = "not a finite number — pass finite widths, offsets and sizes in the document's props";
    expect(refusal(Text({ children: "x", tracking: Number.NaN }))).toEqual({
      ok: false,
      error: { kind: "geometry", message: `page 2's nodes.0.tracking is NaN, ${after}` },
    });
    expect(refusal(Link({ to: { page: 0 }, children: [Spacer({ height: Number.NaN })] }))).toEqual({
      ok: false,
      error: { kind: "geometry", message: `page 2's links.0.height is NaN, ${after}` },
    });
  });
});
