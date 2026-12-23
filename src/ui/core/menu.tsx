/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import { isValidElement } from "../../render/jsx/element";
import type { ComponentFn, FC, JSX, JSXElement, JSXNode } from "../../render/jsx/types";
import { MENU_ITEM_CLASS, MENU_KEEP_OPEN_ATTR, MENU_SCOPE, MENU_SLOTS, createMenuItemAttrs } from "../contracts/menu-contract";
import { createNameAttrs, deriveTriggerId } from "../contracts/naming";
import { createInvokerAttrs, POPOVER_COORDS_ATTR } from "../contracts/overlay-contract";
import { createStateAttrs } from "../contracts/state-attrs";
import type { MenuItemAttrsOptions } from "../contracts/types";
import type { Align, InvokerShape, MenuPopupNaming, Side } from "../contracts/types";
import { buttonBox } from "./button";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { mergeIdRefs } from "./utils/id-refs";
import { fillPartProps } from "./utils/part-props";
import { ruleBox } from "./utils/recipes";

interface MenuRootProps extends Omit<JSX.IntrinsicElements["div"], "children"> {
  children?: JSXNode | undefined;
}

interface MenuTriggerProps extends Omit<JSX.IntrinsicElements["button"], "children"> {
  /** id of the `Menu.Popup` this trigger toggles — its `commandfor` target. */
  for: string;
  /** `"icon"` squares the box and drops its inline padding, for a child that is only an icon. */
  shape?: InvokerShape | undefined;
  children?: JSXNode | undefined;
}

type MenuPopupProps = MenuPopupNaming & MenuPopupOwnProps;

interface MenuPopupOwnProps extends Omit<JSX.IntrinsicElements["div"], "children"> {
  /** Element id — the `commandfor` target named by the matching `Menu.Trigger`. */
  id: string;
  /** Which side of its anchor the popup opens on. */
  side?: Side | undefined;
  align?: Align | undefined;
  /** Place this popup at a coordinate handed to `openPopoverAt` instead of against an invoker. */
  coords?: boolean | undefined;
  children?: JSXNode | undefined;
}

interface MenuItemBaseProps {
  /** id of the enclosing `Menu.Popup` to close on select; `false` leaves the menu open. */
  for?: string | false | undefined;
  children?: JSXNode | undefined;
}

type MenuItemProps = Omit<JSX.IntrinsicElements["button"], "children"> & MenuItemBaseProps;
type MenuCheckboxItemProps = MenuItemProps & { checked?: boolean | undefined };
type MenuRadioItemProps = MenuItemProps & { checked?: boolean | undefined };

interface MenuLinkItemProps extends Omit<JSX.IntrinsicElements["a"], "children"> {
  /** `false` leaves the menu open on activation. A link takes no id: it closes the panel it sits in. */
  for?: false | undefined;
  children?: JSXNode | undefined;
}

interface MenuSubmenuTriggerProps extends Omit<JSX.IntrinsicElements["button"], "children"> {
  /** id of the nested `Menu.Popup` this row opens — its `commandfor` target. */
  for: string;
  children?: JSXNode | undefined;
}

interface MenuGroupProps extends Omit<JSX.IntrinsicElements["div"], "children"> {
  /** Disable every row in the group that leaves its own `disabled` (a link row: `aria-disabled`) unset. */
  disabled?: boolean | undefined;
  children?: JSXNode | undefined;
}

interface MenuGroupLabelProps extends Omit<JSX.IntrinsicElements["span"], "children"> {
  children?: JSXNode | undefined;
}

type MenuSeparatorProps = Omit<JSX.IntrinsicElements["hr"], "children">;

// No `display` utility: the UA rule `[popover]:not(:popover-open){display:none}` is not
// `!important`, so an author-origin `display` here leaves a closed popup permanently visible.
const popupBase = cn("z-50 min-w-40 rounded-box border-field border-border bg-popover p-1 text-popover-foreground shadow-md outline-none");

