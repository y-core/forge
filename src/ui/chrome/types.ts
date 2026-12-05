import type { JSX } from "../../render/jsx/types";
import type { JSXNode } from "../../render/jsx/types";
import type { Size } from "../contracts/types";
import type { Align } from "../contracts/types";
import type { ForgeIcon } from "../core/types";

/** One dock destination: a glyph over a label. `href` is a route-map key resolved through {@link DockProps.resolveHref}. @public */
export interface DockItem<G extends string = string> {
  label: string;
  /** Route-map key (NOT a URL) — passed to `resolveHref` to produce the final `href`. */
  href: string;
  /** Sprite glyph name, rendered via the bound `icon`. */
  icon: G;
  /** Marks the destination the reader is on: `aria-current="page"` plus `data-selected`. */
  current?: boolean | undefined;
  /** Presentational visibility tokens, not access control: the item is shown only when one is in the active set, but its markup is sent to every viewer. */
  filters?: string[] | undefined;
}

/** The breakpoint the dock hides from, where a `Navbar` takes over; `never` keeps it at every width. @public */
export type DockHideAbove = "md" | "lg" | "never";

/** Props for {@link Dock}. @public */
export interface DockProps<G extends string = string> extends Omit<JSX.IntrinsicElements["nav"], "children"> {
  items: DockItem<G>[];
  /** Resolves a route-map key to a URL — REQUIRED, since `href` is always a key. */
  resolveHref: (key: string) => string;
  icon: ForgeIcon<G>;
  /** The bar's accessible name; defaults to `LABEL_DEFAULTS.dock`. */
  label?: string | undefined;
  size?: Size | undefined;
  hideAbove?: DockHideAbove | undefined;
  /** The tokens held at first paint; server-hidden only, with no runtime re-sync, and never a substitute for a route guard. */
  activeFilters?: string[] | undefined;
}

/** A leaf link. `href` is a route-map key resolved through {@link NavRenderCtx.resolveHref} — never used raw. @public */
export interface NavLink {
  readonly label: string;
  /** Route-map key (NOT a URL) — passed to `resolveHref` to produce the final `href`. */
  readonly href: string;
  /** Marks the destination the reader is on: `aria-current="page"` plus `data-selected`. */
  readonly current?: boolean | undefined;
  /** Presentational visibility tokens, not access control: the item is shown only when one is in the active set, but its markup is sent to every viewer. */
  readonly filters?: readonly string[] | undefined;
}

/** A branch: a menu over child items (recurses for nested submenus). @public */
export interface NavMenu {
  readonly label: string;
  readonly items: readonly NavItem[];
  /** Presentational visibility tokens, not access control: the menu is shown only when one is in the active set, but its markup is sent to every viewer. */
  readonly filters?: readonly string[] | undefined;
}

/** Slot content that renders differently inside a menu, where a row needs the `menuitem` role, than at bar level. @public */
export type NavSlotRender = (place: { inMenu: boolean }) => JSXNode;

/** A slot: an inline JSX node, OR a string key resolved from {@link NavRenderCtx.slots}. @public */
export interface NavSlot {
  readonly slot: JSXNode | NavSlotRender | string;
  readonly label?: string | undefined;
  /** Presentational visibility tokens, not access control: the slot is shown only when one is in the active set, but its markup is sent to every viewer. */
  readonly filters?: readonly string[] | undefined;
}

/** A megamenu: a wide panel of link columns, one per group, opened from a bar trigger. @public */
export interface NavMegaMenu {
  readonly label: string;
  /** The columns, at most four across; each renders as a headed `NavGroup`. */
  readonly groups: readonly NavGroup[];
  /** Which edge of the trigger the panel aligns to; `end` keeps a wide panel on the last bar item inside the viewport. */
  readonly align?: Align | undefined;
  /** Presentational visibility tokens, not access control: the megamenu is shown only when one is in the active set, but its markup is sent to every viewer. */
  readonly filters?: readonly string[] | undefined;
}

