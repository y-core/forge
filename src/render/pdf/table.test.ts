import { describe, expect, test } from "bun:test";

import { KeepTogether, Row, Spacer, Stack, Text } from "./components";
import { createCursor } from "./cursor";
import { place } from "./elements";
import { LINE, MARGIN, PAGE_WIDTH } from "./geometry";
import { computePdfContentBox, resolvePdfPage } from "./page";
import { paginateWithin } from "./paginate";
import { createPdfRenderer } from "./renderer";
import { structureTreeOf } from "./structure";
import { Table } from "./table";
import { openPdfElement } from "./tree";
import type { PdfBox, PdfDocument, PdfElement, PdfNode, PdfStructureNode, PdfTextNode } from "./types";

const MEASURE: PdfBox = { x: MARGIN, width: PAGE_WIDTH - MARGIN * 2, height: 700 };

function cell(run: string): PdfElement {
  return Text({ children: run });
}

function textOf(nodes: readonly PdfNode[]): PdfTextNode[] {
  return nodes.filter((node) => node.kind === "text");
}

function nodesOf(element: PdfElement): PdfNode[] {
  const cursor = createCursor(undefined);
  cursor.newPage();
  const from = cursor.pages.at(-1)?.nodes.length ?? 0;
  place(cursor, element, MEASURE);
  return (cursor.pages.at(-1)?.nodes ?? []).slice(from);
}

describe("a table's columns agree across every row", () => {
  test("one resolution is applied to all rows, whatever each row's content measures", () => {
    const table = Table({
      header: [cell("Class"), cell("Held")],
      rows: [
        [cell("Ordinary"), cell("1 250 000")],
        [cell("A"), cell("1")],
      ],
    });
    const xs = textOf(nodesOf(table)).map((node) => node.x);
    const columns = [...new Set(xs)];
    expect(columns).toHaveLength(2);
    expect(xs).toEqual([columns[0], columns[1], columns[0], columns[1], columns[0], columns[1]]);
  });

  test("a fixed track keeps its points and the shares divide the rest", () => {
    const table = Table({ tracks: [{ points: 100 }, 1], rows: [[cell("a"), cell("b")]] });
    const xs = textOf(nodesOf(table)).map((node) => node.x);
    expect(xs).toEqual([MEASURE.x, MEASURE.x + 100]);
  });

  test("a table with no tracks gives every column an equal share", () => {
    const table = Table({ rows: [[cell("a"), cell("b"), cell("c")]] });
    const xs = textOf(nodesOf(table)).map((node) => node.x);
    expect(xs[1]! - xs[0]!).toBeCloseTo(xs[2]! - xs[1]!, 9);
  });

  test("throws on a row with more cells than tracks, rather than measuring the extra cell and painting nothing", () => {
    expect(() => Table({ tracks: [1, 1], rows: [[cell("a")], [cell("a"), cell("b"), cell("c")]] })).toThrow(
      new RangeError("Table: a row of 3 cells and 2 tracks — give tracks one entry per column, or leave it unset"),
    );
  });

  test("throws on a header with more cells than tracks", () => {
    expect(() => Table({ tracks: [1], header: [cell("h"), cell("i")], rows: [[cell("a")]] })).toThrow(
      new RangeError("Table: a row of 2 cells and 1 tracks — give tracks one entry per column, or leave it unset"),
    );
  });
});

describe("a table across a page break", () => {
  const rows = Array.from({ length: 80 }, (_value, at) => [cell(`row ${at}`), cell(`value ${at}`)]);
  const doc = { title: "Holdings", content: [Table({ header: [cell("Class"), cell("Held")], rows })] };

  test("repeats its header at the top of every page it continues onto", () => {
    const pages = paginateWithin(doc).pages;
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect(textOf(page.nodes).map((node) => node.run)).toContain("Class");
  });

  test("emits the header once per page, not once per row", () => {
    for (const page of paginateWithin(doc).pages) {
      expect(textOf(page.nodes).filter((node) => node.run === "Class")).toHaveLength(1);
    }
  });

  test("keeps every row whole, so a row's cells never straddle the seam", () => {
    for (const page of paginateWithin(doc).pages) {
      const runs = textOf(page.nodes).map((node) => node.run);
      for (const run of runs.filter((one) => one.startsWith("row "))) {
        expect(runs).toContain(run.replace("row ", "value "));
      }
    }
  });

  test("omits the header entirely where the table declares none", () => {
    const pages = paginateWithin({ title: "Holdings", content: [Table({ rows })] }).pages;
    expect(textOf(pages[0]?.nodes ?? []).map((node) => node.run)).not.toContain("Class");
  });
});

