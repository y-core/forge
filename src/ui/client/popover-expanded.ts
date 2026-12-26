import { readOwnerDocument } from "./dom";
import type { FollowElement } from "./types";

function syncInvokers(popup: HTMLElement, open: boolean): void {
  const id = popup.id;
  if (!id) return;
  const root = popup.getRootNode() as Partial<ParentNode>;
  const tree = typeof root.querySelectorAll === "function" ? (root as ParentNode) : readOwnerDocument(popup);
  for (const invoker of tree.querySelectorAll(`[aria-controls="${CSS.escape(id)}"]`)) invoker.setAttribute("aria-expanded", String(open));
}

/** Keeps every invoker's `aria-expanded` in step with `popup`'s open state, returning a disposer. */
export function mountExpandedState(popup: HTMLElement): () => void {
  const onToggle = (event: Event) => syncInvokers(popup, (event as Event & { newState?: string }).newState === "open");
  // Both events: `toggle` is queued a task later, so `beforetoggle` is what updates the attribute
  // within the same event as the click that caused it.
  popup.addEventListener("beforetoggle", onToggle);
  popup.addEventListener("toggle", onToggle);
  // A morph writes the server's `aria-expanded="false"` back over an invoker whose popup stays open.
  const doc = readOwnerDocument(popup);
  const onSwap = () => {
    if (popup.matches(":popover-open")) syncInvokers(popup, true);
  };
  doc.addEventListener("htmx:finally:swap", onSwap);
  return () => {
    doc.removeEventListener("htmx:finally:swap", onSwap);
    popup.removeEventListener("beforetoggle", onToggle);
    popup.removeEventListener("toggle", onToggle);
  };
}

/** Mounts {@link mountExpandedState} on every popover at or below `root`, returning one disposer. */
export function mountExpandedStates(root: HTMLElement, follow?: FollowElement): () => void {
  const popups = [root, ...root.querySelectorAll<HTMLElement>("[popover]")].filter((el) => el.hasAttribute("popover"));
  for (const popup of popups) follow?.(popup);
  const disposers = popups.map(mountExpandedState);
  return () => {
    for (const dispose of disposers) dispose();
  };
}
