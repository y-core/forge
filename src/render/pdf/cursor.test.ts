import { describe, expect, test } from "bun:test";

import { createCursor, letterheadTop } from "./cursor";
import { MARGIN, PAGE_HEIGHT } from "./geometry";
import { resolvePdfPage } from "./page";
import { createPdfPen } from "./path";
import type { Ink, PdfArtwork, PdfArtworkPath, PdfLetterhead, PdfPathCommand } from "./types";

const MARK: PdfLetterhead = { name: "Meridian", tagline: "Practice", email: "a@b.example", phone: "+27 21 555 0143" };

const SHAPE: readonly PdfPathCommand[] = [{ op: "move", x: 0, y: 0 }, { op: "line", x: 50, y: 0 }, { op: "close" }];
const ARTWORK: PdfArtwork = {
  width: 100,
  height: 100,
  paths: [
    { commands: SHAPE, fill: [1, 0, 0] },
    { commands: SHAPE, fill: [0, 1, 0] },
    { commands: SHAPE, fill: [0, 1, 0] },
  ],
};

describe("page breaks", () => {
  test("reserve opens a new page only when the run would cross the bottom margin", () => {
    const cursor = createCursor(undefined);
    cursor.newPage();
    cursor.reserve(10);
    expect(cursor.pages).toHaveLength(1);
    cursor.y = PAGE_HEIGHT - MARGIN - 5;
    cursor.reserve(10);
    expect(cursor.pages).toHaveLength(2);
    expect(cursor.y).toBe(MARGIN);
  });

  test("a page holding nothing but its letterhead reads as empty", () => {
    const cursor = createCursor(MARK);
    cursor.newPage();
    expect(cursor.empty).toBe(true);
    cursor.text("a line", 0, cursor.y, "regular", 10);
    expect(cursor.empty).toBe(false);
  });
});

describe("the letterhead", () => {
  test("repeats on every page it opens", () => {
    const cursor = createCursor(MARK);
    cursor.newPage();
    const first = cursor.pages[0]?.letterheadNodes ?? 0;
    cursor.newPage();
    expect(cursor.pages[1]?.letterheadNodes).toBe(first);
    expect(first).toBeGreaterThan(0);
  });

  test("leaves the baseline below the rule it draws, not at the page top", () => {
    const cursor = createCursor(MARK);
    cursor.newPage();
    expect(cursor.y).toBeGreaterThan(MARGIN);
  });

  test("rendered with no palette, emits no ink operator at all — the brand is the caller's", () => {
    const cursor = createCursor(MARK);
    cursor.newPage();
    expect((cursor.pages[0]?.nodes ?? []).filter((node) => node.kind === "ink")).toEqual([]);
  });

  test("takes the channel's ink for its type, and keeps the mark's own colors for the mark", () => {
    const cursor = createCursor({ ...MARK, mark: ARTWORK }, { channel: { letterhead: [0.1, 0.2, 0.3] } });
    cursor.newPage();
    const inks = (cursor.pages[0]?.nodes ?? []).filter((node) => node.kind === "ink").map((node) => node.ink);
    expect(inks).toContainEqual([1, 0, 0]);
    expect(inks).toContainEqual([0.1, 0.2, 0.3]);
  });

  test("states an ink once per run that shares it, and resets the channel once after the last path", () => {
    const cursor = createCursor({ ...MARK, mark: ARTWORK });
    cursor.newPage();
    const artwork = (cursor.pages[0]?.nodes ?? []).filter((node) => node.tag === "artwork");
    expect(artwork.map((node) => node.kind)).toEqual(["ink", "path", "ink", "path", "path", "ink"]);
    expect(artwork.filter((node) => node.kind === "ink").map((node) => node.ink)).toEqual([
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 0],
    ]);
  });

  test("states a stroke ink once per run that shares it, and resets the stroke channel alone after artwork that never fills", () => {
    const stroked = (stroke: Ink): PdfArtworkPath => ({ commands: SHAPE, stroke, weight: 1 });
    const mark: PdfArtwork = { width: 100, height: 100, paths: [stroked([1, 0, 0]), stroked([1, 0, 0]), stroked([0, 0, 1])] };
    const cursor = createCursor({ ...MARK, mark });
    cursor.newPage();
    const drawn = (cursor.pages[0]?.nodes ?? []).filter((node) => node.tag === "artwork");
    expect(drawn.map((node) => (node.kind === "ink" ? [node.channel, node.ink] : node.kind))).toEqual([
      ["stroke", [1, 0, 0]],
      "path",
      "path",
      ["stroke", [0, 0, 1]],
      "path",
      ["stroke", [0, 0, 0]],
    ]);
  });

  test("splits a path whose fill and stroke differ in alpha into a fill then a stroke, each at its own alpha, and keeps one that shares an alpha whole", () => {
    const drawnAs = (path: Omit<PdfArtworkPath, "commands">) => {
      const cursor = createCursor({ ...MARK, mark: { width: 100, height: 100, paths: [{ commands: SHAPE, ...path }] }, markWidth: 50 });
      cursor.newPage();
      return (cursor.pages[0]?.nodes ?? []).flatMap((node) =>
        node.kind === "path" && node.tag === "artwork"
          ? [{ paint: node.paint, alpha: node.alpha, weight: node.weight, points: node.commands.length }]
          : [],
      );
    };

    expect({
      translucentFill: drawnAs({ fill: [1, 0, 0, 0.5], stroke: [0, 0, 1], weight: 4 }),
      twoAlphas: drawnAs({ fill: [1, 0, 0, 0.5], stroke: [0, 0, 1, 0.25], weight: 4 }),
      oneAlpha: drawnAs({ fill: [1, 0, 0, 0.5], stroke: [0, 0, 1, 0.5], weight: 4 }),
      opaque: drawnAs({ fill: [1, 0, 0], stroke: [0, 0, 1], weight: 4 }),
      fillOnly: drawnAs({ fill: [1, 0, 0, 0.5] }),
      strokeOnly: drawnAs({ stroke: [0, 0, 1, 0.25], weight: 4 }),
    }).toEqual({
      translucentFill: [
        { paint: "fill", alpha: 0.5, weight: undefined, points: 3 },
        { paint: "stroke", alpha: undefined, weight: 2, points: 3 },
      ],
      twoAlphas: [
        { paint: "fill", alpha: 0.5, weight: undefined, points: 3 },
        { paint: "stroke", alpha: 0.25, weight: 2, points: 3 },
      ],
      oneAlpha: [{ paint: "fill-stroke", alpha: 0.5, weight: 2, points: 3 }],
      opaque: [{ paint: "fill-stroke", alpha: undefined, weight: 2, points: 3 }],
      fillOnly: [{ paint: "fill", alpha: 0.5, weight: undefined, points: 3 }],
      strokeOnly: [{ paint: "stroke", alpha: 0.25, weight: 2, points: 3 }],
    });
  });

  test("draws no artwork where the letterhead carries no mark, since forge holds none of its own", () => {
    const cursor = createCursor(MARK);
    cursor.newPage();
    expect((cursor.pages[0]?.nodes ?? []).filter((node) => node.tag === "artwork")).toEqual([]);
  });

  test("sets the name and tagline from the left margin where the letterhead carries no mark, and past the mark where it does", () => {
    const wordingX = (letterhead: PdfLetterhead) => {
      const cursor = createCursor(letterhead);
      cursor.newPage();
      return (cursor.pages[0]?.nodes ?? [])
        .filter((node) => node.kind === "text" && node.tag === "letterhead" && (node.run === MARK.name || node.run === MARK.tagline))
        .map((node) => (node.kind === "text" ? node.x : null));
    };

    const marked = wordingX({ ...MARK, mark: ARTWORK, markWidth: 50 });
    expect({ unmarked: wordingX(MARK), markedPastMark: marked.every((x) => x !== null && x > MARGIN + 50) }).toEqual({
      unmarked: [MARGIN, MARGIN],
      markedPastMark: true,
    });
    expect(marked).toHaveLength(2);
  });

  test("scales the mark out of its own coordinate space into the width it is drawn at", () => {
    const cursor = createCursor({ ...MARK, mark: ARTWORK, markWidth: 50 });
    cursor.newPage();
    const [drawn] = (cursor.pages[0]?.nodes ?? []).filter((node) => node.kind === "path" && node.tag === "artwork");
    const corner = drawn?.kind === "path" ? drawn.commands[1] : undefined;
    expect(corner).toMatchObject({ x: MARGIN + 25 });
  });
});

