import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { readPdfArtwork } from "../artwork";
import type { PdfArtwork } from "../types";
import { parseSvgPathCommands, convertSvgToMark } from "./mark";
import type { MarkData } from "./types";

const MARK_DATA_IS_ARTWORK: [MarkData] extends [PdfArtwork] ? true : false = true;

const root = resolve(import.meta.dir, "../../../..");

function wrapped(shapes: string): string {
  return `<svg viewBox="0 0 100 50">${shapes}</svg>`;
}

describe("an SVG path becomes the commands a renderer draws", () => {
  test("reads absolute moves and lines as they are written", () => {
    expect(parseSvgPathCommands("M 10 20 L 30 40 Z")).toEqual([{ op: "move", x: 10, y: 20 }, { op: "line", x: 30, y: 40 }, { op: "close" }]);
  });

  test("resolves a relative command against the point before it", () => {
    expect(parseSvgPathCommands("m 10 10 l 5 5")).toEqual([
      { op: "move", x: 10, y: 10 },
      { op: "line", x: 15, y: 15 },
    ]);
  });

  test("a horizontal or vertical line keeps the other coordinate it was already at", () => {
    expect(parseSvgPathCommands("M 10 20 H 40 V 5")).toEqual([
      { op: "move", x: 10, y: 20 },
      { op: "line", x: 40, y: 20 },
      { op: "line", x: 40, y: 5 },
    ]);
  });

  test("a repeated coordinate pair after a move continues as a line, as SVG says it does", () => {
    expect(parseSvgPathCommands("M 0 0 10 10 20 20")).toEqual([
      { op: "move", x: 0, y: 0 },
      { op: "line", x: 10, y: 10 },
      { op: "line", x: 20, y: 20 },
    ]);
  });

  test("a quadratic becomes the cubic that draws the same curve, since PDF has no quadratic", () => {
    expect(parseSvgPathCommands("M 0 0 Q 30 0 30 30")).toEqual([
      { op: "move", x: 0, y: 0 },
      { op: "curve", x1: 20, y1: 0, x2: 30, y2: 10, x: 30, y: 30 },
    ]);
  });

  test("a smooth cubic reflects the control point before it rather than being given one", () => {
    const [, , smooth] = parseSvgPathCommands("M 0 0 C 10 0 20 10 20 20 S 30 40 40 40");
    expect(smooth).toMatchObject({ op: "curve", x1: 20, y1: 30 });
  });

  test("a smooth quadratic reflects the control point of the quadratic before it", () => {
    const [, , smooth] = parseSvgPathCommands("M 0 0 Q 30 0 30 30 T 30 60");
    expect(smooth).toEqual({ op: "curve", x1: 30, y1: 50, x2: 30, y2: 60, x: 30, y: 60 });
  });

  for (const [name, d, x1, y1] of [
    ["a quadratic", "M 0 0 Q 30 0 30 30 S 40 40 50 50", 30, 30],
    ["a close", "M 0 0 C 10 0 20 10 20 20 Z S 40 40 50 50", 0, 0],
  ] as const) {
    test(`a smooth cubic after ${name} takes the current point as its first control`, () => {
      expect(parseSvgPathCommands(d).at(-1)).toEqual({ op: "curve", x1, y1, x2: 40, y2: 40, x: 50, y: 50 });
    });
  }

  for (const [name, d, x1, y1, x2, y2] of [
    ["a cubic", "M 0 0 C 10 0 20 10 30 30 T 30 60", 30, 30, 30, 40],
    ["a close", "M 0 0 Q 30 0 30 30 Z T 30 60", 0, 0, 10, 20],
  ] as const) {
    test(`a smooth quadratic after ${name} takes the current point as its control`, () => {
      expect(parseSvgPathCommands(d).at(-1)).toEqual({ op: "curve", x1, y1, x2, y2, x: 30, y: 60 });
    });
  }

  test("closes back to the last point a move opened, not to the origin", () => {
    expect(parseSvgPathCommands("M 5 5 L 9 9 Z L 7 7")).toEqual([
      { op: "move", x: 5, y: 5 },
      { op: "line", x: 9, y: 9 },
      { op: "close" },
      { op: "line", x: 7, y: 7 },
    ]);
  });

  test("declines an elliptical arc by name, and says what to export instead", () => {
    expect(() => parseSvgPathCommands("M 0 0 A 5 5 0 0 1 10 10")).toThrow(/arcs flattened/);
  });

  test("refuses a segment whose numbers do not fill its command's argument sets, rather than reading the gap as 0", () => {
    expect(() => parseSvgPathCommands("M 0 0 L 10 10 20")).toThrow(
      "convertSvgToMark: a L segment carries 3 numbers and takes them in sets of 2 — re-export the mark's path data",
    );
    expect(() => parseSvgPathCommands("M 0 0 C 1 2 3 4 5")).toThrow(/a C segment carries 5 numbers and takes them in sets of 6/);
    expect(() => parseSvgPathCommands("M 0 0 L")).toThrow(/a L segment carries 0 numbers/);
    expect(() => parseSvgPathCommands("M 0 0 L 5 5 Z 7")).toThrow(/a Z segment carries 1 numbers and takes none/);
    expect(parseSvgPathCommands("M 0 0 L 10 10 20 20")).toEqual([
      { op: "move", x: 0, y: 0 },
      { op: "line", x: 10, y: 10 },
      { op: "line", x: 20, y: 20 },
    ]);
  });
});

