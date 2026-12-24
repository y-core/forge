import { describe, expect, test } from "bun:test";

import { Divider, KeepTogether, PageBreak, Row, Spacer, Stack, Text } from "./components";
import { conformPdf } from "./conform/conform.fixture";
import { createCursor } from "./cursor";
import { place } from "./elements";
import { OptionGroup, TickList } from "./form";
import { MARGIN, PAGE_WIDTH } from "./geometry";
import { Image, Panel, Path } from "./graphics";
import { Link } from "./link";
import { createPdfPen } from "./path";
import { createPdfRenderer } from "./renderer";
import { Table } from "./table";
import { openPdfElement } from "./tree";
import type { PdfBox, PdfDocument, PdfElement, PdfImage, PdfLink, PdfPage } from "./types";

const MEASURE: PdfBox = { x: MARGIN, width: PAGE_WIDTH - MARGIN * 2, height: 700 };

function pagesOf(element: PdfElement, box: PdfBox = MEASURE): PdfPage[] {
  const cursor = createCursor(undefined);
  cursor.newPage();
  place(cursor, element, box);
  return cursor.pages;
}

function linksOf(element: PdfElement, box?: PdfBox): PdfLink[] {
  return pagesOf(element, box).flatMap((page) => page.links ?? []);
}

describe("Link", () => {
  const wrapped = (to: PdfLink["target"]): PdfElement => Link({ to, children: [Text({ children: "The full terms" })] });

  test("sets the run it wraps, and places an annotation over where that run landed", () => {
    const [page] = pagesOf(wrapped({ uri: "https://example.org/terms" }));
    expect((page?.nodes ?? []).filter((node) => node.kind === "text").map((node) => node.run)).toEqual(["The full terms"]);
    expect(page?.links).toHaveLength(1);
  });

  test("covers the width of its box, and the height the run it wraps advanced by", () => {
    const [link] = linksOf(wrapped({ uri: "https://example.org" }));
    const advance = openPdfElement(Text({ children: "The full terms" })).measure(MEASURE.width).height;
    expect(link).toMatchObject({ x: MEASURE.x, width: MEASURE.width, height: advance });
  });

  test("covers each line of a run it wraps onto two lines with its own annotation, stacked one advance apart", () => {
    const narrow: PdfBox = { ...MEASURE, width: 60 };
    const text = openPdfElement(Text({ children: "The full terms" }));
    const [first, second] = text.fragments(narrow).map((fragment) => fragment.advance);
    const links = linksOf(wrapped({ uri: "https://example.org" }), narrow);
    expect(text.measure(narrow.width).height).toBe((first ?? 0) + (second ?? 0));
    expect(links.map(({ y, height }) => ({ y, height }))).toEqual([
      { y: links[0]?.y, height: first },
      { y: (links[0]?.y ?? 0) + (first ?? 0), height: second },
    ]);
  });

  test("carries the destination it was given, whichever kind it is", () => {
    expect(linksOf(wrapped({ page: 2 }))[0]?.target).toEqual({ page: 2 });
    expect(linksOf(wrapped({ uri: "mailto:a@b.example" }))[0]?.target).toEqual({ uri: "mailto:a@b.example" });
  });

  test("tags what it wraps as a link, which is what puts it in the structure tree as one", () => {
    const [page] = pagesOf(wrapped({ uri: "https://example.org" }));
    expect((page?.nodes ?? []).every((node) => node.tag === "link")).toBe(true);
  });

  test("declares the children it wraps, so a drawing inside it is still reachable by an audit", () => {
    const inside = Text({ children: "The full terms" });
    expect(openPdfElement(Link({ to: { uri: "https://example.org" }, children: [inside] })).children).toEqual([inside]);
  });

  test("a link inside a link binds each run to its own annotation, not to the other's", () => {
    const inner = Link({ to: { uri: "https://example.org/inner" }, children: [Text({ children: "inner" })] });
    const outer = Link({ to: { uri: "https://example.org/outer" }, children: [Text({ children: "outer" })] });
    const [page] = pagesOf(Link({ to: { uri: "https://example.org/wrapper" }, children: [outer, inner] }));
    const links = page?.links ?? [];
    const texts = (page?.nodes ?? []).filter((node) => node.kind === "text");
    for (const node of texts) {
      expect(links[node.link ?? -1]?.target).toEqual({ uri: `https://example.org/${node.run}` });
    }
  });

  test("covers a whole table row with one area on a cursor that was not asked for an area a cell", () => {
    const row = Table({ rows: [[Text({ children: "one" }), Text({ children: "two" })]] });
    expect(linksOf(Link({ to: { page: 0 }, children: [row] }))).toHaveLength(1);
  });

  test("a run that breaks across pages is activated on each, where that piece actually landed", () => {
    const long = Array.from({ length: 1200 }, (_word, at) => `word${at}`).join(" ");
    const pages = pagesOf(Link({ to: { uri: "https://example.org" }, children: [Text({ children: long })] }));
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.every((page) => (page.links ?? []).length > 0)).toBe(true);
  });
});

