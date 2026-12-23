import { describe, expect, test } from "bun:test";

import { Stack } from "./components";
import { Field, Heading } from "./form";
import { outlineItems } from "./outline";
import { computePdfContentBox, resolvePdfPage } from "./page";
import { paginateWithin } from "./paginate";
import { structureTreeOf } from "./structure";
import type { Ink, PdfDocument, PdfElement, PdfLetterhead, PdfNode } from "./types";

const MARK: PdfLetterhead = { name: "Meridian", tagline: "Practice", email: "a@b.example", phone: "+27 21 555 0143" };

function runsOf(nodes: readonly PdfNode[]): string[] {
  return nodes.filter((node) => node.kind === "text").map((node) => node.run);
}

describe("front matter", () => {
  test("sets the title in capitals, ahead of everything else on the page", () => {
    const [page] = paginateWithin({ title: "Declaration of interest", content: [] }).pages;
    expect(runsOf(page?.nodes ?? [])[0]).toBe("DECLARATION OF INTEREST");
  });

  test("omits an intro and a subtitle the document does not carry", () => {
    const [bare] = paginateWithin({ title: "Declaration", content: [] }).pages;
    const [full] = paginateWithin({ title: "Declaration", intro: "Complete in ink.", subtitle: "Section 21", content: [] }).pages;
    expect(runsOf(full?.nodes ?? []).length).toBeGreaterThan(runsOf(bare?.nodes ?? []).length);
    expect(runsOf(full?.nodes ?? [])).toContain("Complete in ink.");
    expect(runsOf(full?.nodes ?? [])).toContain("Section 21");
  });

  test("an intro rendered with no palette emits no ink operator at all, rather than a muted one", () => {
    const [page] = paginateWithin({ title: "Declaration", intro: "Complete in ink.", content: [] }).pages;
    expect((page?.nodes ?? []).filter((node) => node.kind === "ink")).toEqual([]);
  });

  test("an intro takes the palette's ink where one names it, and resets the fill after itself", () => {
    const [page] = paginateWithin({ title: "Declaration", intro: "Complete in ink.", content: [] }, { intro: [0.3, 0.3, 0.4] }).pages;
    const inks = (page?.nodes ?? []).filter((node) => node.kind === "ink");
    expect(inks.map((node) => node.ink)).toEqual([
      [0.3, 0.3, 0.4],
      [0, 0, 0],
    ]);
  });
});

describe("front matter longer than a page", () => {
  const { bottom } = computePdfContentBox(resolvePdfPage());
  const words = Array.from({ length: 2400 }, (_value, at) => `WORD${at}`);
  const long = words.join(" ");
  const INTRO_INK: Ink = [0.3, 0.3, 0.4];

  for (const { part, doc } of [
    { part: "title", doc: { title: long, content: [] } },
    { part: "intro", doc: { title: "Declaration", intro: long, content: [] } },
    { part: "subtitle", doc: { title: "Declaration", subtitle: long, content: [] } },
  ]) {
    test(`carries a long ${part} onto the next page, keeping every word above the bottom margin`, () => {
      const { pages, overflow } = paginateWithin(doc);
      expect(overflow).toBeUndefined();
      expect(pages.length).toBeGreaterThan(1);
      const texts = pages.flatMap((page) => page.nodes.filter((node) => node.kind === "text"));
      const set = texts.flatMap((node) => node.run.split(" ")).filter((word) => word.startsWith("WORD"));
      expect(set).toEqual(words);
      expect(Math.max(...texts.map((node) => node.y))).toBeLessThanOrEqual(bottom);
    });
  }

  test("sets the intro's ink again on each page it continues onto, and closes it on each", () => {
    const { pages } = paginateWithin({ title: "Declaration", intro: long, content: [] }, { intro: INTRO_INK });
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      const intro = page.nodes.filter((node) => node.tag === "intro");
      expect(intro.flatMap((node) => (node.kind === "ink" ? [node.ink] : []))).toEqual([INTRO_INK, [0, 0, 0]]);
      expect([intro[0]?.kind, intro.at(-1)?.kind]).toEqual(["ink", "ink"]);
    }
  });

  test("keeps a subtitle that fits on one page together, so it stays one heading", () => {
    const subtitle = "first line\nsecond line";
    for (let count = 50; count < 80; count += 1) {
      const intro = Array.from({ length: count }, () => "word").join("\n");
      const { pages } = paginateWithin({ title: "Declaration", intro, subtitle, content: [] });
      const [title] = outlineItems(structureTreeOf(pages));
      expect(title?.children.map((item) => item.title)).toEqual(["first line second line"]);
    }
  });

  test("declares one heading for a title or a subtitle that spans pages", () => {
    const titled = outlineItems(structureTreeOf(paginateWithin({ title: long, content: [] }).pages));
    expect(titled.map((item) => [item.page, item.children.length])).toEqual([[0, 0]]);
    const [title] = outlineItems(structureTreeOf(paginateWithin({ title: "Declaration", subtitle: long, content: [] }).pages));
    expect(title?.children).toHaveLength(1);
  });

  test("moves the rule under the front matter to the next page rather than into the bottom margin", () => {
    const depthOf = (count: number): number[] => {
      const intro = Array.from({ length: count }, () => "word").join("\n");
      return paginateWithin({ title: "Declaration", intro, content: [] }).pages.flatMap((page) =>
        page.nodes.flatMap((node) =>
          node.tag === "rule" && node.kind === "path" ? node.commands.map((command) => ("y" in command ? command.y : 0)) : [],
        ),
      );
    };
    for (let count = 50; count < 80; count += 1) expect(Math.max(...depthOf(count))).toBeLessThanOrEqual(bottom);
  });

  test("answers overflow on a page too short for one line of the title", () => {
    const { overflow } = paginateWithin({ title: "Declaration", content: [] }, {}, resolvePdfPage({ points: [595, 122] }));
    expect(overflow).toMatchObject({ height: 18, room: 10 });
  });
});

