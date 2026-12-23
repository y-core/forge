/** Names an element's text content as a view of one signal in the enclosing scope. @public */
export const BIND_TEXT_ATTR = "data-bind-text";

/** Names one attribute as a view of one signal, spelled `attribute:field`. @public */
export const BIND_ATTR_ATTR = "data-bind-attr";

/** Attributes whose bound value is a URL, mirroring the JSX renderer's `URL_ATTRS`. @public */
export const URL_BOUND_ATTRS: ReadonlySet<string> = new Set([
  "href",
  "src",
  "action",
  "formaction",
  "poster",
  "cite",
  "background",
  "data",
  "xlink:href",
  "xml:base",
]);

/** Attributes whose bound boolean is spelled as a keyword pair, mirroring the JSX renderer's `ENUMERATED_ATTRS`. @internal */
export const ENUMERATED_BOUND_ATTRS: ReadonlyMap<string, readonly [whenTrue: string, whenFalse: string]> = new Map([
  ["draggable", ["true", "false"]],
  ["spellcheck", ["true", "false"]],
  ["contenteditable", ["true", "false"]],
  ["translate", ["yes", "no"]],
  ["autocapitalize", ["on", "off"]],
]);

const SAFE_BOUND_SCHEMES = new Set(["http:", "https:", "mailto:", "tel:"]);

// htmx strips every brace, not only a leading one, when it joins an `:append` value to the one it inherits.
const JOIN_BRACES = /[{}]/g;

// A copy of `sanitizeUrl` (`src/html/escape.ts`), not an import: `ui/contracts` is a declared leaf with
// no edge to `html`, so the rule crosses the boundary as duplication pinned equal by a shared table.
// eslint-disable-next-line eslint/no-control-regex -- deliberately matching C0/C1 control chars, which browsers ignore when resolving a scheme
const BOUND_URL_NOISE = /[\u0000-\u0020\u007f-\u009f]/g;

// `hx-boost` takes the same config syntax as `hx-config`, merged into the request: a `confirm:` there is script.
const HX_SCRIPT_ATTRS: ReadonlySet<string> = new Set(["hx-vals", "hx-headers", "hx-confirm", "hx-trigger", "hx-status", "hx-config", "hx-boost"]);

// A selector — `hx-swap` carries one in `show:` and `scroll:` — picks what a swap overwrites or a request
// carries, and escaping cannot neutralize it (HTMX.md §7), so a signal seeded from island state may not.
const HX_SELECTOR_ATTRS: ReadonlySet<string> = new Set([
  "hx-target",
  "hx-swap",
  "hx-select",
  "hx-select-oob",
  "hx-swap-oob",
  "hx-include",
  "hx-indicator",
  "hx-disable",
  "hx-sync",
]);

const HX_REQUEST_ATTRS: ReadonlySet<string> = new Set(["hx-action", "hx-get", "hx-post", "hx-put", "hx-patch", "hx-delete", "hx-query"]);

// htmx's `metaCharacter` may replace the default `:`, so a modifier is stripped after any separator.
const HX_MODIFIER_SUFFIX = /(?:[^a-z0-9](?:inherited|append|[0-9][0-9x]{0,2}))+$/;

/** An htmx attribute's base name as htmx reads it: lowercased, without a `data-` prefix or any modifier suffix, under any `metaCharacter`. @internal */
export function hxBaseName(attribute: string): string {
  const lower = attribute.toLowerCase();
  const unprefixed = lower.startsWith("data-") ? lower.slice("data-".length) : lower;
  return (unprefixed.split(":")[0] ?? unprefixed).replace(HX_MODIFIER_SUFFIX, "");
}

/** The base name every htmx check reads: `hxBaseName` when `hx-` or `data-hx-` begins the attribute in any casing, else empty. @internal */
export function parseHxBase(attribute: string): string {
  const lower = attribute.toLowerCase();
  return lower.startsWith("hx-") || lower.startsWith("data-hx-") ? hxBaseName(lower) : "";
}

/** Whether an attribute names an event handler: a bare `on*` name or any `hx-on` spelling, in any casing or prefix. @internal */
export function isHandlerAttr(attribute: string): boolean {
  return attribute.toLowerCase().startsWith("on") || parseHxBase(attribute).startsWith("hx-on");
}

/** Whether an `hx-confirm` value is script htmx evaluates: one that begins `js:` or `javascript:`, in any casing after trimming, braces read past. @internal */
export function isScriptConfirm(value: string): boolean {
  const normalized = value.replace(JOIN_BRACES, "").trim().toLowerCase();
  return normalized.startsWith("js:") || normalized.startsWith("javascript:");
}

/** Whether an attribute may never be driven by a signal: a handler name, bare or any `hx-on` spelling, an htmx attribute htmx evaluates as script or swap configuration or reads as a selector, plus `srcdoc` and `style`. @public */
export function isBindAttrRefused(attribute: string): boolean {
  const lower = attribute.toLowerCase();
  const base = parseHxBase(attribute);
  return isHandlerAttr(attribute) || HX_SCRIPT_ATTRS.has(base) || HX_SELECTOR_ATTRS.has(base) || lower === "srcdoc" || lower === "style";
}

/** Whether a value, bound or rendered, would make an htmx request attribute run script rather than send a request. @internal */
export function isBoundScriptUrl(attribute: string, value: string): boolean {
  if (!HX_REQUEST_ATTRS.has(parseHxBase(attribute))) return false;
  const normalized = value.replace(JOIN_BRACES, "").replace(BOUND_URL_NOISE, "").toLowerCase();
  return normalized.startsWith("js:") || normalized.startsWith("javascript:");
}

/** A bound value with any scheme outside http/https/mailto/tel collapsed to `"#"`. @public */
export function sanitizeBindAttrValue(attribute: string, value: string): string {
  if (!URL_BOUND_ATTRS.has(attribute.toLowerCase())) return value;
  const normalized = value.replace(BOUND_URL_NOISE, "").toLowerCase();
  if (/^[/\\]{2}/.test(normalized)) return "#";
  const scheme = normalized.match(/^([a-z][a-z0-9+.-]*):/);
  if (!scheme) return value;
  return SAFE_BOUND_SCHEMES.has(`${scheme[1]}:`) ? value : "#";
}

/** Builds the `data-bind-text` attribute for an SSR element, to be spread onto it. @public */
export function bindTextAttr(field: string): Record<string, string> {
  return { [BIND_TEXT_ATTR]: field };
}

/** Builds the `data-bind-attr` attribute pairing one attribute name with one signal field. @public */
export function bindAttrAttr(attribute: string, field: string): Record<string, string> {
  if (isBindAttrRefused(attribute)) {
    throw new Error(`[${BIND_ATTR_ATTR}] "${attribute}" may not be bound to a signal`);
  }
  return { [BIND_ATTR_ATTR]: `${attribute}:${field}` };
}

/** Splits a `data-bind-attr` value into its attribute name and its field, or `null` when malformed. @public */
export function parseBindAttr(value: string): { attribute: string; field: string } | null {
  // The *last* colon, because a signal field is an identifier and never contains one, while an
  // attribute may — `xlink:href:target` is the attribute `xlink:href` bound to the field `target`.
  const at = value.lastIndexOf(":");
  if (at <= 0 || at === value.length - 1) return null;
  return { attribute: value.slice(0, at), field: value.slice(at + 1) };
}
