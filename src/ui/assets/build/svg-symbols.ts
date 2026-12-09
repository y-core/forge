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

// oxlint-disable-next-line eslint/no-control-regex -- deliberately matching C0/C1 control chars
const URL_NOISE = /[\u0000-\u0020\u007f-\u009f]/g;

// XML 1.0 forbids C0 controls other than tab, LF and CR, U+FFFE, U+FFFF, and a lone surrogate.
// oxlint-disable-next-line eslint/no-control-regex -- deliberately matching C0 control chars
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

function resolvedScheme(value: string): string {
  return value.replace(URL_NOISE, "").toLowerCase();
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

// A browser resolves these as a URL, so a scheme in one of them executes.
const URL_VALUED_ATTRS = new Set(["action", "data", "formaction", "poster", "src"]);

const REFERENCE_ATTRS = new Set(["href", "xlink:href"]);

const PREFIXED_ATTRS = new Set(["xlink:href", "xml:lang", "xml:space"]);

const ROOT_NAMESPACES = new Map([
  ["xmlns", "http://www.w3.org/2000/svg"],
  ["xmlns:xlink", "http://www.w3.org/1999/xlink"],
]);

const EXTERNAL_CSS_URL = /url\((?!\s*["']?#)/;

// These fetch a bare string as `url()` fetches its argument.
const CSS_FETCHING_FUNCTION = /(?:image-set|image|src)\(/;

const HANDLER_ATTR = /^on[a-z]+$/i;

const TAG_NAME = /^[A-Za-z][A-Za-z0-9:_.-]*$/;

const ATTR_NAME = /^[A-Za-z_:][A-Za-z0-9_.:-]*$/;

interface SvgAttr {
  name: string;
  value: string;
}

type SvgToken =
  | { kind: "text"; text: string }
  | { kind: "start"; name: string; attrs: readonly SvgAttr[]; selfClosing: boolean; duplicated: boolean }
  | { kind: "end"; name: string };

function readAttrs(markup: string, start: number): { attrs: SvgAttr[]; duplicated: boolean; selfClosing: boolean; next: number } {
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

interface SanitizeSteps {
  tokens: number;
  steps: number;
}

interface StackStore {
  list<T>(): T[];
  map<K, V>(): Map<K, V>;
}

const PLAIN_STORE: StackStore = { list: () => [], map: () => new Map() };

const ARRAY_INDEX = /^(?:0|[1-9][0-9]*)$/;

class CountedMap<K, V> extends Map<K, V> {
  readonly #counter: SanitizeSteps;

  constructor(counter: SanitizeSteps) {
    super();
    this.#counter = counter;
  }

  override get(key: K): V | undefined {
    this.#counter.steps++;
    return super.get(key);
  }

  override has(key: K): boolean {
    this.#counter.steps++;
    return super.has(key);
  }

  override set(key: K, value: V): this {
    this.#counter.steps++;
    return super.set(key, value);
  }
}

function countStackReads(counter: SanitizeSteps): StackStore {
  return {
    list: <T>() =>
      new Proxy<T[]>([], {
        get(target, key, receiver) {
          if (typeof key === "string" && ARRAY_INDEX.test(key)) counter.steps++;
          return Reflect.get(target, key, receiver);
        },
      }),
    map: <K, V>() => new CountedMap<K, V>(counter),
  };
}

function createElementStack(store: StackStore): ElementStack {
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

function admitTokens(tokens: readonly SvgToken[], counter?: SanitizeSteps): SvgToken[] {
  const store = counter === undefined ? PLAIN_STORE : countStackReads(counter);
  const tally = counter ?? { tokens: 0, steps: 0 };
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

function tokenize(markup: string, counter?: SanitizeSteps): SvgToken[] {
  return admitTokens(lexSvg(markup), counter);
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
  if (!ATTR_NAME.test(attr.name) || HANDLER_ATTR.test(attr.name)) return false;
  const name = attr.name.toLowerCase();
  if (name === "xmlns" || name.startsWith("xmlns:")) return atRoot && ROOT_NAMESPACES.get(name) === attr.value;
  if (name.includes(":") && !PREFIXED_ATTRS.has(name)) return false;
  if (REFERENCE_ATTRS.has(name)) return isLocalReference(attr.value);
  if (fetchesExternally(attr.value)) return false;
  if (!URL_VALUED_ATTRS.has(name)) return true;
  const scheme = resolvedScheme(attr.value);
  return !scheme.startsWith("javascript:") && !scheme.startsWith("data:text/html");
}

function escapeSvgText(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function serializeAttr(name: string, value: string): string {
  return `${name}="${value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")}"`;
}

function serialize(tokens: readonly SvgToken[]): string {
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

/** Re-serializes SVG markup from one tokenizer pass, emitting only what the allowlists admit. @public */
export function sanitizeSpriteSvg(content: string): string {
  return serialize(tokenize(content));
}

/** Sanitizes as `sanitizeSpriteSvg` does, adding each token admitted, and each step of the admit loop and each element read from its stacks, to `counter`. @internal */
export function sanitizeSpriteSvgCountingSteps(content: string, counter: { tokens: number; steps: number }): string {
  return serialize(tokenize(content, counter));
}

const PROPAGATABLE_ATTRS = ["fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin"] as const;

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