describe("the shapes an SVG draws besides a path", () => {
  test("a circle is four cubic arcs, closed, because PDF has no circle of its own", () => {
    const [drawn] = convertSvgToMark(wrapped('<circle cx="50" cy="25" r="10" />')).paths;
    expect(drawn?.commands.filter((command) => command.op === "curve")).toHaveLength(4);
    expect(drawn?.commands[0]).toEqual({ op: "move", x: 60, y: 25 });
  });

  test("an ellipse turns on a radius per axis", () => {
    const [drawn] = convertSvgToMark(wrapped('<ellipse cx="0" cy="0" rx="20" ry="10" />')).paths;
    expect(drawn?.commands[0]).toEqual({ op: "move", x: 20, y: 0 });
  });

  test("a rectangle is its four corners, so the artifact carries one kind of shape", () => {
    const [drawn] = convertSvgToMark(wrapped('<rect x="1" y="2" width="4" height="8" />')).paths;
    expect(drawn?.commands).toEqual([
      { op: "move", x: 1, y: 2 },
      { op: "line", x: 5, y: 2 },
      { op: "line", x: 5, y: 10 },
      { op: "line", x: 1, y: 10 },
      { op: "close" },
    ]);
  });

  test("reads a shape's own attribute, never one whose name ends in it", () => {
    const shapes = '<path id="logo" d="M 0 0 L 10 10 Z" /><rect stroke="#000" stroke-width="2" x="10" y="0" width="40" height="10" />';
    const [path, rect] = convertSvgToMark(wrapped(shapes)).paths;
    expect([path?.commands, rect?.commands[1]]).toEqual([
      [{ op: "move", x: 0, y: 0 }, { op: "line", x: 10, y: 10 }, { op: "close" }],
      { op: "line", x: 50, y: 0 },
    ]);
  });

  test("a polygon closes on the point it started from", () => {
    const [drawn] = convertSvgToMark(wrapped('<polygon points="0,0 10,0 5,8" />')).paths;
    expect(drawn?.commands.at(-1)).toEqual({ op: "close" });
  });
});

