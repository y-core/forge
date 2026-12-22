import { MENU_GROUP_SELECTOR, MENU_ITEM_SELECTOR, MENU_KEEP_OPEN_ATTR, MENU_RADIO_SELECTOR, MENU_SLOTS } from "../contracts/menu-contract";
import { applyStateToElement } from "../contracts/state-attrs";
import { canTakeFocus, isDisabled, mountRovingFocus } from "./composite";
import {
  readActiveElement,
  convertToElement,
  findClosestAcross,
  hasDescendant,
  findElementInTree,
  readEventTarget,
  isRtl,
  readOwnerDocument,
  readOwnerWindow,
} from "./dom";
import type { MenuOptions } from "./types";

const SUBMENU_TRIGGER_SELECTOR = `[data-slot~="${MENU_SLOTS.submenuTrigger}"]`;
const MENU_POPUP_SELECTOR = `[data-slot~="${MENU_SLOTS.popup}"]`;

const LINK_ROW_SELECTOR = "a[role='menuitem']";

function* chainOut<T>(from: T | null, next: (at: T) => T | null): Generator<T> {
  // `commandfor` may name a panel from an invoker inside that same panel, which makes the chain a
  // cycle, and an uncapped walk over it hangs the tab.
  for (let at = from, hop = 0; at && hop < 16; at = next(at), hop += 1) yield at;
}

function isNested(popup: HTMLElement): boolean {
  // Climbing from `parentNode` rather than the popup keeps `closest` from matching the popup itself,
  // and rather than `parentElement` because a slotted popup's parent can be a `ShadowRoot`.
  return findClosestAcross(popup.parentNode, MENU_POPUP_SELECTOR) != null;
}

function setChecked(item: HTMLElement, checked: boolean): void {
  item.setAttribute("aria-checked", String(checked));
  applyStateToElement(item, { checked });
}

/** Flips a checkable menu row, clearing the radio siblings it is mutually exclusive with. */
export function checkMenuItem(item: HTMLElement, scope: HTMLElement): void {
  if (isDisabled(item)) return;
  if (item.getAttribute("role") !== "menuitemradio") {
    setChecked(item, item.getAttribute("aria-checked") !== "true");
    return;
  }
  // Bounded to the scope: a menu rendered inside an unrelated `role=group` would otherwise clear
  // radio rows belonging to a different menu entirely.
  const group = findClosestAcross<HTMLElement>(item, MENU_GROUP_SELECTOR);
  const within = group && hasDescendant(scope, group) ? group : scope;
  const owner = findClosestAcross<HTMLElement>(item, MENU_POPUP_SELECTOR);
  for (const sibling of within.querySelectorAll<HTMLElement>(MENU_RADIO_SELECTOR)) {
    if (findClosestAcross(sibling, MENU_POPUP_SELECTOR) === owner) setChecked(sibling, false);
  }
  setChecked(item, true);
}

