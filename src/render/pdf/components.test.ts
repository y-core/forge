import { describe, expect, test } from "bun:test";

import { Box, Divider, KeepTogether, PageBreak, Row, Spacer, Stack, Text } from "./components";
import { createCursor } from "./cursor";
import { place } from "./elements";
import { Heading } from "./form";
import { LINE, MARGIN, PAGE_WIDTH } from "./geometry";
import { computePdfContentBox, resolvePdfPage } from "./page";
import { paginateWithin } from "./paginate";
import { openPdfElement, sealPdfElement } from "./tree";
import type { PdfBox, PdfBreakLimits, PdfElement, PdfEmbeddedFont, PdfEmbeddedMetrics, PdfNode } from "./types";
import { resolveTypesetting } from "./typesetting";

const paper = resolvePdfPage();
const fixedContent = computePdfContentBox(paper);
const MEASURE: PdfBox = { x: MARGIN, width: PAGE_WIDTH - MARGIN * 2, height: fixedContent.bottom - fixedContent.top };

function nodesOf(element: PdfElement, box: PdfBox = MEASURE): PdfNode[] {
  const cursor = createCursor(undefined);
  cursor.newPage();
  const from = cursor.pages.at(-1)?.nodes.length ?? 0;
  place(cursor, element, box);
  return (cursor.pages.at(-1)?.nodes ?? []).slice(from);
}

describe("every component takes one props object with children inside it", () => {
  test("each of them is callable with a single argument, which is what makes it a JSX target", () => {
    const leaf = Text({ children: "x" });
    const built: PdfElement[] = [
      Text({ children: "a run" }),
      Stack({ children: [leaf] }),
      Row({ children: [leaf] }),
      Box({ children: [leaf] }),
      KeepTogether({ children: [leaf] }),
      Spacer({ height: 4 }),
      Divider(),
      PageBreak(),
    ];
    expect(built.every((one) => one !== undefined)).toBe(true);
    expect(built.every((one) => typeof openPdfElement(one).measure === "function" && typeof openPdfElement(one).fragments === "function")).toBe(
      true,
    );
  });

  test("every container declares the children it holds, which is all an audit can reach them by", () => {
    const leaf = Text({ children: "x" });
    const containers = [Stack, Row, Box, KeepTogether].map((of) => of({ children: [leaf] }));
    expect(containers.map((one) => openPdfElement(one).children)).toEqual(containers.map(() => [leaf]));
    expect(openPdfElement(Text({ children: "a run" })).children).toBeUndefined();
  });

  test("a container opens a section only where its own first child does", () => {
    const heading = Heading({ children: "Interests" });
    const body = Text({ children: "x" });
    expect(openPdfElement(Stack({ children: [heading, body] })).startsSection).toBe(true);
    expect(openPdfElement(Stack({ children: [body, heading] })).startsSection).toBeUndefined();
    expect(openPdfElement(Stack({ children: [] })).startsSection).toBeUndefined();
  });
});

describe("Text", () => {
  test("sets its run at the left edge of the box it was given", () => {
    const [node] = nodesOf(Text({ children: "Du Toit" }), { x: 100, width: 300, height: MEASURE.height });
    expect(node).toMatchObject({ kind: "text", run: "Du Toit", x: 100 });
  });

  test("wraps to the width of its box, a line at a time", () => {
    const wide = nodesOf(Text({ children: "one two three four five" }), { x: 0, width: 400, height: MEASURE.height });
    const narrow = nodesOf(Text({ children: "one two three four five" }), { x: 0, width: 40, height: MEASURE.height });
    expect(wide).toHaveLength(1);
    expect(narrow.length).toBeGreaterThan(1);
  });

  test("sets bold where it is asked to, and regular otherwise", () => {
    expect(nodesOf(Text({ children: "x", bold: true }))[0]).toMatchObject({ face: "bold" });
    expect(nodesOf(Text({ children: "x" }))[0]).toMatchObject({ face: "regular" });
  });
});

describe("Stack", () => {
  test("stacks its children, leaving `gap` between them and none after the last", () => {
    const one = Text({ children: "one" });
    const tight = Stack({ children: [one, one, one] });
    const spaced = Stack({ children: [one, one, one], gap: 10 });
    expect(openPdfElement(tight).measure(MEASURE.width).height).toBeCloseTo(LINE * 3, 9);
    expect(openPdfElement(spaced).measure(MEASURE.width).height).toBeCloseTo(LINE * 3 + 20, 9);
  });
});

