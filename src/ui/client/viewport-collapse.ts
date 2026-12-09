import type { ViewportCollapseOptions } from "./types";
import { MD_DOWN_QUERY, resolveDisclosure, trackViewport } from "./viewport-disclosure";

const mountedCollapses = new WeakMap<Element, () => void>();

function finishTransitions(el: HTMLDetailsElement): void {
  if (typeof el.getAnimations !== "function") return;
  for (const animation of el.getAnimations({ subtree: true })) {
    if ("transitionProperty" in animation) animation.finish();
  }
}

/** Collapses a disclosure while `query` matches, reopens it only if this controller is what closed it, and returns a disposer. @public */
export function mountViewportCollapse(options: ViewportCollapseOptions = {}): () => void {
  const el = resolveDisclosure("mountViewportCollapse", options);

  const existing = mountedCollapses.get(el);
  if (existing) return existing;

  const query = trackViewport("viewport-collapse", el, options.query ?? MD_DOWN_QUERY);
  if (query === null) return () => {};

  const initialOpen = el.open;
  let userOwned = false;
  let unreported: boolean | undefined;
  let closedByController = false;

  const write = (open: boolean) => {
    unreported = open;
    el.open = open;
  };

  const applyViewport = () => {
    if (userOwned) return;
    if (query.matches) {
      if (!el.open) return;
      closedByController = true;
      write(false);
      return;
    }
    if (!closedByController) return;
    closedByController = false;
    write(true);
  };

  // The platform coalesces the `toggle` of writes made in one task into a single event, so the event reports the
  // controller's writes only when it lands on the state the controller last wrote.
  const onToggle = () => {
    const own = unreported !== undefined && el.open === unreported;
    unreported = undefined;
    if (!own) userOwned = true;
  };

  el.addEventListener("toggle", onToggle);
  query.addEventListener("change", applyViewport);
  applyViewport();
  if (closedByController) finishTransitions(el);

  const dispose = () => {
    query.removeEventListener("change", applyViewport);
    el.removeEventListener("toggle", onToggle);
    if (!userOwned && closedByController) el.open = initialOpen;
    mountedCollapses.delete(el);
  };

  mountedCollapses.set(el, dispose);
  return dispose;
}
