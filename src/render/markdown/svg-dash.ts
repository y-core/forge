import { numbersIn, readSegments, SEGMENT_NUMBERS } from "./svg-path";
import type { SanitizedSvg } from "./types";

type Point = readonly [x: number, y: number];

const DASH = "stroke-dasharray";
const CSS_NUMBER = "[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:e[+-]?\\d+)?(?:px)?";
const CSS_SPACE = "[ \\t\\n\\f\\r]";
const LENGTH = new RegExp(`^${CSS_SPACE}*${CSS_NUMBER}${CSS_SPACE}*$`, "i");
const LENGTHS = new RegExp(`^${CSS_SPACE}*${CSS_NUMBER}(?:(?:${CSS_SPACE}*,${CSS_SPACE}*|${CSS_SPACE}+)${CSS_NUMBER})*${CSS_SPACE}*$`, "i");

// Chromium holds a dash length to 2^25 however long it is written, so a longer one repeats sooner than it says.
const LONGEST_DASH = 2 ** 25;
const MOST_LENGTHS = 20;

function distance([fromX, fromY]: Point, [toX, toY]: Point): number {
  return Math.hypot(toX - fromX, toY - fromY);
}

function polygonLength(points: readonly Point[]): number {
  return points.reduce((total, point, at) => total + distance(points[at - 1] ?? point, point), 0);
}

function pairsOf(numbers: readonly number[]): Point[] {
  return Array.from({ length: Math.floor(numbers.length / 2) }, (_unused, at) => [numbers[at * 2] ?? 0, numbers[at * 2 + 1] ?? 0]);
}

function arcLength(from: Point, [rx = 0, ry = 0]: readonly number[], to: Point): number {
  const chord = distance(from, to);
  const [smallest, largest] = [Math.min(Math.abs(rx), Math.abs(ry)), Math.max(Math.abs(rx), Math.abs(ry))];
  // Radii too short to span the chord are scaled up until they do, both by the same factor.
  return smallest === 0 ? chord : 2 * Math.PI * largest * Math.max(1, chord / (2 * smallest));
}

function pathLength(d: string): number {
  let total = 0;
  let from: Point = [0, 0];
  let start: Point = from;
  let control: Point = from;
  let previous = "";
  for (const { command, written } of readSegments(d)) {
    const kind = command.toLowerCase();
    if (kind === "z") {
      total += distance(from, start);
      from = start;
      previous = kind;
      continue;
    }
    const size = SEGMENT_NUMBERS[kind];
    const numbers = written.map(Number);
    if (size === undefined) return Number.POSITIVE_INFINITY;
    // A browser reads a flag as one character, so after `00` or `1.0` the numbers are not the ones it reads.
    const flagged = written.every((value, at) => (at % size !== 3 && at % size !== 4) || value === "0" || value === "1");
    if (kind === "a" && (numbers.length % size !== 0 || !flagged)) return Number.POSITIVE_INFINITY;
    for (let at = 0; at + size <= numbers.length; at += size) {
      const own = numbers.slice(at, at + size);
      const [originX, originY] = command === kind ? from : [0, 0];
      const place = ([x, y]: Point): Point => [originX + x, originY + y];
      const [value = 0] = own;
      let points: Point[];
      if (kind === "h") points = [[originX + value, from[1]]];
      else if (kind === "v") points = [[from[0], originY + value]];
      else points = pairsOf(kind === "a" ? own.slice(5) : own).map(place);
      if (kind === "s" || kind === "t") {
        const smooth = kind === "s" ? "cs" : "qt";
        points.unshift(previous !== "" && smooth.includes(previous) ? [2 * from[0] - control[0], 2 * from[1] - control[1]] : from);
      }
      const to = points.at(-1) ?? from;
      if (kind === "m" && at === 0) start = to;
      // A curve is never longer than the polygon of its control points.
      else total += kind === "a" ? arcLength(from, own, to) : polygonLength([from, ...points]);
      control = points.at(-2) ?? to;
      from = to;
      previous = kind;
    }
  }
  return total;
}

function outlineLength(tag: string, attributes: ReadonlyMap<string, string>): number {
  const read = (name: string): number => {
    const value = attributes.get(name);
    if (value === undefined) return 0;
    return LENGTH.test(value) ? Math.abs(Number.parseFloat(value)) : Number.POSITIVE_INFINITY;
  };
  const signed = (name: string): number => read(name) * (/^\s*-/.test(attributes.get(name) ?? "") ? -1 : 1);
  if (tag === "line") return distance([signed("x1"), signed("y1")], [signed("x2"), signed("y2")]);
  if (tag === "rect") return 2 * (read("width") + read("height"));
  if (tag === "circle") return 2 * Math.PI * read("r");
  if (tag === "ellipse") return 2 * Math.PI * Math.max(read("rx"), read("ry"));
  if (tag === "path") return pathLength(attributes.get("d") ?? "");
  // Closing a polygon adds no more than the way back.
  if (tag === "polyline" || tag === "polygon")
    return polygonLength(pairsOf(numbersIn(attributes.get("points") ?? ""))) * (tag === "polygon" ? 2 : 1);
  return 0;
}

/** The dashes a unit of length holds under an element's own dash list, `undefined` where the element inherits, `Infinity` where the list cannot be read. @internal */
export function dashDensityOf(attributes: ReadonlyMap<string, string>): number | undefined {
  const list = attributes.get(DASH);
  if (list === undefined || list === "") return undefined;
  if (/^none$/i.test(list)) return 0;
  if (!LENGTHS.test(list)) return Number.POSITIVE_INFINITY;
  const lengths = numbersIn(list);
  const period = lengths.reduce((total, length) => total + length, 0);
  if (lengths.length > MOST_LENGTHS || lengths.some((length) => length < 0 || length > LONGEST_DASH)) return Number.POSITIVE_INFINITY;
  return period === 0 ? 0 : lengths.length / 2 / period;
}

/** The most dashes an element's outline is drawn with. @internal */
export function countDashes(tag: string, attributes: ReadonlyMap<string, string>, density: number): number {
  if (density === 0) return 0;
  const dashes = outlineLength(tag, attributes) * density;
  return Number.isNaN(dashes) ? Number.POSITIVE_INFINITY : dashes;
}

function hasDashes(node: SanitizedSvg): boolean {
  return node.attributes.some(([name]) => name === DASH) || node.children.some((child) => typeof child === "object" && hasDashes(child));
}

function dropDashes(node: SanitizedSvg): SanitizedSvg {
  return {
    ...node,
    attributes: node.attributes.filter(([name]) => name !== DASH),
    children: node.children.map((child) => (typeof child === "string" ? child : dropDashes(child))),
  };
}

/** The drawing with every line solid, or the drawing itself where none is dashed. @internal */
export function withoutDashes(root: SanitizedSvg): SanitizedSvg {
  return hasDashes(root) ? dropDashes(root) : root;
}

/** The drawing with its text outlined solid, since the length of a glyph's outline is the font's to say. @internal */
export function solidText(root: SanitizedSvg): SanitizedSvg {
  function settle(node: SanitizedSvg): SanitizedSvg {
    if (node.tag !== "text") return { ...node, children: node.children.map((child) => (typeof child === "string" ? child : settle(child))) };
    const solid = dropDashes(node);
    return { ...solid, attributes: [...solid.attributes, [DASH, "none"]] };
  }
  return hasDashes(root) ? settle(root) : root;
}
