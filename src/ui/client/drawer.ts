import { ANNOUNCER_SCOPE } from "../contracts/announcer-contract";
import { NAVBAR_BACKDROP_SLOT } from "../contracts/navbar-contract";
import {
  readActiveElement,
  registerAfterTransitions,
  convertToElement,
  findClosestAcross,
  hasDescendant,
  readEventTarget,
  readOwnerDocument,
  readOwnerWindow,
} from "./dom";
import { clamp } from "./popover-anchor";
import type { NavDrawerOptions } from "./types";
import { MD_DOWN_QUERY, resolveDisclosure, trackViewport } from "./viewport-disclosure";

// The platform closes these on Escape after `keydown` is dispatched, so one is still open when the handler runs.
const OPEN_SURFACE = ":popover-open,dialog:modal";

const FOCUSABLE =
  "a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex='-1'])";

// An app's backdrop is a sibling `div` like the panel, so the default keys on what a panel holds rather than on markup it may not carry.
const DEFAULT_PANEL_SELECTOR = `:scope > :not(summary, [data-slot~='${NAVBAR_BACKDROP_SLOT}']):has(${FOCUSABLE})`;

const CLEAR_TOP_PROPERTY = "--forge-nav-drawer-clear-top";
const CLEAR_BOTTOM_PROPERTY = "--forge-nav-drawer-clear-bottom";

const mountedDrawers = new WeakMap<Element, () => void>();

function ownsEscape(panel: HTMLElement | null): boolean {
  // The reflected `popover` normalizes case and an invalid value to `manual`, which never light-dismisses.
  return panel !== null && [...panel.querySelectorAll<HTMLElement>(OPEN_SURFACE)].some((surface) => surface.popover !== "manual");
}

function transitionSpan(style: CSSStyleDeclaration): number {
  const longest = (list: string) =>
    Math.max(0, ...list.split(",").map((time) => (Number.parseFloat(time) || 0) * (time.trim().endsWith("ms") ? 1 : 1000)));
  return longest(style.transitionDuration) + longest(style.transitionDelay);
}

function followsLink(event: MouseEvent, panel: HTMLElement): boolean {
  // `defaultPrevented` is never read: a client-routed link prevents the navigation, yet the reader still left the menu.
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return false;
  const link = findClosestAcross(convertToElement(readEventTarget(event)), "a[href]");
  if (link === null || !hasDescendant(panel, link)) return false;
  if (link.getAttribute("role") === "button" || link.hasAttribute("download")) return false;
  const target = (link.getAttribute("target") ?? "").toLowerCase();
  return target === "" || target === "_self";
}

interface ScrollLock {
  saved: string;
  holders: number;
}

const scrollLocks = new WeakMap<Document, ScrollLock>();

function acquireScrollLock(doc: Document): void {
  const existing = scrollLocks.get(doc);
  if (existing) {
    existing.holders += 1;
    return;
  }
  // Through CSSOM rather than a class: forge ships `style-src 'self'` with no style nonce, and the
  // property has to be restored to whatever the page itself set, not merely removed.
  scrollLocks.set(doc, { saved: doc.documentElement.style.getPropertyValue("overflow"), holders: 1 });
  doc.documentElement.style.setProperty("overflow", "hidden");
}

function releaseScrollLock(doc: Document): void {
  const lock = scrollLocks.get(doc);
  if (!lock) return;
  lock.holders -= 1;
  if (lock.holders > 0) return;
  scrollLocks.delete(doc);
  if (lock.saved === "") doc.documentElement.style.removeProperty("overflow");
  else doc.documentElement.style.setProperty("overflow", lock.saved);
}

const inertHolds = new WeakMap<HTMLElement, number>();

function holdInert(node: HTMLElement): boolean {
  const holders = inertHolds.get(node) ?? 0;
  // Inert with no holder is the page's own, and stays the page's to undo.
  if (node.inert && holders === 0) return false;
  inertHolds.set(node, holders + 1);
  node.inert = true;
  return true;
}

function releaseInert(node: HTMLElement): void {
  const holders = (inertHolds.get(node) ?? 1) - 1;
  if (holders > 0) {
    inertHolds.set(node, holders);
    return;
  }
  inertHolds.delete(node);
  node.inert = false;
}