describe("a table measures before it is drawn", () => {
  test("its height is the header plus every row", () => {
    const one = Table({ rows: [[cell("a")]] });
    const three = Table({ rows: [[cell("a")], [cell("b")], [cell("c")]] });
    const headed = Table({ header: [cell("h")], rows: [[cell("a")]] });
    expect(openPdfElement(three).measure(MEASURE.width).height).toBeCloseTo(openPdfElement(one).measure(MEASURE.width).height * 3, 9);
    expect(openPdfElement(headed).measure(MEASURE.width).height).toBeCloseTo(openPdfElement(one).measure(MEASURE.width).height * 2, 9);
  });

  test("an empty table draws nothing and takes no room", () => {
    expect(nodesOf(Table({ rows: [] }))).toEqual([]);
    expect(openPdfElement(Table({ rows: [] })).measure(MEASURE.width).height).toBe(0);
  });
});

function pathsOf(node: PdfStructureNode, above: readonly string[] = []): string[][] {
  const here = [...above, node.type];
  return node.children.length === 0 ? [here] : node.children.flatMap((child) => pathsOf(child, here));
}

describe("what a Table declares about itself", () => {
  test("declares every cell it holds, header row first, which is the order a reader takes them in", () => {
    const heading = cell("Interest");
    const first = cell("Meridian");
    const second = cell("2019");
    expect(openPdfElement(Table({ header: [heading], rows: [[first], [second]] })).children).toEqual([heading, first, second]);
  });

  test("opens no section, whatever a cell of its own would open", () => {
    expect(openPdfElement(Table({ rows: [[cell("Meridian")]] })).startsSection).toBeUndefined();
  });
});

describe("a Table reaches the tree as a table rather than as loose paragraphs", () => {
  const words = (run: string): PdfElement => Text({ children: run });
  const TABLED: PdfDocument = {
    title: "Declaration",
    content: [
      Table({
        header: [words("Interest"), words("Held since")],
        rows: [
          [words("Meridian Holdings"), words("2019")],
          [words("Rondebosch Trust"), words("2021")],
        ],
      }),
    ],
  };

  test("nests every cell under a row and every row under one table", () => {
    const paths = pathsOf(structureTreeOf(paginateWithin(TABLED).pages));
    const inTable = paths.filter((path) => path.includes("Table"));
    expect(inTable.length).toBeGreaterThan(0);
    for (const path of inTable) expect(path.slice(path.indexOf("Table"), path.indexOf("Table") + 2)).toEqual(["Table", "TR"]);
    expect(new Set(inTable.map((path) => path.filter((type) => type === "Table").length))).toEqual(new Set([1]));
  });

  test("makes the header row header cells and every body cell a data cell", () => {
    const paths = pathsOf(structureTreeOf(paginateWithin(TABLED).pages)).filter((path) => path.includes("Table"));
    const cells = paths.map((path) => path[path.indexOf("TR") + 1]);
    expect(cells).toContain("TH");
    expect(cells).toContain("TD");
    expect(cells.filter((type) => type === "TH")).toHaveLength(2);
  });

  test("declares the header cell's scope, which is what names the column a reader is in", async () => {
    const rendered = await createPdfRenderer({ tagged: true, compress: false }).render(TABLED);
    if (!rendered.ok) throw new Error(rendered.error.message);
    const text = new TextDecoder("latin1").decode(rendered.data);
    expect(text).toContain("/S /TH");
    expect(text).toContain("/A << /O /Table /Scope /Column >>");
  });

  test("a table continuing onto a second page is one table carrying its own header set there", () => {
    const long: PdfDocument = {
      title: "Declaration",
      content: [
        Table({
          header: [words("Interest"), words("Held since")],
          rows: Array.from({ length: 70 }, (_row, at) => [words(`Holding ${at}`), words("2019")]),
        }),
      ],
    };
    const pages = paginateWithin(long).pages;
    expect(pages.length).toBeGreaterThan(1);
    const tree = structureTreeOf(pages);
    const tables = pathsOf(tree).filter((path) => path.includes("Table"));
    expect(new Set(tables.map((path) => path.filter((type) => type === "Table").length))).toEqual(new Set([1]));
    const headers = tables.filter((path) => path[path.indexOf("TR") + 1] === "TH");
    expect(headers.length).toBe(pages.length * 2);
  });
});