describe("Row", () => {
  test("gives each child the room its track resolves to", () => {
    const nodes = nodesOf(Row({ children: [Text({ children: "a" }), Text({ children: "b" })], tracks: [3, 1], gap: 0 }), {
      x: 0,
      width: 400,
      height: MEASURE.height,
    });
    const xs = nodes.filter((node) => node.kind === "text").map((node) => node.x);
    expect(xs).toEqual([0, 300]);
  });

  test("gives a fixed track exactly its points and divides the rest between the shares", () => {
    const nodes = nodesOf(Row({ children: [Text({ children: "a" }), Text({ children: "b" })], tracks: [{ points: 100 }, 1], gap: 0 }), {
      x: 0,
      width: 400,
      height: MEASURE.height,
    });
    expect(nodes.filter((node) => node.kind === "text").map((node) => node.x)).toEqual([0, 100]);
  });

  test("shares one baseline across its cells, so a tall cell does not push a short one down", () => {
    const row = Row({ children: [Text({ children: "one two three four five six" }), Text({ children: "b" })], tracks: [1, 1], gap: 0 });
    const nodes = nodesOf(row, { x: 0, width: 120, height: MEASURE.height });
    const ys = nodes.filter((node) => node.kind === "text").map((node) => node.y);
    expect(ys.at(-1)).toBe(ys[0]);
    expect(openPdfElement(row).fragments({ x: 0, width: 120, height: MEASURE.height })).toHaveLength(1);
  });

  test("defaults to one equal share per child where no tracks are given", () => {
    const nodes = nodesOf(Row({ children: [Text({ children: "a" }), Text({ children: "b" })] }), { x: 0, width: 400, height: MEASURE.height });
    expect(nodes.filter((node) => node.kind === "text").map((node) => node.x)).toEqual([0, 200]);
  });

  test("throws on more children than tracks, rather than measuring the extra child and painting nothing", () => {
    expect(() => Row({ children: [Text({ children: "a" }), Text({ children: "b" })], tracks: [1] })).toThrow(
      new RangeError("Row: 2 children and 1 tracks — give tracks one entry per child, or leave it unset"),
    );
  });
});

describe("Box", () => {
  test("insets its children on every side by its padding", () => {
    const [node] = nodesOf(Box({ children: [Text({ children: "x" })], padding: 20 }), { x: 0, width: 400, height: MEASURE.height });
    expect(node).toMatchObject({ x: 20 });
  });

  test("adds its padding to the height its children measure", () => {
    const bare = Box({ children: [Text({ children: "x" })] });
    const padded = Box({ children: [Text({ children: "x" })], padding: 20 });
    expect(openPdfElement(padded).measure(400).height - openPdfElement(bare).measure(400).height).toBeCloseTo(40, 9);
  });
});

describe("Box padded past half its width", () => {
  test("hands its children a width of 0 to measure and to lay out in, never one below it", () => {
    const widths: number[] = [];
    const child = sealPdfElement({
      measure: (width) => (widths.push(width), { preferred: 0, minimum: 0, height: LINE }),
      fragments: (box) => (widths.push(box.width), []),
    });
    const box = Box({ children: [child], padding: 300 });
    openPdfElement(box).measure(400);
    nodesOf(box, { x: 0, width: 400, height: MEASURE.height });
    expect(widths.length).toBeGreaterThan(1);
    expect(widths.every((width) => width === 0)).toBe(true);
  });
});

describe("Spacer and Divider", () => {
  test("a spacer leaves its height and draws nothing", () => {
    expect(nodesOf(Spacer({ height: 24 }))).toEqual([]);
    expect(openPdfElement(Spacer({ height: 24 })).measure(400).height).toBe(24);
  });

  test("a divider rules across its box and takes no height", () => {
    const [node] = nodesOf(Divider(), { x: 10, width: 200, height: MEASURE.height });
    expect(node).toMatchObject({
      kind: "path",
      commands: [
        { op: "move", x: 10 },
        { op: "line", x: 210 },
      ],
    });
    expect(openPdfElement(Divider()).measure(400).height).toBe(0);
  });
});

