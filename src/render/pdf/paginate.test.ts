import { describe, expect, test } from "bun:test";

import { Stack } from "./components";
import { Field, Heading } from "./form";
import { paginateWithin } from "./paginate";
import type { PdfDocument, PdfElement, PdfLetterhead, PdfNode } from "./types";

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

  test("a cursor naming no ceiling opens as many pages as the document asks for", () => {
    expect(paginateWithin(runaway()).pages.length).toBeGreaterThan(3);
  });
});
