import { describe, expect, test } from "bun:test";

import { PageBreak, PageNumber, Stack, Text } from "./components";
import { Field } from "./form";
import { DEFAULT_PDF_MAX_PAGES, LINK_SCHEMES } from "./limits";
import { Link } from "./link";
import { attachmentFaults, preparePdfRender } from "./prepare";
import type { PdfAttachment, PdfAttachmentRelationship, PdfDocument, PdfElement, PdfEmbeddedFont, PdfRendererOptions } from "./types";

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

// The order matters as much as the refusals do: the character check runs over the pages laid out, so
// it wins for every character reached — a ceiling forbidding the page carrying one leaves no run.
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

  for (const uri of ["javascript:alert(1)", "file:///etc/passwd", "example.org/terms"]) {
    test(`refuses \`${uri}\` by name rather than writing it into an annotation`, () => {
      const prepared = preparePdfRender(linking(uri), {});
      expect(prepared.ok).toBe(false);
      if (prepared.ok) return;
      expect(prepared.error.kind).toBe("link");
      expect(prepared.error.message).toContain(uri);
    });
  }

  for (const uri of ["https://example.org/\u0007", "https://example.org/\n", "https://example.org/\u007f", "https://example.org/\ud800"]) {
    test(`refuses ${JSON.stringify(uri)}, which holds a control character a URI may not carry or a lone surrogate with no UTF-8 form`, () => {
      const prepared = preparePdfRender(linking(uri), {});
      expect(prepared.ok).toBe(false);
      if (prepared.ok) return;
      expect(prepared.error.kind).toBe("link");
      expect(prepared.error.message).toContain(JSON.stringify(uri));
    });
  }

  test("takes an address past ASCII, which the writer percent-encodes", () => {
    expect(preparePdfRender(linking("https://example.com/中"), {}).ok).toBe(true);
  });

  // The allowlist is published on `./render/pdf`, so anything sharing the isolate reaches it. A
  // `const` binding would still have let a push widen the guard for every later render.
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
