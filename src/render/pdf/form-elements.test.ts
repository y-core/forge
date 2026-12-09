import { describe, expect, test } from "bun:test";

import { createCursor } from "./cursor";
import { place } from "./elements";
import { OptionGroup, TickList } from "./form";
import {
  columnsElement,
  fieldsElement,
  gridTracks,
  headingElement,
  noteElement,
  optionsElement,
  subheadingElement,
  ticksElement,
} from "./form-elements";
import {
  BOLD_RUN,
  COLUMN_GUTTER,
  LABEL_GAP,
  LABEL_SIZE,
  LABEL_WIDTH,
  MARGIN,
  MARK_SIZE,
  PAGE_WIDTH,
  ROW_COLUMNS,
  SIGNATURE_GUTTER,
  TICK_GAP,
  VALUE_SIZE,
} from "./geometry";
import { computePdfContentBox, resolvePdfPage } from "./page";
import { paginateWithin } from "./paginate";
import { createPdfRenderer } from "./renderer";
import { structureTreeOf } from "./structure";
import { spanOf, trackOffsets } from "./tracks";
import { openPdfElement } from "./tree";
import type { PdfBox, PdfContent, PdfElement, PdfField, PdfNode, PdfSpan, PdfStructureNode } from "./types";
import { BASE14_TYPESETTING } from "./typesetting";

const MEASURE: PdfBox = { x: MARGIN, width: PAGE_WIDTH - MARGIN * 2, height: 700 };

function advanceOf(element: PdfElement): number {
  const cursor = createCursor(undefined);
  cursor.newPage();
  const before = cursor.y;
  place(cursor, element, MEASURE);
  return cursor.y - before;
}

describe("an element answers its height before anything paints it", () => {
  const CASES: [string, PdfElement][] = [
    ["a heading", headingElement("Part A")],
    ["a note", noteElement("A note that runs to some length so that it wraps across more than one line of the measure.")],
    ["a field row", fieldsElement([{ label: "Surname", value: "Du Toit" }])],
    ["a signature row", columnsElement([{ label: "City", value: "Cape Town" }])],
    ["a tick list", ticksElement([{ label: "One", mark: "empty" }])],
    ["an option group", optionsElement("Capacity?", [{ label: "Own name", mark: "ticked" }])],
  ];

  for (const [name, element] of CASES) {
    test(`${name}'s measured height is exactly what painting advances the baseline by`, () => {
      expect(advanceOf(element)).toBeCloseTo(openPdfElement(element).measure(MEASURE.width).height, 9);
    });
  }
});

describe("what an element wants and what it needs", () => {
  test("a field row wants the width of its longest run and needs its longest word", () => {
    const measured = openPdfElement(fieldsElement([{ label: "Surname", value: "Du Toit" }])).measure(MEASURE.width);
    expect(measured.preferred).toBeGreaterThan(0);
    expect(measured.minimum).toBeGreaterThan(0);
    expect(measured.minimum).toBeLessThanOrEqual(measured.preferred);
  });

  test("an element with no runs wants nothing", () => {
    expect(openPdfElement(fieldsElement([])).measure(MEASURE.width)).toMatchObject({ preferred: 0, minimum: 0, height: 0 });
  });
});

describe("an element lays itself out in the box it is given, not on the page", () => {
  test("a heading set in a narrower box wraps sooner and grows taller", () => {
    const heading = headingElement("A section heading long enough to need more than one line when the column narrows");
    expect(openPdfElement(heading).measure(160).height).toBeGreaterThan(openPdfElement(heading).measure(MEASURE.width).height);
  });

  test("a note set at an offset starts where its box starts", () => {
    const cursor = createCursor(undefined);
    cursor.newPage();
    place(cursor, noteElement("x"), { x: 200, width: 100, height: MEASURE.height });
    const run = (cursor.pages[0]?.nodes ?? []).find((node) => node.kind === "text");
    expect(run?.kind === "text" ? run.x : 0).toBe(200);
  });
});

describe("the printed grid is the track model", () => {
  test("resolves twelve uniform tracks across the measure it is given", () => {
    const widths = gridTracks(MEASURE.width);
    expect(widths).toHaveLength(ROW_COLUMNS);
    expect(widths[0]).toBeCloseTo((MEASURE.width - COLUMN_GUTTER * (ROW_COLUMNS - 1)) / ROW_COLUMNS, 9);
  });
});

