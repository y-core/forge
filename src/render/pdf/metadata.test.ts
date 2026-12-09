import { describe, expect, test } from "bun:test";

import { Text } from "./components";
import { parsePdfText } from "./conform/parse.fixture";
import { Field, Note } from "./form";
import { Image, Path } from "./graphics";
import { createPdfImage } from "./image";
import { pngBytes } from "./image.fixture";
import { Link } from "./link";
import { fileIdentifier, infoDictionary, pdfDate, pdfWritableInfo } from "./metadata";
import { createPdfRenderer } from "./renderer";
import type { PdfAttachment, PdfDocument, PdfInfo, PdfRendererOptions } from "./types";
import { xmpPacket } from "./xmp";

const decoder = new TextDecoder("latin1");

const DOC: PdfDocument = { title: "Declaration", content: [Field({ fields: [{ label: "Surname", value: "Du Toit" }] })] };

const INFO = {
  title: "Declaration of interest",
  author: "Meridian Attorneys",
  subject: "FICA section 21",
  creator: "forge",
  created: new Date(Date.UTC(2026, 8, 19, 14, 5, 3)),
};

async function bytesOf(options: Parameters<typeof createPdfRenderer>[0]): Promise<string> {
  const rendered = await createPdfRenderer(options).render(DOC);
  if (!rendered.ok) throw new Error(rendered.error.message);
  return decoder.decode(rendered.data);
}

describe("pdfDate", () => {
  test("writes PDF's own literal, in UTC so a render is not timezone-dependent", () => {
    expect(pdfDate(new Date(Date.UTC(2026, 8, 19, 14, 5, 3)))).toBe("D:20260919140503Z");
  });

  test("pads every field, so a January render is not a different length from a December one", () => {
    expect(pdfDate(new Date(Date.UTC(2026, 0, 1, 0, 0, 0)))).toBe("D:20260101000000Z");
  });
});

describe("infoDictionary", () => {
  test("writes only the fields the caller gave", () => {
    const written = infoDictionary({ title: "A", author: "B" });
    expect(written).toBe("<< /Title (A) /Author (B) >>");
  });

  test("defaults each date to the other, so one date does not leave the pair half-written", () => {
    const written = infoDictionary({ created: new Date(Date.UTC(2026, 8, 19, 0, 0, 0)) });
    expect(written).toContain("/CreationDate (D:20260919000000Z)");
    expect(written).toContain("/ModDate (D:20260919000000Z)");
  });

  test("escapes a value, so a title with a bracket cannot close the literal", () => {
    expect(infoDictionary({ title: "A (draft)" })).toBe("<< /Title (A \\(draft\\)) >>");
  });

  test("is nothing at all where the caller named no field", () => {
    expect(infoDictionary({})).toBeUndefined();
    expect(infoDictionary(undefined)).toBeUndefined();
  });
});

