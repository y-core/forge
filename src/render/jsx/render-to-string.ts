import { escapeHtml, sanitizeUrl } from "../../html/escape";
import type { SafeHtml } from "../../html/html";
import { isSafeHtml, markSafeHtml } from "../../html/html";
import { isOtpauthTotpUri } from "../../html/otpauth";
import { createHtmlResponse } from "../../http/response";
import { isBoundScriptUrl, isHandlerAttr, isScriptConfirm, parseHxBase } from "../../ui/contracts/bind-contract";
import { Fragment, isValidElement } from "./element";
import { isScriptBoost } from "./hx-config";
import type { JSXElement, JSXNode } from "./types";

/** HTML5 void elements — no children, no closing tag. @internal */
export const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const BOOLEAN_ATTRS = new Set([
  "allowfullscreen",
  "async",
  "autofocus",
  "autoplay",
  "checked",
  "controls",
  "default",
  "defer",
  "disabled",
  "formnovalidate",
  "hidden",
  "ismap",
  "loop",
  "multiple",
  "muted",
  "nomodule",
  "novalidate",
  "open",
  "readonly",
  "required",
  "reversed",
  "selected",
]);

/** Attributes whose values are URLs — scheme-sanitized to block `javascript:`-style injection. @internal */
export const URL_ATTRS: ReadonlySet<string> = new Set([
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

/** Attributes whose boolean is spelled as a keyword pair rather than by presence. @internal */
export const ENUMERATED_ATTRS: ReadonlyMap<string, readonly [whenTrue: string, whenFalse: string]> = new Map([
  ["draggable", ["true", "false"]],
  ["spellcheck", ["true", "false"]],
  ["contenteditable", ["true", "false"]],
  ["translate", ["yes", "no"]],
  ["autocapitalize", ["on", "off"]],
]);

const ANIMATION_ELEMENTS: ReadonlySet<string> = new Set(["set", "animate"]);

const ANIMATION_VALUE_ATTRS: ReadonlySet<string> = new Set(["to", "from", "values"]);

const ANIMATED_URL_ATTRS: ReadonlySet<string> = new Set(["href", "xlink:href"]);

function animatesUrlAttr(lowerTag: string, props: Record<string, unknown>): boolean {
  if (!ANIMATION_ELEMENTS.has(lowerTag)) return false;
  const targets = Object.entries(props)
    .filter(([key, value]) => key.toLowerCase() === "attributename" && value !== null && value !== undefined && value !== false)
    .map(([, value]) => (value === true ? "" : String(value).trim().toLowerCase()));
  return targets.length === 0 || targets.some((target) => ANIMATED_URL_ATTRS.has(target));
}

function safeAnimationValue(lowerName: string, raw: string): string {
  return lowerName === "values" ? raw.split(";").map(sanitizeUrl).join(";") : sanitizeUrl(raw);
}

const VALID_ATTR_NAME = /^[A-Za-z_:][\w.:-]*$/;

const VALID_TAG_NAME = /^[A-Za-z][A-Za-z0-9-]*$/;

function renderAttributes(props: Record<string, unknown>, lowerTag: string): string {
  const animatesUrl = animatesUrlAttr(lowerTag, props);
  let attrs = "";
  for (const key in props) {
    if (!Object.hasOwn(props, key)) continue;
    const value = props[key];
    if (key === "children" || key === "key") continue;

    if (value === null || value === undefined) continue;

    const attrName = key;

    // The name is emitted unescaped, so an untrusted spread key such as ` onmouseover=…` would inject an attribute.
    if (!VALID_ATTR_NAME.test(attrName)) continue;

    const lowerName = attrName.toLowerCase();

    if (lowerName === "style") continue;

    const hxBase = parseHxBase(lowerName);

    if (isHandlerAttr(attrName)) continue;

    const spelling = ENUMERATED_ATTRS.get(lowerName);
    if (spelling && typeof value === "boolean") {
      attrs += ` ${attrName}="${spelling[value ? 0 : 1]}"`;
      continue;
    }

    // WAI-ARIA is string-valued, so `false` is serialized rather than dropped: an absent
    // `aria-expanded` means "not expandable at all", not "collapsed".
    if (typeof value === "boolean" && attrName.startsWith("aria-")) {
      attrs += ` ${attrName}="${value ? "true" : "false"}"`;
      continue;
    }

    if (value === false) continue;

    if (BOOLEAN_ATTRS.has(lowerName)) {
      if (lowerName === "hidden" && value === "until-found") attrs += ` ${attrName}="until-found"`;
      else if (value) attrs += ` ${attrName}`;
      continue;
    }

    if (value === true) {
      attrs += ` ${attrName}`;
      continue;
    }

    const raw = String(value);

    if (lowerName === "srcdoc") {
      // The browser decodes the attribute value once before parsing it as a document, so one escape
      // cancels exactly: an untrusted string reaches the frame as text and trusted markup as markup.
      attrs += ` ${attrName}="${isSafeHtml(value) ? escapeHtml(raw) : escapeHtml(escapeHtml(raw))}"`;
      continue;
    }

    // Dropped rather than collapsed to `"#"`, which htmx would fetch as the current page (HTMX.md §7a).
    if (isBoundScriptUrl(attrName, raw)) continue;
    if (hxBase === "hx-confirm" && isScriptConfirm(raw)) continue;
    if (HX_CONFIG_ATTRS.has(hxBase) && isScriptBoost(raw)) continue;

    // SECURITY_HARDENING.md §2d: the one scheme past `sanitizeUrl`, and only as a link's destination.
    if (lowerTag === "a" && lowerName === "href" && isOtpauthTotpUri(value)) {
      attrs += ` ${attrName}="${escapeHtml(raw)}"`;
      continue;
    }

    let out = raw;
    if (URL_ATTRS.has(lowerName)) out = sanitizeUrl(raw);
    else if (animatesUrl && ANIMATION_VALUE_ATTRS.has(lowerName)) out = safeAnimationValue(lowerName, raw);
    attrs += ` ${attrName}="${escapeHtml(out)}"`;
  }

  return attrs;
}

const HX_CONFIG_ATTRS: ReadonlySet<string> = new Set(["hx-boost", "hx-config"]);

// The HTML parser drops one newline right after these start tags, so content that begins with one is written with a second.
const NEWLINE_DROPPING_ELEMENTS: ReadonlySet<string> = new Set(["textarea", "pre", "listing"]);

function wrapElement(tag: string, lowerTag: string, attrs: string, content: string): string {
  const kept = NEWLINE_DROPPING_ELEMENTS.has(lowerTag) && /^[\r\n]/.test(content) ? `\n${content}` : content;
  return `<${tag}${attrs}>${kept}</${tag}>`;
}

function isAsync(value: unknown): value is PromiseLike<unknown> {
  return value != null && typeof (value as Record<string, unknown>).then === "function";
}

function renderChildren(nodes: readonly unknown[]): string | Promise<string> {
  const length = nodes.length;
  let html = "";
  let pending: (string | Promise<string>)[] | null = null;
  try {
    for (let index = 0; index < length; index++) {
      const part = renderNodeSync(nodes[index]);
      if (pending !== null) pending.push(part);
      else if (typeof part === "string") html += part;
      else pending = [html, part];
    }
  } catch (error) {
    // Nothing awaits the siblings already rendering, so one that rejects later would surface as an unhandled rejection.
    for (const part of pending ?? []) if (typeof part !== "string") part.catch(() => {});
    throw error;
  }
  // eslint-disable-next-line typescript/await-thenable -- pending is a mixed string/Promise array by design; Promise.all resolves plain values through unchanged
  return pending === null ? html : Promise.all(pending).then((parts) => parts.join(""));
}

function renderNodeSync(node: unknown): string | Promise<string> {
  if (node === null || node === undefined || node === false || node === true) return "";
  if (typeof node === "string") return escapeHtml(node);
  if (typeof node === "number") return String(node);

  if (Array.isArray(node)) return renderChildren(node);

  if (isSafeHtml(node)) return String(node);

  if (!isValidElement(node)) {
    return escapeHtml(String(node));
  }

  const element = node as JSXElement;

  if (element.type === Fragment) {
    return renderNodeSync(element.props.children);
  }

  if (typeof element.type === "function") {
    const fnResult = element.type(element.props);
    if (isAsync(fnResult)) {
      return Promise.resolve(fnResult).then(renderNodeSync);
    }
    return renderNodeSync(fnResult);
  }

  const tag = element.type as string;
  if (!VALID_TAG_NAME.test(tag)) {
    throw new Error(`Invalid JSX tag name: "${tag}"`);
  }
  const lowerTag = tag.toLowerCase();
  const attrs = renderAttributes(element.props, lowerTag);

  if (VOID_ELEMENTS.has(lowerTag)) {
    return `<${tag}${attrs}>`;
  }

  const children = renderNodeSync(element.props.children);
  if (isAsync(children)) {
    return children.then((content) => wrapElement(tag, lowerTag, attrs, content));
  }
  return wrapElement(tag, lowerTag, attrs, children);
}

/** Renders a JSX tree produced by the forge runtime to a `SafeHtml` value. @public */
export async function renderToString(node: unknown): Promise<SafeHtml> {
  return markSafeHtml(await renderNodeSync(node));
}

/** Renders a JSX tree to a full-page HTML `Response` through `createHtmlResponse`. @public */
export async function renderPage(node: JSXNode, init?: { status?: number; headers?: Record<string, string> }): Promise<Response> {
  return createHtmlResponse(await renderToString(node), init?.status ?? 200, init?.headers);
}
