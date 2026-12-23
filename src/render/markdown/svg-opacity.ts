import type { SanitizedSvg } from "./types";

const OPACITY = /^[ \t\n\f\r]*([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)(%?)[ \t\n\f\r]*$/i;
const SHAPES: ReadonlySet<string> = new Set(["path", "polygon", "polyline", "rect", "circle", "ellipse", "line"]);
const UNLAYERED: ReadonlySet<string> = new Set(["pattern", "clipPath", "linearGradient", "radialGradient", "stop"]);

function readOpacity(value: unknown): number | undefined {
  const [, number, percent] = (typeof value === "string" ? OPACITY.exec(value) : null) ?? [];
  return number === undefined ? undefined : Math.min(1, Math.max(0, Number(number) / (percent === "%" ? 100 : 1)));
}

/** Whether Chromium paints an element on a layer of its own for its `opacity`, a marker at every vertex. A shape needs one only where it may be stroked as well as filled. @internal */
export function layersOpacity(tag: string, opacity: string | undefined, stroked: boolean): boolean {
  if (opacity === undefined || readOpacity(opacity) === 1 || UNLAYERED.has(tag)) return false;
  return stroked || !SHAPES.has(tag);
}

function findReuse(root: SanitizedSvg): { readonly reused: ReadonlySet<unknown>; readonly passesOn: boolean } {
  const reused = new Set<unknown>();
  let passesOn = false;
  const pending: SanitizedSvg[] = [root];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    for (const [name, value] of node.attributes) {
      if (node.tag === "use" && name === "href" && typeof value === "string") reused.add(value.slice(1));
      passesOn ||= !SHAPES.has(node.tag) && (name === "fill-opacity" || name === "stroke-opacity");
    }
    for (const child of node.children) if (typeof child === "object") pending.push(child);
  }
  return { reused, passesOn };
}

/** The drawing with each shape's `opacity` carried by its fill and its stroke, which takes no layer. A shape that may inherit another fill or stroke opacity through a `<use>` keeps its own `opacity`. @internal */
export function flattenShapeOpacity(root: SanitizedSvg): SanitizedSvg {
  const { reused, passesOn } = findReuse(root);
  function flatten(node: SanitizedSvg, inherited: readonly [fill: number, stroke: number], repeated: boolean): SanitizedSvg {
    const attributes = new Map(node.attributes);
    const ownFill = readOpacity(attributes.get("fill-opacity"));
    const ownStroke = readOpacity(attributes.get("stroke-opacity"));
    const fill = ownFill ?? inherited[0];
    const stroke = ownStroke ?? inherited[1];
    const reusedHere = repeated || reused.has(attributes.get("id"));
    const varies = passesOn && reusedHere && (ownFill === undefined || ownStroke === undefined);
    if (SHAPES.has(node.tag) && attributes.has("opacity") && !varies) {
      const opacity = readOpacity(attributes.get("opacity"));
      attributes.delete("opacity");
      if (opacity !== undefined) attributes.set("fill-opacity", String(opacity * fill)).set("stroke-opacity", String(opacity * stroke));
    }
    return {
      ...node,
      attributes: [...attributes],
      children: node.children.map((child) => (typeof child === "string" ? child : flatten(child, [fill, stroke], reusedHere))),
    };
  }
  return flatten(root, [1, 1], false);
}
