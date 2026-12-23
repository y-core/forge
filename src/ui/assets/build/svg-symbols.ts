import { readAttrs, sanitizeSvgMarkup, serialize, serializeAttr, tokenize, URL_NOISE } from "../svg-sanitize";
import type { SvgAttr, SvgToken } from "../types";

/** Re-serializes SVG markup from one tokenizer pass, emitting only what the allowlists admit. @public */
export function sanitizeSpriteSvg(content: string): string {
  return sanitizeSvgMarkup(content);
}

/** Maps each `<symbol>` id in sprite markup to its viewBox. @public */
export function extractViewBoxes(spriteContent: string): Record<string, string> {
  const meta: Record<string, string> = {};
  const symbolRegex = /<symbol([^>]*)>/g;
  let match = symbolRegex.exec(spriteContent);
  while (match !== null) {
    const attrs = match[1] ?? "";
    const idMatch = attrs.match(/id="([^"]+)"/);
    const viewBoxMatch = attrs.match(/viewBox="([^"]+)"/i);
    if (idMatch?.[1] && viewBoxMatch?.[1]) {
      meta[idMatch[1]] = viewBoxMatch[1];
    }
    match = symbolRegex.exec(spriteContent);
  }
  return meta;
}
// Every inherited SVG presentation attribute, and `opacity`, which paints the same on a group around the whole drawing.
const PROPAGATABLE_ATTRS = [
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-opacity",
  "fill-opacity",
  "fill-rule",
  "clip-rule",
  "opacity",
  "color",
  "color-interpolation",
  "color-interpolation-filters",
  "color-rendering",
  "cursor",
  "direction",
  "font-family",
  "font-size",
  "font-size-adjust",
  "font-stretch",
  "font-style",
  "font-variant",
  "font-weight",
  "glyph-orientation-horizontal",
  "glyph-orientation-vertical",
  "image-rendering",
  "letter-spacing",
  "marker-end",
  "marker-mid",
  "marker-start",
  "paint-order",
  "pointer-events",
  "shape-rendering",
  "text-anchor",
  "text-rendering",
  "visibility",
  "word-spacing",
  "writing-mode",
] as const;

type RootPresentationAttrs = Partial<Record<(typeof PROPAGATABLE_ATTRS)[number], string>>;

const IDREF_LIST_ATTRS = new Set([
  "aria-activedescendant",
  "aria-controls",
  "aria-describedby",
  "aria-details",
  "aria-errormessage",
  "aria-flowto",
  "aria-labelledby",
  "aria-owns",
]);

const SMIL_TIMING_ATTRS = new Set(["begin", "end"]);

function pickRootAttrs(attrs: readonly SvgAttr[]): RootPresentationAttrs {
  const picked: RootPresentationAttrs = {};
  for (const name of PROPAGATABLE_ATTRS) {
    const value = attrs.find((attr) => attr.name.toLowerCase() === name)?.value;
    if (value) picked[name] = value;
  }
  return picked;
}

/** Reads the presentation attributes on a root `<svg>` tag that propagate to its shapes. @internal */
export function extractRootAttrs(svgTag: string): RootPresentationAttrs {
  return pickRootAttrs(readAttrs(svgTag, 0).attrs);
}

/** Wraps inner markup in one `<g>` carrying the transform and the root presentation attributes. @internal */
export function wrapRootAttrs(inner: string, rootAttrs: Partial<Record<string, string>>, transform?: string): string {
  const attrs: string[] = [];
  if (transform !== undefined) attrs.push(`transform="${transform}"`);
  for (const attr of PROPAGATABLE_ATTRS) {
    const value = rootAttrs[attr];
    if (value !== undefined) attrs.push(serializeAttr(attr, value));
  }
  return attrs.length === 0 ? inner : `<g ${attrs.join(" ")}>${inner}</g>`;
}

function readRootChildren(tokens: readonly SvgToken[], from: number): readonly SvgToken[] {
  let depth = 1;
  for (let i = from; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined || token.kind === "text" || token.name.toLowerCase() !== "svg") continue;
    if (token.kind === "end") depth--;
    else if (!token.selfClosing) depth++;
    if (depth === 0) return tokens.slice(from, i);
  }
  return tokens.slice(from);
}

function readSvgRoot(tokens: readonly SvgToken[]): { root: SvgToken & { kind: "start" }; children: readonly SvgToken[] } | null {
  const rootAt = tokens.findIndex((token) => token.kind === "start" && token.name.toLowerCase() === "svg");
  const root = tokens[rootAt];
  if (root?.kind !== "start") return null;
  return { root, children: root.selfClosing ? [] : readRootChildren(tokens, rootAt + 1) };
}

