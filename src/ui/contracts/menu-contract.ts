import { createStateAttrs } from "./state-attrs";
import type { MenuItemAttrs, MenuItemAttrsOptions } from "./types";

/** Resumable-scope name the Menu popup stamps and the client scope registers. @public */
export const MENU_SCOPE = "menu";

/** Menu items, identified by their ARIA roles rather than by a forge-specific marker. @public */
export const MENU_ITEM_SELECTOR = "[role='menuitem'],[role='menuitemcheckbox'],[role='menuitemradio']";

/** Radio rows, whose selection the client scope makes exclusive within their group. @public */
export const MENU_RADIO_SELECTOR = "[role='menuitemradio']";

// An `<a>` cannot be an invoker, so a link row cannot carry `command="hide-popover"` the way every
// other row does; the controller closes the panel for it, and this is how a row opts out.
/** Marks a link row that leaves its menu open when activated. @public */
export const MENU_KEEP_OPEN_ATTR = "data-menu-keep-open";

/** The element a radio row's mutually-exclusive siblings share; `Menu.Group` is a `role=group` div. @public */
export const MENU_GROUP_SELECTOR = "[role='group']";

/** The class string every menu row shape wears, including client-built rows. @public */
export const MENU_ITEM_CLASS =
  "flex w-full items-center gap-2 rounded-field px-2 py-1.5 text-start text-sm text-popover-foreground " +
  "bg-transparent border-0 cursor-pointer focus-ring " +
  "hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground " +
  "aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground " +
  "[&:is([role=menuitemcheckbox],[role=menuitemradio]):not([data-checked])]:before:size-4 [&:is([role=menuitemcheckbox],[role=menuitemradio])]:before:shrink-0 " +
  "data-checked:before:mx-1.25 data-checked:before:mb-1 data-checked:before:h-2.5 data-checked:before:w-1.5 " +
  "data-checked:before:rotate-45 rtl:data-checked:before:-scale-x-100 data-checked:before:border-e-2 data-checked:before:border-b-2 " +
  "state-disabled";

// `data-checked` beside `aria-checked` and never without it (`STATE_ATTRIBUTES.md` §1b): a row
// emitting only the ARIA half styles nothing the CSS hooks paint from.
function checkableAttrs(
  role: MenuItemAttrsOptions["role"],
  checked: boolean,
  disabled: boolean,
): Pick<MenuItemAttrs, "aria-checked" | "data-checked" | "data-on-click"> {
  if (role !== "menuitemcheckbox" && role !== "menuitemradio") return {};
  // The state is still announced when disabled; only the invoker that would change it is withheld.
  const action: Pick<MenuItemAttrs, "data-on-click"> = disabled ? {} : { "data-on-click": role === "menuitemcheckbox" ? "check" : "select" };
  return { "aria-checked": checked ? "true" : "false", ...createStateAttrs({ checked }), ...action };
}

/** Every attribute a client-built menu row needs; the element must be a `<button>`. @public */
export function createMenuItemAttrs(options: MenuItemAttrsOptions = {}): MenuItemAttrs {
  const { closes, role = "menuitem", disabled = false, checked = false } = options;
  // A disabled row is emitted without either invoker, because the platform runs `command` before any
  // listener forge owns — there is no sink downstream of it to refuse the activation.
  return {
    role,
    "data-slot": role === "menuitem" ? "menu-item" : role === "menuitemcheckbox" ? "menu-checkbox-item" : "menu-radio-item",
    ...checkableAttrs(role, checked, disabled),
    ...(disabled ? { "aria-disabled": "true" } : closes ? { command: "hide-popover", commandfor: closes } : {}),
  };
}

/** The `data-slot` of a menu popup and of the row that opens a nested one, which the controller walks between. @internal */
export const MENU_SLOTS: Readonly<Record<"popup" | "submenuTrigger", string>> = { popup: "menu-popup", submenuTrigger: "menu-submenu-trigger" };