describe("a field row refuses a placement outside the twelve columns when it is built", () => {
  const uncheckedSpan = (span: number): PdfSpan => span as PdfSpan;

  const REFUSED: [string, PdfField[], RegExp][] = [
    ["a start of 0", [{ label: "Surname", start: 0, span: 4 }], /"Surname".*column 0/],
    ["a start of 13", [{ label: "Surname", start: 13, span: 1 }], /"Surname".*column 13/],
    ["a start that is not a whole column", [{ label: "Surname", start: 2.5, span: 4 }], /"Surname".*column 2\.5/],
    ["a span of 0", [{ label: "Surname", start: 1, span: uncheckedSpan(0) }], /"Surname".*spans 0 columns/],
    ["a negative span", [{ label: "Surname", start: 1, span: uncheckedSpan(-1) }], /"Surname".*spans -1 columns/],
    ["a span that is not a whole number of columns", [{ label: "Surname", start: 1, span: uncheckedSpan(2.5) }], /"Surname".*spans 2\.5 columns/],
    ["a span that runs past column 12", [{ label: "Surname", start: 10, span: 4 }], /"Surname".*10–13/],
    [
      "an auto-placed field after a full row",
      [
        { label: "Surname", span: 12 },
        { label: "Initials", span: 2 },
      ],
      /"Initials".*column 13/,
    ],
  ];

  for (const [name, fields, message] of REFUSED) {
    test(`throws a RangeError naming the field for ${name}`, () => {
      expect(() => fieldsElement(fields)).toThrow(RangeError);
      expect(() => fieldsElement(fields)).toThrow(message);
    });
  }

  test("sets a valid layout at the columns it asked for", () => {
    const cursor = createCursor(undefined);
    cursor.newPage();
    place(
      cursor,
      fieldsElement([
        { label: "Surname", span: 6, labels: "above" },
        { label: "Initials", span: 3, labels: "above" },
        { label: "Title", start: 10, span: 3, labels: "above" },
      ]),
      MEASURE,
    );
    const offsets = trackOffsets(gridTracks(MEASURE.width), COLUMN_GUTTER);
    const xs = (cursor.pages[0]?.nodes ?? []).flatMap((node) => (node.kind === "text" ? [node.x] : []));
    expect(xs).toEqual([0, 6, 9].map((column) => MEASURE.x + (offsets[column] ?? Number.NaN)));
  });
});

describe("a field with no span fills the rest of its row", () => {
  function answerRules(fields: PdfField[]): { x: number; width: number }[] {
    const cursor = createCursor(undefined);
    cursor.newPage();
    place(cursor, fieldsElement(fields), MEASURE);
    return (cursor.pages[0]?.nodes ?? []).flatMap((node) => {
      if (node.kind !== "path") return [];
      const [from, to] = node.commands;
      return from?.op === "move" && to?.op === "line" ? [{ x: from.x, width: to.x - from.x }] : [];
    });
  }

  function columnsAt(start: number, count: number): { x: number; width: number } {
    const widths = gridTracks(MEASURE.width);
    const offsets = trackOffsets(widths, COLUMN_GUTTER);
    return { x: MEASURE.x + (offsets[start - 1] ?? Number.NaN), width: spanOf(widths, start - 1, count, COLUMN_GUTTER) };
  }

  test("after a field of eight columns, it takes columns 9–12", () => {
    const rules = answerRules([
      { label: "Street", span: 8, labels: "above" },
      { label: "Code", labels: "above" },
    ]);
    expect(rules).toEqual([columnsAt(1, 8), columnsAt(9, 4)]);
  });

  test("from an explicit start of column 5, it takes columns 5–12", () => {
    expect(answerRules([{ label: "Code", start: 5, labels: "above" }])).toEqual([columnsAt(5, 8)]);
  });
});

function pathsOf(node: PdfStructureNode, above: readonly string[] = []): { path: string[]; leaf: PdfStructureNode }[] {
  const here = [...above, node.type];
  return node.children.length === 0 ? [{ path: here, leaf: node }] : node.children.flatMap((child) => pathsOf(child, here));
}

function treeOf(content: PdfContent): PdfStructureNode {
  return structureTreeOf(paginateWithin({ title: "Declaration", content }).pages);
}