/** One navbar entry — a link, a nested menu, a megamenu, or a slot. Discriminated by property presence. @public */
export type NavItem = NavLink | NavMenu | NavSlot | NavMegaMenu;

/** A heading over a list of visible child items; legal at section level and as a megamenu column. @public */
export interface NavGroup {
  readonly heading: string;
  /** Renders as visible bar links. */
  readonly group: readonly (NavLink | NavSlot)[];
  /** Presentational visibility tokens, not access control: the group is shown only when one is in the active set, but its markup is sent to every viewer. */
  readonly filters?: readonly string[] | undefined;
}

/** What a section may hold: any nav item, plus a group. @public */
export type NavSectionItem = NavItem | NavGroup;

/** A group of items; sibling sections spread across the bar via `justify-between`. @public */
export interface NavSection {
  readonly items: readonly NavSectionItem[];
}

/** The full navbar configuration the app feeds to `Navbar`. @public */
export interface NavDefinition {
  readonly sections: readonly NavSection[];
}

type KeyedNavLink<K extends string> = Omit<NavLink, "href"> & { readonly href: K };
type KeyedNavGroup<K extends string> = Omit<NavGroup, "group"> & { readonly group: readonly (KeyedNavLink<K> | NavSlot)[] };
type KeyedNavMenu<K extends string> = Omit<NavMenu, "items"> & { readonly items: readonly KeyedNavItem<K>[] };
type KeyedNavMegaMenu<K extends string> = Omit<NavMegaMenu, "groups"> & { readonly groups: readonly KeyedNavGroup<K>[] };
type KeyedNavItem<K extends string> = KeyedNavLink<K> | NavSlot | KeyedNavMenu<K> | KeyedNavMegaMenu<K>;
type MergeKey = { readonly key: string };
type KeyedNavSectionItem<K extends string> =
  | KeyedNavLink<K>
  | NavSlot
  | (KeyedNavMenu<K> & MergeKey)
  | (KeyedNavMegaMenu<K> & MergeKey)
  | KeyedNavGroup<K>;

/** Resolves what one contribution's entries show this request's viewer. @public */
export type NavStateResolver<C, S> = (c: C) => Promise<S>;

/** The viewer state a `Navbar` takes: the filter tokens held and the content each string-keyed slot renders. @public */
export interface NavState {
  readonly activeFilters: string[];
  readonly slots: Record<string, JSXNode | NavSlotRender>;
}

/** One slice's bar entries, the URL each key they name renders as, its footer links and its viewer state. @public */
export interface NavContribution<K extends string, C, S> {
  /** A bar-level menu or megamenu carries a `key`; menus sharing one merge into the first, and must share its label. */
  items: readonly KeyedNavSectionItem<K>[];
  /** The URL each key renders as; the keys are what this contribution's links and footer name. */
  hrefs: Readonly<Record<K, string>>;
  footer?: readonly { label: string; href: K }[] | undefined;
  state?: NavStateResolver<C, S> | undefined;
}

/** One app's primary navbar, frozen and composed in array order from every contribution. @public */
export interface PrimaryNav<C, S> {
  definition: () => NavDefinition;
  footer: () => readonly Pick<NavLink, "label" | "href">[];
  resolveHref: (key: string) => string;
  states: () => readonly NavStateResolver<C, S>[];
}

/** The glyphs every bar draws: the menu chevron and the inline toggle's own pair. @public */
export type NavGlyph = "chevron-down" | "hamburger" | "close";

/** Which breakpoints the bar collapses behind its toggle at. @public */
export type NavCollapsible = "mobile" | "always";

/** Threaded through the recursive renderers. @internal */
export interface NavRenderCtx {
  resolveHref: (key: string) => string;
  slots?: Record<string, JSXNode | NavSlotRender> | undefined;
  activeFilters: string[];
  icon: ForgeIcon<NavGlyph>;
  /** Namespace prefix for generated menu ids — the bar's `id` when given, else its placement. */
  idBase: string;
  seq: { n: number };
  /** The disclosure twin's own counter, so a twin never shifts an id the desktop copy mints. */
  disclosureSeq: { n: number };
  collapsible: NavCollapsible;
  drawer: boolean;
}

