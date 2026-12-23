import { describe, expect, test } from "bun:test";

import { KeepTogether, Text } from "./components";
import { createCursor } from "./cursor";
import { place } from "./elements";
import { LINE, MARGIN, PAGE_WIDTH } from "./geometry";
import { DEFAULT_ORPHANS, DEFAULT_WIDOWS } from "./limits";
import { computePdfContentBox, resolvePdfPage } from "./page";
import { Table } from "./table";
import type { PdfBox, PdfElement, PdfTextNode } from "./types";

const paper = resolvePdfPage();
const content = computePdfContentBox(paper);
const MEASURE: PdfBox = { x: MARGIN, width: PAGE_WIDTH - MARGIN * 2, height: content.bottom - content.top };

function pagesOf(element: PdfElement, room: number, limits: { orphans?: number; widows?: number }): PdfTextNode[][] {
  const cursor = createCursor(undefined);
  cursor.newPage();
  cursor.y = content.bottom - room;
  place(cursor, element, MEASURE, limits);
  return cursor.pages.map((page) => page.nodes.filter((node) => node.kind === "text"));
}

function lines(count: number): PdfElement {
  return Text({ children: Array.from({ length: count }, (_value, at) => `line${at}`).join("\n") });
}

describe("orphans and widows are applied at the split index", () => {
  test("a break that would strand fewer than `orphans` lines moves the whole run instead", () => {
    const [first, second] = pagesOf(lines(6), LINE * 1.5, { orphans: 2, widows: 0 });
    expect(first).toHaveLength(0);
    expect(second).toHaveLength(6);
  });

  test("a break with room for the orphan limit keeps those lines where they are", () => {
    const [first, second] = pagesOf(lines(6), LINE * 3.5, { orphans: 2, widows: 0 });
    expect(first?.length).toBeGreaterThanOrEqual(2);
    expect(second?.length).toBeGreaterThan(0);
  });

  test("a break that would carry fewer than `widows` lines carries more of them", () => {
    const [, second] = pagesOf(lines(6), LINE * 5.5, { orphans: 0, widows: 2 });
    expect(second?.length).toBeGreaterThanOrEqual(2);
  });

  test("with no limits, the break falls exactly where the room runs out", () => {
    const [first] = pagesOf(lines(6), LINE * 3.5, {});
    expect(first).toHaveLength(3);
  });

  test("a run over three pages keeps `widows` lines on the last, whatever its length", () => {
    const perPage = pagesOf(lines(200), MEASURE.height, {})[0]?.length ?? 0;
    for (const over of [1, 2, 3]) {
      const counts = pagesOf(lines(perPage * 2 + over), MEASURE.height, { orphans: 2, widows: 3 }).map((page) => page.length);
      expect(counts).toEqual([perPage, perPage - (3 - over), 3]);
    }
  });

  test("a table over three pages keeps `widows` rows under the header it repeats", () => {
    const row = (text: string): PdfElement[] => [Text({ children: text })];
    const table = (rows: number): PdfElement => Table({ header: row("head"), rows: Array.from({ length: rows }, (_value, at) => row(`row${at}`)) });
    const perPage = (pagesOf(table(200), MEASURE.height, {})[0]?.length ?? 0) - 1;
    const counts = pagesOf(table(perPage * 2 + 1), MEASURE.height, { orphans: 2, widows: 2 }).map((page) => page.length - 1);
    expect(counts).toEqual([perPage, perPage - 1, 2]);
  });

  test("limits no page can satisfy are dropped on that page, which is filled rather than left short", () => {
    const perPage = pagesOf(lines(200), MEASURE.height, {})[0]?.length ?? 0;
    const counts = pagesOf(lines(perPage * 2 + 5), MEASURE.height, { orphans: 500, widows: 0 }).map((page) => page.length);
    expect(counts).toEqual([perPage, perPage, 5]);
  });

  test("the defaults are the ones a renderer applies", () => {
    expect(DEFAULT_ORPHANS).toBe(2);
    expect(DEFAULT_WIDOWS).toBe(2);
  });
});

describe("KeepTogether moves a subtree whole", () => {
  test("a group that fits on a fresh page is moved rather than split", () => {
    const group = KeepTogether({ children: [Text({ children: "one" }), Text({ children: "two" }), Text({ children: "three" })] });
    const [first, second] = pagesOf(group, LINE * 1.5, {});
    expect(first).toHaveLength(0);
    expect(second).toHaveLength(3);
  });
});