describe("a row no page could hold", () => {
  const LONG = Array.from({ length: 2400 }, (_value, at) => `word${at}`).join(" ");
  const BOTTOM = computePdfContentBox(resolvePdfPage()).bottom;
  const tall = Table({
    header: [cell("Clause"), cell("Text")],
    rows: [
      [cell("1"), cell(LONG)],
      [cell("2"), cell("after")],
    ],
  });

  test("breaks rather than printing past the bottom margin, and leaves no page empty", () => {
    const pages = paginateWithin({ title: "Schedule", content: [tall] }).pages;
    const runs = pages.map((page) => textOf(page.nodes));
    expect(pages.length).toBeGreaterThan(1);
    expect(runs.every((page) => page.length > 0)).toBe(true);
    expect(Math.max(...runs.flat().map((node) => node.y))).toBeLessThanOrEqual(BOTTOM);
  });

  test("sets each cell in its own column, and repeats the header on no page the broken row continues onto", () => {
    const pages = paginateWithin({ title: "Schedule", content: [tall] }).pages;
    expect(pages.slice(1).some((page) => textOf(page.nodes).some((node) => node.run === "Clause"))).toBe(false);
    const columnOf = (run: string) => pages.flatMap((page) => textOf(page.nodes)).find((node) => node.run.split(" ")[0] === run)?.x;
    expect(columnOf("1")).toBe(columnOf("Clause"));
    expect(columnOf("word0")).toBe(columnOf("Text"));
  });

  test("stays one row of one cell per column in the structure tree, however many pages it crosses", () => {
    const rowsOf = (node: PdfStructureNode): PdfStructureNode[] => (node.type === "TR" ? [node] : node.children.flatMap((child) => rowsOf(child)));
    const body = rowsOf(structureTreeOf(paginateWithin({ title: "Schedule", content: [tall] }).pages)).filter((row) =>
      row.children.every((child) => child.type === "TD"),
    );
    expect(body.map((row) => row.children.length)).toEqual([2, 2]);
  });

  test("repeats the header above the next row to start a page", () => {
    const filler = Array.from({ length: 60 }, (_value, at) => [cell(`r${at}`), cell("x")]);
    const after = Table({ header: [cell("Clause"), cell("Text")], rows: [[cell("1"), cell(LONG)], ...filler] });
    const pages = paginateWithin({ title: "Schedule", content: [after] }).pages;
    expect(
      textOf(pages.at(-1)?.nodes ?? [])
        .slice(0, 2)
        .map((node) => node.run),
    ).toEqual(["Clause", "Text"]);
  });

  test("a row that fits stays one fragment", () => {
    const short = Table({ rows: [[cell("a"), cell("b")]] });
    expect(openPdfElement(short).fragments(MEASURE)).toHaveLength(1);
  });
});

describe("a row about as tall as the page less the repeated header", () => {
  const PAGE_LINES = 20;
  const paper = resolvePdfPage({ points: [PAGE_WIDTH, MARGIN * 2 + LINE * PAGE_LINES] });
  const { bottom } = computePdfContentBox(paper);
  const header = [cell("Clause"), cell("Text")];
  const short = [cell("short"), cell("row")];
  const places = [
    { position: "first", rowsWith: (row: PdfElement[]) => [row, short] },
    { position: "second", rowsWith: (row: PdfElement[]) => [short, row] },
  ];

  for (const { position, rowsWith } of places) {
    for (const { size, count } of [
      { size: "one line under", count: PAGE_LINES - 2 },
      { size: "exactly", count: PAGE_LINES - 1 },
      { size: "one line over", count: PAGE_LINES },
    ]) {
      test(`renders whole and above the bottom margin, ${size} that height and ${position} in the table`, () => {
        const lines = Array.from({ length: count }, (_value, at) => `line ${at}`);
        const rows = rowsWith([cell("tall"), Stack({ children: lines.map(cell) })]);
        const { pages, overflow } = paginateWithin({ title: "Schedule", content: [Table({ header, rows })] }, {}, paper);
        expect(overflow).toBeUndefined();
        const nodes = pages.flatMap((page) => textOf(page.nodes));
        expect(nodes.map((node) => node.run).filter((run) => run.startsWith("line "))).toEqual(lines);
        expect(nodes.map((node) => node.run)).toEqual(expect.arrayContaining(["tall", "short", "row"]));
        expect(Math.max(...nodes.map((node) => node.y))).toBeLessThanOrEqual(bottom);
      });
    }

    for (const { container, holding } of [
      { container: "KeepTogether", holding: (children: PdfElement[]) => KeepTogether({ children }) },
      { container: "Row", holding: (children: PdfElement[]) => Row({ children: [Stack({ children })] }) },
      { container: "nested Table", holding: (children: PdfElement[]) => Table({ rows: [[Stack({ children })]] }) },
    ]) {
      test(`breaks a ${container} that opens the row and does not fit under the header, ${position} in the table`, () => {
        for (const count of [PAGE_LINES - 2, PAGE_LINES - 1, PAGE_LINES, PAGE_LINES + 1]) {
          const lines = Array.from({ length: count }, (_value, at) => `line ${at}`);
          const rows = rowsWith([holding(lines.map(cell)), cell("beside")]);
          const { pages, overflow } = paginateWithin({ title: "Schedule", content: [Table({ header, rows })] }, {}, paper);
          expect(overflow).toBeUndefined();
          const nodes = pages.flatMap((page) => textOf(page.nodes));
          expect(nodes.map((node) => node.run).filter((run) => run.startsWith("line "))).toEqual(lines);
          expect(Math.max(...nodes.map((node) => node.y))).toBeLessThanOrEqual(bottom);
        }
      });
    }

    test(`answers overflow for a cell that cannot break and does not fit under the header, ${position} in the table`, () => {
      const height = LINE * PAGE_LINES - LINE / 2;
      const table = Table({ header, rows: rowsWith([Spacer({ height }), cell("beside")]) });
      const { overflow } = paginateWithin({ title: "Schedule", content: [table] }, {}, paper);
      expect(overflow).toMatchObject({ height: LINE + height, room: LINE * PAGE_LINES });
    });
  }
});