describe("a tick list reaches the tree as a list whose items say their own state", () => {
  const TICKS = TickList({
    items: [
      { label: "Certified copy of identity document attached", mark: "ticked" },
      { label: "Proof of residential address attached", mark: "empty" },
    ],
  });

  test("makes one list of two items, with no element for the row they share", () => {
    const found = pathsOf(treeOf([TICKS])).filter((entry) => entry.path.includes("L"));
    const items = found.map((entry) => entry.path.slice(entry.path.indexOf("L")));
    expect(items.every((path) => path[1] === "LI")).toBe(true);
    expect(new Set(items.map((path) => path.length))).toEqual(new Set([3]));
    expect(items.filter((path) => path[2] === "Lbl")).toHaveLength(2);
    expect(items.filter((path) => path[2] === "LBody")).toHaveLength(2);
  });

  test("gives each item's label the alternate text that distinguishes the two states", () => {
    const labels = pathsOf(treeOf([TICKS]))
      .filter((entry) => entry.leaf.type === "Lbl")
      .map((entry) => entry.leaf.alt);
    expect(labels).toEqual(["ticked", "empty"]);
  });

  test("carries the item's own words in its body", () => {
    const bodies = pathsOf(treeOf([TICKS]))
      .filter((entry) => entry.leaf.type === "LBody")
      .map((entry) => entry.leaf.text);
    expect(bodies[0]).toContain("Certified copy");
    expect(bodies[1]).toContain("Proof of residential address");
  });

  test("declares the list unnumbered, since a tick box is not an ordinal", async () => {
    const rendered = await createPdfRenderer({ tagged: true, compress: false }).render({ title: "Declaration", content: [TICKS] });
    if (!rendered.ok) throw new Error(rendered.error.message);
    expect(new TextDecoder("latin1").decode(rendered.data)).toContain("/A << /O /List /ListNumbering /None >>");
  });
});

describe("an option group is the same list, asked as a question", () => {
  test("makes one list whose items each carry a label and a body", () => {
    const options = OptionGroup({
      label: "In what capacity is the interest held?",
      options: [
        { label: "In my own name", mark: "ticked" },
        { label: "Through a trust", mark: "empty" },
        { label: "Through a company", mark: "crossed" },
      ],
    });
    const found = pathsOf(treeOf([options])).filter((entry) => entry.path.includes("L"));
    expect(found.filter((entry) => entry.leaf.type === "Lbl").map((entry) => entry.leaf.alt)).toEqual(["ticked", "empty", "crossed"]);
    expect(found.filter((entry) => entry.leaf.type === "LBody")).toHaveLength(3);
  });
});

function nodesOf(element: PdfElement): PdfNode[] {
  const cursor = createCursor(undefined);
  cursor.newPage();
  place(cursor, element, MEASURE);
  return cursor.pages[0]?.nodes ?? [];
}

function valueTexts(element: PdfElement): { x: number; text: string }[] {
  return nodesOf(element).flatMap((node) => (node.kind === "text" && node.tag === "value" ? [{ x: node.x, text: node.run }] : []));
}

const RIGHT = MEASURE.x + MEASURE.width;

describe("a printed mark leaves room to write in", () => {
  test("draws every mark as an outline, never a fill", () => {
    const marks = ticksElement([
      { label: "Ticked", mark: "ticked" },
      { label: "Empty", mark: "empty" },
      { label: "Crossed", mark: "crossed" },
    ]);
    const paths = nodesOf(marks).filter((node) => node.kind === "path");
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.every((node) => node.paint === "stroke")).toBe(true);
  });
});

describe("where an option group's boxes start", () => {
  const OPTIONS = [
    { label: "Yes", mark: "ticked" },
    { label: "No", mark: "empty" },
  ] as const;

  test("sets a narrow group under a wrapping question flush right, ending where the measure ends", () => {
    const values = valueTexts(optionsElement("In what capacity is the interest held by the declarant?", OPTIONS));
    const last = values.at(-1);
    expect(last?.text).toBe("No");
    expect((last?.x ?? 0) + BASE14_TYPESETTING.width("No", VALUE_SIZE)).toBeCloseTo(RIGHT, 6);
  });

  test("starts a group under a one-line question at the value column", () => {
    const values = valueTexts(optionsElement("Capacity?", OPTIONS));
    expect(values[0]?.x).toBeCloseTo(MEASURE.x + LABEL_WIDTH + LABEL_GAP + MARK_SIZE + TICK_GAP, 6);
  });
});

describe("a signature row's rules", () => {
  function rulesOf(element: PdfElement): { x: number; width: number }[] {
    return nodesOf(element).flatMap((node) => {
      if (node.kind !== "path") return [];
      const [from, to] = node.commands;
      return from?.op === "move" && to?.op === "line" ? [{ x: from.x, width: to.x - from.x }] : [];
    });
  }

  test("runs the last cell's rule to the margin, while every other stops a gutter short of its span", () => {
    const rules = rulesOf(
      columnsElement([
        { label: "Signature", blank: true },
        { label: "Date", blank: true },
      ]),
    );
    expect(rules[0]?.width).toBeCloseTo(MEASURE.width / 2 - SIGNATURE_GUTTER, 6);
    expect((rules[1]?.x ?? 0) + (rules[1]?.width ?? 0)).toBeCloseTo(RIGHT, 6);
  });
});