/** Gives an open off-canvas disclosure its modal behavior — Escape, scroll lock, focus trap, close on a followed link — while `query` matches, and returns a disposer. @public */
export function mountNavDrawer(options: NavDrawerOptions = {}): () => void {
  const el = resolveDisclosure("mountNavDrawer", options);

  const existing = mountedDrawers.get(el);
  if (existing) return existing;

  const query = trackViewport("nav-drawer", el, options.query ?? MD_DOWN_QUERY);
  if (query === null) return () => {};

  const win = readOwnerWindow(el);
  const doc = readOwnerDocument(el);
  // Read at each use: a swap can replace either inside an open disclosure, and remounting would close it.
  const summaryOf = () => el.querySelector<HTMLElement>("summary");
  const panelOf = () => el.querySelector<HTMLElement>(options.panelSelector ?? DEFAULT_PANEL_SELECTOR);
  if (!panelOf()?.querySelector(FOCUSABLE)) {
    console.warn("[nav-drawer] no panel with a focusable item resolved; Tab will cycle on the summary alone");
  }

  const isActive = () => query.matches && el.open;

  const focusables = (): HTMLElement[] =>
    [...(panelOf()?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter((n) => !n.hidden && n.checkVisibility());

  // The summary draws the visible close glyph but is a sibling of the panel, so trapping the panel
  // alone leaves it outside the cycle — a keyboard trap under WCAG 2.1.2.
  const trapped = (): HTMLElement[] => {
    const summary = summaryOf();
    return summary === null ? focusables() : [summary, ...focusables()];
  };

  let held = false;

  const lock = () => {
    if (held) return;
    held = true;
    acquireScrollLock(doc);
  };

  const unlock = () => {
    if (!held) return;
    held = false;
    releaseScrollLock(doc);
  };

  // The Tab trap below is keyboard-only, and a screen reader's swipe navigation is not a Tab keydown:
  // without `inert` a reader swipes straight past the last link into the page under the backdrop.
  const inerted: HTMLElement[] = [];

  const inertAllBut = (candidate: HTMLElement, announcers: readonly HTMLElement[]) => {
    if (announcers.includes(candidate)) return;
    if (announcers.some((announcer) => candidate.contains(announcer))) {
      for (const child of candidate.children) inertAllBut(child as HTMLElement, announcers);
      return;
    }
    if (holdInert(candidate)) inerted.push(candidate);
  };

  const release = () => {
    for (const node of inerted.splice(0)) releaseInert(node);
  };

  const isolate = () => {
    release();
    const announcers = [...doc.querySelectorAll<HTMLElement>(`[data-scope="${ANNOUNCER_SCOPE}"]`)];
    let node: HTMLElement = el;
    while (node !== doc.body) {
      const parent = node.parentElement;
      if (!parent) break;
      for (const sibling of parent.children) {
        if (sibling !== node) inertAllBut(sibling as HTMLElement, announcers);
      }
      node = parent;
    }
  };

  let pendingFocus = 0;

  const cancelPendingFocus = () => {
    if (pendingFocus === 0) return;
    win.cancelAnimationFrame(pendingFocus);
    pendingFocus = 0;
  };

  // The items can still be hidden when `toggle` fires, so each frame re-resolves the first one
  // until the panel's transition has run.
  const focusFirstItem = () => {
    const panel = panelOf();
    if (panel === null) return;
    const attempt = () => {
      const first = focusables()[0];
      first?.focus();
      return first !== undefined && readActiveElement(el) === first;
    };
    if (attempt()) return;
    const budget = Math.max(transitionSpan(win.getComputedStyle(panel)), transitionSpan(win.getComputedStyle(el, "::details-content")));
    let start: number | undefined;
    const retry = (time: number) => {
      pendingFocus = 0;
      start ??= time;
      if (!isActive()) return;
      if (attempt() || time - start >= budget) return;
      pendingFocus = win.requestAnimationFrame(retry);
    };
    pendingFocus = win.requestAnimationFrame(retry);
  };

  const lifetime = new AbortController();
  const { signal } = lifetime;

  // The panel is fixed to the viewport, so a banner or footer beyond the bar pushes the toggle past the row its padding reserves.
  const measureClearance = () => {
    const panel = panelOf();
    const summary = summaryOf();
    if (panel === null || summary === null) return;
    const extent = doc.documentElement.clientHeight;
    const toggle = summary.getBoundingClientRect();
    panel.style.setProperty(CLEAR_TOP_PROPERTY, `${clamp(Math.ceil(toggle.bottom), 0, extent)}px`);
    panel.style.setProperty(CLEAR_BOTTOM_PROPERTY, `${clamp(extent - toggle.top, 0, extent)}px`);
  };

  const removeClearance = () => {
    const panel = panelOf();
    if (panel === null) return;
    panel.style.removeProperty(CLEAR_TOP_PROPERTY);
    panel.style.removeProperty(CLEAR_BOTTOM_PROPERTY);
    // Chrome writes a pending CSSOM change back as `style=""` after removal unless the attribute is read first.
    if (panel.getAttribute("style") === "") panel.removeAttribute("style");
  };

  const clearClearance = () => {
    if (!isActive()) removeClearance();
  };

  // Kept through the exit slide so the links do not jump, unless an htmx swap would copy the attribute mid-slide.
  const clearAfterExit = () => {
    const panel = panelOf();
    if (panel === null) return;
    doc.addEventListener("htmx:before:swap", clearClearance, { once: true, capture: true, signal });
    registerAfterTransitions(panel, () => {
      doc.removeEventListener("htmx:before:swap", clearClearance, { capture: true });
      clearClearance();
    });
  };

  let focusDropped = false;

  const applyState = () => {
    cancelPendingFocus();
    if (isActive()) {
      focusDropped = false;
      lock();
      measureClearance();
      isolate();
      focusFirstItem();
      return;
    }
    unlock();
    release();
    clearAfterExit();
    const active = readActiveElement(el);
    if (hasDescendant(panelOf(), active) || (focusDropped && (active === null || active === doc.body))) summaryOf()?.focus();
    focusDropped = false;
  };

  const onKeydown = (event: Event) => {
    if (!isActive()) return;
    const key = (event as KeyboardEvent).key;
    if (key === "Escape") {
      if (event.defaultPrevented || ownsEscape(panelOf())) return;
      el.open = false;
      return;
    }
    if (key !== "Tab") return;
    const items = trapped();
    const first = items[0];
    const last = items.at(-1);
    if (first === undefined || last === undefined) return;
    const active = readActiveElement(el);
    if (!hasDescendant(panelOf(), active) && active !== summaryOf()) return;
    if ((event as KeyboardEvent).shiftKey) {
      if (active !== first) return;
      event.preventDefault();
      last.focus();
      return;
    }
    if (active !== last) return;
    event.preventDefault();
    first.focus();
  };

  el.addEventListener("toggle", applyState, { signal });
  query.addEventListener("change", applyState, { signal });
  doc.addEventListener("keydown", onKeydown, { signal });
  doc.addEventListener(
    "focusin",
    () => {
      focusDropped = false;
    },
    { signal },
  );
  el.addEventListener(
    "focusout",
    (event) => {
      if (!hasDescendant(panelOf(), readEventTarget(event) as Node | null)) return;
      focusDropped = (event as FocusEvent).relatedTarget === null;
    },
    { signal },
  );
  el.addEventListener(
    "click",
    (event) => {
      const panel = panelOf();
      if (panel !== null && isActive() && followsLink(event as MouseEvent, panel)) el.open = false;
    },
    { signal, capture: true },
  );
  win.addEventListener(
    "resize",
    () => {
      if (isActive()) measureClearance();
    },
    { signal },
  );
  // What a swap put beside the open drawer was not there to be made inert when it opened.
  doc.addEventListener(
    "htmx:finally:swap",
    () => {
      if (!isActive()) return;
      measureClearance();
      isolate();
    },
    { signal },
  );
  if (isActive()) {
    lock();
    measureClearance();
    isolate();
  }

  const dispose = () => {
    lifetime.abort();
    cancelPendingFocus();
    unlock();
    release();
    removeClearance();
    mountedDrawers.delete(el);
  };

  mountedDrawers.set(el, dispose);
  return dispose;
}
