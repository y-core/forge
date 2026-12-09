import { describe, expect, test } from "bun:test";

import { buildFontPacks } from "../../tooling/assets/font-build";
import { Row, Stack, Text } from "./components";
import { readPdfEmbeddedFonts } from "./fonts/embedded";
import { Field, Heading, Note, OptionGroup, SignatureRow, TickList } from "./form";
import { describePdfLayout } from "./layout";
import { embeddedWidth } from "./measure";
import { createPdfRenderer } from "./renderer";
import { textWidth } from "./text";
import type { PdfDocument, PdfElement, PdfEmbeddedFont, PdfLayoutText, PdfRendererOptions } from "./types";
import { resolveTypesetting } from "./typesetting";

const decoder = new TextDecoder("latin1");

const COVERED = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz 0123456789-.,'?()/@+";

async function face(weight: string, name: string): Promise<PdfEmbeddedFont> {
  const from = `node_modules/@expo-google-fonts/oswald/${weight}/Oswald_${weight}.ttf`;
  const built = await buildFontPacks([{ family: "Oswald", from, to: `fonts/${name}.ttf`, covering: COVERED }]);
  const read = readPdfEmbeddedFonts(
    built.packs[0],
    (path) => built.sfnt.get(path) ?? new Uint8Array(),
    () => name,
  );
  if (!read.ok) throw new Error(read.error.message);
  return read.data[0]!;
}

const fixedRegular = await face("400Regular", "oswald");
const fixedBold = await face("700Bold", "oswald-bold");

const FONTS = [fixedRegular, fixedBold];
const DEFAULT_FACES = { regular: "oswald", bold: "oswald-bold" };
const DEFAULTED: PdfRendererOptions = { fonts: FONTS, defaultFont: DEFAULT_FACES, compress: false, tagged: false };

function documentOf(content: PdfElement[], extra: Partial<PdfDocument> = {}): PdfDocument {
  return { title: "Declaration", content, ...extra };
}

async function streamOf(doc: PdfDocument, options: PdfRendererOptions = DEFAULTED): Promise<string> {
  const rendered = await createPdfRenderer(options).render(doc);
  if (!rendered.ok) throw new Error(`${rendered.error.kind}: ${rendered.error.message}`);
  return decoder.decode(rendered.data);
}

async function errorOf(doc: PdfDocument, options: PdfRendererOptions): Promise<{ kind: string; message: string }> {
  const rendered = await createPdfRenderer(options).render(doc);
  if (rendered.ok) throw new Error("expected a refusal, got a rendered file");
  return rendered.error;
}

function textsOf(doc: PdfDocument, options: PdfRendererOptions = DEFAULTED): PdfLayoutText[] {
  const described = describePdfLayout(doc, options);
  if (!described.ok) throw new Error(`${described.error.kind}: ${described.error.message}`);
  return described.data.pages.flatMap((page) => page.nodes.flatMap((node) => (node.kind === "text" ? [node] : [])));
}

function resourcesOf(stream: string): string[] {
  return [...stream.matchAll(/BT \/(\S+) /g)].map((found) => found[1] ?? "");
}

function declaredOf(file: string): string[] {
  return [...(/\/Font << ([^>]*) >>/.exec(file)?.[1] ?? "").matchAll(/\/(\S+) \d+ 0 R/g)].map((found) => found[1] ?? "");
}

const plain = documentOf([Stack({ children: [Text({ children: "Declaration of interest" })] })]);

describe("defaultFont — what a document naming one is refused for", () => {
  test("refuses a default naming a face `fonts` does not carry, and renders where it does", async () => {
    const refused = await errorOf(plain, { ...DEFAULTED, defaultFont: { regular: "oswald", bold: "absent" } });

    expect(refused.kind).toBe("font");
    expect(refused.message).toContain("absent");
    expect((await createPdfRenderer(DEFAULTED).render(plain)).ok).toBe(true);
  });

  test("refuses a default with no `fonts` at all, and renders once they are supplied", async () => {
    const refused = await errorOf(plain, { defaultFont: DEFAULT_FACES });

    expect(refused.kind).toBe("font");
    expect((await createPdfRenderer({ fonts: FONTS, defaultFont: DEFAULT_FACES }).render(plain)).ok).toBe(true);
  });

  test("refuses a code point outside the subset by naming the face, not the base-14 pair", async () => {
    const outside = documentOf([Stack({ children: [Text({ children: "Zürich" })] })]);
    const refused = await errorOf(outside, DEFAULTED);

    expect(refused.kind).toBe("encoding");
    expect(refused.message).toContain("U+00FC");
    expect(refused.message).toContain("oswald");
    expect(refused.message).not.toContain("base-14");
  });
});