describe("a link annotation is reachable from the tree and printable by PDF/A", () => {
  const LINKED: PdfDocument = {
    title: "Declaration",
    content: [Link({ to: { uri: "https://example.test/terms" }, children: [Text({ children: "the terms of this declaration" })] })],
  };

  async function taggedText(doc: PdfDocument): Promise<string> {
    const rendered = await createPdfRenderer({ tagged: true, compress: false }).render(doc);
    if (!rendered.ok) throw new Error(rendered.error.message);
    return new TextDecoder("latin1").decode(rendered.data);
  }

  test("sets Print and clears Hidden, Invisible and NoView", async () => {
    expect(await taggedText(LINKED)).toContain("/F 4");
  });

  test("carries the link's own words, which is where a reader tabbing to it is told what it is", async () => {
    expect(await taggedText(LINKED)).toContain("/Contents (the terms of this declaration)");
  });

  test("names its own key, and that key resolves through the parent tree to its own element", async () => {
    const text = await taggedText(LINKED);
    const key = Number(/\/StructParent (\d+)/.exec(text)?.[1]);
    expect(key).toBeGreaterThanOrEqual(1);
    const nums = /\/Nums \[([\S\s]*?)\] >>/.exec(text)?.[1] ?? "";
    const element = Number(new RegExp(String.raw`\] ${key} (\d+) 0 R`).exec(nums)?.[1]);
    const bodies = new Map([...text.matchAll(/(\d+) 0 obj\n([\S\s]*?)\nendobj/g)].map((found) => [Number(found[1]), found[2] ?? ""]));
    expect(bodies.get(element)).toContain("/S /Link");
  });

  test("declares a next key past every key it issued, and puts tab order on the structure", async () => {
    const text = await taggedText(LINKED);
    const next = Number(/\/ParentTreeNextKey (\d+)/.exec(text)?.[1]);
    const keys = [...text.matchAll(/\/StructParents? (\d+)/g)].map((found) => Number(found[1]));
    expect(Math.max(...keys)).toBeLessThan(next);
    expect(text).toContain("/Tabs /S");
  });

  test("a link broken across two pages gives two annotations with distinct keys", async () => {
    const long = "the terms of this declaration and every schedule annexed to it ".repeat(12);
    const text = await taggedText({
      title: "Declaration",
      content: [
        ...Array.from({ length: 44 }, () => Text({ children: "A line of the declaration." })),
        Link({ to: { uri: "https://example.test/terms" }, children: [Text({ children: long })] }),
      ],
    });
    const keys = [...text.matchAll(/\/StructParent (\d+)/g)].map((found) => Number(found[1]));
    expect(keys.length).toBeGreaterThan(1);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("a link that wraps no words takes no other link's words", () => {
  const commands = createPdfPen().move(0, 0).line(40, 0).close().commands();

  async function bothLinks(first: "drawing" | "words"): Promise<string> {
    const drawing = Link({ to: { uri: "https://example.org/mark" }, children: [Path({ commands, height: 20, stroke: [0, 0, 0] })] });
    const words = Link({ to: { uri: "https://example.org/terms" }, children: [Text({ children: "Terms of use" })] });
    const rendered = await createPdfRenderer({ tagged: true, compress: false }).render({
      title: "Declaration",
      content: first === "drawing" ? [drawing, words] : [words, drawing],
    });
    if (!rendered.ok) throw new Error(rendered.error.message);
    return new TextDecoder("latin1").decode(rendered.data);
  }

  test("gives each annotation its own words or none, in either order", async () => {
    for (const first of ["drawing", "words"] as const) {
      const text = await bothLinks(first);
      const annots = [...text.matchAll(/<< \/Type \/Annot[^\n]*/g)].map((found) => found[0]);
      expect(annots).toHaveLength(2);
      const mark = annots.find((annot) => annot.includes("/mark")) ?? "";
      const terms = annots.find((annot) => annot.includes("/terms")) ?? "";
      expect(mark).not.toContain("/Contents");
      expect(terms).toContain("/Contents (Terms of use)");
    }
  });

  test("resolves every key it issued through /Nums, whether or not the drawing is described", async () => {
    for (const first of ["drawing", "words"] as const) {
      const text = await bothLinks(first);
      const nums = /\/Nums \[([\S\s]*?)\] >>/.exec(text)?.[1] ?? "";
      const bodies = new Map([...text.matchAll(/(\d+) 0 obj\n([\S\s]*?)\nendobj/g)].map((found) => [Number(found[1]), found[2] ?? ""]));
      const keys = [...text.matchAll(/\/StructParent (\d+)/g)].map((found) => Number(found[1]));
      expect(new Set(keys).size).toBe(keys.length);
      for (const key of keys) {
        const element = Number(new RegExp(String.raw`(?:\]|R) ${key} (\d+) 0 R`).exec(nums)?.[1]);
        expect(bodies.get(element)).toContain("/S /Link");
      }
    }
  });
});

describe("a tagged document's link areas each belong to a /Link element", () => {
  const text = (run: string): PdfElement => Text({ children: run });
  const link = (...children: PdfElement[]): PdfElement => Link({ to: { uri: "https://example.org/terms" }, children });
  const ticks = (): PdfElement =>
    TickList({
      items: [
        { label: "Yes", mark: "ticked" },
        { label: "No", mark: "empty" },
      ],
    });
  const options = (): PdfElement => OptionGroup({ label: "Agreed?", options: [{ label: "Yes", mark: "ticked" }] });
  const commands = createPdfPen().move(0, 0).line(40, 0).close().commands();
  // One zlib stored block holding a filter byte and one black sample.
  const deflated = new Uint8Array([0x78, 0x01, 0x01, 0x02, 0x00, 0xfd, 0xff, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]);
  const PIXEL: PdfImage = { width: 1, height: 1, bytes: deflated, bitsPerComponent: 8, colorSpace: "/DeviceGray", filter: "FlateDecode" };
  const mark = (alt: string): PdfElement => Path({ commands, height: 20, alt, stroke: [0, 0, 0] });
  const pieces = (): PdfElement[] => [text("before"), mark("The mark"), text("after")];
  const described = (): PdfElement => Row({ children: pieces() });
  const broken = (): PdfElement[] => [text("one"), PageBreak(), text("two")];

  const render = (content: PdfElement[], tagged = true) => createPdfRenderer({ tagged, compress: false }).render({ title: "Declaration", content });
  const annotsOf = (bytes: Uint8Array): number => new TextDecoder("latin1").decode(bytes).split("/Subtype /Link").length - 1;

  const linked: { shape: string; content: () => PdfElement[]; areas: number }[] = [
    { shape: "text", content: () => [link(text("terms"))], areas: 1 },
    { shape: "a drawing with no words", content: () => [link(Path({ commands, height: 20, stroke: [0, 0, 0] }))], areas: 1 },
    { shape: "text and a Spacer", content: () => [link(text("terms"), Spacer({ height: 9 }))], areas: 1 },
    { shape: "a Spacer and then text", content: () => [link(Spacer({ height: 9 }), text("terms"))], areas: 1 },
    { shape: "a Stack with a gap", content: () => [link(Stack({ gap: 5, children: [text("one"), text("two")] }))], areas: 2 },
    { shape: "text and a Link of its own", content: () => [link(text("outer"), link(text("inner")))], areas: 2 },
    { shape: "a Row", content: () => [link(Row({ children: [text("one"), text("two")] }))], areas: 1 },
    { shape: "a Table", content: () => [link(Table({ header: [text("Term")], rows: [[text("one")], [text("two")]] }))], areas: 3 },
    { shape: "text and a TickList", content: () => [link(text("terms"), ticks())], areas: 1 },
    { shape: "an OptionGroup, whose question is outside its list", content: () => [link(options())], areas: 1 },
    { shape: "text, beside a Link of its own in a Table cell", content: () => [Table({ rows: [[link(text("one")), text("two")]] })], areas: 1 },
    { shape: "text and an empty Text", content: () => [link(text("terms"), text(""))], areas: 1 },
    { shape: "a Table row with an empty last cell", content: () => [link(Table({ rows: [[text("terms"), text("")]] }))], areas: 1 },
    { shape: "a stroked Panel of text", content: () => [link(Panel({ stroke: [0, 0, 0], children: text("terms") }))], areas: 1 },
    { shape: "a Row of text, a described drawing and text", content: () => [link(described())], areas: 1 },
    { shape: "a KeepTogether of text, a described drawing and text", content: () => [link(KeepTogether({ children: pieces() }))], areas: 1 },
    { shape: "a Panel of text, a described drawing and text", content: () => [link(Panel({ children: pieces() }))], areas: 1 },
    { shape: "a Row of two described drawings", content: () => [link(Row({ children: [mark("one"), mark("two")] }))], areas: 1 },
    {
      shape: "a Row of text, a described drawing and one with no alt",
      content: () => [link(Row({ children: [text("a"), mark("The mark"), Path({ commands, height: 20, stroke: [0, 0, 0] })] }))],
      areas: 1,
    },
    {
      shape: "a Row of text, a Link of its own and a drawing with no alt",
      content: () => [link(Row({ children: [text("a"), link(text("b")), Path({ commands, height: 20, stroke: [0, 0, 0] })] }))],
      areas: 2,
    },
    {
      shape: "a Row of text around a Link of its own",
      content: () => [link(Row({ children: [text("a"), link(text("b")), text("c")] }))],
      areas: 2,
    },
    { shape: "a Row that opens with a Link of its own", content: () => [link(Row({ children: [link(text("in")), text("out")] }))], areas: 2 },
    { shape: "a Table row of two cells", content: () => [link(Table({ rows: [[text("one"), text("two")]] }))], areas: 2 },
    {
      shape: "a Table with a header, one cell holding a Link of its own",
      content: () => [link(Table({ header: [text("a"), text("b")], rows: [[link(text("one")), text("two")]] }))],
      areas: 4,
    },
    { shape: "a Table cell holding text and a described drawing", content: () => [link(Table({ rows: [[described(), text("two")]] }))], areas: 2 },
    {
      shape: "a Table in a Table cell",
      content: () => [link(Table({ rows: [[Table({ rows: [[text("a"), text("b")]] }), text("c")]] }))],
      areas: 3,
    },
    { shape: "a KeepTogether broken by a PageBreak", content: () => [text("x"), link(KeepTogether({ children: broken() }))], areas: 2 },
    { shape: "a Panel broken by a PageBreak", content: () => [text("x"), link(Panel({ children: broken() }))], areas: 2 },
    { shape: "a drawing one point tall", content: () => [link(Path({ commands, height: 1, stroke: [0, 0, 0] }))], areas: 1 },
    { shape: "an image, which sets no ink", content: () => [link(Image({ image: PIXEL, width: 10 }))], areas: 1 },
    { shape: "nothing", content: () => [link()], areas: 0 },
  ];

  for (const { shape, content, areas } of linked) {
    test(`a Link around ${shape} gives ${areas} area(s), each answered by its element`, async () => {
      const rendered = await render(content());
      if (!rendered.ok) throw new Error(rendered.error.message);
      expect(await conformPdf(rendered.data)).toEqual([]);
      expect(annotsOf(rendered.data)).toBe(areas);
    });
  }

  const unlinked: { shape: string; content: () => PdfElement[] }[] = [
    { shape: "only a Spacer", content: () => [link(Spacer({ height: 9 }))] },
    { shape: "only another Link", content: () => [link(link(text("terms")))] },
    { shape: "only an empty Row", content: () => [link(Row({ children: [] }))] },
    { shape: "only an empty Text", content: () => [link(text(""))] },
    { shape: "only blank lines", content: () => [link(text(" \n "))] },
    { shape: "only a Table cell with no words", content: () => [link(Table({ rows: [[text("")]] }))] },
    { shape: "only a drawing with no height", content: () => [link(Path({ commands, height: 0, stroke: [0, 0, 0] }))] },
    { shape: "only a Divider, whose area has no height", content: () => [link(Divider())] },
    { shape: "a Row of only a Divider and a Spacer", content: () => [link(Row({ children: [Divider(), Spacer({ height: 9 })] }))] },
    { shape: "a Row of only a Divider and blank text", content: () => [link(Row({ children: [Divider(), text(" ")] }))] },
    {
      shape: "a KeepTogether of only a Divider and a Spacer",
      content: () => [link(KeepTogether({ children: [Divider(), Spacer({ height: 9 })] }))],
    },
    { shape: "a stroked Panel of only a Spacer", content: () => [link(Panel({ stroke: [0, 0, 0], children: Spacer({ height: 9 }) }))] },
    { shape: "a stroked Panel of only another Link", content: () => [link(Panel({ stroke: [0, 0, 0], children: link(text("terms")) }))] },
    { shape: "only a TickList", content: () => [link(ticks())] },
    { shape: "only a Spacer, beside a Link to the same target that holds text", content: () => [link(text("terms")), link(Spacer({ height: 9 }))] },
  ];

  for (const { shape, content } of unlinked) {
    test(`a Link around ${shape} is refused by name, and rendered as before when the document is not tagged`, async () => {
      expect(await render(content())).toEqual({
        ok: false,
        error: {
          kind: "link",
          message:
            "the Link to `https://example.org/terms` wraps nothing a tagged document can mark as a link — wrap text or a drawing outside any list or inner Link, or set tagged: false",
        },
      });
      const plain = await render(content(), false);
      expect(plain.ok && annotsOf(plain.data) > 0).toBe(true);
    });
  }

  test("what a dropped area covered is no /Link element, and its list items keep their marks as /Lbl", async () => {
    const typesOf = async (content: PdfElement[]): Promise<string[]> => {
      const rendered = await render(content);
      if (!rendered.ok) throw new Error(rendered.error.message);
      return [...new TextDecoder("latin1").decode(rendered.data).matchAll(/\/StructElem \/S \/(\w+)/g)].map((found) => found[1] ?? "");
    };
    expect((await typesOf([link(text("terms"), text(""), Divider())])).filter((type) => type === "Link")).toHaveLength(1);
    expect((await typesOf([link(text("terms"), ticks())])).filter((type) => /^L(bl|Body)$/.test(type))).toEqual(["Lbl", "LBody", "Lbl", "LBody"]);
  });

  const written = async (content: PdfElement[], tagged = true): Promise<string> => {
    const rendered = await render(content, tagged);
    if (!rendered.ok) throw new Error(rendered.error.message);
    return new TextDecoder("latin1").decode(rendered.data);
  };
  const contentsOf = (file: string): string[] => [...file.matchAll(/\/Contents \((\w[^)]*)\)/g)].map((found) => found[1] ?? "");
  const rectsIn = (file: string): number[][] => [...file.matchAll(/\/Rect \[([^\]]*)\]/g)].map((found) => (found[1] ?? "").split(" ").map(Number));

  test("an area a page break ends reaches its lowest line, though a later child of its Row starts above it", async () => {
    const tall = text("1\n2\n3\n4");
    const row = Row({ children: [tall, Stack({ children: [text("one"), PageBreak(), text("two")] })] });
    const [first] = rectsIn(await written([link(row)]));
    expect((first?.[3] ?? 0) - (first?.[1] ?? 0)).toBe(52);
  });

  test("a render past its page ceiling is refused for that, not for a Link whose words were never laid out", async () => {
    const content = [text("x"), link(KeepTogether({ children: [Spacer({ height: 9 }), PageBreak(), text("terms")] }))];
    const rendered = await createPdfRenderer({ tagged: true, maxPages: 1 }).render({ title: "Declaration", content });
    expect(rendered.ok ? null : rendered.error.kind).toBe("max-pages");
  });

  test("one area over several pieces is one /Link holding each in order, a described drawing as a /Figure inside it", async () => {
    const file = await written([link(described())]);
    const links = [...file.matchAll(/<< \/Type \/StructElem \/S \/Link [^\n]*/g)].map((found) => found[0]);
    const unnumbered = (body: string | undefined): string => (body ?? "").replaceAll(/\d+ 0 R/g, "REF");
    expect(links.map(unnumbered)).toEqual(["<< /Type /StructElem /S /Link /P REF /Pg REF /K [1 REF 3 << /Type /OBJR /Obj REF >>] >>"]);
    const figure = /\/K \[1 (\d+) 0 R/.exec(links[0] ?? "")?.[1];
    const drawn = new RegExp(String.raw`\n${figure} 0 obj\n([^\n]*)`).exec(file)?.[1];
    expect(unnumbered(drawn)).toBe("<< /Type /StructElem /S /Figure /P REF /Pg REF /K 2 /Alt (The mark) >>");
    expect(contentsOf(file)).toEqual(["before after"]);
  });

  test("each cell of a linked Table row has an area as wide as its column and as tall as its row", async () => {
    const table = (): PdfElement => Table({ tracks: [{ points: 100 }, { points: 150 }], gap: 10, rows: [[text("one"), text("a\nb")]] });
    const [whole] = rectsIn(await written([link(table())], false));
    const [left, , right, top] = whole ?? [];
    const bottom = whole?.[1];
    expect(left).toBe(MARGIN);
    expect(right).toBe(PAGE_WIDTH - MARGIN);
    const file = await written([link(table())]);
    expect(rectsIn(file)).toEqual([
      [MARGIN, bottom ?? 0, MARGIN + 100, top ?? 0],
      [MARGIN + 110, bottom ?? 0, MARGIN + 260, top ?? 0],
    ]);
    expect(contentsOf(file)).toEqual(["one", "a b"]);
  });

  test("a linked Table row that splits across pages keeps each piece's area inside its own column", async () => {
    const long = Array.from({ length: 900 }, (_word, at) => `word${at}`).join(" ");
    const rects = rectsIn(await written([link(Table({ tracks: [{ points: 100 }, { points: 150 }], rows: [[text("one"), text(long)]] }))]));
    expect(rects.length).toBeGreaterThan(60);
    expect(new Set(rects.map(([left, , right]) => `${left} ${right}`))).toEqual(
      new Set([`${MARGIN} ${MARGIN + 100}`, `${MARGIN + 100} ${MARGIN + 250}`]),
    );
  });

  test("an untagged document keeps one area over a whole table row, and over a whole container", async () => {
    const [alone] = rectsIn(await written([link(text("one"))], false));
    for (const content of [Table({ rows: [[text("one"), text("two")]] }), Row({ children: [text("one"), text("two")] })]) {
      expect(rectsIn(await written([link(content)], false))).toEqual([alone ?? []]);
    }
  });

  test("words after a page break inside a linked container keep their own target, not the next Link's", async () => {
    for (const tagged of [true, false]) {
      const file = await written(
        [text("first"), link(KeepTogether({ children: broken() })), Link({ to: { uri: "https://example.org/next" }, children: [text("three")] })],
        tagged,
      );
      const annots = [...file.matchAll(/\/Contents \((\w+)\) \/A << \/S \/URI \/URI \(([^)]*)\)/g)].map((found) => [found[1], found[2]]);
      expect(annots).toEqual([
        ["one", "https://example.org/terms"],
        ["two", "https://example.org/terms"],
        ["three", "https://example.org/next"],
      ]);
      const [one, two, three] = rectsIn(file);
      expect([one, two, three].every((rect) => (rect?.[3] ?? 0) - (rect?.[1] ?? 0) === 13)).toBe(true);
      expect(two?.[1]).toBe(three?.[3]);
    }
  });

  test("a header drawn by a page break inside a linked container is no part of the link", async () => {
    const rendered = await createPdfRenderer({ tagged: true, compress: false }).render({
      title: "Declaration",
      header: text("HEAD"),
      content: [text("first"), link(KeepTogether({ children: broken() }))],
    });
    if (!rendered.ok) throw new Error(rendered.error.message);
    expect(await conformPdf(rendered.data)).toEqual([]);
    expect(contentsOf(new TextDecoder("latin1").decode(rendered.data))).toEqual(["one", "two"]);
  });

  test("a container that never breaks is one area, its space and an inner Link included", async () => {
    const rectsOf = async (content: PdfElement[]): Promise<number[][]> => {
      const rendered = await render(content);
      if (!rendered.ok) throw new Error(rendered.error.message);
      return [...new TextDecoder("latin1").decode(rendered.data).matchAll(/\/Rect \[([^\]]*)\]/g)].map((found) =>
        (found[1] ?? "").split(" ").map(Number),
      );
    };
    const [alone] = await rectsOf([link(text("terms"))]);
    const [kept] = await rectsOf([link(KeepTogether({ children: [text("terms"), Spacer({ height: 100 })] }))]);
    expect((alone?.[1] ?? 0) - (kept?.[1] ?? 0)).toBe(100);
    const [outer, inner] = await rectsOf([link(Row({ children: [text("one"), link(text("two"))] }))]);
    expect([(outer?.[0] ?? 0) < (inner?.[0] ?? 0), outer?.[2]]).toEqual([true, inner?.[2]]);
  });

  test("a kept link's area keeps its place and target when an earlier one on its page is dropped", async () => {
    const rendered = await render([
      link(text("first"), Spacer({ height: 9 })),
      Link({ to: { uri: "https://example.org/second" }, children: [text("second")] }),
    ]);
    if (!rendered.ok) throw new Error(rendered.error.message);
    const annots = [...new TextDecoder("latin1").decode(rendered.data).matchAll(/\/Contents \((\w+)\) \/A << \/S \/URI \/URI \(([^)]*)\)/g)];
    expect(annots.map((found) => [found[1], found[2]])).toEqual([
      ["first", "https://example.org/terms"],
      ["second", "https://example.org/second"],
    ]);
  });
});
