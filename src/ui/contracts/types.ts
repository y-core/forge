import type { SCOPE_EVENTS } from "./scope-events";
import type { STATE_ATTRS } from "./state-attrs";
import type { THEME_PREFS } from "./theme-toggle-contract";
import type { APPEARANCES } from "./vocabulary";
import type { PRESENTATION_ATTRS } from "./vocabulary";
import type { TONES } from "./vocabulary";

/** Which of the page's announcer regions a message is spoken through. @public */
export type AnnouncePoliteness = "polite" | "assertive";

/** The actions a checkable menu row names in `data-on-click` and the client scope handles. @public */
export type MenuAction = "check" | "select";

/** The action the navbar's drawer backdrop names in `data-on-click`. @public */
export type NavbarAction = "closeNav";

/** What {@link createMenuItemAttrs} needs to know about the row it is describing. @public */
export interface MenuItemAttrsOptions {
  /** id of the enclosing menu popup, which emits the `hide-popover` invoker command; omit it on a disabled row or a submenu header. */
  readonly closes?: string | false | undefined;
  /** `menuitemcheckbox` / `menuitemradio` instead of a plain `menuitem`; defaults to `"menuitem"`. */
  readonly role?: "menuitem" | "menuitemcheckbox" | "menuitemradio";
  /** Marks the row `aria-disabled`, keeping it focusable and in the navigation ring. */
  readonly disabled?: boolean;
  /** Initial checked state of a `menuitemcheckbox` or `menuitemradio`; defaults to `false`. */
  readonly checked?: boolean;
}

/** The attributes {@link createMenuItemAttrs} returns for one row. @public */
export interface MenuItemAttrs {
  readonly role: NonNullable<MenuItemAttrsOptions["role"]>;
  readonly "data-slot": "menu-item" | "menu-checkbox-item" | "menu-radio-item";
  readonly "aria-checked"?: "true" | "false";
  readonly "data-checked"?: "";
  readonly "data-on-click"?: MenuAction;
  readonly "aria-disabled"?: "true";
  readonly command?: "hide-popover";
  readonly commandfor?: string;
}

/** How a `<dialog>` root is named. @public */
export type DialogNaming =
  /** Literal accessible name, for a root that renders no `.Title`. */
  | { readonly label: string; readonly labelledby?: never; readonly titled?: never }
  /** id of an element elsewhere on the page that names this root — a titleless drawer's trigger, say. */
  | { readonly labelledby: string; readonly label?: never; readonly titled?: never }
  /** This root renders a `.Title` whose `for` is the root's own id, and is named by it. */
  | { readonly titled: true; readonly label?: never; readonly labelledby?: never };

/** The flags that make a `<dialog>` root an alert dialog, a described one, or both. @internal */
export interface DialogAlertFlags {
  /** Announce as an alert dialog, a message interrupting the reader's work. */
  alert?: boolean | undefined;
  /** This root renders a `.Description` whose `for` is its own id, and points `aria-describedby` at it. */
  described?: boolean | undefined;
}

/** How a container role — `toolbar`, `region` — is named. @public */
export type ContainerNaming =
  /** Literal accessible name. */
  | { readonly label: string; readonly labelledby?: never }
  /** id of an element elsewhere on the page that names this container. */
  | { readonly labelledby: string; readonly label?: never };

/** How a `role="menu"` popup is named. @public */
export type MenuPopupNaming =
  /** A forge `Menu.Trigger` or `Menu.SubmenuTrigger` targets this popup, and is what names it. */
  | { readonly triggered: true; readonly label?: never; readonly labelledby?: never }
  /** Literal accessible name, for a popup opened from an invoker of the caller's own. */
  | { readonly label: string; readonly triggered?: never; readonly labelledby?: never }
  /** id of the element that names this popup — a caller's own invoker, say. */
  | { readonly labelledby: string; readonly triggered?: never; readonly label?: never };

/** The role the popup an invoker targets actually carries, which is what its `aria-haspopup` must say. @public */
export type PopupKind = "dialog" | "menu";

/** Typed `data-on-<event>` props for a `Resumable` scope, keyed by action name from `A`. @public */
export type ScopeAttrsProps<A extends string = string> = { [E in ScopeEvent as `on${Capitalize<E>}`]?: A };

/** One of the delegated scope events. @public */
export type ScopeEvent = (typeof SCOPE_EVENTS)[number];

/** The action the slider input names in `data-on-input` and the client scope handles. @public */
export type SliderAction = "sync";

/** One of the declared state-attribute names. @public */
export type StateAttrName = (typeof STATE_ATTRS)[keyof typeof STATE_ATTRS];

/** Layout axis. @public */
export type Orientation = "horizontal" | "vertical";

/** A physical side — what a popup, drawer, or rail is anchored to when the reader's direction must not mirror it. @public */
export type PhysicalSide = "top" | "right" | "bottom" | "left";

/** Side a popup is positioned on, in either physical or logical spelling. @public */
export type Side = PhysicalSide | "block-start" | "block-end" | "inline-start" | "inline-end";

/** Alignment of a popup along its side. @public */
export type Align = "start" | "center" | "end";

/** The states a forge component can declare; an omitted key differs from `false`. @public */
export interface StateAttrsProps {
  pressed?: boolean | undefined;
  checked?: boolean | undefined;
  selected?: boolean | undefined;
  disabled?: boolean | undefined;
  invalid?: boolean | undefined;
  busy?: boolean | undefined;
  orientation?: Orientation | undefined;
  side?: Side | undefined;
  align?: Align | undefined;
  state?: string | undefined;
}

/** The action a theme toggle names in `data-on-click`. @public */
export type ThemeAction = "cycleTheme";

/** One of {@link THEME_PREFS}. @public */
export type ThemePref = (typeof THEME_PREFS)[number];

/** Why a held submit press was dropped. @public */
export type TurnstileAbandonReason = "timeout" | "interactive-timeout" | "error" | "unsupported" | "superseded";

/** `detail` of `TURNSTILE_ABANDONED_EVENT`; the event's target is the form the press was made on. @public */
export type TurnstileAbandonedDetail = { reason: TurnstileAbandonReason; submitter: HTMLElement | null };

/** One of {@link TONES}. @public */
export type Tone = (typeof TONES)[number];

/** One of {@link APPEARANCES}. @public */
export type Appearance = (typeof APPEARANCES)[number];

/** The control heights, read from `--control-h-*`. @public */
export type Size = "sm" | "md" | "lg";

/** A button's footprint beyond its size: text, an icon-only square, a full-width square, or a circle. @public */
export type Shape = "default" | "icon" | "square" | "circle";

/** The shapes a Trigger or Close primitive accepts on its `sm` button box. @public */
export type InvokerShape = Exclude<Shape, "square">;

/** One of the declared presentational-attribute names. @public */
export type PresentationAttrName = (typeof PRESENTATION_ATTRS)[keyof typeof PRESENTATION_ATTRS];

/** The presentational axes a forge component can declare; an omitted key emits nothing. @public */
export interface PresentationAttrsProps {
  tone?: Tone | undefined;
  appearance?: Appearance | undefined;
  size?: Size | undefined;
  placement?: string | undefined;
  position?: string | undefined;
  labelPlacement?: string | undefined;
  decoration?: string | undefined;
  as?: string | undefined;
  responsive?: boolean | undefined;
}