const MenuRoot: FC<MenuRootProps> = ({ class: cls, children, "data-slot": inherited, ...rest }) => (
  <div data-slot={slotToken("menu", inherited)} class={cn("relative inline-block", cls)} {...rest}>
    {children}
  </div>
);

const MenuTrigger: FC<MenuTriggerProps> = ({ for: target, shape, class: cls, children, "data-slot": inherited, type, ...rest }) => (
  <button
    type={type ?? "button"}
    data-slot={slotToken("menu-trigger", inherited)}
    command='toggle-popover'
    commandfor={target}
    {...createInvokerAttrs(target, "menu")}
    class={cn(buttonBox({ size: "sm", shape }), "border-transparent", "cursor-pointer", cls)}
    {...rest}
    // After `rest`, because the popup's `aria-labelledby` points here: a caller's own `id` would
    // leave `role="menu"` with no name at all.
    id={deriveTriggerId(target)}>
    {children}
  </button>
);

const MenuPopup: FC<MenuPopupProps> = ({
  id,
  triggered,
  label,
  labelledby,
  side = "bottom",
  align = "start",
  coords = false,
  class: cls,
  children,
  "data-slot": inherited,
  "aria-labelledby": ownLabelledBy,
  ...rest
}) => (
  <div
    id={id}
    role='menu'
    {...createNameAttrs({ label })}
    aria-labelledby={mergeIdRefs(ownLabelledBy, [triggered ? deriveTriggerId(id) : labelledby])}
    data-slot={slotToken(MENU_SLOTS.popup, inherited)}
    data-scope={MENU_SCOPE}
    popover='auto'
    {...(coords ? { [POPOVER_COORDS_ATTR]: "" } : {})}
    {...createStateAttrs({ side, align })}
    class={cn(popupBase, cls)}
    {...rest}>
    {children}
  </div>
);

const rowAttrs = (options: MenuItemAttrsOptions, own: string, inherited: unknown): Record<string, string> => ({
  ...createMenuItemAttrs(options),
  "data-slot": slotToken(own, inherited),
});

const MenuItem: FC<MenuItemProps> = ({ for: target, class: cls, children, "data-slot": inherited, type, ...rest }) => (
  <button type={type ?? "button"} {...rowAttrs({ closes: target }, "menu-item", inherited)} class={cn(MENU_ITEM_CLASS, cls)} {...rest}>
    {children}
  </button>
);

const MenuCheckboxItem: FC<MenuCheckboxItemProps> = ({
  for: target,
  checked = false,
  class: cls,
  children,
  "data-slot": inherited,
  type,
  ...rest
}) => (
  <button
    type={type ?? "button"}
    {...rowAttrs({ closes: target, role: "menuitemcheckbox", checked }, "menu-checkbox-item", inherited)}
    class={cn(MENU_ITEM_CLASS, cls)}
    {...rest}>
    {children}
  </button>
);

const MenuRadioItem: FC<MenuRadioItemProps> = ({ for: target, checked = false, class: cls, children, "data-slot": inherited, type, ...rest }) => (
  <button
    type={type ?? "button"}
    {...rowAttrs({ closes: target, role: "menuitemradio", checked }, "menu-radio-item", inherited)}
    class={cn(MENU_ITEM_CLASS, cls)}
    {...rest}>
    {children}
  </button>
);

const MenuLinkItem: FC<MenuLinkItemProps> = ({ for: closes, href, class: cls, children, "data-slot": inherited, ...rest }) => {
  const inert = rest["aria-disabled"] === true || rest["aria-disabled"] === "true";
  return (
    <a
      role='menuitem'
      data-slot={slotToken("menu-link-item", inherited)}
      {...(closes === false ? { [MENU_KEEP_OPEN_ATTR]: "" } : {})}
      class={cn(MENU_ITEM_CLASS, cls)}
      {...(inert ? createStateAttrs({ disabled: true }) : { href })}
      {...rest}>
      {children}
    </a>
  );
};

