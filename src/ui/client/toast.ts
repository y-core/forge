import { TOAST_SLOT, TOAST_SLOTS } from "../contracts/toast-contract";
import { announceToast } from "./announce";
import { programmaticStop, removeRehomingFocus } from "./dismiss";
import { convertToElement, hasDescendant, readOwnerWindow } from "./dom";

function rehomeTarget(root: HTMLElement): HTMLElement | null {
  const container = root.closest<HTMLElement>(`[data-slot~='${TOAST_SLOTS.container}']`);
  if (!container) return null;
  for (const button of container.querySelectorAll<HTMLElement>(`[data-slot~='${TOAST_SLOTS.close}']`)) {
    if (!hasDescendant(root, button) && !button.closest("[inert]")) return button;
  }
  // The region is not otherwise focusable, so focus has to be let in deliberately: `<body>` announces
  // nothing.
  return programmaticStop(container);
}

/** Removes a toast, rehoming focus first when the toast holds it. */
export function dismissToast(root: HTMLElement): void {
  removeRehomingFocus(root, rehomeTarget);
}

type PauseReason = "pointer" | "focus" | "hidden";

/** Dismisses `root` after `ms` of unpaused time, holding while it is hovered, keyboard-focused or its page is hidden, and returns a disposer. @internal */
export function scheduleToastDismissal(root: HTMLElement, ms: number): () => void {
  // The toast's own realm schedules its own dismissal — a bare `setTimeout` would fire on the
  // top-level window's clock, which an iframe can have torn down underneath it.
  const win = readOwnerWindow(root);
  const doc = win.document;
  const reasons = new Set<PauseReason>();
  let remaining = ms;
  let startedAt = 0;
  let timer = 0;

  const run = () => {
    startedAt = win.performance.now();
    // warden-allow forge-client-timer-cleared — the disposer clears `timer`
    timer = win.setTimeout(() => dismissToast(root), remaining);
  };
  const pause = (reason: PauseReason) => {
    if (reasons.size === 0) {
      win.clearTimeout(timer);
      remaining = Math.max(0, remaining - (win.performance.now() - startedAt));
    }
    reasons.add(reason);
  };
  const resume = (reason: PauseReason) => {
    if (reasons.delete(reason) && reasons.size === 0) run();
  };
  const onFocusIn = (event: Event) => {
    if ((event.target as Element).matches(":focus-visible")) pause("focus");
  };
  const onVisibilityChange = () => {
    if (doc.visibilityState === "hidden") pause("hidden");
    else resume("hidden");
  };
  const onFocusOut = (event: Event) => {
    const next = (event as FocusEvent).relatedTarget as Node | null;
    if (!next || !hasDescendant(root, next)) resume("focus");
  };

  const lifetime = new AbortController();
  const { signal } = lifetime;
  root.addEventListener("pointerenter", () => pause("pointer"), { signal });
  root.addEventListener("pointerleave", () => resume("pointer"), { signal });
  root.addEventListener("focusin", onFocusIn, { signal });
  root.addEventListener("focusout", onFocusOut, { signal });
  doc.addEventListener("visibilitychange", onVisibilityChange, { signal });
  if (doc.visibilityState === "hidden") reasons.add("hidden");
  else run();

  return () => {
    lifetime.abort();
    win.clearTimeout(timer);
  };
}

const TOAST_SELECTOR = `[data-slot~='${TOAST_SLOT}']`;

function toastText(toast: Element): string {
  const body = toast.querySelector(`[data-slot~='${TOAST_SLOTS.body}']`) ?? toast;
  const parts = Array.from(body.children, (part) => part.textContent?.trim() ?? "").filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : (body.textContent?.trim() ?? "");
}

function toastsAt(node: Node): Element[] {
  const el = convertToElement(node);
  if (!el) return [];
  return el.matches(TOAST_SELECTOR) ? [el] : Array.from(el.querySelectorAll(TOAST_SELECTOR));
}

/** Lets `container` take the pointer only while its toasts overflow it, and returns a disposer: WebKit scrolls no container that takes no pointer events. */
export function mountToastScroll(container: HTMLElement): () => void {
  const Observer = (readOwnerWindow(container) as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
  if (typeof Observer !== "function") return () => {};
  // Its box stops growing at the height the stack is capped at, which is where it starts to overflow.
  const observer = new Observer(() => {
    container.style.pointerEvents = container.scrollHeight > container.clientHeight ? "auto" : "";
  });
  observer.observe(container);
  return () => {
    observer.disconnect();
    container.style.pointerEvents = "";
  };
}

/** Announces the toasts `container` holds now and every toast inserted into it later, returning a disconnect. */
export function mountToastAnnouncements(container: HTMLElement): () => void {
  const speak = (toasts: Element[]) => {
    const text = toasts.map(toastText).filter(Boolean).join(" ");
    if (text) announceToast(text, container);
  };
  speak(Array.from(container.querySelectorAll(TOAST_SELECTOR)));
  const Observer = (readOwnerWindow(container) as { MutationObserver?: typeof MutationObserver }).MutationObserver;
  if (typeof Observer !== "function") return () => {};
  const observer = new Observer((records) => speak(records.flatMap((record) => Array.from(record.addedNodes, toastsAt).flat())));
  observer.observe(container, { childList: true, subtree: true });
  return () => observer.disconnect();
}