describe("what both metadata blocks are written from", () => {
  const EVERY: Required<PdfInfo> = {
    title: "Report\u0000X",
    author: "Du\u000BToit",
    subject: "FICA\u0000",
    keywords: "fica\u000B",
    creator: "forge\u0000",
    producer: "@y-core/forge\u000B",
    created: new Date(Date.UTC(2026, 8, 19)),
    modified: new Date(Date.UTC(2026, 8, 19)),
  };

  function written(dictionary: string, key: string): string {
    const literal = new RegExp(`/${key} \\(((?:\\\\.|[^()\\\\])*)\\)`).exec(dictionary)?.[1];
    if (literal !== undefined) return literal.replaceAll(/\\(.)/g, "$1");
    const hex = new RegExp(`/${key} <FEFF([\\dA-F]*)>`).exec(dictionary)?.[1] ?? "";
    return (hex.match(/.{4}/g) ?? []).map((unit) => String.fromCharCode(Number.parseInt(unit, 16))).join("");
  }

  test("strips every codepoint XML cannot carry, field by field", () => {
    const clean = pdfWritableInfo(EVERY);
    const outside = /[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/u;
    for (const [field, value] of Object.entries(clean)) {
      if (typeof value !== "string") continue;
      expect([field, outside.test(value)]).toEqual([field, false]);
    }
    expect(clean.title).toBe("ReportX");
  });

  test("leaves the dictionary and the packet carrying the same string for every property", () => {
    const clean = pdfWritableInfo(EVERY);
    const dictionary = infoDictionary(clean) ?? "";
    const packet = xmpPacket(clean, true, "a-2b");
    const pairs: [string, string][] = [
      ["Title", "dc:title"],
      ["Author", "dc:creator"],
      ["Subject", "dc:description"],
      ["Keywords", "pdf:Keywords"],
      ["Creator", "xmp:CreatorTool"],
      ["Producer", "pdf:Producer"],
    ];
    for (const [key, property] of pairs) {
      const shown = new RegExp(`<${property}(?:[^>]*)>([\\S\\s]*?)</${property}>`).exec(packet)?.[1] ?? "";
      expect([key, written(dictionary, key)]).toEqual([key, shown.replaceAll(/<[^>]*>/g, "").trim()]);
    }
  });

  test("keeps the whitespace XML admits, so a tab or a newline in a value survives", () => {
    expect(pdfWritableInfo({ keywords: "fica\tdeclaration\ninterests" }).keywords).toBe("fica\tdeclaration\ninterests");
  });

  test("drops a lone surrogate and a non-character, and keeps the astral pair that is legal", () => {
    expect(pdfWritableInfo({ title: "A\uD800B\uFFFEC\u{1F600}" }).title).toBe("ABC\u{1F600}");
  });
});

describe("the file identifier is derived, never random", () => {
  test("both halves are equal, since the second differs only after an incremental update", async () => {
    const id = await fileIdentifier("some material");
    const [first, second] = id.slice(1, -1).split(" ");
    expect(first).toBe(second ?? "");
    expect(first).toMatch(/^<[\da-f]{32}>$/);
  });

  test("the same material gives the same identifier, and different material a different one", async () => {
    expect(await fileIdentifier("a")).toBe(await fileIdentifier("a"));
    expect(await fileIdentifier("a")).not.toBe(await fileIdentifier("b"));
  });

  test("takes material as bytes, hashing them as SHA-256 does and agreeing with the same text given as a string", async () => {
    const abc = "[<ba7816bf8f01cfea414140de5dae2223> <ba7816bf8f01cfea414140de5dae2223>]";
    expect(await fileIdentifier(new Uint8Array([0x61, 0x62, 0x63]))).toBe(abc);
    expect(await fileIdentifier("abc")).toBe(abc);
  });
});

describe("metadata in a rendered file", () => {
  test('`metadata: "standard"` writes /Info and /ID into the trailer', async () => {
    const out = await bytesOf({ metadata: "standard", info: INFO, compress: false });
    expect(out).toContain("/Title (Declaration of interest)");
    expect(out).toContain("/Author (Meridian Attorneys)");
    expect(out).toMatch(/\/ID \[<[\da-f]{32}> <[\da-f]{32}>\]/);
  });

  test('`metadata: "none"` omits the dictionary and the identifier alike, carrying none of the caller\'s `info`', async () => {
    const out = await bytesOf({ metadata: "none", info: INFO, compress: false });
    expect(out).not.toContain("/Info");
    expect(out).not.toContain("/ID");
    expect(out).not.toContain("Meridian Attorneys");
  });

  test("two renders of one document are byte-identical, compressed or not", async () => {
    for (const compress of [true, false]) {
      const options = { metadata: "standard" as const, info: INFO, compress };
      expect(await bytesOf(options)).toBe(await bytesOf(options));
    }
  });

  test("/ID is hashed over the uncompressed material, so it survives a change of filter", async () => {
    const idOf = (out: string): string => /\/ID (\[[^\]]+\])/.exec(out)?.[1] ?? "";
    const compressed = await bytesOf({ metadata: "standard", info: INFO, compress: true });
    const plain = await bytesOf({ metadata: "standard", info: INFO, compress: false });
    expect(idOf(compressed)).toBe(idOf(plain));
  });
});

describe("/ID tells apart two files that differ only in what they attach", () => {
  const idOf = async (attachments: PdfAttachment[] | undefined, compress = false): Promise<string> =>
    /\/ID (\[[^\]]+\])/.exec(await bytesOf({ metadata: "standard", info: INFO, compress, attachments }))?.[1] ?? "";
  const encoder = new TextEncoder();
  const LEDGER: PdfAttachment = {
    name: "ledger.csv",
    mime: "text/csv",
    bytes: encoder.encode("account,amount\n4100,120.00\n"),
    relationship: "Data",
    modified: new Date(Date.UTC(2026, 8, 21)),
  };

  test("an attachment's bytes changed, and nothing else", async () => {
    expect(await idOf([LEDGER])).not.toBe(await idOf([{ ...LEDGER, bytes: encoder.encode("account,amount\n4100,121.00\n") }]));
  });

  test("an attachment's name changed, and nothing else", async () => {
    expect(await idOf([LEDGER])).not.toBe(await idOf([{ ...LEDGER, name: "ledger-2026.csv" }]));
  });

  test("an attachment whose bytes spell a second attachment's header is not that second attachment", async () => {
    const one = { ...LEDGER, name: "a", bytes: new Uint8Array([1]) };
    const two = { ...LEDGER, name: "b", bytes: new Uint8Array([2]) };
    const forged = { ...one, bytes: new Uint8Array([1, ...encoder.encode("\nb\ntext/csv\n"), 2]) };
    expect(await idOf([one, two])).not.toBe(await idOf([forged]));
  });

  test("an attachment present at all, against the same document carrying none", async () => {
    expect(await idOf([LEDGER])).not.toBe(await idOf(undefined));
  });

  test("an empty attachment list, which is the same file as one carrying none", async () => {
    expect(await idOf([])).toBe(await idOf(undefined));
  });

  test("the same attachments under either filter, which is still one identity", async () => {
    expect(await idOf([LEDGER], true)).toBe(await idOf([LEDGER], false));
  });
});