describe("pagination", () => {
  function filled(rows: number): PdfElement[] {
    return Array.from({ length: rows }, () => Field({ fields: [{ label: "Surname", value: "Du Toit" }] }));
  }

  test("flows a document past the bottom margin onto a second page", () => {
    expect(paginateWithin({ title: "Declaration", content: filled(4) }).pages).toHaveLength(1);
    expect(paginateWithin({ title: "Declaration", content: filled(60) }).pages.length).toBeGreaterThan(1);
  });

  test("moves a section whole rather than orphaning its heading at the foot of a page", () => {
    const doc: PdfDocument = { title: "Declaration", content: [...filled(40), Heading({ children: "Part B" }), ...filled(6)] };
    const pages = paginateWithin(doc).pages;
    const headingPage = pages.findIndex((page) => runsOf(page.nodes).includes("PART B"));
    expect(runsOf(pages[headingPage]?.nodes ?? []).length).toBeGreaterThan(1);
  });

  test("breaks for a heading a container opens with, exactly as it does for a bare one", () => {
    const opener = [...filled(40), Stack({ children: [Heading({ children: "Part B" }), ...filled(6)] })];
    const bare = paginateWithin({ title: "Declaration", content: [...filled(40), Heading({ children: "Part B" }), ...filled(6)] }).pages;
    const wrapped = paginateWithin({ title: "Declaration", content: opener }).pages;
    const pageOf = (pages: readonly { nodes: readonly PdfNode[] }[]): number => pages.findIndex((page) => runsOf(page.nodes).includes("PART B"));
    expect(pageOf(wrapped)).toBe(pageOf(bare));
    expect(runsOf(wrapped[pageOf(wrapped)]?.nodes ?? []).length).toBeGreaterThan(1);
  });

  test("does not break for a container that opens with body copy, whatever it holds further down", () => {
    const inner = [Heading({ children: "Part B" }), ...filled(6)];
    const opener = paginateWithin({ title: "Declaration", content: [...filled(40), Stack({ children: inner })] }).pages;
    const body = paginateWithin({ title: "Declaration", content: [...filled(40), Stack({ children: [...filled(1), ...inner] })] }).pages;
    expect(runsOf(opener[0]?.nodes ?? [])).not.toContain("PART B");
    expect(runsOf(body[0]?.nodes ?? []).length).toBeGreaterThan(runsOf(opener[0]?.nodes ?? []).length);
  });

  test("repeats the letterhead at the head of every page it opens", () => {
    const pages = paginateWithin({ title: "Declaration", letterhead: MARK, content: filled(80) }).pages;
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect(runsOf(page.nodes)).toContain("Meridian");
  });
});

describe("a ceiling stops pages being built rather than counting them afterwards", () => {
  const runaway = (): PdfDocument => ({
    title: "Declaration",
    content: Array.from({ length: 4000 }, () => Field({ fields: [{ label: "Surname", value: "Du Toit" }] })),
  });

  test("builds the ceiling's pages and no more, and says it had further to go", () => {
    const within = paginateWithin(runaway(), undefined, undefined, undefined, undefined, 3);
    expect(within.over).toBe(true);
    expect(within.pages).toHaveLength(3);
    expect(within.pages.reduce((total, page) => total + page.nodes.length, 0)).toBeLessThan(
      paginateWithin(runaway(), undefined, undefined, undefined, undefined, 4).pages.reduce((total, page) => total + page.nodes.length, 0),
    );
  });

  test("says nothing was left over where the document fits inside the ceiling", () => {
    const within = paginateWithin({ title: "Declaration", content: [] }, undefined, undefined, undefined, undefined, 3);
    expect(within.over).toBe(false);
    expect(within.pages).toHaveLength(1);
  });

  test("a NaN ceiling opens no page, rather than every page", () => {
    const within = paginateWithin(runaway(), undefined, undefined, undefined, undefined, Number.NaN);
    expect([within.over, within.pages.length]).toEqual([true, 0]);
  });

  test("a cursor naming no ceiling opens as many pages as the document asks for", () => {
    expect(paginateWithin(runaway()).pages.length).toBeGreaterThan(3);
  });
});