describe("an inline label column", () => {
  test("is as wide as its label measures, so the answer follows a short label a gap later", () => {
    const values = valueTexts(fieldsElement([{ label: "Name", value: "Du Toit" }]));
    expect(values[0]?.x).toBeCloseTo(MEASURE.x + BASE14_TYPESETTING.width("Name", LABEL_SIZE, BOLD_RUN) + LABEL_GAP, 6);
  });
});

describe("a single-block element no page could hold breaks rather than printing off the page", () => {
  const LONG = Array.from({ length: 2400 }, (_value, at) => `word${at}`).join(" ");
  const BOTTOM = computePdfContentBox(resolvePdfPage()).bottom;
  const CASES: [string, PdfElement][] = [
    ["a field row", fieldsElement([{ label: "Address", value: LONG, span: 8 }, { label: "Code" }])],
    ["a field row with its label above", fieldsElement([{ label: "Address", value: LONG, labels: "above" }])],
    ["an option group", optionsElement(LONG, [{ label: "Yes", mark: "ticked" }])],
    [
      "a tick row",
      ticksElement([
        { label: LONG, mark: "ticked" },
        { label: "Short", mark: "empty" },
      ]),
    ],
    [
      "a signature row",
      columnsElement([
        { label: "Statement", value: LONG },
        { label: "Signature", blank: true },
      ]),
    ],
    ["a heading", headingElement(LONG)],
    ["a subheading", subheadingElement(LONG)],
  ];

  for (const [name, element] of CASES) {
    test(`${name} puts no run below the bottom margin and leaves no page empty`, () => {
      const pages = paginateWithin({ title: "Declaration", content: [element] }).pages;
      const runs = pages.map((page) => page.nodes.filter((node) => node.kind === "text"));
      expect(pages.length).toBeGreaterThan(1);
      expect(runs.every((page) => page.length > 0)).toBe(true);
      expect(Math.max(...runs.flat().map((node) => node.y))).toBeLessThanOrEqual(BOTTOM);
    });

    test(`${name} advances by the height it measures, whole or broken`, () => {
      const broken = openPdfElement(element).fragments(MEASURE, BASE14_TYPESETTING);
      const advanced = broken.reduce((total, fragment) => total + fragment.advance, 0);
      expect(broken.length).toBeGreaterThan(1);
      expect(advanced).toBeCloseTo(openPdfElement(element).measure(MEASURE.width).height, 9);
    });
  }

  test("a field row that fits stays one fragment, so its cells keep their shared baseline", () => {
    expect(openPdfElement(fieldsElement([{ label: "Surname", value: "Du Toit" }])).fragments(MEASURE, BASE14_TYPESETTING)).toHaveLength(1);
  });

  test("a broken field row sets every line of its answer once", () => {
    const value = Array.from({ length: 900 }, (_value, at) => `w${at}`).join(" ");
    const pages = paginateWithin({ title: "Declaration", content: [fieldsElement([{ label: "Address", value }])] }).pages;
    const set = pages.flatMap((page) => page.nodes).flatMap((node) => (node.kind === "text" && node.tag === "value" ? [node.run] : []));
    expect(set.join(" ")).toBe(value);
  });
});

describe("a heading or title in capitals", () => {
  test("sets a µ or ƒ the base-14 faces carry rather than refusing the capital they cannot", () => {
    const pages = paginateWithin({ title: "Dose µg", content: [headingElement("Dose 5 µg at ƒ/2")] }).pages;
    const runs = pages.flatMap((page) => page.nodes).flatMap((node) => (node.kind === "text" ? [node.run] : []));
    expect(runs).toEqual(["DOSE µG", "DOSE 5 µG AT ƒ/2"]);
  });
});

describe("an option group past the argument count an engine can spread", () => {
  test("measures a million options as wide as the widest", () => {
    const options = Array.from({ length: 1_000_000 }, (_, index) => ({
      label: index === 500_000 ? "The widest option" : "b",
      mark: "empty" as const,
    }));
    const measured = openPdfElement(OptionGroup({ label: "a", options })).measure(MEASURE.width);
    expect(measured.preferred).toBe(BASE14_TYPESETTING.preferred("The widest option", VALUE_SIZE, {}));
  });
});