/** Splits SVG markup into its root `<svg>` tag's attributes and the sanitized markup that root encloses, or null when it has none. @internal */
export function splitSvgRoot(content: string): { rootTag: string; inner: string } | null {
  const read = readSvgRoot(tokenize(content));
  if (read === null) return null;
  return { rootTag: read.root.attrs.map((attr) => serializeAttr(attr.name, attr.value)).join(" "), inner: serialize(read.children) };
}

function prefixIds(tokens: readonly SvgToken[], symbolId: string): SvgToken[] {
  const ids = new Set(
    tokens.flatMap((token) =>
      token.kind === "start" ? token.attrs.filter((attr) => attr.name.toLowerCase() === "id").map((attr) => attr.value) : [],
    ),
  );
  if (ids.size === 0) return [...tokens];
  const scope = (id: string): string => (ids.has(id) ? `${symbolId}__${id}` : id);

  const rewriteValue = (name: string, value: string): string => {
    if (name === "id") return scope(value);
    if (name === "href" || name === "xlink:href") {
      // The URL parser drops the C0 and space characters this strips, so `" #g"` names `#g` too.
      const ref = value.replace(URL_NOISE, "");
      return ref.startsWith("#") ? `#${scope(ref.slice(1))}` : value;
    }
    if (IDREF_LIST_ATTRS.has(name)) return value.replace(/[^\s]+/g, scope);
    if (SMIL_TIMING_ATTRS.has(name))
      return value.replace(/(^|;)(\s*)([^;\s.]+)\./g, (_, lead: string, space: string, id: string) => `${lead}${space}${scope(id)}.`);
    return value.replace(/url\(\s*(["']?)#([^"')\s]+)\1\s*\)/gi, (match, quote: string, id: string) =>
      ids.has(id) ? `url(${quote}#${scope(id)}${quote})` : match,
    );
  };

  return tokens.map((token) => {
    if (token.kind !== "start") return token;
    const attrs = token.attrs.map((attr) => {
      const value = rewriteValue(attr.name.toLowerCase(), attr.value);
      return { name: attr.name, value };
    });
    return { ...token, attrs };
  });
}

function readViewBox(raw: string, id: string): number[] {
  const numbers = raw
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const [, , width = 0, height = 0] = numbers;
  if (numbers.length !== 4 || !numbers.every(Number.isFinite) || width <= 0 || height <= 0) {
    throw new Error(
      `[forge-assets] symbol "${id}" has an invalid viewBox "${raw}": expected "<min-x> <min-y> <width> <height>" with a positive size`,
    );
  }
  return numbers;
}

/** Converts an SVG document into a sanitized `<symbol>` with a zero-origin viewBox, or null when it has no root `<svg>`; throws on a malformed viewBox or a nested `<symbol>`. @public */
export function convertSvgToSymbol(svgContent: string, key: string, prefix: string): { id: string; symbol: string } | null {
  const read = readSvgRoot(tokenize(svgContent));
  if (read === null) return null;

  const id = `${prefix}${key}`;
  if (read.children.some((token) => token.kind === "start" && token.name.toLowerCase() === "symbol")) {
    throw new Error(`[forge-assets] symbol "${id}" holds a nested <symbol>; parseSpriteGlyphs ends a glyph at its first </symbol>`);
  }
  const [root, ...children] = prefixIds([read.root, ...read.children], id);
  const rootAttrs = root?.kind === "start" ? root.attrs : [];

  const rawViewBox = rootAttrs.find((attr) => attr.name.toLowerCase() === "viewbox" && attr.value.trim() !== "")?.value ?? "0 0 24 24";
  // `<use>` renders at (0,0), so a non-zero viewBox origin must be zeroed and translated back.
  const [minX = 0, minY = 0, w = 24, h = 24] = readViewBox(rawViewBox, id);
  const hasOffset = minX !== 0 || minY !== 0;
  const viewBox = `0 0 ${w} ${h}`;

  const inner = wrapRootAttrs(serialize(children).trim(), pickRootAttrs(rootAttrs), hasOffset ? `translate(${-minX} ${-minY})` : undefined);
  return { id, symbol: `  <symbol ${serializeAttr("id", id)} viewBox="${viewBox}">${inner}</symbol>` };
}