describe("a table past the argument count an engine can spread", () => {
  test("refuses a million rows by name rather than throwing", async () => {
    const rows = Array.from({ length: 1_000_000 }, () => [cell("x")]);
    const rendered = await createPdfRenderer().render({ title: "Rows", content: [Table({ rows })] });
    expect(rendered.ok ? "rendered" : rendered.error.kind).toBe("max-pages");
  });

  test("measures a row of a million cells as tall as the tallest", () => {
    const cells = Array.from({ length: 1_000_000 }, (_, index) => Spacer({ height: index === 500_000 ? 3 : 1 }));
    expect(openPdfElement(Table({ rows: [cells] })).measure(MEASURE.width).height).toBe(3);
  });
});

describe("the room a Table asks for", () => {
  const lines = (count: number): PdfElement => cell(Array.from({ length: count }, () => "x").join("\n"));
  const roomsOf = (table: PdfElement, height: number) =>
    openPdfElement(table)
      .fragments({ ...MEASURE, height })
      .map(({ reserve, advance }) => [reserve, advance]);

  test("its header reserves the first row with it, and each row asks for its own height alone", () => {
    const table = Table({ header: [cell("h")], rows: [[lines(2)], [lines(3)]] });
    expect(roomsOf(table, 700)).toEqual([
      [LINE * 3, LINE],
      [LINE * 2, LINE * 2],
      [LINE * 3, LINE * 3],
    ]);
  });

  test("a header with no rows is still drawn, and reserves itself alone", () => {
    const table = Table({ header: [cell("h")], rows: [] });
    expect(roomsOf(table, 700)).toEqual([[LINE, LINE]]);
    expect(textOf(nodesOf(table)).map((node) => node.run)).toEqual(["h"]);
  });

  test("a row is as tall as its cells wrapped to their own columns, not to the table's width", () => {
    const words = cell("one two three");
    const narrow = openPdfElement(words).measure(MEASURE.width / 12).height;
    expect([openPdfElement(words).measure(MEASURE.width).height, narrow > LINE]).toEqual([LINE, true]);
    const table = Table({ tracks: [1, 11], rows: [[words, cell("x")]] });
    expect(roomsOf(table, 700)).toEqual([[narrow, narrow]]);
  });

  test("a row that fills the page exactly stays whole, under a header and without one", () => {
    expect(roomsOf(Table({ header: [cell("h")], rows: [[lines(3)]] }), LINE * 4)).toEqual([
      [LINE * 4, LINE],
      [LINE * 3, LINE * 3],
    ]);
    expect(roomsOf(Table({ rows: [[lines(3)]] }), LINE * 3)).toEqual([[LINE * 3, LINE * 3]]);
  });

  test("in a row that splits, only the first cell that draws gives up the header's room", () => {
    const kept = (): PdfElement => KeepTogether({ children: lines(4) });
    const splitting = (first: PdfElement) => roomsOf(Table({ header: [cell("h")], rows: [[first, kept()]] }), LINE * 4).slice(1);
    expect(splitting(cell("a"))).toEqual([
      [LINE, LINE],
      [LINE * 4, LINE * 4],
    ]);
    expect(splitting(Stack({ children: [] }))).toEqual(Array.from({ length: 4 }, () => [LINE, LINE]));
  });

  test("its minimum width is its widest cell's, wherever that cell sits", () => {
    const wide = openPdfElement(cell("Rondebosch")).measure(MEASURE.width).minimum;
    expect(wide).toBeGreaterThan(1);
    expect(openPdfElement(Table({ rows: [[cell("Rondebosch"), cell("i")], [cell("i")]] })).measure(MEASURE.width).minimum).toBe(wide);
  });
});
