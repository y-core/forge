import { describe, expect, test } from "bun:test";

import { Stack, PageBreak, PageNumber, Text } from "./components";
import { Field, Heading } from "./form";
import { BLANK_LEAD, LINE, VALUE_SIZE } from "./geometry";
import { DEFAULT_PDF_MAX_PAGES } from "./limits";
import { Link } from "./link";
import { computePdfContentBox, resolvePdfPage } from "./page";
import { paginateWithin } from "./paginate";
import { createPdfRenderer } from "./renderer";
import { markedRuns, structureElements } from "./structure";
import { textWidth } from "./text";
import { openPdfElement } from "./tree";
import type { PdfContent, PdfDocument, PdfElement, PdfNode } from "./types";
import { operatorsFor } from "./writer/content-stream";

const paper = resolvePdfPage();
const fixedContent = computePdfContentBox(paper);
const decoder = new TextDecoder("latin1");

function rows(count: number): PdfElement[] {
  return Array.from({ length: count }, () => Field({ fields: [{ label: "Surname", value: "Du Toit" }] }));
}

function runsOf(nodes: readonly PdfNode[]): string[] {
  return nodes.filter((node) => node.kind === "text").map((node) => node.run);
}

function documentOf(over: Partial<PdfDocument>, content: PdfContent = rows(60)): PdfDocument {
  return { title: "Declaration", content, ...over };
}

describe("a band is laid out once and repeated on every page", () => {
  test("a header appears on every page a long document reaches", () => {
    const pages = paginateWithin(documentOf({ header: Text({ children: "Confidential" }) })).pages;
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect(runsOf(page.nodes)).toContain("Confidential");
  });

  test("a footer appears on every page, including the last", () => {
    const pages = paginateWithin(documentOf({ footer: Text({ children: "Page footer" }) })).pages;
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect(runsOf(page.nodes)).toContain("Page footer");
  });

  test("a band sits outside the flowing content, so content stops above the footer", () => {
    const withFooter = paginateWithin(documentOf({ footer: Text({ children: "f" }) })).pages;
    const without = paginateWithin(documentOf({})).pages;
    const lowestLabel = (pages: ReturnType<typeof paginateWithin>["pages"]): number =>
      Math.max(
        ...pages.flatMap((page) =>
          page.nodes
            .filter((node) => node.kind === "text")
            .filter((node) => node.tag === "label")
            .map((node) => node.y),
        ),
      );
    expect(lowestLabel(withFooter)).toBeLessThan(lowestLabel(without));
  });

  for (const { gap, called } of [
    { gap: 0.1, called: "a tenth of a point" },
    { gap: 72 / 25.4, called: "a millimeter" },
  ]) {
    test(`a five-line footer whose gap is ${called} keeps every line on every page`, () => {
      const lines = ["one", "two", "three", "four", "five"];
      const footer = Stack({ gap, children: lines.map((line) => Text({ children: `footer ${line}` })) });
      const pages = paginateWithin(documentOf({ footer })).pages;
      expect(pages.length).toBeGreaterThan(1);
      for (const page of pages)
        expect(runsOf(page.nodes).filter((run) => run.startsWith("footer "))).toEqual(lines.map((line) => `footer ${line}`));
    });
  }

  test("a document with no bands is unchanged by the feature", () => {
    expect(paginateWithin(documentOf({})).pages).toHaveLength(paginateWithin(documentOf({ header: null, footer: null })).pages.length);
  });
});

