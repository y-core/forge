import { KAPPA } from "../geometry";
import type { MarkCommandData, MarkData, MarkPathData } from "./types";

const SEGMENTS = /([MmLlHhVvCcSsQqTtAaZz])([^MmLlHhVvCcSsQqTtAaZz]*)/g;
const NUMBERS = /-?\d*\.?\d+(?:e[+-]?\d+)?/gi;
const SHAPES = ["path", "circle", "ellipse", "rect", "polygon"];
const ELEMENTS = new RegExp(`<(${SHAPES.join("|")})\\b([^>]*)>`, "gi");
const TAGS = /<([a-z][\w:-]*)\b([^>]*)>/gi;
const UNREAD_ELEMENTS = new Set(["line", "polyline", "use", "text", "image", "foreignobject", "style"]);
const UNREAD_PAINT = ["style", "opacity", "fill-opacity", "stroke-opacity"];
const PAINT = ["fill", "stroke", "stroke-width"];
const SVG_PATH_ARITY: Readonly<Record<string, number>> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

function attribute(attributes: string, name: string): string | undefined {
  return new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, "i").exec(attributes)?.[1];
}

function finite(text: string): number {
  const value = Number(text);
  if (Number.isFinite(value)) return value;
  throw new Error(`convertSvgToMark: ${text} is not a finite number — write the mark's coordinates as plain numbers in range`);
}

function numbers(text: string): number[] {
  return (text.match(NUMBERS) ?? []).map(finite);
}

function strokeWeight(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const weight = value.trim() === "" ? Number.NaN : Number(value);
  if (Number.isFinite(weight) && weight >= 0) return weight;
  throw new Error(`convertSvgToMark: stroke-width ${value} is not a plain number — write it without a unit, in the viewBox's own coordinates`);
}

function ink(value: string | undefined, fallback: [number, number, number] | undefined): [number, number, number] | undefined {
  if (value === undefined) return fallback;
  if (value.toLowerCase() === "none") return undefined;
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(value.trim());
  if (hex === null) throw new Error(`convertSvgToMark: ${value} is not a color this step reads — write it as #rgb or #rrggbb`);
  const digits = hex[1] ?? "";
  const full = digits.length === 3 ? [...digits].map((digit) => digit + digit).join("") : digits;
  return [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16) / 255) as [number, number, number];
}

interface Pen {
  commands: MarkCommandData[];
  x: number;
  y: number;
  startX: number;
  startY: number;
  controlX: number;
  controlY: number;
  curve: "cubic" | "quadratic" | undefined;
}

function cubic(pen: Pen, x1: number, y1: number, x2: number, y2: number, x: number, y: number): void {
  pen.commands.push({ op: "curve", x1, y1, x2, y2, x, y });
  [pen.x, pen.y, pen.controlX, pen.controlY, pen.curve] = [x, y, x2, y2, "cubic"];
}

function quadratic(pen: Pen, cx: number, cy: number, x: number, y: number): void {
  // PDF has no quadratic operator, so this is the one cubic whose controls sit two thirds along each leg.
  const [x1, y1] = [pen.x + (2 / 3) * (cx - pen.x), pen.y + (2 / 3) * (cy - pen.y)];
  const [x2, y2] = [x + (2 / 3) * (cx - x), y + (2 / 3) * (cy - y)];
  pen.commands.push({ op: "curve", x1, y1, x2, y2, x, y });
  [pen.x, pen.y, pen.controlX, pen.controlY, pen.curve] = [x, y, cx, cy, "quadratic"];
}

function reflectedControl(pen: Pen, after: Pen["curve"]): [number, number] {
  return pen.curve === after ? [2 * pen.x - pen.controlX, 2 * pen.y - pen.controlY] : [pen.x, pen.y];
}

function moveOrLine(pen: Pen, op: "move" | "line", x: number, y: number): void {
  pen.commands.push({ op, x, y });
  [pen.x, pen.y, pen.curve] = [x, y, undefined];
  if (op === "move") [pen.startX, pen.startY] = [x, y];
}