describe("defaultFont — the weight a run is set in", () => {
  test("sets a bold run in the bold entry and a regular run in the regular one", async () => {
    const stream = await streamOf(documentOf([Heading({ children: "Declaring party" }), Note({ children: "Read this" })]));
    const selected = new Set(resourcesOf(stream));

    expect(selected.size).toBe(2);
    expect(textsOf(documentOf([Heading({ children: "Declaring party" })])).some((node) => node.face === "bold")).toBe(true);
  });

  test("sets a signature row's label in bold and its value in regular", () => {
    const bold = textsOf(documentOf([SignatureRow({ cells: [{ label: "Signature", value: "Name" }] })]));
    const label = bold.find((node) => node.text === "Signature");
    const value = bold.find((node) => node.text === "Name");

    expect(label?.face).toBe("bold");
    expect(value?.face).toBe("regular");
  });

  test("measures a bold run in the bold face's advances, which is what a collapse would lose", () => {
    const words = "Declaring party";
    const size = textsOf(documentOf([Text({ bold: true, children: words })])).find((node) => node.text === words)?.size ?? 0;
    const [regular, bold] = [fixedRegular, fixedBold].map((one) => embeddedWidth(words, size, one.metrics));
    const between = ((regular ?? 0) + (bold ?? 0)) / 2;
    const row = Row({ tracks: [{ points: between }, 1], children: [Text({ bold: true, children: words }), Text({ children: "" })] });

    const set = textsOf(documentOf([row])).filter((node) => node.tag !== "title");

    expect([(regular ?? 0) < (bold ?? 0), set.map((node) => node.text)]).toEqual([true, ["Declaring", "party"]]);
  });
});

describe("defaultFont — what supplying fonts alone does", () => {
  test("moves nothing at all: a layout under `fonts` equals the layout under no options", () => {
    expect(describePdfLayout(plain, { fonts: FONTS })).toEqual(describePdfLayout(plain));
  });
});

describe("Text({ font }) — a run naming its own face in a defaulted document", () => {
  test("sets in the face it names rather than the document's", async () => {
    const own = documentOf([Stack({ children: [Text({ children: "Declaration", font: fixedBold })] })]);
    const stream = await streamOf(own);
    const defaulted = await streamOf(documentOf([Stack({ children: [Text({ children: "Declaration" })] })]));

    expect(resourcesOf(stream)).not.toEqual(resourcesOf(defaulted));
  });

  test("falls back to the base-14 pair for a code point its own face cannot set, never to the default", async () => {
    const own = documentOf([Stack({ children: [Text({ children: "Zürich", font: fixedRegular })] })]);
    const stream = await streamOf(own);

    expect(stream).toContain("Tj");
  });
});

describe("the form vocabulary under a default face", () => {
  const LONG =
    "Every person who ultimately owns or controls the party to this transfer and every person on whose behalf the declarant acts in this matter";

  const SAMPLES: readonly [name: string, of: () => PdfElement][] = [
    ["Heading", () => Heading({ children: LONG })],
    ["Note", () => Note({ children: LONG })],
    ["Field", () => Field({ fields: [{ label: "Surname", value: LONG }] })],
    ["TickList", () => TickList({ items: [{ label: LONG, mark: "ticked" }] })],
    [
      "OptionGroup",
      () =>
        OptionGroup({
          label: LONG,
          options: [
            { label: "One", mark: "ticked" },
            { label: "Two", mark: "empty" },
          ],
        }),
    ],
    ["SignatureRow", () => SignatureRow({ cells: [{ label: "Signature", value: LONG }] })],
  ];

  for (const [name, of] of SAMPLES) {
    test(`${name} measures in the default face rather than Helvetica`, () => {
      const doc = documentOf([of()]);
      const defaulted = textsOf(doc).map((node) => node.text);
      const base14 = textsOf(doc, { compress: false, tagged: false }).map((node) => node.text);

      expect(defaulted.join(" ")).toBe(base14.join(" "));
      expect(defaulted).not.toEqual(base14);
    });
  }
});