describe("KeepTogether", () => {
  test("collapses its children into one fragment, so a break cannot fall inside it", () => {
    const children = [Text({ children: "one" }), Text({ children: "two" }), Text({ children: "three" })];
    expect(openPdfElement(Stack({ children })).fragments(MEASURE)).toHaveLength(3);
    expect(openPdfElement(KeepTogether({ children })).fragments(MEASURE)).toHaveLength(1);
  });

  test("reserves the whole of itself, so the break happens before it rather than inside it", () => {
    const children = [Text({ children: "one" }), Text({ children: "two" })];
    const [fragment] = openPdfElement(KeepTogether({ children })).fragments(MEASURE);
    expect(fragment?.reserve).toBeCloseTo(LINE * 2, 9);
  });
});

describe("PageBreak", () => {
  test("opens a page when the current one has been written to, and not otherwise", () => {
    const cursor = createCursor(undefined);
    cursor.newPage();
    place(cursor, PageBreak(), MEASURE);
    expect(cursor.pages).toHaveLength(1);
    place(cursor, Text({ children: "x" }), MEASURE);
    place(cursor, PageBreak(), MEASURE);
    expect(cursor.pages).toHaveLength(2);
  });
});

describe("a group no page could hold breaks rather than printing off the page", () => {
  const tall = Array.from({ length: 80 }, (_value, at) => Text({ children: `line ${at}` }));

  function lowestTextOf(element: PdfElement): number {
    const pages = paginateWithin({ title: "Declaration", content: [element] }).pages;
    return Math.max(...pages.flatMap((page) => page.nodes.filter((node) => node.kind === "text").map((node) => node.y)));
  }

  test("KeepTogether keeps a group whole only while a page could hold it", () => {
    expect(openPdfElement(KeepTogether({ children: tall })).fragments(MEASURE).length).toBeGreaterThan(1);
    expect(openPdfElement(KeepTogether({ children: [Text({ children: "one" })] })).fragments(MEASURE)).toHaveLength(1);
  });

  test("KeepTogether puts no run below the bottom margin", () => {
    expect(lowestTextOf(KeepTogether({ children: tall }))).toBeLessThanOrEqual(fixedContent.bottom);
  });

  test("Row gives its cells back their own fragments when no page could hold the row", () => {
    const row = Row({ children: [Stack({ children: tall }), Text({ children: "beside" })], tracks: [1, 1] });
    expect(openPdfElement(row).fragments(MEASURE).length).toBeGreaterThan(1);
    expect(lowestTextOf(row)).toBeLessThanOrEqual(fixedContent.bottom);
  });

  test("Row that fits stays one fragment, so its cells keep their shared baseline", () => {
    const row = Row({ children: [Text({ children: "a" }), Text({ children: "b" })], tracks: [1, 1] });
    expect(openPdfElement(row).fragments(MEASURE)).toHaveLength(1);
  });
});

describe("breakWord", () => {
  const LONG = "Pneumonoultramicroscopicsilicovolcanoconiosis";
  const NARROW: PdfBox = { x: 0, width: 60, height: MEASURE.height };

  test("lets an over-long word overflow its column by default, rather than cutting it", () => {
    const runs = nodesOf(Text({ children: LONG }), NARROW)
      .filter((node) => node.kind === "text")
      .map((node) => node.run);
    expect(runs).toEqual([LONG]);
  });

  test("cuts it where the caller asks, so the whole word is still on the page", () => {
    const runs = nodesOf(Text({ children: LONG, breakWord: true }), NARROW)
      .filter((node) => node.kind === "text")
      .map((node) => node.run);
    expect(runs.length).toBeGreaterThan(1);
    expect(runs.join("")).toBe(LONG);
  });

  test("changes the measured height, so the choice is visible before anything is drawn", () => {
    expect(openPdfElement(Text({ children: LONG, breakWord: true })).measure(NARROW.width).height).toBeGreaterThan(
      openPdfElement(Text({ children: LONG })).measure(NARROW.width).height,
    );
  });
});

