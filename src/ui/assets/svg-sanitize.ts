import type { SvgAttr, SvgSanitizeProbe, SvgStackStore, SvgToken } from "./types";

/** The C0, C1, space and DEL characters a URL parser strips before it reads a scheme or a fragment. @internal */
// eslint-disable-next-line eslint/no-control-regex -- deliberately matching C0/C1 control chars
export const URL_NOISE = /[\u0000-\u0020\u007f-\u009f]/g;

// XML 1.0 forbids C0 controls other than tab, LF and CR, U+FFFE, U+FFFF, and a lone surrogate.
// eslint-disable-next-line eslint/no-control-regex -- deliberately matching C0 control chars
const XML_FORBIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

const NAMED_REFS = new Map([
  ["AMP", "&"],
  ["GT", ">"],
  ["LT", "<"],
  ["NewLine", "\n"],
  ["QUOT", '"'],
  ["Tab", "\t"],
  ["amp", "&"],
  ["apos", "'"],
  ["colon", ":"],
  ["gt", ">"],
  ["lt", "<"],
  ["quot", '"'],
]);

// The HTML parser does not require a numeric reference's `;`.
const CHAR_REF = /&(?:#[xX]([0-9a-fA-F]+);?|#([0-9]+);?|([A-Za-z][A-Za-z0-9]*)(;?))/g;

function decodeCharRef(
  hex: string | undefined,
  decimal: string | undefined,
  name: string | undefined,
  semicolon: string | undefined,
): string | null {
  if (name !== undefined) return semicolon === ";" ? (NAMED_REFS.get(name) ?? null) : null;
  const code = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(decimal ?? "", 10);
  return code <= 0x10ffff ? String.fromCodePoint(code) : null;
}

function decodeAttrValue(value: string): string | null {
  let known = true;
  const decoded = value.replace(CHAR_REF, (match, hex?: string, decimal?: string, name?: string, semicolon?: string) => {
    const char = decodeCharRef(hex, decimal, name, semicolon);
    if (char === null) known = false;
    return char ?? match;
  });
  return known && !XML_FORBIDDEN.test(decoded) ? decoded : null;
}

function decodeSvgText(text: string): string {
  const decoded = text.replace(
    CHAR_REF,
    (match, hex?: string, decimal?: string, name?: string, semicolon?: string) => decodeCharRef(hex, decimal, name, semicolon) ?? match,
  );
  return decoded.replace(new RegExp(XML_FORBIDDEN.source, "g"), "");
}

const SVG_ELEMENTS = new Set([
  "circle",
  "clippath",
  "defs",
  "desc",
  "ellipse",
  "feblend",
  "fecolormatrix",
  "fecomponenttransfer",
  "fecomposite",
  "feconvolvematrix",
  "fediffuselighting",
  "fedisplacementmap",
  "fedistantlight",
  "fedropshadow",
  "feflood",
  "fefunca",
  "fefuncb",
  "fefuncg",
  "fefuncr",
  "fegaussianblur",
  "feimage",
  "femerge",
  "femergenode",
  "femorphology",
  "feoffset",
  "fepointlight",
  "fespecularlighting",
  "fespotlight",
  "fetile",
  "feturbulence",
  "filter",
  "g",
  "lineargradient",
  "line",
  "marker",
  "mask",
  "path",
  "pattern",
  "polygon",
  "polyline",
  "radialgradient",
  "rect",
  "stop",
  "svg",
  "symbol",
  "text",
  "title",
  "tspan",
  "use",
]);

const RAW_TEXT_ELEMENTS = new Set(["script", "style"]);

// An element inside one is dropped, so no nested `title` can open an HTML raw-text run.
const TEXT_ONLY_ELEMENTS = new Set(["desc", "title"]);

const RETARGETING_ELEMENTS = new Set(["animate", "animatetransform", "set"]);

const ANIMATABLE_ATTRS = new Set([
  "color",
  "cx",
  "cy",
  "d",
  "display",
  "fill",
  "fill-opacity",
  "font-size",
  "height",
  "offset",
  "opacity",
  "points",
  "r",
  "rx",
  "ry",
  "stop-color",
  "stop-opacity",
  "stroke",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-opacity",
  "stroke-width",
  "transform",
  "visibility",
  "width",
  "x",
  "x1",
  "x2",
  "y",
  "y1",
  "y2",
]);

// Taken from SVG 2, SVG 1.1, Filter Effects, CSS Masking and SMIL, lowercased. Names that browsers ignore may be missing.
const SVG_ATTRS = new Set([
  "accumulate",
  "additive",
  "alignment-baseline",
  "amplitude",
  "attributename",
  "attributetype",
  "azimuth",
  "basefrequency",
  "baseline-shift",
  "baseprofile",
  "begin",
  "bias",
  "by",
  "calcmode",
  "class",
  "clip",
  "clip-path",
  "clip-rule",
  "clippathunits",
  "color",
  "color-interpolation",
  "color-interpolation-filters",
  "color-rendering",
  "cursor",
  "cx",
  "cy",
  "d",
  "diffuseconstant",
  "direction",
  "display",
  "divisor",
  "dominant-baseline",
  "dur",
  "dx",
  "dy",
  "edgemode",
  "elevation",
  "enable-background",
  "end",
  "exponent",
  "fill",
  "fill-opacity",
  "fill-rule",
  "filter",
  "filterres",
  "filterunits",
  "flood-color",
  "flood-opacity",
  "font",
  "font-family",
  "font-size",
  "font-size-adjust",
  "font-stretch",
  "font-style",
  "font-variant",
  "font-weight",
  "fr",
  "from",
  "fx",
  "fy",
  "glyph-orientation-horizontal",
  "glyph-orientation-vertical",
  "gradienttransform",
  "gradientunits",
  "height",
  "id",
  "image-rendering",
  "in",
  "in2",
  "intercept",
  "isolation",
  "k1",
  "k2",
  "k3",
  "k4",
  "kernelmatrix",
  "kernelunitlength",
  "keysplines",
  "keytimes",
  "lang",
  "lengthadjust",
  "letter-spacing",
  "lighting-color",
  "limitingconeangle",
  "marker",
  "marker-end",
  "marker-mid",
  "marker-start",
  "markerheight",
  "markerunits",
  "markerwidth",
  "mask",
  "mask-type",
  "maskcontentunits",
  "maskunits",
  "max",
  "min",
  "mix-blend-mode",
  "mode",
  "numoctaves",
  "offset",
  "opacity",
  "operator",
  "order",
  "orient",
  "overflow",
  "paint-order",
  "pathlength",
  "patterncontentunits",
  "patterntransform",
  "patternunits",
  "pointer-events",
  "points",
  "pointsatx",
  "pointsaty",
  "pointsatz",
  "preservealpha",
  "preserveaspectratio",
  "primitiveunits",
  "r",
  "radius",
  "refx",
  "refy",
  "repeatcount",
  "repeatdur",
  "requiredextensions",
  "requiredfeatures",
  "restart",
  "result",
  "role",
  "rotate",
  "rx",
  "ry",
  "scale",
  "seed",
  "shape-rendering",
  "slope",
  "specularconstant",
  "specularexponent",
  "spreadmethod",
  "stddeviation",
  "stitchtiles",
  "stop-color",
  "stop-opacity",
  "stroke",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-opacity",
  "stroke-width",
  "style",
  "surfacescale",
  "systemlanguage",
  "tabindex",
  "tablevalues",
  "targetx",
  "targety",
  "text-anchor",
  "text-decoration",
  "text-overflow",
  "text-rendering",
  "textlength",
  "to",
  "transform",
  "transform-box",
  "transform-origin",
  "type",
  "unicode-bidi",
  "values",
  "vector-effect",
  "version",
  "viewbox",
  "visibility",
  "white-space",
  "width",
  "word-spacing",
  "writing-mode",
  "x",
  "x1",
  "x2",
  "xchannelselector",
  "y",
  "y1",
  "y2",
  "ychannelselector",
  "z",
  "zoomandpan",
]);

// `build/cursors.ts` reads these off a cursor's root.
const CURSOR_ATTRS = new Set(["data-cursor-hotspot", "data-cursor-token"]);

const REFERENCE_ATTRS = new Set(["href", "xlink:href"]);

const PREFIXED_ATTRS = new Set(["xlink:href", "xml:lang", "xml:space"]);

const ROOT_NAMESPACES = new Map([
  ["xmlns", "http://www.w3.org/2000/svg"],
  ["xmlns:xlink", "http://www.w3.org/1999/xlink"],
]);

const EXTERNAL_CSS_URL = /url\((?!\s*["']?#)/;

// These fetch a bare string as `url()` fetches its argument.
const CSS_FETCHING_FUNCTION = /(?:image-set|image|src)\(/;

const TAG_NAME = /^[A-Za-z][A-Za-z0-9:_.-]*$/;

const ATTR_NAME = /^[A-Za-z_:][A-Za-z0-9_.:-]*$/;

/** Reads the attributes of the tag that opens at `start`, and where the tag ends. @internal */
export function readAttrs(markup: string, start: number): { attrs: SvgAttr[]; duplicated: boolean; selfClosing: boolean; next: number } {
  const attrs: SvgAttr[] = [];
  const names: string[] = [];
  const add = (name: string, raw: string): void => {
    names.push(name.toLowerCase());
    const value = decodeAttrValue(raw);
    if (value !== null) attrs.push({ name, value });
  };
  let p = start;
  let selfClosing = false;
  while (p < markup.length) {
    // `/` separates attributes as readily as a space does, so `<circle r="5"/onload=…>` carries two —
    // and only a `/` immediately before the `>` closes the tag.
    let slash = false;
    while (/[\s/]/.test(markup.charAt(p))) {
      if (markup.charAt(p) === "/") slash = true;
      p++;
    }
    if (p >= markup.length) break;
    if (markup.charAt(p) === ">") {
      selfClosing = slash;
      p++;
      break;
    }
    const nameStart = p;
    while (p < markup.length && !/[\s/>=]/.test(markup.charAt(p))) p++;
    const name = markup.slice(nameStart, p);
    while (/\s/.test(markup.charAt(p))) p++;
    if (markup.charAt(p) !== "=") {
      add(name, "");
      continue;
    }
    p++;
    while (/\s/.test(markup.charAt(p))) p++;
    const quote = markup.charAt(p);
    if (quote === '"' || quote === "'") {
      const end = markup.indexOf(quote, p + 1);
      add(name, markup.slice(p + 1, end === -1 ? markup.length : end));
      p = end === -1 ? markup.length : end + 1;
      continue;
    }
    const valueStart = p;
    while (p < markup.length && !/[\s>]/.test(markup.charAt(p))) p++;
    add(name, markup.slice(valueStart, p));
  }
  return { attrs, duplicated: new Set(names).size !== names.length, selfClosing, next: p };
}

function skipRawText(markup: string, from: number, name: string): number | null {
  const close = new RegExp(`</${name}(?=[\\s/>]|$)`, "gi");
  close.lastIndex = from;
  const match = close.exec(markup);
  if (match === null) return null;
  const gt = markup.indexOf(">", close.lastIndex);
  return gt === -1 ? markup.length : gt + 1;
}

function retargetsSafely(attrs: readonly SvgAttr[]): boolean {
  const target = attrs.find((attr) => attr.name.toLowerCase() === "attributename");
  return target !== undefined && ANIMATABLE_ATTRS.has(target.value.trim().toLowerCase());
}

function lexSvg(markup: string): SvgToken[] {
  const tokens: SvgToken[] = [];
  let i = 0;
  while (i < markup.length) {
    const lt = markup.indexOf("<", i);
    if (lt === -1) {
      tokens.push({ kind: "text", text: markup.slice(i) });
      break;
    }
    if (lt > i) tokens.push({ kind: "text", text: markup.slice(i, lt) });
    const after = markup.charAt(lt + 1);

    if (after === "!" || after === "?") {
      const closer = markup.startsWith("<!--", lt) ? "-->" : markup.startsWith("<![CDATA[", lt) ? "]]>" : ">";
      const end = markup.indexOf(closer, lt + 2);
      i = end === -1 ? markup.length : end + closer.length;
      continue;
    }

    if (after === "/") {
      const gt = markup.indexOf(">", lt);
      const name = markup.slice(lt + 2, gt === -1 ? markup.length : gt).trim();
      if (TAG_NAME.test(name)) tokens.push({ kind: "end", name });
      i = gt === -1 ? markup.length : gt + 1;
      continue;
    }

    if (!/[A-Za-z]/.test(after)) {
      tokens.push({ kind: "text", text: "<" });
      i = lt + 1;
      continue;
    }

    let p = lt + 1;
    while (p < markup.length && !/[\s/>]/.test(markup.charAt(p))) p++;
    const name = markup.slice(lt + 1, p);
    const read = readAttrs(markup, p);
    i = read.next;
    if (!TAG_NAME.test(name)) continue;

    const lower = name.toLowerCase();
    if (RAW_TEXT_ELEMENTS.has(lower)) {
      // An unterminated raw-text element swallows the rest of the file as text, so that text goes with it.
      if (!read.selfClosing) i = skipRawText(markup, i, lower) ?? markup.length;
      continue;
    }
    tokens.push({ kind: "start", name, attrs: read.attrs, selfClosing: read.selfClosing, duplicated: read.duplicated });
  }
  return tokens;
}

interface ElementStack {
  readonly size: number;
  readonly insideTextOnly: boolean;
  push(name: string): void;
  depthOf(name: string): number;
  popTo(depth: number): string[];
}

const PLAIN_STORE: SvgStackStore = { list: () => [], map: () => new Map() };

function createElementStack(store: SvgStackStore): ElementStack {
  const names = store.list<string>();
  const depths = store.map<string, number[]>();
  let textOnly = 0;
  return {
    get size() {
      return names.length;
    },
    get insideTextOnly() {
      return textOnly > 0;
    },
    push(name) {
      const lower = name.toLowerCase();
      let at = depths.get(lower);
      if (at === undefined) {
        at = store.list<number>();
        depths.set(lower, at);
      }
      at.push(names.length);
      if (TEXT_ONLY_ELEMENTS.has(lower)) textOnly++;
      names.push(name);
    },
    depthOf(name) {
      return depths.get(name.toLowerCase())?.at(-1) ?? -1;
    },
    popTo(depth) {
      const popped = names.splice(depth).reverse();
      for (const name of popped) {
        const lower = name.toLowerCase();
        depths.get(lower)?.pop();
        if (TEXT_ONLY_ELEMENTS.has(lower)) textOnly--;
      }
      return popped;
    },
  };
}

function admitsElement(token: SvgToken & { kind: "start" }, insideTextOnly: boolean): boolean {
  if (token.duplicated || insideTextOnly) return false;
  const name = token.name.toLowerCase();
  return SVG_ELEMENTS.has(name) || (RETARGETING_ELEMENTS.has(name) && retargetsSafely(token.attrs));
}

function admitTokens(tokens: readonly SvgToken[], probe?: SvgSanitizeProbe): SvgToken[] {
  const store = probe?.store ?? PLAIN_STORE;
  const tally = probe?.tally ?? { tokens: 0, steps: 0 };
  const kept: SvgToken[] = [];
  const open = createElementStack(store);
  const dropping = createElementStack(store);
  const closeTo = (depth: number): void => {
    for (const name of open.popTo(depth)) kept.push({ kind: "end", name });
  };
  let started = false;
  for (const token of tokens) {
    tally.tokens++;
    tally.steps++;
    if (dropping.size > 0) {
      if (token.kind === "text") continue;
      if (token.kind === "start") {
        if (!token.selfClosing) dropping.push(token.name);
        continue;
      }
      const at = dropping.depthOf(token.name);
      if (at !== -1) {
        dropping.popTo(at);
        continue;
      }
      if (open.depthOf(token.name) === -1) continue;
      dropping.popTo(0);
    }
    if (token.kind === "text") {
      kept.push(token);
      continue;
    }
    if (token.kind === "end") {
      const at = open.depthOf(token.name);
      if (at !== -1) closeTo(at);
      continue;
    }
    if (!admitsElement(token, open.insideTextOnly)) {
      if (!token.selfClosing) dropping.push(token.name);
      continue;
    }
    const atRoot = !started && token.name.toLowerCase() === "svg";
    started = true;
    kept.push({ ...token, attrs: token.attrs.filter((attr) => admitsAttr(attr, atRoot)) });
    if (!token.selfClosing) open.push(token.name);
  }
  closeTo(0);
  return kept;
}

/** Lexes `markup` and keeps only the tokens the allowlists admit, counting into `probe` when one is given. @internal */
export function tokenize(markup: string, probe?: SvgSanitizeProbe): SvgToken[] {
  return admitTokens(lexSvg(markup), probe);
}

function isLocalReference(value: string): boolean {
  return value.replace(/^[\t\n\f\r ]+/, "").startsWith("#");
}

function fetchesExternally(value: string): boolean {
  const css = value.toLowerCase();
  // A CSS escape can spell `url(` in any number of ways, so any escape at all fails closed.
  return css.includes("\\") || EXTERNAL_CSS_URL.test(css) || CSS_FETCHING_FUNCTION.test(css);
}

function admitsAttr(attr: SvgAttr, atRoot: boolean): boolean {
  if (!ATTR_NAME.test(attr.name)) return false;
  const name = attr.name.toLowerCase();
  if (name === "xmlns" || name.startsWith("xmlns:")) return atRoot && ROOT_NAMESPACES.get(name) === attr.value;
  if (name.includes(":") && !PREFIXED_ATTRS.has(name)) return false;
  if (REFERENCE_ATTRS.has(name)) return isLocalReference(attr.value);
  const named = SVG_ATTRS.has(name) || PREFIXED_ATTRS.has(name) || CURSOR_ATTRS.has(name) || name.startsWith("aria-");
  return named && !fetchesExternally(attr.value);
}

function escapeSvgText(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** One attribute as `name="value"`, escaped for a double-quoted value. @internal */
export function serializeAttr(name: string, value: string): string {
  return `${name}="${value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")}"`;
}

/** Writes admitted tokens back out as SVG markup. @internal */
export function serialize(tokens: readonly SvgToken[]): string {
  let out = "";
  for (const token of tokens) {
    if (token.kind === "text") {
      out += escapeSvgText(decodeSvgText(token.text));
    } else if (token.kind === "end") {
      out += `</${token.name}>`;
    } else {
      const attrs = token.attrs.map((attr) => ` ${serializeAttr(attr.name, attr.value)}`).join("");
      out += `<${token.name}${attrs}${token.selfClosing ? "/>" : ">"}`;
    }
  }
  return out;
}

/** Re-serializes SVG markup from one tokenizer pass, emitting only what the allowlists admit. @internal */
export function sanitizeSvgMarkup(content: string): string {
  return serialize(tokenize(content));
}
