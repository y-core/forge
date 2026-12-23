import { describe, expect, test } from "bun:test";

import { Stack, Text } from "./components";
import { createCursor } from "./cursor";
import { place } from "./elements";
import { MARGIN, PAGE_WIDTH } from "./geometry";
import { Image, Panel, Path } from "./graphics";
import { paginateWithin } from "./paginate";
import { createPdfPen } from "./path";
import { structureElements } from "./structure";
import { openPdfElement } from "./tree";
import type { Ink, PdfBox, PdfElement, PdfImage, PdfNode, PdfShading, PdfShadingStops } from "./types";

const MEASURE: PdfBox = { x: MARGIN, width: PAGE_WIDTH - MARGIN * 2, height: 700 };

const STOPS: PdfShadingStops = [
  { at: 0, ink: [1, 1, 1] },
  { at: 1, ink: [0, 0, 0] },
];

function nodesOf(element: PdfElement): PdfNode[] {
  const cursor = createCursor(undefined);
  cursor.newPage();
  const from = cursor.pages.at(-1)?.nodes.length ?? 0;
  place(cursor, element, MEASURE);
  return (cursor.pages.at(-1)?.nodes ?? []).slice(from);
}

const chevron = createPdfPen().move(0, 0).line(6, 6).line(0, 12).commands();

describe("Path", () => {
  test("draws its commands from its own top-left corner, wherever the box puts it", () => {
    const [node] = nodesOf(Path({ commands: chevron, height: 12 }));
    expect(node).toMatchObject({ kind: "path", commands: [{ op: "move", x: MARGIN }, {}, {}] });
  });

  test("takes the height it declares, so what follows it is set beneath it", () => {
    expect(openPdfElement(Path({ commands: chevron, height: 12 })).measure(MEASURE.width).height).toBe(12);
  });

  test("strokes where it is given a stroke and no fill", () => {
    const nodes = nodesOf(Path({ commands: chevron, height: 12, stroke: [0, 0, 0], weight: 1.5 }));
    expect(nodes.find((node) => node.kind === "path")).toMatchObject({ paint: "stroke", weight: 1.5 });
  });

  test("fills and strokes where it is given both", () => {
    const nodes = nodesOf(Path({ commands: chevron, height: 12, fill: [1, 0, 0], stroke: [0, 0, 0], weight: 1 }));
    expect(nodes.find((node) => node.kind === "path")).toMatchObject({ paint: "fill-stroke" });
  });

  test("a gradient takes the place of the fill ink rather than joining it", () => {
    const nodes = nodesOf(Path({ commands: chevron, height: 12, fill: { kind: "axial", from: [0, 0], to: [0, 12], stops: STOPS } }));
    expect(nodes.some((node) => node.kind === "ink")).toBe(false);
    expect(nodes.find((node) => node.kind === "path")).toMatchObject({ shading: { kind: "axial" } });
  });

  test("places a gradient's points where it places the path, so the ramp spans the drawn shape", () => {
    const axial = Path({ commands: chevron, height: 12, fill: { kind: "axial", from: [0, 0], to: [0, 12], stops: STOPS } });
    const radial = Path({ commands: chevron, height: 12, fill: { kind: "radial", from: [3, 6, 0], to: [3, 6, 6], stops: STOPS } });
    const placed = nodesOf(Stack({ children: [Text({ children: "Above" }), axial, radial] })).filter((node) => node.kind === "path");
    const origins = placed.map((node) => (node.kind === "path" ? node.commands[0] : undefined));
    const [x, y] = [origins[0]?.op === "move" ? origins[0].x : 0, origins[0]?.op === "move" ? origins[0].y : 0];
    const [first, second] = placed.map((node) => (node.kind === "path" ? node.shading : undefined));

    expect(y).toBeGreaterThan(MARGIN);
    expect([first?.from, first?.to]).toEqual([
      [x, y],
      [x, y + 12],
    ]);
    const below = origins[1]?.op === "move" ? origins[1].y : 0;
    expect([second?.from, second?.to]).toEqual([
      [x + 3, below + 6, 0],
      [x + 3, below + 6, 6],
    ]);
  });

  test("carries its alpha onto the node, which is where the graphics state comes from", () => {
    const nodes = nodesOf(Path({ commands: chevron, height: 12, fill: [1, 0, 0], alpha: 0.5 }));
    expect(nodes.find((node) => node.kind === "path")).toMatchObject({ alpha: 0.5 });
  });

  test("is artwork unless it is told otherwise", () => {
    const [untold] = nodesOf(Path({ commands: chevron, height: 12 }));
    const [told] = nodesOf(Path({ commands: chevron, height: 12, tag: "rule" }));
    expect([untold?.tag, told?.tag]).toEqual(["artwork", "rule"]);
  });
});