/** Desktop edge the bar pins to; drives the responsive sticky class. @public */
export type NavPlacement = "top" | "bottom" | "left" | "right";

/** How the collapsed panel presents below `md`: in the flow, or as an off-canvas overlay. @public */
export type NavCollapsedAs = "inline" | "drawer";

/** The edge a drawer's panel slides from, in the writing direction: `leading` is the left in a left-to-right page. @public */
export type NavDrawerEdge = "leading" | "trailing";

/** What a drawer's toggle draws instead of a hamburger, mirrored under `rtl:`. @public */
export type NavDrawerGlyph = "panel-open" | "panel-close";

/** Props for {@link Navbar}; `collapsedAs` and `collapsible` decide which glyphs the sprite owes. @public */
export type NavbarProps = NavbarInlineProps | NavbarBarDrawerProps | NavbarRailDrawerProps;

/** Props for {@link ThemeToggle}. @public */
export interface ThemeToggleProps {
  /** Bound icon supplying the `sun`, `moon`, and `monitor` glyphs. */
  icon: ForgeIcon<"sun" | "moon" | "monitor">;
  /** Control size, mapped to a 16 / 20 / 24 px icon; defaults to `"md"`. */
  size?: Size | undefined;
  /** The name read for each pane, one per theme; defaults to `LABEL_DEFAULTS.themeLight` / `.themeDark` / `.themeSystem`. */
  labels?: { light?: string | undefined; dark?: string | undefined; system?: string | undefined } | undefined;
  /** Additional classes merged onto the toggle button. */
  class?: string | undefined;
}

/** Root rail item that fires a delegated action immediately on click. @public */
export interface ToolbarAction<A extends string = string, G extends string = string> {
  kind: "action";
  /** Sprite glyph name, rendered via the bound `icon`. */
  icon: G;
  /** Tooltip / aria-label. */
  label: string;
  action: A;
  /** How the action reaches a handler: `"scope"` emits `data-on-click`, `"command"` a native Invoker command. */
  dispatch?: "scope" | "command" | undefined;
  /** data-ref (test/parity hook). */
  ref?: string | undefined;
  data?: Record<string, string> | undefined;
  /** Tri-state press: `true` and `false` announce a toggle, absent a plain action button. */
  active?: boolean | undefined;
  /** Height of the icon-shaped item; default `md`. */
  size?: Size | undefined;
}

/** An action button rendered inline on a popover's flyout title row. @public */
export interface ToolbarTitleAction<A extends string = string, G extends string = string> {
  /** App sprite glyph, rendered via the bound `icon`. */
  icon: G;
  /** Tooltip + aria-label. */
  label: string;
  action: A;
  /** data-ref (test/parity hook). */
  ref?: string | undefined;
}

/** Root rail item that opens a placement-aware flyout of arbitrary content. @public */
export interface ToolbarPopover<A extends string = string, G extends string = string> {
  kind: "popover";
  /** Sprite glyph name for the trigger icon. */
  icon: G;
  /** Trigger aria-label + flyout title-chip text. */
  label: string;
  /** data-ref on the trigger button. */
  ref?: string | undefined;
  /** The app's control primitives rendered inside the flyout body. */
  content: JSXNode;
  /** Shrink flyout to content width (no min-w-52 floor). */
  compact?: boolean | undefined;
  titleAction?: ToolbarTitleAction<A, G> | undefined;
}

/** @public */
export interface ToolbarSeparator {
  kind: "separator";
}

/** Rail item that renders caller-supplied markup in place of a button. @public */
export interface ToolbarSlot {
  kind: "slot";
  slot: JSXNode;
}

