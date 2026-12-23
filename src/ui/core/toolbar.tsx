/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import { isValidElement } from "../../render/jsx/element";
import type { ComponentFn, FC, JSX, JSXNode } from "../../render/jsx/types";
import { createNameAttrs } from "../contracts/naming";
import { createCurrentAttrs, createStateAttrs } from "../contracts/state-attrs";
import { TOOLBAR_ITEM_ATTR, TOOLBAR_SCOPE } from "../contracts/toolbar-contract";
import type { ContainerNaming, Orientation, Size } from "../contracts/types";
import { resolveButtonClasses } from "./button";
import type { ButtonProps } from "./types";
import { cloneAsChild, inertAnchorProps, isAnchorChild, isAriaDisabled, slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { fillPartProps } from "./utils/part-props";
import { CONTROL_PADDING, FIELD_SIZE, ruleBox } from "./utils/recipes";

interface ToolbarItemStyling {
  tone?: ButtonProps["tone"] | undefined;
  appearance?: ButtonProps["appearance"] | undefined;
  size?: ButtonProps["size"] | undefined;
  shape?: ButtonProps["shape"] | undefined;
  asChild?: boolean | undefined;
}

type ToolbarRootProps = ContainerNaming & ToolbarRootOwnProps;

interface ToolbarRootOwnProps extends Omit<JSX.IntrinsicElements["div"], "children"> {
  orientation?: Orientation | undefined;
  children?: JSXNode | undefined;
}

interface ToolbarButtonProps extends Omit<JSX.IntrinsicElements["button"], "children">, ToolbarItemStyling {
  /** Whether a two-state button is on. Refused with `asChild` around a link, which takes `Toolbar.Link`'s `current` instead. */
  pressed?: boolean | undefined;
  children?: JSXNode | undefined;
}

interface ToolbarLinkProps extends Omit<JSX.IntrinsicElements["a"], "children">, ToolbarItemStyling {
  /** Marks the destination the reader is on, with `aria-current` plus `data-selected`. */
  current?: boolean | undefined;
  /** Which `aria-current` the current link carries — `location` for a link within the page; defaults to `"page"`. */
  currentAs?: "page" | "location" | undefined;
  children?: JSXNode | undefined;
}

type ToolbarInputProps = Omit<JSX.IntrinsicElements["input"], "children" | "size"> & { size?: Size | undefined };

interface ToolbarGroupOwnProps extends Omit<JSX.IntrinsicElements["fieldset"], "children" | "disabled"> {
  orientation?: Orientation | undefined;
  children?: JSXNode | undefined;
}

// `disabled` acts only on the `<fieldset>` a name makes of the group.
type ToolbarGroupProps = ToolbarGroupOwnProps &
  ({ disabled?: undefined } | ({ disabled?: boolean | undefined } & ({ "aria-label": string } | { "aria-labelledby": string })));

interface ToolbarSeparatorProps extends Omit<JSX.IntrinsicElements["hr"], "children"> {
  orientation?: Orientation | undefined;
}

const rootBase = cn("flex items-center gap-1");
const pressedCue = cn("data-pressed:bg-accent data-pressed:text-accent-foreground data-pressed:inset-shadow-[0_-2px_0_0_currentColor]");
const currentCue = cn("data-selected:bg-accent data-selected:text-accent-foreground data-selected:inset-shadow-[0_-2px_0_0_currentColor]");

function pressedAttrs(pressed: boolean | undefined): Record<string, string> {
  return pressed === undefined ? {} : { "aria-pressed": String(pressed), ...createStateAttrs({ pressed }) };
}

function itemAttrs(state: Record<string, string>, disabled = false): Record<string, string> {
  // The roving-tab-stop marker is not derived from `state` and carries no default: several items may
  // be pressed, and `initialIndex` already falls back to the first enabled one when nothing is marked.
  return { [TOOLBAR_ITEM_ATTR]: "", ...state, ...(disabled ? { "aria-disabled": "true", ...createStateAttrs({ disabled: true }) } : {}) };
}

function fillSeparatorAxis(children: JSXNode, orientation: Orientation): JSXNode {
  return fillPartProps(
    children,
    new Map<ComponentFn, Record<string, unknown>>([[ToolbarSeparator, { orientation: orientation === "vertical" ? "horizontal" : "vertical" }]]),
  );
}

const ToolbarRoot: FC<ToolbarRootProps> = ({
  orientation = "horizontal",
  label,
  labelledby,
  class: cls,
  children,
  "data-slot": inherited,
  ...rest
}) => (
  <div
    role='toolbar'
    {...createNameAttrs({ label, labelledby })}
    data-slot={slotToken("toolbar", inherited)}
    data-scope={TOOLBAR_SCOPE}
    {...createStateAttrs({ orientation })}
    aria-orientation={orientation}
    class={cn(rootBase, orientation === "vertical" && "flex-col", cls)}
    {...rest}>
    {fillPartProps(fillSeparatorAxis(children, orientation), new Map<ComponentFn, Record<string, unknown>>([[ToolbarGroup, { orientation }]]))}
  </div>
);

function itemClass(styling: ToolbarItemStyling, ...extra: (string | false | undefined)[]): string {
  const merged = cn(...extra);
  return resolveButtonClasses({
    tone: styling.tone ?? "neutral",
    appearance: styling.appearance ?? "ghost",
    size: styling.size ?? "sm",
    shape: styling.shape,
    ...(merged ? { class: merged } : {}),
  });
}

const ToolbarButton: FC<ToolbarButtonProps> = ({
  tone,
  appearance,
  size,
  shape,
  pressed,
  asChild = false,
  class: cls,
  children,
  "data-slot": inherited,
  "aria-disabled": inert,
  type,
  ...rest
}) => {
  const className = itemClass({ tone, appearance, size, shape }, pressed !== undefined && pressedCue, cls);
  const attrs = { ...itemAttrs(pressedAttrs(pressed), isAriaDisabled(inert)), ...rest };
  const slot = slotToken("toolbar-button", inherited);

  if (asChild) {
    if (pressed !== undefined && isValidElement(children) && isAnchorChild(children)) {
      throw new Error("Toolbar.Button cannot press a link, which has no pressed state to announce; use Toolbar.Link with `current` instead.");
    }
    return cloneAsChild(children, {
      slot,
      class: className,
      props: attrs,
      type,
      disabled: rest.disabled,
      message:
        "Toolbar.Button with asChild requires exactly one JSX element child (e.g. <a> or <button>); received a string, number, fragment, array, or empty child instead.",
    }) as ReturnType<FC<ToolbarButtonProps>>;
  }

  return (
    <button type={type ?? "button"} data-slot={slot} class={className} {...attrs}>
      {children}
    </button>
  );
};

const ToolbarLink: FC<ToolbarLinkProps> = ({
  tone,
  appearance,
  size,
  shape,
  current,
  currentAs = "page",
  asChild = false,
  class: cls,
  children,
  "data-slot": inherited,
  "aria-disabled": inert,
  ...rest
}) => {
  const className = itemClass({ tone, appearance, size, shape }, current !== undefined && currentCue, "underline-offset-4 hover:underline", cls);
  const attrs = { ...itemAttrs(createCurrentAttrs(current ?? false, currentAs), isAriaDisabled(inert)), ...rest };
  const slot = slotToken("toolbar-link", inherited);

  if (asChild) {
    return cloneAsChild(children, {
      slot,
      class: className,
      props: attrs,
      message:
        "Toolbar.Link with asChild requires exactly one JSX element child (e.g. <a> or <button>); received a string, number, fragment, array, or empty child instead.",
    }) as ReturnType<FC<ToolbarLinkProps>>;
  }

  return (
    <a data-slot={slot} class={className} {...attrs} {...inertAnchorProps(inert)}>
      {children}
    </a>
  );
};

const ToolbarInput: FC<ToolbarInputProps> = ({ size = "sm", class: cls, "data-slot": inherited, ...rest }) => (
  <input
    data-slot={slotToken("toolbar-input", inherited)}
    {...itemAttrs({})}
    class={cn("field-chrome w-auto focus-ring", FIELD_SIZE[size], CONTROL_PADDING[size], cls)}
    {...rest}
  />
);

const isNamed = (props: { "aria-label"?: string | undefined; "aria-labelledby"?: string | undefined }): boolean =>
  [props["aria-label"], props["aria-labelledby"]].some((name) => name !== undefined && name.trim() !== "");

const ToolbarGroup: FC<ToolbarGroupProps> = ({ orientation = "horizontal", class: cls, children, "data-slot": inherited, ...rest }) => {
  // An unnamed `<fieldset>` is announced as a group with nothing to say what it groups.
  const Tag = (isNamed(rest) ? "fieldset" : "div") as "fieldset";
  return (
    <Tag
      data-slot={slotToken("toolbar-group", inherited)}
      class={cn("m-0 inline-flex items-center gap-1 border-0 p-0", orientation === "vertical" && "flex-col", cls)}
      {...rest}>
      {fillSeparatorAxis(children, orientation)}
    </Tag>
  );
};

const ToolbarSeparator: FC<ToolbarSeparatorProps> = ({ orientation = "vertical", class: cls, "data-slot": inherited, ...rest }) => (
  <hr
    data-slot={slotToken("toolbar-separator", inherited)}
    aria-orientation={orientation}
    class={cn(orientation === "vertical" ? "h-5 w-px" : "h-px w-full", ruleBox, cls)}
    {...rest}
  />
);

/** Compound toolbar: a single Tab stop whose items are reached with the arrow keys, Home and End. @public */
export const Toolbar = Object.assign(ToolbarRoot, {
  Button: ToolbarButton,
  Link: ToolbarLink,
  Input: ToolbarInput,
  Group: ToolbarGroup,
  Separator: ToolbarSeparator,
});