describe("PageNumber is a placeholder the writer substitutes", () => {
  const doc = documentOf({ footer: Stack({ children: [PageNumber()] }) }, [...rows(4), PageBreak(), ...rows(4)]);

  test("carries no page number of its own in the display list", () => {
    const [first] = paginateWithin(doc).pages;
    const node = (first?.nodes ?? []).find((one) => one.kind === "text" && one.placeholder === "page-number");
    expect(node).toBeDefined();
    expect(node?.kind === "text" ? node.run : "").toBe("0".repeat(String(DEFAULT_PDF_MAX_PAGES).length));
  });

  test("renders each page's own number as the writer emits it", () => {
    const node = paginateWithin(doc).pages[0]?.nodes.find((one) => one.kind === "text" && one.placeholder === "page-number");
    expect(node).toBeDefined();
    if (node === undefined) return;
    expect(operatorsFor(node, paper.height, { index: 0, count: 2 })).toContain("(1) Tj");
    expect(operatorsFor(node, paper.height, { index: 1, count: 2 })).toContain("(2) Tj");
  });

  test("renders the document's page count where `total` asks for it", () => {
    const node = paginateWithin(documentOf({ footer: PageNumber({ total: true }) })).pages[0]?.nodes.find(
      (one) => one.kind === "text" && one.placeholder === "page-count",
    );
    expect(node).toBeDefined();
    if (node === undefined) return;
    expect(operatorsFor(node, paper.height, { index: 0, count: 12 })).toContain("(12) Tj");
  });

  test("reserves the width of the widest number it could become, not of the one it currently shows", () => {
    const reserved = openPdfElement(PageNumber()).measure(fixedContent.width).preferred;
    expect(reserved).toBeCloseTo(textWidth("0".repeat(String(DEFAULT_PDF_MAX_PAGES).length), VALUE_SIZE), 9);
    expect(reserved).toBeGreaterThan(textWidth("1", VALUE_SIZE));
  });

  test("positions the substituted number the same whether it has one digit or two", () => {
    const element = PageNumber();
    const [node] = paginateWithin(documentOf({ footer: element }, rows(4))).pages.map((page) =>
      page.nodes.filter((one) => one.kind === "text").find((one) => one.placeholder === "page-number"),
    );
    expect(node).toBeDefined();
    if (node === undefined) return;
    expect(operatorsFor(node, paper.height, { index: 0, count: 9 })).toContain("(1) Tj");
    expect(operatorsFor(node, paper.height, { index: 9, count: 10 })).toContain("(10) Tj");
    const positionOf = (ops: string): string => (/Td/.exec(ops) === null ? "" : ops.slice(0, ops.indexOf(" Td")));
    expect(positionOf(operatorsFor(node, paper.height, { index: 0, count: 9 }))).toBe(
      positionOf(operatorsFor(node, paper.height, { index: 9, count: 10 })),
    );
  });

  test("reserves more room where the caller raised the ceiling", () => {
    expect(openPdfElement(PageNumber({ digits: 4 })).measure(fixedContent.width).preferred).toBeGreaterThan(
      openPdfElement(PageNumber({ digits: 2 })).measure(fixedContent.width).preferred,
    );
  });

  test("numbers a rendered document from single into double digits", async () => {
    const rendered = await createPdfRenderer({ compress: false }).render(documentOf({ footer: PageNumber() }, rows(400)));
    expect(rendered.ok).toBe(true);
    if (!rendered.ok) return;
    const out = decoder.decode(rendered.data);
    const count = Number(/\/Count (\d+)/.exec(out)?.[1]);
    expect(count).toBeGreaterThan(9);
    expect(out).toContain("(9) Tj");
    expect(out).toContain("(10) Tj");
  });
});

describe("a letterhead document breaks where the content box actually ends", () => {
  const MARK = { name: "Meridian", tagline: "Practice", email: "a@b.example", phone: "+27 21 555 0143" };

  function lowestLabelOnAFullPage(doc: PdfDocument): number {
    const pages = paginateWithin(doc).pages;
    expect(pages.length).toBeGreaterThan(1);
    const full = pages.slice(0, -1);
    return Math.max(
      ...full.flatMap((page) =>
        page.nodes
          .filter((node) => node.kind === "text")
          .filter((node) => node.tag === "label")
          .map((node) => node.y),
      ),
    );
  }

  test("uses the whole page, rather than stopping a letterhead's height early", () => {
    const lowest = lowestLabelOnAFullPage(documentOf({ letterhead: MARK }, rows(200)));
    expect(fixedContent.bottom - lowest).toBeLessThan(LINE + BLANK_LEAD);
  });

  test("reaches the same depth with a letterhead as without one", () => {
    const withMark = lowestLabelOnAFullPage(documentOf({ letterhead: MARK }, rows(200)));
    const without = lowestLabelOnAFullPage(documentOf({}, rows(200)));
    expect(Math.abs(withMark - without)).toBeLessThanOrEqual(LINE);
  });

  test("gives up exactly the footer's room, and no more", () => {
    const footed = lowestLabelOnAFullPage(documentOf({ letterhead: MARK, footer: Text({ children: "f" }) }, rows(200)));
    expect(fixedContent.bottom - footed).toBeLessThan(LINE * 3);
    expect(footed).toBeLessThan(fixedContent.bottom);
  });
});

