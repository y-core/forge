import { KAPPA } from "../geometry";
import type { MarkCommandData, MarkData, MarkPathData } from "./types";

const SEGMENTS = /([MmLlHhVvCcSsQqTtAaZz])([^MmLlHhVvCcSsQqTtAaZz]*)/g;
const NUMBERS = /[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi;
const NAME = String.raw`[A-Za-z_][\w:.-]*`;
const ATTRIBUTES = String.raw`(?:\s+${NAME}\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*`;
// Each alternative is one whole token, so markup inside a comment or a label is never read as a shape.
const MARKUP = new RegExp(
  [
    String.raw`<!--[\s\S]*?-->`,
    String.raw`<\?xml\s[^?]*\?>`,
    String.raw`<!DOCTYPE[^>[]*(?:\[[^\]]*\]\s*)?>`,
    String.raw`<(?:title|desc|metadata)${ATTRIBUTES}/>`,
    String.raw`<(title|desc|metadata)${ATTRIBUTES}>[\s\S]*?</\1\s*>`,
    String.raw`</${NAME}\s*>`,
    String.raw`<(${NAME})(${ATTRIBUTES})/?>`,
  ].join("|"),
  "g",
);
const ATTRIBUTE = new RegExp(String.raw`(${NAME})\s*=\s*(?:"([^"]*)"|'([^']*)')`, "g");
const INERT = /^(?:id|class|role|version|baseProfile|lang|xmlns(?::[\w.-]+)?|xml:(?:space|lang)|(?:aria|data)-[\w.-]+)$/;
const PAINT = ["fill", "stroke", "stroke-width"];
const SHAPES: ReadonlyMap<string, readonly string[]> = new Map([
  ["path", ["d"]],
  ["circle", ["cx", "cy", "r"]],
  ["ellipse", ["cx", "cy", "rx", "ry"]],
  ["rect", ["x", "y", "width", "height"]],
  ["polygon", ["points"]],
]);
const ROOT = ["viewBox", "width", "height"];
// The width SVG strokes at where none is given; a PDF pen left unset draws a hairline instead.
const SVG_STROKE_WIDTH = 1;
const SVG_PATH_ARITY: Readonly<Record<string, number>> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

type SvgAttributes = ReadonlyMap<string, string>;

interface SvgElement {
  name: string;
  attributes: SvgAttributes;
}

function finite(text: string): number {
  const value = Number(text);
  if (Number.isFinite(value)) return value;
  throw new Error(`convertSvgToMark: ${text} is not a finite number — write the mark's coordinates as plain numbers in range`);
}

function numbers(text: string): number[] {
  if (/[^\s,]/.test(text.replace(NUMBERS, " "))) {
    throw new Error(`convertSvgToMark: ${text.trim()} is not read as coordinates — write plain numbers, with no unit or character reference`);
  }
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
  const data = d.trim();
  if (data !== "" && !/^m/i.test(data)) {
    throw new Error(`convertSvgToMark: path data begins with ${data[0]} and not a move — begin it with M, as SVG requires`);
  }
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

function commandsFor(element: string, attributes: SvgAttributes): MarkCommandData[] {
  if (element === "path") return parseSvgPathCommands(attributes.get("d") ?? "");
  const at = (name: string): number => finite(attributes.get(name) ?? "0");
  if (element === "circle") return ellipse(at("cx"), at("cy"), at("r"), at("r"));
  if (element === "ellipse") return ellipse(at("cx"), at("cy"), at("rx"), at("ry"));
  if (element === "polygon") return polygon(numbers(attributes.get("points") ?? ""));
  const [x, y, width, height] = [at("x"), at("y"), at("width"), at("height")];
  return [
    { op: "move", x, y },
    { op: "line", x: x + width, y },
    { op: "line", x: x + width, y: y + height },
    { op: "line", x, y: y + height },
    { op: "close" },
  ];
}

function movedBy(command: MarkCommandData, left: number, top: number): MarkCommandData {
  if (command.op === "close") return command;
  const end = { x: command.x - left, y: command.y - top };
  if (command.op !== "curve") return { op: command.op, ...end };
  return { op: "curve", x1: command.x1 - left, y1: command.y1 - top, x2: command.x2 - left, y2: command.y2 - top, ...end };
}

function viewBox(root: SvgAttributes): { left: number; top: number; width: number; height: number } {
  const box = numbers(root.get("viewBox") ?? "");
  if (box.length === 4) {
    const [left = 0, top = 0, width = 0, height = 0] = box;
    if (width > 0 && height > 0) return { left, top, width, height };
    throw new Error("convertSvgToMark: the viewBox has no area — give it a width and a height above 0");
  }
  const [width, height] = [root.get("width"), root.get("height")];
  if (width === undefined || height === undefined) {
    throw new Error("convertSvgToMark: the SVG declares neither a viewBox nor a width and height, so it has no coordinate space");
  }
  const sized = { left: 0, top: 0, width: Number(width), height: Number(height) };
  if (Number.isFinite(sized.width) && Number.isFinite(sized.height) && sized.width > 0 && sized.height > 0) return sized;
  throw new Error("convertSvgToMark: the SVG's width and height must be plain numbers above 0 — or give it a viewBox");
}

function elementsOf(svg: string): SvgElement[] {
  const unread = /<[\s\S]{0,20}/.exec(svg.replace(MARKUP, " "))?.[0];
  if (unread !== undefined) {
    throw new Error(`convertSvgToMark: the markup at ${JSON.stringify(unread)} is not read — export the mark as plain, well-formed SVG`);
  }
  return [...svg.matchAll(MARKUP)].flatMap(([, , name, attributes = ""]) =>
    name === undefined
      ? []
      : [{ name, attributes: new Map([...attributes.matchAll(ATTRIBUTE)].map(([, key = "", double, single]) => [key, double ?? single ?? ""])) }],
  );
}

function refuseUnread({ name: element, attributes }: SvgElement, isRoot: boolean): void {
  const geometry = isRoot ? ROOT : element === "g" ? [] : SHAPES.get(element);
  if (geometry === undefined) {
    throw new Error(`convertSvgToMark: a <${element}> is not converted — export the mark as path, circle, ellipse, rect and polygon only`);
  }
  for (const name of attributes.keys()) {
    if (name === "transform") {
      throw new Error("convertSvgToMark: a transform is not composited — export the mark with its transforms baked into the coordinates");
    }
    if (geometry.includes(name) || INERT.test(name)) continue;
    if (!PAINT.includes(name)) {
      throw new Error(`convertSvgToMark: ${name} on <${element}> is not read — remove it, and draw what it does into the shapes themselves`);
    }
    if (!SHAPES.has(element)) {
      throw new Error(`convertSvgToMark: ${name} on <${element}> is not inherited by its shapes — set it on each shape instead`);
    }
  }
}

/** An SVG as the paths a renderer draws, from its `viewBox` origin, refusing by name every element and attribute it does not read. @public */
export function convertSvgToMark(svg: string): MarkData {
  const elements = elementsOf(svg);
  const [root, ...shapes] = elements;
  if (root?.name !== "svg") throw new Error("convertSvgToMark: the document's root is not an <svg> — pass one whole SVG file");
  for (const element of elements) refuseUnread(element, element === root);
  const { left, top, width, height } = viewBox(root.attributes);
  const paths = shapes.flatMap(({ name, attributes }): MarkPathData[] => {
    if (name === "g") return [];
    const fill = ink(attributes.get("fill"), [0, 0, 0]);
    const weight = strokeWeight(attributes.get("stroke-width"));
    const stroke = weight === 0 ? undefined : ink(attributes.get("stroke"), undefined);
    // `fill="none"` with no stroke draws nothing in SVG, while a renderer choosing its paint mode from the stroke alone would fill it.
    if (fill === undefined && stroke === undefined) return [];
    const commands = commandsFor(name, attributes).map((command) => movedBy(command, left, top));
    if (commands.length === 0) return [];
    return [{ commands, ...(fill === undefined ? {} : { fill }), ...(stroke === undefined ? {} : { stroke, weight: weight ?? SVG_STROKE_WIDTH }) }];
  });
  if (paths.length === 0) throw new Error("convertSvgToMark: the SVG carries no shape this step converts");
  return { width, height, paths };
}