describe("drawing and paging", () => {
  test("draws a polyline as one move and then a line to each later point", () => {
    const cursor = createCursor(undefined);
    cursor.newPage();
    cursor.polyline(
      [
        [1, 2],
        [3, 4],
        [5, 6],
      ],
      2,
    );
    const [drawn] = cursor.pages[0]?.nodes ?? [];
    expect(drawn?.kind === "path" ? [drawn.paint, drawn.weight, drawn.commands] : null).toEqual([
      "stroke",
      2,
      createPdfPen().move(1, 2).line(3, 4).line(5, 6).commands(),
    ]);
  });

  test("keeps the letterhead as content on the first page and marks each repeat as a pagination artifact", () => {
    const cursor = createCursor(MARK);
    for (let page = 0; page < 3; page += 1) cursor.newPage();
    expect(cursor.pages.map(({ nodes }) => [...new Set(nodes.map((node) => node.artifact))])).toEqual([
      [undefined],
      ["pagination"],
      ["pagination"],
    ]);
  });

  test("reserves a height that ends exactly at the bottom on the same page, and opens a page for more", () => {
    const pagesAfter = (height: number) => {
      const cursor = createCursor(undefined, { bottom: 500 });
      cursor.newPage();
      cursor.y = 400;
      cursor.reserve(height);
      return cursor.pages.length;
    };
    expect([pagesAfter(100), pagesAfter(101)]).toEqual([1, 2]);
  });
});

describe("the first baseline has one home", () => {
  test("letterheadTop is exactly where newPage leaves the cursor", () => {
    const cursor = createCursor(MARK);
    cursor.newPage();
    expect(cursor.y).toBe(letterheadTop(MARK));
  });

  test("and is the content top where the document carries no letterhead", () => {
    const cursor = createCursor(undefined);
    cursor.newPage();
    expect(cursor.y).toBe(letterheadTop(undefined));
    expect(letterheadTop(undefined)).toBe(MARGIN);
  });

  test("follows the paper's own top margin rather than a constant", () => {
    const paper = resolvePdfPage({ margin: { all: 100 } });
    const cursor = createCursor(MARK, { paper });
    cursor.newPage();
    expect(cursor.y).toBe(letterheadTop(MARK, paper));
    expect(letterheadTop(MARK, paper)).toBeGreaterThan(letterheadTop(MARK));
  });
});