describe("page furniture is a pagination artifact, outside the reading order", () => {
  const BANDED = documentOf({ header: Text({ children: "Declaration of interest" }), footer: PageNumber({ total: true }) }, [
    Text({ children: "The undersigned declares the following." }),
    PageBreak(),
    Text({ children: "No further interest." }),
  ]);

  async function taggedText(doc: PdfDocument): Promise<string> {
    const rendered = await createPdfRenderer({ tagged: true, compress: false }).render(doc);
    if (!rendered.ok) throw new Error(rendered.error.message);
    return decoder.decode(rendered.data);
  }

  test("brackets a band's runs as pagination, which a bare BMC cannot express", async () => {
    expect(await taggedText(BANDED)).toContain("/Artifact << /Type /Pagination >> BDC");
  });

  test("keeps a rule a bare artifact, because decoration is not pagination", async () => {
    const text = await taggedText(documentOf({}, [Heading({ children: "Part A" }), Text({ children: "A line." })]));
    expect(text).toContain("/Artifact BMC");
    expect(text).not.toContain("/Type /Pagination");
  });

  test("gives a band's runs no structure element, so the page number is never announced", () => {
    const pages = paginateWithin(BANDED).pages;
    expect(pages.flatMap((page) => page.nodes.filter((node) => node.artifact !== undefined)).length).toBeGreaterThan(0);
    expect(structureElements(pages).some((element) => element.text?.includes("Page") === true)).toBe(false);
  });

  test("leaves the remaining MCIDs contiguous from zero on every page", () => {
    for (const page of paginateWithin(BANDED).pages) {
      const numbered = markedRuns(page)
        .filter((run) => run.type !== undefined)
        .map((run) => run.mcid);
      expect(numbered).toEqual(numbered.map((_id, at) => at));
    }
  });
});

describe("a link in a band is a link on every page", () => {
  const linked = (uri: string): PdfElement => Link({ to: { uri }, children: [Text({ children: "The practice" })] });

  for (const band of ["header", "footer"] as const) {
    test(`a ${band} link writes one annotation per page, over the words it wraps`, async () => {
      const doc = documentOf({ [band]: linked("https://band.test/") });
      const { pages } = paginateWithin(doc);
      expect(pages.length).toBeGreaterThan(1);
      for (const page of pages) {
        const words = page.nodes.find((node) => node.kind === "text" && node.run === "The practice");
        expect(page.links).toHaveLength(1);
        expect(words?.kind === "text" ? words.y : undefined).toBe((page.links?.[0]?.y ?? 0) + (page.links?.[0]?.height ?? 0));
      }
      const rendered = await createPdfRenderer({ compress: false }).render(doc);
      if (!rendered.ok) throw new Error(rendered.error.message);
      expect(decoder.decode(rendered.data).match(/\/URI \(https:\/\/band\.test\/\)/g)).toHaveLength(pages.length);
    });

    test(`a ${band} link outside LINK_SCHEMES is refused`, async () => {
      const rendered = await createPdfRenderer().render(documentOf({ [band]: linked("javascript:alert(1)") }));
      expect(rendered.ok ? undefined : rendered.error.kind).toBe("link");
    });
  }

  test("binds a footer link's words to the footer's own link, past the ones the content placed", () => {
    const [page] = paginateWithin(documentOf({ footer: linked("https://band.test/") }, linked("https://content.test/"))).pages;
    const targets = (page?.nodes ?? []).flatMap((node) => (node.link === undefined ? [] : [page?.links?.[node.link]?.target]));
    expect(targets).toEqual([{ uri: "https://content.test/" }, { uri: "https://band.test/" }]);
  });
});
