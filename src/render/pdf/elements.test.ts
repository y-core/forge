import { describe, expect, test } from "bun:test";

import { createCursor } from "./cursor";
import { PdfOverflow, place } from "./elements";
import { MARGIN, PAGE_WIDTH } from "./geometry";
import { sealPdfElement } from "./tree";
import type { PdfBox, PdfCursor, PdfElement, PdfFragment } from "./types";

const MEASURE: PdfBox = { x: MARGIN, width: PAGE_WIDTH - MARGIN * 2, height: 700 };

function lines(count: number, advance: number, painted: number[]): PdfElement {
  const fragments: PdfFragment[] = Array.from({ length: count }, () => ({
    reserve: advance,
    advance,
    paint(cursor: PdfCursor) {
      painted.push(cursor.pages.length);
      cursor.y += advance;
    },
  }));
  return sealPdfElement({ measure: () => ({ preferred: 0, minimum: 0, height: advance * count }), fragments: () => fragments });
}

function pagesOf(element: PdfElement, painted: number[], limits: Parameters<typeof place>[3] = {}, height = MEASURE.height): number[] {
  const cursor = createCursor(undefined);
  cursor.newPage();
  place(cursor, element, { ...MEASURE, height }, limits);
  return painted;
}

describe("placing an element that fits", () => {
  test("paints every fragment on the page it started on", () => {
    const painted: number[] = [];
    expect(pagesOf(lines(3, 10, painted), painted)).toEqual([1, 1, 1]);
  });

  test("advances the baseline by the height it measured", () => {
    const cursor = createCursor(undefined);
    cursor.newPage();
    const before = cursor.y;
    place(cursor, lines(4, 10, []), MEASURE);
    expect(cursor.y - before).toBeCloseTo(40, 9);
  });
});

describe("placing an element that does not fit", () => {
  test("breaks against the page rather than the box where no limit is asked for", () => {
    const painted: number[] = [];
    expect(pagesOf(lines(5, 10, painted), painted, {}, 25)).toEqual([1, 1, 1, 1, 1]);
    const long: number[] = [];
    expect(new Set(pagesOf(lines(200, 20, long), long)).size).toBeGreaterThan(1);
  });

  test("keeps at least `widows` fragments together on the page that receives them", () => {
    const painted: number[] = [];
    expect(pagesOf(lines(5, 10, painted), painted, { widows: 3 }, 25)).toEqual([1, 1, 2, 2, 2]);
  });

  test("moves the whole element when the break would strand fewer than `orphans`", () => {
    const cursor = createCursor(undefined);
    cursor.newPage();
    place(cursor, lines(1, 10, []), MEASURE);
    const painted: number[] = [];
    place(cursor, lines(4, 10, painted), { ...MEASURE, height: 25 }, { orphans: 3 });
    expect(painted).toEqual([2, 2, 2, 2]);
  });

  test("leaves a break alone where both limits are already satisfied", () => {
    const painted: number[] = [];
    expect(pagesOf(lines(6, 10, painted), painted, { orphans: 2, widows: 2 }, 35)).toEqual([1, 1, 1, 2, 2, 2]);
  });

  test("treats zero limits exactly as the default, so opting out is not its own path", () => {
    const stated: number[] = [];
    const omitted: number[] = [];
    expect(pagesOf(lines(5, 10, stated), stated, { orphans: 0, widows: 0 }, 25)).toEqual(pagesOf(lines(5, 10, omitted), omitted, {}, 25));
  });
});

describe("placing a fragment no page could hold", () => {
  function towering(): PdfElement {
    const height = MEASURE.height + 100;
    const fragment: PdfFragment = {
      reserve: height,
      advance: height,
      paint(cursor: PdfCursor) {
        cursor.text("x", MEASURE.x, cursor.y, "regular", 10);
        cursor.y += height;
      },
    };
    return sealPdfElement({ measure: () => ({ preferred: 0, minimum: 0, height }), fragments: () => [fragment] });
  }

  test("raises the overflow before opening a page, whatever the cursor holds", () => {
    const cursor = createCursor(undefined);
    cursor.newPage();
    expect(() => place(cursor, towering(), MEASURE)).toThrow(PdfOverflow);
    place(cursor, lines(1, 10, []), MEASURE);
    expect(() => place(cursor, towering(), MEASURE)).toThrow(PdfOverflow);
    expect(cursor.pages).toHaveLength(1);
  });

  test("raises it under the break limits too", () => {
    const cursor = createCursor(undefined);
    cursor.newPage();
    place(cursor, lines(1, 10, []), MEASURE);
    expect(() => place(cursor, towering(), MEASURE, { orphans: 2, widows: 2 })).toThrow(PdfOverflow);
  });
});