describe("a fill and a stroke of different alpha", () => {
  const opaque: Ink = [0, 0, 0];
  const faint: Ink = [1, 0, 0, 0.2];
  const gradient: PdfShading = { kind: "axial", from: [0, 0], to: [0, 12], stops: STOPS };
  const drawn = {
    Path: (paint: { fill: Ink | PdfShading; stroke: Ink; alpha?: number }) => Path({ commands: chevron, height: 12, weight: 2, ...paint }),
    Panel: (paint: { fill: Ink | PdfShading; stroke: Ink; alpha?: number }) => Panel({ children: [], weight: 2, ...paint }),
  };
  const painted = (element: PdfElement) => {
    let inks: Partial<Record<"fill" | "stroke", number | undefined>> = {};
    return nodesOf(element).flatMap((node) => {
      if (node.kind === "ink") inks = { ...inks, [node.channel]: node.ink[3] };
      return node.kind === "path" ? [[node.paint, inks.fill ?? 1, inks.stroke ?? 1]] : [];
    });
  };

  for (const [name, draw] of Object.entries(drawn)) {
    test(`a ${name} draws the fill, then the stroke, each under its own alpha alone`, () => {
      expect(painted(draw({ fill: faint, stroke: opaque }))).toEqual([
        ["fill", 0.2, 1],
        ["stroke", 1, 1],
      ]);
      expect(painted(draw({ fill: opaque, stroke: faint }))).toEqual([
        ["fill", 1, 1],
        ["stroke", 1, 0.2],
      ]);
      expect(painted(draw({ fill: gradient, stroke: faint }))).toEqual([
        ["fill", 1, 1],
        ["stroke", 1, 0.2],
      ]);
    });

    test(`a ${name} whose inks share an alpha, or whose alpha prop covers both, stays one path`, () => {
      expect(painted(draw({ fill: faint, stroke: faint }))).toHaveLength(1);
      expect(painted(draw({ fill: faint, stroke: opaque, alpha: 0.5 }))).toHaveLength(1);
    });
  }

  test("stays one structure element, so a reader announces the drawing once", () => {
    const [page] = paginateWithin({
      title: "D",
      content: [Path({ commands: chevron, height: 12, alt: "Mark", fill: faint, stroke: opaque })],
    }).pages;
    expect(structureElements(page === undefined ? [] : [page]).filter((element) => element.type === "Figure")).toHaveLength(1);
  });
});

describe("Image", () => {
  const image: PdfImage = {
    width: 200,
    height: 100,
    bytes: new Uint8Array(),
    bitsPerComponent: 8,
    colorSpace: "/DeviceRGB",
    filter: "FlateDecode",
  };

  test("fills the width of its box, and takes the height that width implies", () => {
    const [node] = nodesOf(Image({ image }));
    expect(node).toMatchObject({ kind: "image", x: MARGIN, width: MEASURE.width, height: MEASURE.width / 2 });
  });

  test("keeps the image's own aspect ratio where only a width is given", () => {
    expect(openPdfElement(Image({ image, width: 80 })).measure(MEASURE.width).height).toBe(40);
  });

  test("takes both when both are given, since a caller may want the image distorted", () => {
    const [node] = nodesOf(Image({ image, width: 30, height: 90 }));
    expect(node).toMatchObject({ width: 30, height: 90 });
  });

  test("carries an alpha onto the node, so a watermark draws through what is under it", () => {
    expect(nodesOf(Image({ image, alpha: 0.2 }))[0]).toMatchObject({ alpha: 0.2 });
  });
});

describe("Panel", () => {
  const panel = Panel({ children: [Text({ children: "Inside" })], padding: 8, radius: 4, fill: [0.9, 0.9, 0.9] });

  test("draws its box before its children, so the children read over it rather than under", () => {
    const nodes = nodesOf(panel);
    expect(nodes.findIndex((node) => node.kind === "path")).toBeLessThan(nodes.findIndex((node) => node.kind === "text"));
  });

  test("sizes the box to what its children measure, padding included", () => {
    const nodes = nodesOf(panel);
    const box = nodes.find((node) => node.kind === "path");
    const edges = box?.kind === "path" ? box.commands.flatMap((command) => ("y" in command ? [command.y] : [])) : [];
    expect(Math.max(...edges) - Math.min(...edges)).toBe(openPdfElement(panel).measure(MEASURE.width).height);
  });

  test("breaks nowhere inside itself, since a background that broke would print on one page only", () => {
    expect(openPdfElement(panel).fragments(MEASURE)).toHaveLength(1);
  });

  test("declares the children it holds, so a drawing inside it is not invisible to an audit", () => {
    const inside = Text({ children: "Inside" });
    expect(openPdfElement(Panel({ children: [inside] })).children).toEqual([inside]);
  });

  test("places a gradient from its own top-left corner, wherever the box puts it", () => {
    const shaded = Panel({ children: [Text({ children: "x" })], fill: { kind: "axial", from: [0, 0], to: [100, 0], stops: STOPS } });
    const nodes = nodesOf(Stack({ children: [Text({ children: "Above" }), shaded] }));
    const box = nodes.find((node) => node.kind === "path");
    const points = box?.kind === "path" ? box.commands.flatMap((command) => ("y" in command ? [command] : [])) : [];
    const [x, y] = [Math.min(...points.map((point) => point.x)), Math.min(...points.map((point) => point.y))];

    expect(y).toBeGreaterThan(MARGIN);
    expect(box?.kind === "path" ? [box.shading?.from, box.shading?.to] : undefined).toEqual([
      [x, y],
      [x + 100, y],
    ]);
  });

  test("rounds each corner on its own radius", () => {
    const nodes = nodesOf(Panel({ children: [Text({ children: "x" })], radius: { topLeft: 12 }, fill: [0, 0, 0] }));
    const box = nodes.find((node) => node.kind === "path");
    expect(box?.kind === "path" ? box.commands.filter((command) => command.op === "line")[2] : undefined).toMatchObject({ x: MARGIN + 12 });
  });
});
