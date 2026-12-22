import { escapeHtml } from "../../html/escape";
import type { SafeHtml } from "../../html/html";
import { markSafeHtml } from "../../html/html";
import { ANNOUNCE_FAILURE_ATTR } from "../../ui/contracts/announcer-contract";
import type { FragmentOptions } from "./types";

// A copy of `Alert`'s soft success and destructive classes, which `fragment.test.ts` holds equal: importing them adds a
// `render/htmx → ui/core` edge that fails `validate-namespace-graph`.
const BANNER_CLASSES = "relative grid gap-1.5 rounded-box border-field py-3 ps-4 pe-4 text-sm";
const SOFT_SURFACE = "border-(--tone-soft-border) bg-(--tone-soft) text-(--tone-soft-fg) [--focus-ring:var(--color-ring)]";
const SUCCESS_CLASSES = [
  BANNER_CLASSES,
  "[--tone:var(--color-success)] [--tone-fg:var(--color-success-foreground)] [--tone-text:var(--color-success-text)]",
  "[--tone-soft:var(--color-status-success-subtle)] [--tone-soft-fg:var(--color-status-success-subtle-foreground)] [--tone-soft-border:var(--color-status-success-border)]",
  SOFT_SURFACE,
].join(" ");
const ERROR_CLASSES = [
  BANNER_CLASSES,
  "[--tone:var(--color-destructive)] [--tone-fg:var(--color-destructive-foreground)] [--tone-text:var(--color-destructive-text)]",
  "[--tone-soft:var(--color-status-danger-subtle)] [--tone-soft-fg:var(--color-status-danger-subtle-foreground)] [--tone-soft-border:var(--color-status-danger-border)]",
  SOFT_SURFACE,
].join(" ");

/** Renders an HTML success banner with an escaped message and optional custom class. @public */
export function renderSuccess(message: string, options?: FragmentOptions): SafeHtml {
  const cls = escapeHtml(options?.class ?? SUCCESS_CLASSES);
  const attr = options?.successAttr ?? "data-success";
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(attr)) {
    throw new Error(`Invalid successAttr: ${attr}`);
  }
  // warden-allow forge-rawhtml-escaped — `cls` is escaped and `attr` is checked against an attribute-name pattern
  return markSafeHtml(`<div class="${cls}" ${attr}><p>${escapeHtml(message)}</p></div>`);
}

const VALIDATION_LEAD = "Please correct the following fields.";

function failureBanner(cls: string, announced: string, body: string): SafeHtml {
  // warden-allow forge-rawhtml-escaped — `cls` is escaped, the attribute is a module constant and `body` is built from escaped parts
  return markSafeHtml(`<div class="${cls}" ${ANNOUNCE_FAILURE_ATTR}="${escapeHtml(announced)}">${body}</div>`);
}

/** Renders an HTML error banner with an escaped message and optional custom class, marked so the announcer speaks the message. @public */
export function renderError(message: string, options?: FragmentOptions): SafeHtml {
  const cls = escapeHtml(options?.class ?? ERROR_CLASSES);
  return failureBanner(cls, message, `<p>${escapeHtml(message)}</p>`);
}

/** Renders an HTML validation error list with each error HTML-escaped, marked so the announcer speaks its lead; supports custom container and list classes. @public */
export function renderValidationErrors(errors: readonly string[], options?: FragmentOptions): SafeHtml {
  const cls = escapeHtml(options?.class ?? ERROR_CLASSES);
  const ulCls = escapeHtml(options?.ulClass ?? "mt-2 list-disc ps-5");
  const items = errors.map((e) => `<li>${escapeHtml(e)}</li>`).join("");
  return failureBanner(cls, VALIDATION_LEAD, `<p>${VALIDATION_LEAD}</p><ul class="${ulCls}">${items}</ul>`);
}