function step(pen: Pen, letter: string, args: number[], at: number): void {
  const relative = letter === letter.toLowerCase();
  const [dx, dy] = relative ? [pen.x, pen.y] : [0, 0];
  const value = (index: number, offset: number): number => (args[at + index] ?? 0) + offset;
  switch (letter.toUpperCase()) {
    case "M":
      moveOrLine(pen, at === 0 ? "move" : "line", value(0, dx), value(1, dy));
      return;
    case "L":
      moveOrLine(pen, "line", value(0, dx), value(1, dy));
      return;
    case "H":
      moveOrLine(pen, "line", value(0, dx), pen.y);
      return;
    case "V":
      moveOrLine(pen, "line", pen.x, value(0, dy));
      return;
    case "C":
      cubic(pen, value(0, dx), value(1, dy), value(2, dx), value(3, dy), value(4, dx), value(5, dy));
      return;
    case "S":
      cubic(pen, ...reflectedControl(pen, "cubic"), value(0, dx), value(1, dy), value(2, dx), value(3, dy));
      return;
    case "Q":
      quadratic(pen, value(0, dx), value(1, dy), value(2, dx), value(3, dy));
      return;
    case "T":
      quadratic(pen, ...reflectedControl(pen, "quadratic"), value(0, dx), value(1, dy));
      return;
    case "A":
      throw new Error("convertSvgToMark: an elliptical arc is not converted — export the mark with its arcs flattened to curves");
    default:
      pen.commands.push({ op: "close" });
      [pen.x, pen.y, pen.curve] = [pen.startX, pen.startY, undefined];
  }
}

/** One SVG `d` attribute as the commands a renderer draws, with every curve already cubic. @public */
export function parseSvgPathCommands(d: string): MarkCommandData[] {
  const pen: Pen = { commands: [], x: 0, y: 0, startX: 0, startY: 0, controlX: 0, controlY: 0, curve: undefined };
  for (const [, letter = "", body = ""] of d.matchAll(SEGMENTS)) {
    const args = numbers(body);
    const arity = SVG_PATH_ARITY[letter.toUpperCase()] ?? 0;
    if (arity === 0 ? args.length > 0 : args.length === 0 || args.length % arity !== 0) {
      const takes = arity === 0 ? "takes none" : `takes them in sets of ${arity}`;
      throw new Error(`convertSvgToMark: a ${letter} segment carries ${args.length} numbers and ${takes} — re-export the mark's path data`);
    }
    // SVG repeats a command letter's argument sets without the letter, and a repeated `M` continues as an implicit `L`.
    let at = 0;
    do {
      step(pen, letter, args, at);
      at += arity;
    } while (arity > 0 && at < args.length);
  }
  return pen.commands;
}

function ellipse(cx: number, cy: number, rx: number, ry: number): MarkCommandData[] {
  const [kx, ky] = [rx * KAPPA, ry * KAPPA];
  return [
    { op: "move", x: cx + rx, y: cy },
    { op: "curve", x1: cx + rx, y1: cy + ky, x2: cx + kx, y2: cy + ry, x: cx, y: cy + ry },
    { op: "curve", x1: cx - kx, y1: cy + ry, x2: cx - rx, y2: cy + ky, x: cx - rx, y: cy },
    { op: "curve", x1: cx - rx, y1: cy - ky, x2: cx - kx, y2: cy - ry, x: cx, y: cy - ry },
    { op: "curve", x1: cx + kx, y1: cy - ry, x2: cx + rx, y2: cy - ky, x: cx + rx, y: cy },
    { op: "close" },
  ];
}

function polygon(points: number[]): MarkCommandData[] {
  const corners: MarkCommandData[] = [];
  for (let at = 0; at + 1 < points.length; at += 2) {
    corners.push({ op: corners.length === 0 ? "move" : "line", x: points[at] ?? 0, y: points[at + 1] ?? 0 });
  }
  return [...corners, { op: "close" }];
}