/** @public */
export type ToolbarItem<A extends string = string, G extends string = string> =
  | ToolbarAction<A, G>
  | ToolbarPopover<A, G>
  | ToolbarSeparator
  | ToolbarSlot;

/** A cluster of items; a separator is auto-emitted between sibling groups. @public */
export interface ToolbarGroup<A extends string = string, G extends string = string> {
  items: ToolbarItem<A, G>[];
}

/** Full toolbar configuration. @public */
export interface ToolbarDefinition<A extends string = string, G extends string = string> {
  /** Accessible name for the rail — `role="toolbar"` takes none from its items, and a page may hold several. */
  label: string;
  groups: ToolbarGroup<A, G>[];
}

/** Edge the rail pins to; drives flex direction + flyout direction. @public */
export type ToolbarPlacement = "left" | "right" | "top" | "bottom";

/** Props for {@link Toolbar}; the tree is built from `config`, so `children` is removed. @public */
export interface ToolbarProps<A extends string = string, G extends string = string> extends Omit<JSX.IntrinsicElements["div"], "children"> {
  config: ToolbarDefinition<A, G>;
  /** App sprite icon — glyph names are app-defined. Required. */
  icon: ForgeIcon<G>;
  /** Edge the rail pins to. Default `"left"`. */
  placement?: ToolbarPlacement | undefined;
  /** `commandfor` sink (element id, bare or `#id`) for actions with `dispatch:"command"`. */
  commandTarget?: string | undefined;
  /** DOM id for the rail; also namespaces the generated flyout ids. */
  id?: string | undefined;
  class?: string | undefined;
}

/** What every bar takes, whatever its collapse mode; the tree is built from `config`, so `children` is removed. */
interface NavbarSharedProps extends Omit<JSX.IntrinsicElements["nav"], "children"> {
  config: NavDefinition;
  /** Resolves a route-map key to a URL — REQUIRED, since `href` is always a key. */
  resolveHref: (key: string) => string;
  /** Fills string-keyed slots. */
  slots?: Record<string, JSXNode | NavSlotRender> | undefined;
  /** The tokens held at first paint, deciding which `filters` items render unhidden; never a substitute for a route guard. */
  activeFilters?: string[] | undefined;
  /** Desktop edge to pin the bar to; defaults to `"top"`, or `"left"` when `collapsible="always"`. */
  placement?: NavPlacement | undefined;
  /** Which breakpoints the bar collapses behind its toggle at. */
  collapsible?: NavCollapsible | undefined;
  /** Accessible name for the collapse toggle; defaults to `LABEL_DEFAULTS.navbarToggle`. */
  toggleLabel?: string | undefined;
  /** Renders the underlying `<details>` open on first paint. */
  defaultOpen?: boolean | undefined;
  /** DOM id for the bar; also namespaces the generated menu ids. */
  id?: string | undefined;
  class?: string | undefined;
}

/** The in-the-flow bar: the toggle is a hamburger, so the sprite owes nothing new. */
interface NavbarInlineProps extends NavbarSharedProps {
  collapsedAs?: "inline" | undefined;
  icon: ForgeIcon<NavGlyph>;
  drawerEdge?: undefined;
}

/** A top bar that opens off-canvas: still a hamburger, which is the affordance a bar's menu has. */
interface NavbarBarDrawerProps extends NavbarSharedProps {
  collapsedAs: "drawer";
  collapsible?: "mobile" | undefined;
  icon: ForgeIcon<NavGlyph>;
  /** Overrides the edge `placement` derives — for a top bar whose leading edge an app drawer already holds. */
  drawerEdge?: NavDrawerEdge | undefined;
}

/** A rail that opens off-canvas: its toggle draws the panel pair, so those two glyphs are owed too. */
interface NavbarRailDrawerProps extends NavbarSharedProps {
  collapsedAs: "drawer";
  collapsible: "always";
  icon: ForgeIcon<NavGlyph | NavDrawerGlyph>;
  drawerEdge?: undefined;
}