describe("the letterhead and the front matter under a default face", () => {
  const LETTERHEAD = {
    name: "Cornel Bouwer Incorporated",
    tagline: "Attorneys Conveyancers Notaries",
    email: "records@example.com",
    phone: "+27 83 276 2007",
  };

  test("still ends the right-aligned contact line at the content right edge, at the face's own width", () => {
    const doc = documentOf([Note({ children: "Read this" })], { letterhead: LETTERHEAD });
    const emailOf = (options: PdfRendererOptions): PdfLayoutText | undefined =>
      textsOf(doc, options).find((node) => node.text === LETTERHEAD.email);
    const defaulted = emailOf(DEFAULTED);
    const base14 = emailOf({ compress: false, tagged: false });

    const set = resolveTypesetting(FONTS, DEFAULT_FACES);

    expect(defaulted?.x).not.toBeCloseTo(base14?.x ?? 0, 3);
    expect((defaulted?.x ?? 0) + set.width(LETTERHEAD.email, 8.5)).toBeCloseTo(539, 3);
    expect((base14?.x ?? 0) + textWidth(LETTERHEAD.email, 8.5)).toBeCloseTo(539, 3);
  });

  test("wraps a running header at the face's widths, line for line as the same text wraps in the footer", () => {
    const clause = "every person who ultimately owns or controls the party to this transfer";
    const words = [clause, clause, clause].join(", and ");
    const doc = documentOf([Note({ children: "Read this" })], { header: Text({ children: words }), footer: Text({ children: words }) });
    const banded = textsOf(doc).filter((node) => words.includes(node.text));
    const header = banded.filter((node) => node.y < 421).map((node) => node.text);
    const footer = banded.filter((node) => node.y >= 421).map((node) => node.text);

    expect(footer.length).toBeGreaterThan(1);
    expect(header).toEqual(footer);
  });

  test("refuses an uncovered glyph in the letterhead, which no form component drew", async () => {
    const doc = documentOf([Note({ children: "Read this" })], { letterhead: { ...LETTERHEAD, name: "Zürich Attorneys" } });
    const refused = await errorOf(doc, DEFAULTED);

    expect(refused.kind).toBe("encoding");
    expect(refused.message).toContain("oswald");
  });

  test("refuses an uncovered glyph in the title, which no form component drew either", async () => {
    const refused = await errorOf(documentOf([Note({ children: "Read this" })], { title: "Zürich" }), DEFAULTED);

    expect(refused.kind).toBe("encoding");
    expect(refused.message).toContain("oswald");
  });
});

describe("the base-14 pair a defaulted document does not carry", () => {
  test("declares neither Helvetica nor Helvetica-Bold, and names only embedded resources", async () => {
    const file = await streamOf(documentOf([Heading({ children: "Declaring party" }), Note({ children: "Read this" })]));

    expect(file).not.toContain("/BaseFont /Helvetica");
    expect(file).not.toContain("/BaseFont /Helvetica-Bold");
    expect(declaredOf(file).every((resource) => resource.startsWith("E"))).toBe(true);
    expect(declaredOf(file).length).toBe(2);
  });

  test("still numbers every object once, with each reference and each xref offset resolving", async () => {
    const file = await streamOf(documentOf([Heading({ children: "Declaring party" }), Note({ children: "Read this" })]));
    const bodies = new Map([...file.matchAll(/(\d+) 0 obj\n([\S\s]*?)\nendobj/g)].map((found) => [Number(found[1]), found[2] ?? ""]));
    const dictionaries = [...bodies.values()].filter((body) => !body.includes("\nstream\n"));
    const trailer = file.slice(file.lastIndexOf("trailer"));
    const named = [...[...dictionaries, trailer].join(" ").matchAll(/(\d+) 0 R/g)].map((found) => Number(found[1]));

    expect(named.filter((id) => !bodies.has(id))).toEqual([]);
    expect(Number(/\/Size (\d+)/.exec(trailer)?.[1])).toBe(bodies.size + 1);

    const offsets = [...file.matchAll(/^(\d{10}) 00000 n $/gm)].map((found) => Number(found[1]));
    expect(offsets.length).toBe(bodies.size);
    expect(offsets.filter((offset, index) => !file.startsWith(`${index + 1} 0 obj`, offset))).toEqual([]);

    const tree = [...bodies.values()].find((body) => body.startsWith("<< /Type /Pages"));
    const kids = [...(/\/Kids \[([^\]]*)\]/.exec(tree ?? "")?.[1] ?? "").matchAll(/(\d+) 0 R/g)].map((found) => Number(found[1]));

    expect(kids.length).toBe(1);
    expect(kids.map((id) => (bodies.get(id) ?? "").startsWith("<< /Type /Page "))).toEqual([true]);
    const contents = kids.map((id) => Number(/\/Contents (\d+) 0 R/.exec(bodies.get(id) ?? "")?.[1]));
    expect(contents.map((id) => (bodies.get(id) ?? "").includes("\nstream\n"))).toEqual([true]);
  });

  test("keeps the pair for a document that supplies fonts and names no default", async () => {
    const file = await streamOf(plain, { fonts: FONTS, compress: false, tagged: false });

    expect(file).toContain("/BaseFont /Helvetica-Bold");
    expect(declaredOf(file)).toContain("F1");
    expect(declaredOf(file)).toContain("F2");
  });

  test("keeps the pair for a defaulted document whose own-face run falls back to it", async () => {
    const own = documentOf([Stack({ children: [Text({ children: "Zürich", font: fixedRegular })] })]);
    const file = await streamOf(own);

    expect(file).toContain("/BaseFont /Helvetica");
    expect(declaredOf(file)).toContain("F1");
    expect(declaredOf(file)).toContain("F2");
  });
});