describe("/ID tells apart two files that differ only in an image or in info", () => {
  const idOf = async (doc: PdfDocument, info: PdfInfo = INFO): Promise<string> => {
    const rendered = await createPdfRenderer({ metadata: "standard", info, compress: false }).render(doc);
    if (!rendered.ok) throw new Error(rendered.error.message);
    return /\/ID (\[[^\]]+\])/.exec(decoder.decode(rendered.data))?.[1] ?? "";
  };
  const greyDocument = async (grey: number): Promise<PdfDocument> => {
    const image = await createPdfImage(await pngBytes({ width: 1, height: 1, depth: 8, color: 0, rows: [[grey]] }));
    if (!image.ok) throw new Error(image.error.message);
    return { ...DOC, content: [Image({ image: image.data, width: 10 })] };
  };

  test("an image's bytes changed, and nothing else", async () => {
    expect(await idOf(await greyDocument(0))).not.toBe(await idOf(await greyDocument(255)));
  });

  test("info.title changed, and nothing else", async () => {
    expect(await idOf(DOC, { ...INFO, title: "One" })).not.toBe(await idOf(DOC, { ...INFO, title: "Two" }));
  });
});

describe("/ID tells apart two files that differ only outside the page content", () => {
  const idOf = async (doc: PdfDocument, options: PdfRendererOptions = {}): Promise<string> => {
    const rendered = await createPdfRenderer({ metadata: "standard", info: INFO, ...options }).render(doc);
    if (!rendered.ok) throw new Error(rendered.error.message);
    return /\/ID (\[[^\]]+\])/.exec(decoder.decode(rendered.data))?.[1] ?? "";
  };
  const linked = (uri: string): PdfDocument => ({ ...DOC, content: [Link({ to: { uri }, children: [Text({ children: "Terms" })] })] });
  const drawn = (alt: string): PdfDocument => ({
    ...DOC,
    content: [Path({ commands: [{ op: "rect", x: 0, y: 0, width: 4, height: 4 }], height: 4, alt })],
  });

  test("a link's target changed, and nothing else", async () => {
    expect(await idOf(linked("https://a.example/"))).not.toBe(await idOf(linked("https://b.example/")));
  });

  test("a drawing's alt text changed, and nothing else", async () => {
    expect(await idOf(drawn("Seal of the court"), { tagged: true })).not.toBe(await idOf(drawn("Seal of the firm"), { tagged: true }));
  });

  test("an attachment's description changed, and nothing else", async () => {
    const attached = (description: string): PdfRendererOptions => ({
      attachments: [{ name: "a.csv", mime: "text/csv", bytes: new Uint8Array([1]), relationship: "Data", description, modified: INFO.created }],
    });
    expect(await idOf(DOC, attached("Ledger"))).not.toBe(await idOf(DOC, attached("Journal")));
  });

  test("the document language changed, and nothing else", async () => {
    expect(await idOf(DOC, { tagged: true, lang: "en-ZA" })).not.toBe(await idOf(DOC, { tagged: true, lang: "af-ZA" }));
  });
});

describe("metadata carries what a page run cannot", () => {
  test("a title the base-14 faces cannot set still renders, rather than being refused", async () => {
    const rendered = await createPdfRenderer({ metadata: "standard", info: { title: "価" } }).render(DOC);
    expect(rendered.ok).toBe(true);
    if (!rendered.ok) return;
    expect(await parsePdfText(rendered.data)).toContain("/Title <FEFF4FA1>");
  });

  test("every other entry is carried the same way, not only the title", async () => {
    const rendered = await createPdfRenderer({ metadata: "standard", info: { author: "価" } }).render(DOC);
    expect(rendered.ok).toBe(true);
    if (!rendered.ok) return;
    expect(await parsePdfText(rendered.data)).toContain("/Author <FEFF4FA1>");
  });

  test("a page run outside those faces is still refused, which is the check that did not move", async () => {
    const rendered = await createPdfRenderer().render({ title: "Declaration", content: [Note({ children: "価" })] });
    expect(rendered.ok).toBe(false);
    if (rendered.ok) return;
    expect(rendered.error.kind).toBe("encoding");
    expect(rendered.error.message).toContain("U+4FA1");
  });
});