describe("the paint a shape carries", () => {
  test("a hex fill becomes the device-RGB fractions a renderer sets", () => {
    expect(convertSvgToMark(wrapped('<rect width="1" height="1" fill="#ff8000" />')).paths[0]?.fill).toEqual([1, 0x80 / 255, 0]);
  });

  test("a three-digit hex is the six-digit one it stands for", () => {
    expect(convertSvgToMark(wrapped('<rect width="1" height="1" fill="#f00" />')).paths[0]?.fill).toEqual([1, 0, 0]);
  });

  test('fill="none" carries no fill, rather than a black one', () => {
    expect(convertSvgToMark(wrapped('<rect width="1" height="1" fill="none" stroke="#000" />')).paths[0]?.fill).toBeUndefined();
  });

  test("a shape that names no fill takes black, which is what SVG's own default is", () => {
    expect(convertSvgToMark(wrapped('<rect width="1" height="1" />')).paths[0]?.fill).toEqual([0, 0, 0]);
  });

  test("carries a stroke and its width where the shape is stroked", () => {
    const [drawn] = convertSvgToMark(wrapped('<rect width="1" height="1" stroke="#fff" stroke-width="2.5" />')).paths;
    expect(drawn).toMatchObject({ stroke: [1, 1, 1], weight: 2.5 });
  });

  test("refuses a stroke-width carrying a unit, which would be written as no number at all", () => {
    expect(() => convertSvgToMark(wrapped('<rect width="1" height="1" stroke="#000" stroke-width="1.5px" />'))).toThrow(
      /stroke-width 1.5px is not a plain number/,
    );
  });

  test("refuses a stroke-width that is not a number", () => {
    expect(() => convertSvgToMark(wrapped('<rect width="1" height="1" stroke="#000" stroke-width="thin" />'))).toThrow(/not a plain number/);
  });

  test("refuses a color notation it does not read, rather than drawing it as black", () => {
    expect(() => convertSvgToMark(wrapped('<rect width="1" height="1" fill="rebeccapurple" />'))).toThrow(/#rgb or #rrggbb/);
  });

  test("drops a shape painted neither way, which SVG draws nothing for", () => {
    const { paths } = convertSvgToMark(wrapped('<rect width="1" height="1" fill="none" /><rect width="2" height="2" fill="#f00" />'));
    expect(paths).toHaveLength(1);
    expect(paths[0]?.fill).toEqual([1, 0, 0]);
  });

  test("an SVG whose every shape is painted neither way converts to nothing at all", () => {
    expect(() => convertSvgToMark(wrapped('<rect width="1" height="1" fill="none" />'))).toThrow(/carries no shape/);
  });
});

describe("the coordinate space the artifact is drawn out of", () => {
  test("takes the viewBox, which is what a mark's own coordinates mean", () => {
    expect(convertSvgToMark(wrapped('<rect width="1" height="1" />'))).toMatchObject({ width: 100, height: 50 });
  });

  test("falls back to the declared width and height where there is no viewBox", () => {
    expect(convertSvgToMark('<svg width="40" height="20"><rect width="1" height="1" /></svg>')).toMatchObject({ width: 40, height: 20 });
  });

  test("moves every shape by a viewBox origin, so the artwork starts at 0 0", () => {
    const shapes = '<rect x="50" y="20" width="10" height="5" /><path d="M 60 30 C 61 31 62 32 63 33" />';
    const { width, height, paths } = convertSvgToMark(`<svg viewBox="50 20 100 40">${shapes}</svg>`);
    expect([width, height]).toEqual([100, 40]);
    expect(paths[0]?.commands.slice(0, 3)).toEqual([
      { op: "move", x: 0, y: 0 },
      { op: "line", x: 10, y: 0 },
      { op: "line", x: 10, y: 5 },
    ]);
    expect(paths[1]?.commands).toEqual([
      { op: "move", x: 10, y: 10 },
      { op: "curve", x1: 11, y1: 11, x2: 12, y2: 12, x: 13, y: 13 },
    ]);
  });

  test("refuses an SVG with no coordinate space at all", () => {
    expect(() => convertSvgToMark('<svg><rect width="1" height="1" /></svg>')).toThrow(/coordinate space/);
  });

  test("refuses a viewBox with no width, which every coordinate is scaled out of", () => {
    expect(() => convertSvgToMark('<svg viewBox="0 0 0 50"><rect width="1" height="1" /></svg>')).toThrow(/viewBox has no area/);
  });

  test("refuses a viewBox with a negative height", () => {
    expect(() => convertSvgToMark('<svg viewBox="0 0 50 -5"><rect width="1" height="1" /></svg>')).toThrow(/viewBox has no area/);
  });

  test("refuses a declared width and height that are not positive numbers", () => {
    expect(() => convertSvgToMark('<svg width="0" height="20"><rect width="1" height="1" /></svg>')).toThrow(/plain numbers above 0/);
    expect(() => convertSvgToMark('<svg width="40px" height="20px"><rect width="1" height="1" /></svg>')).toThrow(/plain numbers above 0/);
  });

  test("refuses a path coordinate out of a number's range, which would be written as null", () => {
    expect(() => convertSvgToMark(wrapped('<path d="M 0 0 L 1e999 5" />'))).toThrow(/convertSvgToMark: 1e999 is not a finite number/);
  });

  test("refuses a shape attribute out of a number's range", () => {
    expect(() => convertSvgToMark(wrapped('<rect x="1e999" width="1" height="1" />'))).toThrow(/convertSvgToMark: 1e999 is not a finite number/);
  });

  test("refuses a shape attribute that is not a number", () => {
    expect(() => convertSvgToMark(wrapped('<circle cx="10px" cy="5" r="2" />'))).toThrow(/convertSvgToMark: 10px is not a finite number/);
  });

  test("refuses a polygon point out of a number's range", () => {
    expect(() => convertSvgToMark(wrapped('<polygon points="0 0 1e999 0 5 5" />'))).toThrow(/convertSvgToMark: 1e999 is not a finite number/);
  });

  test("refuses a viewBox out of a number's range, which its area check alone would pass", () => {
    expect(() => convertSvgToMark('<svg viewBox="0 0 1e999 10"><rect width="1" height="1" /></svg>')).toThrow(
      /convertSvgToMark: 1e999 is not a finite number/,
    );
  });

  test("refuses a declared width out of a number's range", () => {
    expect(() => convertSvgToMark('<svg width="1e999" height="20"><rect width="1" height="1" /></svg>')).toThrow(/plain numbers above 0/);
  });

  test("refuses an SVG carrying no shape it converts", () => {
    expect(() => convertSvgToMark(wrapped("<title>empty</title>"))).toThrow(/no shape/);
  });

  test("refuses a transform on a shape, rather than dropping the geometry it carries", () => {
    expect(() => convertSvgToMark(wrapped('<rect width="1" height="1" transform="translate(10 10)" />'))).toThrow(/transform is not composited/);
  });

  test("refuses a transform on an enclosing group, which this parser never even reads", () => {
    expect(() => convertSvgToMark(wrapped('<g transform="scale(2)"><rect width="1" height="1" /></g>'))).toThrow(/transform is not composited/);
  });

  for (const [name, element] of [
    ["line", '<line x1="0" y1="0" x2="9" y2="9" stroke="#000" />'],
    ["polyline", '<polyline points="0 0 9 9" />'],
    ["use", '<use href="#a" />'],
    ["text", "<text>Co</text>"],
  ]) {
    test(`refuses a <${name}>, a drawing element it would otherwise drop`, () => {
      expect(() => convertSvgToMark(wrapped(`<rect width="1" height="1" />${element}`))).toThrow(`a <${name}> is not converted`);
    });
  }

  test("refuses paint set in a style, which it would otherwise draw black", () => {
    expect(() => convertSvgToMark(wrapped('<rect width="1" height="1" style="fill:#336699" />'))).toThrow("style on <rect> is not read");
    expect(() => convertSvgToMark(wrapped('<style>rect { fill: #336699 }</style><rect width="1" height="1" />'))).toThrow(
      /<style> is not converted/,
    );
  });

  test("refuses an opacity, which a mark's opaque inks would otherwise drop", () => {
    expect(() => convertSvgToMark(wrapped('<rect width="1" height="1" fill-opacity="0.5" />'))).toThrow("fill-opacity on <rect> is not read");
  });

  test("refuses paint on an enclosing group, which its shapes would otherwise not inherit", () => {
    expect(() => convertSvgToMark(wrapped('<g fill="#336699"><rect width="1" height="1" /></g>'))).toThrow("fill on <g> is not inherited");
    expect(() => convertSvgToMark('<svg viewBox="0 0 9 9" stroke="#000"><rect width="1" height="1" /></svg>')).toThrow("stroke on <svg>");
  });
});

describe("what the converter does not read is refused, never dropped", () => {
  const RECT = '<rect width="1" height="1" />';

  for (const [name, attribute] of [
    ["rx", 'rx="4"'],
    ["fill-rule", 'fill-rule="evenodd"'],
    ["clip-path", 'clip-path="url(#a)"'],
    ["mask", 'mask="url(#m)"'],
    ["display", 'display="none"'],
    ["visibility", "visibility='hidden'"],
    ["stroke-dasharray", 'stroke-dasharray="2 2"'],
    ["stroke-linecap", 'stroke-linecap="round"'],
    ["style", "style='fill:#ff0000'"],
    ["inkscape:label", 'inkscape:label="Layer"'],
  ]) {
    test(`refuses ${name} on a shape, by name`, () => {
      expect(() => convertSvgToMark(wrapped(`<rect width="1" height="1" ${attribute} />`))).toThrow(`${name} on <rect> is not read`);
    });
  }

  for (const [name, markup] of [
    ["clipPath", `<clipPath id="a">${RECT}</clipPath>`],
    ["defs", `<defs>${RECT}</defs>`],
    ["mask", `<mask id="m">${RECT}</mask>`],
    ["symbol", `<symbol id="s">${RECT}</symbol>`],
    ["svg", `<svg viewBox="0 0 9 9">${RECT}</svg>`],
    ["linearGradient", '<linearGradient id="g" />'],
  ]) {
    test(`refuses a <${name}>, whatever it holds`, () => {
      expect(() => convertSvgToMark(wrapped(`${RECT}${markup}`))).toThrow(`a <${name}> is not converted`);
    });
  }

  test("refuses an attribute the root would scale or clip the drawing by", () => {
    expect(() => convertSvgToMark(`<svg viewBox="0 0 9 9" preserveAspectRatio="none">${RECT}</svg>`)).toThrow("preserveAspectRatio on <svg>");
  });

  test("reads a single-quoted attribute as its double-quoted twin", () => {
    const shape = '<path d="M0 0L10 10Z" fill="#ff0000" stroke="#000" stroke-width="2" />';
    const twin = shape.replaceAll('"', "'");
    expect(convertSvgToMark(`<svg viewBox='0 0 100 50'>${twin}</svg>`)).toEqual(convertSvgToMark(wrapped(shape)));
    expect(convertSvgToMark(wrapped(twin)).paths[0]?.fill).toEqual([1, 0, 0]);
  });

  test("draws nothing from a comment, a title, a description or metadata, and takes what only labels a drawing", () => {
    const labels = '<title>A <b>mark</b></title><desc id="d">x</desc><metadata><rdf:RDF><rect width="9" height="9" /></rdf:RDF></metadata>';
    const svg = `<?xml version="1.0"?>\n<!DOCTYPE svg [<!ENTITY ns "http://www.w3.org/2000/svg">]>\n<!-- <rect width="8" height="8" /> -->
      <svg xmlns="&ns;" xmlns:xlink="http://www.w3.org/1999/xlink" role="img" aria-label="a > b" viewBox="0 0 100 50" width="1in" height="2in">
      ${labels}<title/><g id="layer" class="k" data-name="x">${RECT}</g></svg>`;
    expect(convertSvgToMark(svg)).toEqual(convertSvgToMark(wrapped(RECT)));
  });

  for (const [fault, markup] of [
    ["a comment that never closes", `${RECT}<!-- <rect width="2" height="2" />`],
    ["an attribute without quotes", "<rect width=1 height=1 />"],
    ["a CDATA section", `${RECT}<![CDATA[ x ]]>`],
    ["a stylesheet instruction", `<?xml-stylesheet href="a.css"?>${RECT}`],
  ]) {
    test(`refuses markup it cannot tokenize: ${fault}`, () => {
      expect(() => convertSvgToMark(wrapped(markup ?? ""))).toThrow(/convertSvgToMark: the markup at "<.*" is not read/);
    });
  }

  test("refuses a document whose root is not an <svg>", () => {
    expect(() => convertSvgToMark(RECT)).toThrow("the document's root is not an <svg>");
  });

  for (const [value, markup] of [
    ["M0 0&#10;L10 10", '<path d="M0 0&#10;L10 10" />'],
    ["0,0 10,0 5px,8", '<polygon points="0,0 10,0 5px,8" />'],
    ["M0 0L10 10B5 5", '<path d="M0 0L10 10B5 5" />'],
  ] as const) {
    test(`refuses the coordinates \`${value}\`, rather than reading the numbers out of them`, () => {
      expect(() => convertSvgToMark(wrapped(markup))).toThrow(/is not read as coordinates/);
    });
  }

  test("refuses path data that draws before it moves, which a PDF path cannot", () => {
    expect(() => convertSvgToMark(wrapped('<path d="L10 10" />'))).toThrow("path data begins with L and not a move");
    expect(() => convertSvgToMark(wrapped('<path d="10 10L20 20" />'))).toThrow("path data begins with 1 and not a move");
  });

  test("reads the number forms SVG allows, a leading plus and a trailing point included", () => {
    expect(parseSvgPathCommands("M+1.5.5L-3-4 5. 6e1")).toEqual([
      { op: "move", x: 1.5, y: 0.5 },
      { op: "line", x: -3, y: -4 },
      { op: "line", x: 5, y: 60 },
    ]);
  });

  test("drops a path with no data, which SVG draws nothing for", () => {
    expect(convertSvgToMark(wrapped(`<path /><path d=" " />${RECT}`)).paths).toHaveLength(1);
  });

  test("a stroke with no width takes SVG's default of 1, and a width of 0 strokes nothing", () => {
    const [bare, none] = convertSvgToMark(
      wrapped('<rect width="1" height="1" stroke="#000" /><rect width="1" height="1" stroke="#000" stroke-width="0" />'),
    ).paths;
    expect(bare?.weight).toBe(1);
    expect(none?.stroke).toBeUndefined();
  });
});

describe("the artifact is what the PDF engine reads", () => {
  test("the build's output type is one the engine draws", () => {
    expect(MARK_DATA_IS_ARTWORK).toBe(true);
  });

  test("a converted mark with fill, stroke, weight, curves and close passes the engine's reader unchanged", () => {
    const mark = convertSvgToMark(
      wrapped(
        '<path d="M 0 0 C 10 0 20 10 20 20 Q 30 30 40 20 Z" fill="#336699" stroke="#000" stroke-width="1.5" /><circle cx="50" cy="25" r="10" />',
      ),
    );
    expect(readPdfArtwork(mark)).toStrictEqual({ ok: true, data: mark });
  });

  test("the committed artifact is what converting its own SVG produces", () => {
    const svg = readFileSync(join(root, "tests/fixtures/mark/mark.svg"), "utf-8");
    const committed = JSON.parse(readFileSync(join(root, "tests/fixtures/mark/mark.json"), "utf-8")) as MarkData;
    expect(convertSvgToMark(svg)).toEqual(committed);
  });

  test("the committed artifact passes the engine's reader unchanged", () => {
    const committed: unknown = JSON.parse(readFileSync(join(root, "tests/fixtures/mark/mark.json"), "utf-8"));
    expect(readPdfArtwork(committed)).toStrictEqual({ ok: true, data: committed });
  });
});