describe("Text.measure reports a preferred width its own text could occupy", () => {
  const ADVANCE = 500;
  const COVERED = " ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  const METRICS: PdfEmbeddedMetrics = {
    unitsPerEm: 1000,
    ascent: 800,
    descent: -200,
    bbox: [0, 0, 1000, 1000],
    advances: new Map([...COVERED].map((character) => [character.codePointAt(0) ?? 0, ADVANCE])),
  };
  const FACE: PdfEmbeddedFont = {
    name: "body",
    postScriptName: "Body",
    sfnt: new Uint8Array([0, 1, 0, 0]),
    glyphs: new Map([...COVERED].map((character) => [character.codePointAt(0) ?? 0, 1])),
    metrics: METRICS,
  };
  const SET = resolveTypesetting([FACE], { regular: "body", bold: "body" });

  test("answers the widest line of a multi-line run, not the sum of its lines", () => {
    const longest = openPdfElement(Text({ children: "Alphabet" })).measure(MEASURE.width, SET).preferred;
    expect(openPdfElement(Text({ children: "Alphabet\nOne\nTwo" })).measure(MEASURE.width, SET).preferred).toBeCloseTo(longest, 9);
  });

  test("agrees with the base-14 path, which took the widest line all along", () => {
    const run = "Alphabet\nOne\nTwo";
    expect(openPdfElement(Text({ children: run })).measure(MEASURE.width, SET).preferred).toBeCloseTo(
      openPdfElement(Text({ children: "Alphabet" })).measure(MEASURE.width, SET).preferred,
      9,
    );
    expect(openPdfElement(Text({ children: run })).measure(MEASURE.width).preferred).toBeCloseTo(
      openPdfElement(Text({ children: "Alphabet" })).measure(MEASURE.width).preferred,
      9,
    );
  });

  test("leaves a single-line run exactly where it was, so nothing that already agreed moves", () => {
    expect(openPdfElement(Text({ children: "Alphabet" })).measure(MEASURE.width, SET).preferred).toBeCloseTo((ADVANCE * 8 * 10) / 1000, 9);
  });
});

describe("a container of a million children, past the argument count an engine can spread", () => {
  const children = Array.from({ length: 1_000_000 }, (_, index) => Spacer({ height: index === 500_000 ? 3 : 1 }));

  test("a Stack measures them", () => {
    expect(openPdfElement(Stack({ children })).measure(MEASURE.width).height).toBe(1_000_002);
  });

  test("a Row measures and lays them as one band as tall as the tallest", () => {
    const row = openPdfElement(Row({ children }));
    expect(row.measure(MEASURE.width).height).toBe(3);
    expect(row.fragments({ ...MEASURE, height: 10 })[0]?.advance).toBe(3);
  });
});

describe("a PageBreak lays out the same inside a container as outside it", () => {
  const texts = (name: string, count: number): PdfElement[] => Array.from({ length: count }, (_value, at) => Text({ children: `${name}${at}` }));
  const counts = (content: PdfElement | PdfElement[], limits: PdfBreakLimits): number[] =>
    paginateWithin({ title: "D", content }, undefined, undefined, limits).pages.map(
      (page) => page.nodes.filter((node) => node.kind === "text" && /^[ab]\d/.test(node.run)).length,
    );

  for (const [before, after, limits] of [
    [1, 60, { orphans: 2, widows: 2 }],
    [30, 1, { orphans: 2, widows: 2 }],
    [1, 60, { orphans: 3, widows: 2 }],
    [52, 3, { orphans: 2, widows: 6 }],
  ] as const) {
    const children = [...texts("a", before), PageBreak(), ...texts("b", after)];

    test(`${before} lines, a break and ${after} more under orphans ${limits.orphans} and widows ${limits.widows}`, () => {
      const flat = counts(children, limits);
      expect(flat[0]).toBe(before);
      expect(counts(Stack({ children }), limits)).toEqual(flat);
      expect(counts(Box({ children }), limits)).toEqual(flat);
    });
  }

  test("a break inside a group drawn whole starts the count of the page over", () => {
    const group = KeepTogether({ children: [...texts("a", 1), PageBreak(), ...texts("b", 1)] });
    expect(counts(Stack({ children: [group, ...texts("b", 59)] }), { orphans: 2, widows: 2 })).toEqual([1, 56, 4]);
  });
});
