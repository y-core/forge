import htmx from "htmx.org";

import { ANNOUNCE_BUSY_CHANNEL, ANNOUNCE_FAILURE_CHANNEL } from "../contracts/announcer-contract";
import { TABS_MOUNTED_ATTR } from "../contracts/tabs-contract";
import { TOOLTIP_MOUNTED_ATTR } from "../contracts/tooltip-contract";
import { announce, announceFailure, announceFieldError, announceSpinner } from "./announce";
import { convertToElement, readEventTarget } from "./dom";
import { suppressesSwap } from "./failure-swap";
import { registerHtmxSecurity } from "./htmx-security";
import { resumeEagerScopesIn, sweepStaleScopes } from "./resume";

// The bare `window` and `document` are correct here and nowhere else in `ui/client`: a side-effect entry
// point has no node to derive a realm from, so the realm it is imported into is the one it belongs to.
registerHtmxSecurity(htmx, window);

htmx.config.noSwap = [204, 304];
// The server never renders the mounted markers, so a morph would strip them under a running controller; its disposer removes them.
htmx.config.morphIgnore = [...htmx.config.morphIgnore, "style", TABS_MOUNTED_ATTR, TOOLTIP_MOUNTED_ATTR];

document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => {
  const first = sheet.cssRules[0];
  return !(first instanceof CSSStyleRule && first.selectorText === `.${htmx.config.indicatorClass}`);
});

const isRequesting = (spinner: Element) => spinner.closest(`.${htmx.config.requestClass}`) !== null;

let requestSpinner: Element | undefined;

document.addEventListener("htmx:after:process", (event) => {
  const el = convertToElement(readEventTarget(event));
  if (!el) return;
  resumeEagerScopesIn(el);
  announceFieldError(el);
  announceFailure(el);
  if (announceSpinner(el, (spinner) => spinner.closest(`.${htmx.config.indicatorClass},[hidden]`) === null)) requestSpinner = undefined;
});

document.addEventListener("htmx:before:request", () => {
  requestSpinner = announceSpinner(document, isRequesting) ?? requestSpinner;
});

const clearBusy = () => {
  requestSpinner = undefined;
  announce("", { channel: ANNOUNCE_BUSY_CHANNEL, within: document });
};
document.addEventListener("htmx:after:request", clearBusy);
document.addEventListener("htmx:error", clearBusy);

// An aborted request fires only this event, before htmx hides its indicators, so the check waits for that. It fires after a swap too, so it
// cancels only a label whose spinner is gone, never one the swapped content or a replacing request queued.
document.addEventListener("htmx:finally:request", () => {
  queueMicrotask(() => {
    if (!requestSpinner || isRequesting(requestSpinner)) return;
    clearBusy();
    requestSpinner = announceSpinner(document, isRequesting);
  });
});

interface HtmxResponseContext {
  swap?: string;
  text?: string;
  response?: { status: number; headers: Headers };
  hx?: { reswap?: string };
}

const readMediaType = (headers: Headers) => headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();

function readFailureText(text: string, headers: Headers): string {
  if (readMediaType(headers) !== "application/problem+json") return text;
  // RFC 9457's `title` is the problem's human-readable summary; the raw JSON is no sentence to speak.
  try {
    const { title } = JSON.parse(text) as { title?: unknown };
    return typeof title === "string" ? title : "";
  } catch {
    return text;
  }
}

// An explicit `hx-status:` still wins, since htmx applies it after this.
document.addEventListener("htmx:after:request", (event) => {
  const ctx = (event as CustomEvent<{ ctx?: HtmxResponseContext }>).detail?.ctx;
  if (!ctx?.response || ctx.response.status < 400 || readMediaType(ctx.response.headers) === "text/html") return;
  ctx.swap = "none";
  if (ctx.hx) delete ctx.hx.reswap;
  const text = readFailureText(ctx.text ?? "", ctx.response.headers);
  announce(text, { channel: ANNOUNCE_FAILURE_CHANNEL, politeness: "assertive", repeat: true, within: document });
});

// htmx applies `HX-Reswap` after this event, so it would revive an unmarked 5xx's swap; an `hx-status:` still wins.
document.addEventListener("htmx:after:request", (event) => {
  const ctx = (event as CustomEvent<{ ctx?: HtmxResponseContext }>).detail?.ctx;
  if (!ctx?.response || !suppressesSwap(ctx.response.status, ctx.response.headers)) return;
  ctx.swap = "none";
  if (ctx.hx) delete ctx.hx.reswap;
});

interface HtmxSwapTask {
  fragment?: DocumentFragment;
  target?: Element | null;
  swapSpec?: { settle?: number | string; strip?: boolean };
}

function insertedRoot({ fragment, swapSpec }: HtmxSwapTask): DocumentFragment | undefined {
  const wrapper = fragment?.firstElementChild;
  return swapSpec?.strip && wrapper instanceof HTMLTemplateElement ? wrapper.content : fragment;
}

function pairsStyledElement(target: Element, fragment: DocumentFragment): boolean {
  const outgoing = new Map([...target.querySelectorAll("[id]")].map((el) => [el.id, el]));
  return [...fragment.querySelectorAll("[id]")].some((el) => {
    const existing = outgoing.get(el.id);
    return existing?.tagName === el.tagName && (existing.hasAttribute("style") || el.hasAttribute("style"));
  });
}

// htmx's settle copies `style` with `setAttribute`, which a `style-src` CSP refuses, and `morphIgnore` stops it from putting the new one back.
document.addEventListener("htmx:before:swap", (event) => {
  for (const task of (event as CustomEvent<{ tasks?: HtmxSwapTask[] }>).detail?.tasks ?? []) {
    const inserted = insertedRoot(task);
    // A copy, because htmx hands every target of one selector the same `swapSpec`.
    if (task.target && inserted && pairsStyledElement(task.target, inserted)) task.swapSpec = { ...task.swapSpec, settle: 0 };
  }
});

document.addEventListener("htmx:finally:swap", () => sweepStaleScopes());

export { htmx };