/** Mounts a menu popup's keyboard behavior, returning a disposer. */
export function mountMenu(popup: HTMLElement, options: MenuOptions = {}): () => void {
  let disposeFocus: (() => void) | null = null;
  let opener: HTMLElement | null = null;

  function mountRing(): void {
    disposeFocus ??= mountRovingFocus(popup, { items: MENU_ITEM_SELECTOR, orientation: "vertical", loop: options.loop ?? true, typeahead: true });
  }

  const onBeforeToggle = (event: Event) => {
    if ((event as Event & { newState?: string }).newState !== "open") return;
    opener = convertToElement(readActiveElement(popup));
    armDocument();
  };

  function firstRingItem(): HTMLElement | null {
    for (const item of popup.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR)) {
      if (canTakeFocus(item)) return item;
    }
    return null;
  }

  const onToggle = (event: Event) => {
    const newState = (event as Event & { newState?: string }).newState;
    if (newState === "open") {
      mountRing();
      firstRingItem()?.focus();
      return;
    }
    disarmDocument();
    const active = readActiveElement(popup);
    if (active && active !== readOwnerDocument(popup).body && !hasDescendant(popup, active)) return;
    opener?.focus();
  };

  const onKeyDown = (event: Event) => {
    const keyEvent = event as KeyboardEvent;
    // `keydown` bubbles from an open submenu to the panel containing it, so bailing on
    // `defaultPrevented` is what keeps both controllers from acting on one press.
    if (keyEvent.defaultPrevented) return;
    if (keyEvent.ctrlKey || keyEvent.metaKey || keyEvent.altKey) return;
    const { key } = keyEvent;
    if (key !== "ArrowLeft" && key !== "ArrowRight") return;

    const towardSubmenu = isRtl(popup) ? "ArrowLeft" : "ArrowRight";

    if (key === towardSubmenu) {
      const row = findClosestAcross<HTMLElement>(readActiveElement(popup), SUBMENU_TRIGGER_SELECTOR);
      if (!row || !hasDescendant(popup, row)) return;
      keyEvent.preventDefault();
      // The row's command is `toggle-popover`, and ARIA specifies this key as open-and-enter, never
      // as close, so an already-open submenu must not be clicked again.
      const target = findElementInTree(row, row.getAttribute("commandfor") ?? "");
      if (target?.matches(":popover-open")) return;
      row.click();
      return;
    }

    if (!isNested(popup) || !popup.matches(":popover-open")) return;
    keyEvent.preventDefault();
    popup.hidePopover();
  };

  function openerOf(panel: HTMLElement): HTMLElement | null {
    if (!panel.id) return null;
    const root = panel.getRootNode() as Partial<ParentNode>;
    const tree = typeof root.querySelector === "function" ? (root as ParentNode) : readOwnerDocument(panel);
    return tree.querySelector<HTMLElement>(`[commandfor="${CSS.escape(panel.id)}"]`);
  }

  function parentPanelOf(panel: HTMLElement): HTMLElement | null {
    const nested = findClosestAcross<HTMLElement>(panel.parentNode, MENU_POPUP_SELECTOR);
    if (nested) return nested;
    const invoker = openerOf(panel);
    return invoker ? findClosestAcross<HTMLElement>(invoker, MENU_POPUP_SELECTOR) : null;
  }

  function openerOutside(node: Node): Node | null {
    const panel = findClosestAcross<HTMLElement>(node, MENU_POPUP_SELECTOR);
    return panel === null ? null : openerOf(panel);
  }

  // A submenu panel need not be a DOM descendant of the one it belongs to; `commandfor` is the
  // relationship, and following it is what keeps a parent open while its submenu holds focus.
  function withinMenu(node: Node): boolean {
    for (const at of chainOut<Node>(node, openerOutside)) if (hasDescendant(popup, at)) return true;
    return false;
  }

  // An `<a>` cannot be an invoker, so a link row has no `command="hide-popover"` of its own: a
  // same-document href would otherwise scroll the page and leave the menu standing open behind it.
  const onActivateLink = (event: Event) => {
    const link = findClosestAcross<HTMLElement>(readEventTarget(event) as Node | null, LINK_ROW_SELECTOR);
    if (!link || !hasDescendant(popup, link) || link.hasAttribute(MENU_KEEP_OPEN_ATTR)) return;
    if (popup.matches(":popover-open")) popup.hidePopover();
  };

  function closeMenuToward(next: Node): void {
    for (const panel of chainOut(popup, parentPanelOf)) {
      if (hasDescendant(panel, next)) break;
      if (panel.matches(":popover-open")) panel.hidePopover();
    }
  }

  let pressingInvoker = false;
  let settleTimer = 0;
  const win = readOwnerWindow(popup);

  const onPointerDown = (event: Event) => {
    win.clearTimeout(settleTimer);
    pressingInvoker = hasDescendant(openerOf(popup), readEventTarget(event) as Node | null);
  };

  const settleInvokerPress = () => {
    if (!pressingInvoker) return;
    pressingInvoker = false;
    const active = readActiveElement(popup);
    if (!active || active === readOwnerDocument(popup).body || withinMenu(active)) return;
    closeMenuToward(active);
  };

  // A touch pointer is implicitly captured, so its `pointerup` targets the invoker wherever the finger
  // lifts; only the release point says whether it lifted there.
  function releasedOnInvoker(event: Event): boolean {
    const { clientX, clientY } = event as PointerEvent;
    return hasDescendant(openerOf(popup), readOwnerDocument(popup).elementFromPoint(clientX, clientY));
  }

  const onPointerUp = (event: Event) => {
    if (releasedOnInvoker(event)) {
      pressingInvoker = false;
      return;
    }
    if (!hasDescendant(openerOf(popup), readEventTarget(event) as Node | null)) {
      settleInvokerPress();
      return;
    }
    // A captured pointer still clicks its capture target, and that click lands later in this same task.
    // warden-allow forge-client-timer-cleared — the disposer clears `settleTimer`
    settleTimer = win.setTimeout(settleInvokerPress, 0);
  };

  const onInvokerClick = (event: Event) => {
    if (!hasDescendant(openerOf(popup), readEventTarget(event) as Node | null)) return;
    win.clearTimeout(settleTimer);
    pressingInvoker = false;
  };

  // The platform light-dismisses a popover on pointer-down outside it and on Escape, never on focus
  // leaving it — so Tab out is the one exit APG asks for that `popover="auto"` does not give.
  const onFocusOut = (event: Event) => {
    const next = (event as FocusEvent).relatedTarget as Node | null;
    // A null `relatedTarget` is the popup being hidden under the focus it held, not a user leaving it.
    if (!next || withinMenu(next)) return;
    // Closing here on a press of the invoker lets its click's `toggle-popover` reopen the menu.
    if (pressingInvoker) return;
    closeMenuToward(next);
  };

  const lifetime = new AbortController();
  const { signal } = lifetime;
  popup.addEventListener("beforetoggle", onBeforeToggle, { signal });
  popup.addEventListener("toggle", onToggle, { signal });
  popup.addEventListener("keydown", onKeyDown, { signal });
  popup.addEventListener("focusout", onFocusOut, { signal });
  popup.addEventListener("click", onActivateLink, { signal });

  let armed: AbortController | null = null;

  function armDocument(): void {
    if (armed) return;
    armed = new AbortController();
    const listening = { capture: true, signal: armed.signal };
    const doc = readOwnerDocument(popup);
    doc.addEventListener("pointerdown", onPointerDown, listening);
    doc.addEventListener("pointerup", onPointerUp, listening);
    doc.addEventListener("pointercancel", settleInvokerPress, listening);
    doc.addEventListener("click", onInvokerClick, listening);
  }

  function disarmDocument(): void {
    armed?.abort();
    armed = null;
    win.clearTimeout(settleTimer);
    pressingInvoker = false;
  }

  if (popup.matches(":popover-open")) {
    mountRing();
    armDocument();
  }

  return () => {
    lifetime.abort();
    disarmDocument();
    win.clearTimeout(settleTimer);
    disposeFocus?.();
  };
}