function commandsFor(element: string, attributes: string): MarkCommandData[] {
  if (element === "path") return parseSvgPathCommands(attribute(attributes, "d") ?? "");
  const at = (name: string): number => finite(attribute(attributes, name) ?? "0");
  if (element === "circle") return ellipse(at("cx"), at("cy"), at("r"), at("r"));
  if (element === "ellipse") return ellipse(at("cx"), at("cy"), at("rx"), at("ry"));
  if (element === "polygon") return polygon(numbers(attribute(attributes, "points") ?? ""));
  const [x, y, width, height] = [at("x"), at("y"), at("width"), at("height")];
  return [
    { op: "move", x, y },
    { op: "line", x: x + width, y },
    { op: "line", x: x + width, y: y + height },
    { op: "line", x, y: y + height },
    { op: "close" },
  ];
}

function viewBox(svg: string): { width: number; height: number } {
  // The root element only: a shape inside it carries a `width` of its own.
  const root = /<svg\b([^>]*)>/i.exec(svg)?.[1] ?? "";
  const box = numbers(attribute(root, "viewBox") ?? "");
  if (box.length === 4) {
    const spanned = { width: box[2] ?? 0, height: box[3] ?? 0 };
    if (spanned.width > 0 && spanned.height > 0) return spanned;
    throw new Error("convertSvgToMark: the viewBox has no area — give it a width and a height above 0");
  }
  const [width, height] = [attribute(root, "width"), attribute(root, "height")];
  if (width === undefined || height === undefined) {
    throw new Error("convertSvgToMark: the SVG declares neither a viewBox nor a width and height, so it has no coordinate space");
  }
  const sized = { width: Number(width), height: Number(height) };
  if (Number.isFinite(sized.width) && Number.isFinite(sized.height) && sized.width > 0 && sized.height > 0) return sized;
  throw new Error("convertSvgToMark: the SVG's width and height must be plain numbers above 0 — or give it a viewBox");
}

function refuseUnread(svg: string): void {
  for (const [, tag = "", attributes = ""] of svg.matchAll(TAGS)) {
    const element = tag.toLowerCase();
    if (UNREAD_ELEMENTS.has(element)) {
      throw new Error(`convertSvgToMark: a <${element}> is not converted — export the mark as path, circle, ellipse, rect and polygon only`);
    }
    const unread = UNREAD_PAINT.find((name) => attribute(attributes, name) !== undefined);
    if (unread !== undefined) {
      throw new Error(`convertSvgToMark: ${unread} on <${element}> is not read — write each shape's paint as an opaque fill and stroke`);
    }
    const inherited = PAINT.find((name) => attribute(attributes, name) !== undefined);
    if (inherited !== undefined && !SHAPES.includes(element)) {
      throw new Error(`convertSvgToMark: ${inherited} on <${element}> is not inherited by its shapes — set it on each shape instead`);
    }
  }
}

/** An SVG as the paths a renderer draws. @public */
export function convertSvgToMark(svg: string): MarkData {
  const paths: MarkPathData[] = [];
  if (/\btransform\s*=/i.test(svg)) {
    throw new Error("convertSvgToMark: a transform is not composited — export the mark with its transforms baked into the coordinates");
  }
  refuseUnread(svg);
  for (const [, element = "", attributes = ""] of svg.matchAll(ELEMENTS)) {
    const fill = ink(attribute(attributes, "fill"), [0, 0, 0]);
    const stroke = ink(attribute(attributes, "stroke"), undefined);
    const weight = strokeWeight(attribute(attributes, "stroke-width"));
    // `fill="none"` with no stroke draws nothing in SVG, while a renderer choosing its paint mode from the stroke alone would fill it.
    if (fill === undefined && stroke === undefined) continue;
    paths.push({
      commands: commandsFor(element.toLowerCase(), attributes),
      ...(fill === undefined ? {} : { fill }),
      ...(stroke === undefined ? {} : { stroke }),
      ...(weight === undefined ? {} : { weight }),
    });
  }
  if (paths.length === 0) throw new Error("convertSvgToMark: the SVG carries no shape this step converts");
  return { ...viewBox(svg), paths };
}