const MenuSubmenuTrigger: FC<MenuSubmenuTriggerProps> = ({ for: target, class: cls, children, "data-slot": inherited, type, ...rest }) => (
  <button
    type={type ?? "button"}
    role='menuitem'
    data-slot={slotToken(MENU_SLOTS.submenuTrigger, inherited)}
    command='toggle-popover'
    commandfor={target}
    {...createInvokerAttrs(target, "menu")}
    class={cn(MENU_ITEM_CLASS, cls)}
    {...rest}
    id={deriveTriggerId(target)}>
    {children}
  </button>
);

// A link has no `disabled`, so its row is made inert the way the client guard reads one. The group
// itself carries no `aria-disabled`: the guard walks ancestors, so a row that opted out would go dead.
const DISABLED_ROWS = new Map<ComponentFn, Record<string, unknown>>([
  ...[MenuItem, MenuCheckboxItem, MenuRadioItem, MenuSubmenuTrigger].map((row): [ComponentFn, Record<string, unknown>] => [
    row,
    { disabled: true },
  ]),
  [MenuLinkItem, { "aria-disabled": "true" }],
]);

const MenuGroupLabel: FC<MenuGroupLabelProps> = ({ class: cls, children, "data-slot": inherited, ...rest }) => (
  <span
    data-slot={slotToken("menu-group-label", inherited)}
    class={cn("block px-2 py-1.5 text-xs font-medium text-muted-foreground", cls)}
    {...rest}>
    {children}
  </span>
);

function findGroupLabel(children: JSXNode): JSXElement | undefined {
  if (Array.isArray(children)) {
    for (const child of children as JSXNode[]) {
      const found = findGroupLabel(child);
      if (found) return found;
    }
    return undefined;
  }
  return isValidElement(children) && children.type === MenuGroupLabel ? children : undefined;
}

function plainText(node: JSXNode): string | undefined {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (!Array.isArray(node)) return undefined;
  const parts = (node as JSXNode[]).map(plainText);
  return parts.every((part) => part !== undefined) ? parts.join("") : undefined;
}

function groupNameFrom(children: JSXNode, named: boolean): Record<string, string> {
  const label = named ? undefined : findGroupLabel(children);
  if (label === undefined) return {};
  const { id, children: content } = label.props;
  if (typeof id === "string") return { "aria-labelledby": id };
  const text = plainText(content as JSXNode)?.trim();
  if (text) return { "aria-label": text };
  throw new Error(
    "Menu.Group cannot name itself from a Menu.GroupLabel whose children are not plain text; give the label an id, which the group then references through aria-labelledby.",
  );
}

const MenuGroup: FC<MenuGroupProps> = ({ disabled = false, class: cls, children, "data-slot": inherited, ...rest }) => (
  <div
    data-slot={slotToken("menu-group", inherited)}
    role='group'
    {...groupNameFrom(children, rest["aria-label"] !== undefined || rest["aria-labelledby"] !== undefined)}
    class={cn("flex flex-col", cls)}
    {...rest}>
    {disabled ? fillPartProps(children, DISABLED_ROWS) : children}
  </div>
);

const MenuSeparator: FC<MenuSeparatorProps> = ({ class: cls, "data-slot": inherited, ...rest }) => (
  <hr data-slot={slotToken("menu-separator", inherited)} class={cn("my-1 block h-px w-full", ruleBox, cls)} {...rest} />
);

/** Compound menu built on the native Popover and Invoker Commands APIs. @public */
export const Menu = Object.assign(MenuRoot, {
  Trigger: MenuTrigger,
  Popup: MenuPopup,
  Item: MenuItem,
  LinkItem: MenuLinkItem,
  SubmenuTrigger: MenuSubmenuTrigger,
  CheckboxItem: MenuCheckboxItem,
  RadioItem: MenuRadioItem,
  Group: MenuGroup,
  GroupLabel: MenuGroupLabel,
  Separator: MenuSeparator,
});
