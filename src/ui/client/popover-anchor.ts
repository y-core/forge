import { ANCHOR_X_PROPERTY, ANCHOR_Y_PROPERTY, POPOVER_COORDS_ATTR } from "../contracts/overlay-contract";
import { registerAfterTransitions, readOwnerDocument, readOwnerWindow } from "./dom";
import type { OpenPopoverAtOptions } from "./types";

/** Confines `value` to `low..high`, where an inverted range resolves to `high`. @internal */
export function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

/** The on-screen offset for one axis, flipping away from the point or clamping back on screen. @internal */
export function resolveAxisOffset(point: number, size: number, extent: number, margin: number, flip: boolean): number {
  const preferred = flip && point + size + margin > extent && point - size >= margin ? point - size : point;
  // `Math.max(margin, …)`: a popup larger than the viewport would otherwise clamp to a negative
  // offset and hang off the opposite edge.
  return clamp(preferred, margin, Math.max(margin, extent - size - margin));
}

const ORIGIN_X_PROPERTY = "--forge-origin-x";
const ORIGIN_Y_PROPERTY = "--forge-origin-y";

function place(el: HTMLElement, win: Window, x: number, y: number, margin: number, flip: boolean): void {
  // `offsetWidth`, not the bounding rect: the opening frame is still scaled down by the enter motion.
  const left = resolveAxisOffset(x, el.offsetWidth, win.innerWidth, margin, flip);
  const top = resolveAxisOffset(y, el.offsetHeight, win.innerHeight, margin, flip);
  el.style.setProperty(ANCHOR_X_PROPERTY, `${left}px`);
  el.style.setProperty(ANCHOR_Y_PROPERTY, `${top}px`);
  el.style.setProperty(ORIGIN_X_PROPERTY, x - left > el.offsetWidth / 2 ? "right" : "left");
  el.style.setProperty(ORIGIN_Y_PROPERTY, y - top > el.offsetHeight / 2 ? "bottom" : "top");
}

const stampedMarkers = new WeakSet<HTMLElement>();

const pendingArms = new WeakMap<HTMLElement, () => void>();

const latestCalls = new WeakMap<HTMLElement, object>();

function clearClosedPlacement(el: HTMLElement): void {
  if (el.matches(":popover-open")) return;
  el.style.removeProperty(ANCHOR_X_PROPERTY);
  el.style.removeProperty(ANCHOR_Y_PROPERTY);
  el.style.removeProperty(ORIGIN_X_PROPERTY);
  el.style.removeProperty(ORIGIN_Y_PROPERTY);
  if (stampedMarkers.delete(el)) el.removeAttribute(POPOVER_COORDS_ATTR);
  // Chrome writes a pending CSSOM change back as `style=""` after removal unless the attribute is read first.
  if (el.getAttribute("style") === "") el.removeAttribute("style");
  el.removeEventListener("toggle", clearPlacementOnClose);
}

function clearPlacementOnClose(event: Event): void {
  if ((event as Event & { newState?: string }).newState !== "closed") return;
  const el = event.currentTarget as HTMLElement;
  const doc = readOwnerDocument(el);
  // htmx 4's settle copies a leftover `style` attribute onto the swapped-in element through
  // `setAttribute`, which the CSP's `style-src-attr` blocks.
  const clearBeforeSwap = () => clearClosedPlacement(el);
  // Deferred past the exit fade, which would otherwise play at the viewport's top-left corner,
  // unless a swap arrives first and would copy the attribute mid-fade.
  doc.addEventListener("htmx:before:swap", clearBeforeSwap, { once: true, capture: true });
  registerAfterTransitions(el, () => {
    doc.removeEventListener("htmx:before:swap", clearBeforeSwap, { capture: true });
    clearClosedPlacement(el);
  });
}

/** Shows a native popover with its top-left corner at viewport coordinates `x`, `y`, clamped to keep the panel on screen, and returns a disposer. @public */
export function openPopoverAt(el: HTMLElement, x: number, y: number, options: OpenPopoverAtOptions = {}): () => void {
  const win = readOwnerWindow(el);
  const margin = options.margin ?? 0;
  const flip = options.flip ?? false;

  // A second call supersedes the first: leaving the earlier listener armed would show the panel at
  // the stale coordinates on the next pointer release.
  pendingArms.get(el)?.();

  const call = {};
  latestCalls.set(el, call);
  const releaseClear = () => {
    if (latestCalls.get(el) === call) el.removeEventListener("toggle", clearPlacementOnClose);
  };

  const show = () => {
    // An htmx swap between the arm and the release detaches the panel, and `showPopover()` on a
    // detached element throws.
    if (!el.isConnected) return;

    if (!el.hasAttribute(POPOVER_COORDS_ATTR)) {
      el.setAttribute(POPOVER_COORDS_ATTR, "");
      stampedMarkers.add(el);
    }
    place(el, win, x, y, margin, flip);

    if (el.hasAttribute("popover") && !el.matches(":popover-open")) el.showPopover();

    // Placed a second time in the same task: before showing, the popup is `display: none` and
    // measures zero, so neither the flip nor the clamp had a box to reason about.
    place(el, win, x, y, margin, flip);
    el.addEventListener("toggle", clearPlacementOnClose);
  };

  if (!options.afterPointerUp) {
    show();
    return releaseClear;
  }

  // Firefox and WebKit light-dismiss on the `pointerup` that ends the opening right-click, so a
  // capture listener on the document shows the panel after that pass, within the same event.
  const doc = readOwnerDocument(el);
  const arm = new AbortController();
  const cancel = () => {
    arm.abort();
    if (pendingArms.get(el) === cancel) pendingArms.delete(el);
  };
  const onRelease = () => {
    cancel();
    show();
  };
  doc.addEventListener("pointerup", onRelease, { capture: true, signal: arm.signal });
  // A canceled pointer sends no `pointerup`, so the arm would fire on the next unrelated click.
  doc.addEventListener("pointercancel", cancel, { capture: true, signal: arm.signal });
  pendingArms.set(el, cancel);
  return () => {
    cancel();
    releaseClear();
  };
}
