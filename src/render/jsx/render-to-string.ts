import { escapeHtml, sanitizeUrl } from "../../html/escape";
import type { SafeHtml } from "../../html/html";
import { isSafeHtml, markSafeHtml } from "../../html/html";
import { createHtmlResponse } from "../../http/response";
import { isBoundScriptUrl, isHandlerAttr } from "../../ui/contracts/bind-contract";
import { Fragment, isValidElement } from "./element";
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

/** SVG animation elements whose `to`/`from`/`values` become the animated attribute's value. */
const ANIMATION_ELEMENTS: ReadonlySet<string> = new Set(["set", "animate"]);

const ANIMATION_VALUE_ATTRS: ReadonlySet<string> = new Set(["to", "from", "values"]);

const ANIMATED_URL_ATTRS: ReadonlySet<string> = new Set(["href", "xlink:href"]);

/** Whether an SVG `<set>`/`<animate>` may write its values into a URL attribute; with no rendered `attributeName`, it may. */
function animatesUrlAttr(lowerTag: string, props: Record<string, unknown>): boolean {
  if (!ANIMATION_ELEMENTS.has(lowerTag)) return false;
  const targets = Object.entries(props)
    .filter(([key, value]) => key.toLowerCase() === "attributename" && value !== null && value !== undefined && value !== false)
    .map(([, value]) => (value === true ? "" : String(value).trim().toLowerCase()));
  return targets.length === 0 || targets.some((target) => ANIMATED_URL_ATTRS.has(target));
}

/** An animation value with `sanitizeUrl` applied to each `;`-separated entry of a `values` list, or to the whole of `to`/`from`. */
function safeAnimationValue(lowerName: string, raw: string): string {
  return lowerName === "values" ? raw.split(";").map(sanitizeUrl).join(";") : sanitizeUrl(raw);
}

const VALID_ATTR_NAME = /^[A-Za-z_:][\w.:-]*$/;

const VALID_TAG_NAME = /^[A-Za-z][A-Za-z0-9-]*$/;

function renderAttributes(props: Record<string, unknown>, lowerTag: string): string {
  const animatesUrl = animatesUrlAttr(lowerTag, props);
  let attrs = "";
  for (const [key, value] of Object.entries(props)) {
    if (key === "children" || key === "key") {
      continue;
    }

    if (value === null || value === undefined) continue;

    const attrName = key;

    // Values are escaped but the name is emitted verbatim, so an untrusted spread key
    // (e.g. ` onmouseover=…`) would otherwise inject attributes.
    if (!VALID_ATTR_NAME.test(attrName)) continue;

    const lowerName = attrName.toLowerCase();

    // The shipped CSP is `style-src 'self'` with no `'unsafe-inline'`, so a `style="…"` attribute
    // would be blocked by the browser anyway.
    if (lowerName === "style") continue;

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

    let out = raw;
    if (URL_ATTRS.has(lowerName)) out = sanitizeUrl(raw);
    else if (animatesUrl && ANIMATION_VALUE_ATTRS.has(lowerName)) out = safeAnimationValue(lowerName, raw);
    attrs += ` ${attrName}="${escapeHtml(out)}"`;
  }

  return attrs;
}

function isAsync(value: unknown): value is PromiseLike<unknown> {
  return value != null && typeof (value as Record<string, unknown>).then === "function";
}

function renderNodeSync(node: unknown): string | Promise<string> {
  if (node === null || node === undefined || node === false || node === true) return "";
  if (typeof node === "string") return escapeHtml(node);
  if (typeof node === "number") return String(node);

  if (Array.isArray(node)) {
    const parts = node.map(renderNodeSync);
    if (parts.every((p): p is string => typeof p === "string")) {
      return parts.join("");
    }
    // oxlint-disable-next-line typescript/await-thenable -- parts is a mixed string/Promise array by design; Promise.all resolves plain values through unchanged
    return Promise.all(parts).then((ps) => ps.join(""));
  }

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
      return (fnResult as Promise<unknown>).then(renderNodeSync);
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
    return children.then((c) => `<${tag}${attrs}>${c}</${tag}>`);
  }
  return `<${tag}${attrs}>${children}</${tag}>`;
}

/** Renders a JSX tree produced by the forge runtime to a `SafeHtml` value. @public */
export async function renderToString(node: unknown): Promise<SafeHtml> {
  return markSafeHtml(await renderNodeSync(node));
}

/** Renders a JSX tree to a full-page HTML `Response`, prepending the HTML5 doctype. @public */
export async function renderPage(node: JSXNode, init?: { status?: number; headers?: Record<string, string> }): Promise<Response> {
  return createHtmlResponse(`<!DOCTYPE html>${await renderToString(node)}`, init?.status ?? 200, init?.headers);
}
