import htmx from "htmx.org";

import { ANNOUNCE_BUSY_CHANNEL, ANNOUNCE_FAILURE_CHANNEL } from "../contracts/announcer-contract";
import { announce, announceFailure, announceFieldError, announceSpinner } from "./announce";
import { convertToElement, readEventTarget } from "./dom";
import { suppressesSwap } from "./failure-swap";
import { registerHtmxSecurity } from "./htmx-security";
import { resumeEagerScopesIn, sweepDetachedScopes } from "./resume";

// The bare `window` and `document` are correct here and nowhere else in `ui/client`: a side-effect entry
// point has no node to derive a realm from, so the realm it is imported into is the one it belongs to.
registerHtmxSecurity(htmx, window);

htmx.config.noSwap = [204, 304];
htmx.config.morphIgnore = [...htmx.config.morphIgnore, "style"];

document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => {
  const first = sheet.cssRules[0];
  return !(first instanceof CSSStyleRule && first.selectorText === `.${htmx.config.indicatorClass}`);
});

document.addEventListener("htmx:after:process", (event) => {
  const el = convertToElement(readEventTarget(event));
  if (!el) return;
  resumeEagerScopesIn(el);
  announceFieldError(el);
  announceFailure(el);
  announceSpinner(el, (spinner) => spinner.closest(`.${htmx.config.indicatorClass},[hidden]`) === null);
});

document.addEventListener("htmx:before:request", () => {
  announceSpinner(document, (spinner) => spinner.closest(`.${htmx.config.requestClass}`) !== null);
});

// Not `htmx:finally:request`: htmx 4 fires it after the swap, so it would cancel a spinner the swapped content just queued.
const clearBusy = () => announce("", { channel: ANNOUNCE_BUSY_CHANNEL, within: document });
document.addEventListener("htmx:after:request", clearBusy);
document.addEventListener("htmx:error", clearBusy);

interface HtmxResponseContext {
  swap?: string;
  text?: string;
  response?: { status: number; headers: Headers };
  hx?: { reswap?: string };
}

const readMediaType = (headers: Headers) => headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();

// RFC 9457's `title` is the problem's human-readable summary; the raw JSON is no sentence to speak.
function readFailureText(text: string, headers: Headers): string {
  if (readMediaType(headers) !== "application/problem+json") return text;
  try {
    const { title } = JSON.parse(text) as { title?: unknown };
    return typeof title === "string" ? title : "";
  } catch {
    return text;
  }
}

// A plain-text refusal (a CSRF 403, a 404, a 429) is a status line, not markup: swapped in, it
// replaces the form it answers. An explicit `hx-status:` still wins, since htmx applies it after this.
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

document.addEventListener("htmx:finally:swap", () => sweepDetachedScopes());

export { htmx };
