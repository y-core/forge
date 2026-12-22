/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { ComponentFn, FC, JSX, JSXNode } from "../../render/jsx/types";
import { createNameAttrs } from "../contracts/naming";
import { createStateAttrs } from "../contracts/state-attrs";
import { TOOLBAR_ITEM_ATTR, TOOLBAR_SCOPE } from "../contracts/toolbar-contract";
import type { ContainerNaming, Orientation, Size } from "../contracts/types";
import { resolveButtonClasses } from "./button";
import type { ButtonProps } from "./types";
import { cloneAsChild, INERT_ANCHOR_PROPS, slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { fillPartProps } from "./utils/part-props";
import { CONTROL_PADDING, FIELD_SIZE, ruleBox } from "./utils/recipes";

interface ToolbarItemStyling {
  tone?: ButtonProps["tone"] | undefined;
  appearance?: ButtonProps["appearance"] | undefined;
  size?: ButtonProps["size"] | undefined;
  shape?: ButtonProps["shape"] | undefined;
  pressed?: boolean | undefined;
  asChild?: boolean | undefined;
}

type ToolbarRootProps = ContainerNaming & ToolbarRootOwnProps;

interface ToolbarRootOwnProps extends Omit<JSX.IntrinsicElements["div"], "children"> {
  orientation?: Orientation | undefined;
  children?: JSXNode | undefined;
}

interface ToolbarButtonProps extends Omit<JSX.IntrinsicElements["button"], "children">, ToolbarItemStyling {
  children?: JSXNode | undefined;
}

interface ToolbarLinkProps extends Omit<JSX.IntrinsicElements["a"], "children">, ToolbarItemStyling {
  children?: JSXNode | undefined;
}

type ToolbarInputProps = Omit<JSX.IntrinsicElements["input"], "children" | "size"> & { size?: Size | undefined };

interface ToolbarGroupProps extends Omit<JSX.IntrinsicElements["fieldset"], "children"> {
  orientation?: Orientation | undefined;
  children?: JSXNode | undefined;
}

interface ToolbarSeparatorProps extends Omit<JSX.IntrinsicElements["hr"], "children"> {
  orientation?: Orientation | undefined;
}

const rootBase = cn("flex items-center gap-1");
const pressedCue = cn("data-pressed:bg-accent data-pressed:text-accent-foreground data-pressed:inset-shadow-[0_-2px_0_0_currentColor]");

function itemAttrs(pressed: boolean | undefined, disabled = false): Record<string, string> {
  // The roving-tab-stop marker is not derived from `pressed` and carries no default: several items may
  // be pressed, and `initialIndex` already falls back to the first enabled one when nothing is marked.
  return {
    [TOOLBAR_ITEM_ATTR]: "",
    ...(pressed === undefined ? {} : { "aria-pressed": String(pressed), ...createStateAttrs({ pressed }) }),
    ...(disabled ? { "aria-disabled": "true", ...createStateAttrs({ disabled: true }) } : {}),
  };
}

function ariaDisabled(value: unknown): boolean {
  return value === true || value === "true";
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

function itemClass(styling: ToolbarItemStyling, cls: string | undefined, extra?: string): string {
  const merged = cn(styling.pressed !== undefined && pressedCue, extra, cls);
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
  ...rest
}) => {
  const className = itemClass({ tone, appearance, size, shape, pressed }, cls);
  const attrs = { ...itemAttrs(pressed, ariaDisabled(inert)), ...rest };
  const slot = slotToken("toolbar-button", inherited);

  if (asChild) {
    return cloneAsChild(children, {
      slot,
      class: className,
      props: attrs,
      type: rest.type,
      disabled: rest.disabled,
      message:
        "Toolbar.Button with asChild requires exactly one JSX element child (e.g. <a> or <button>); received a string, number, fragment, array, or empty child instead.",
    }) as ReturnType<FC<ToolbarButtonProps>>;
  }

  return (
    <button type='button' data-slot={slot} class={className} {...attrs}>
      {children}
    </button>
  );
};

const ToolbarLink: FC<ToolbarLinkProps> = ({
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
  ...rest
}) => {
  const className = itemClass({ tone, appearance, size, shape, pressed }, cls, "underline-offset-4 hover:underline");
  const attrs = { ...itemAttrs(pressed, ariaDisabled(inert)), ...rest };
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
    <a data-slot={slot} class={className} {...attrs} {...(ariaDisabled(inert) ? INERT_ANCHOR_PROPS : {})}>
      {children}
    </a>
  );
};

const ToolbarInput: FC<ToolbarInputProps> = ({ size = "sm", class: cls, "data-slot": inherited, ...rest }) => (
  <input
    data-slot={slotToken("toolbar-input", inherited)}
    {...itemAttrs(undefined)}
    class={cn("field-chrome w-auto focus-ring", FIELD_SIZE[size], CONTROL_PADDING[size], cls)}
    {...rest}
  />
);

const ToolbarGroup: FC<ToolbarGroupProps> = ({ orientation = "horizontal", class: cls, children, "data-slot": inherited, ...rest }) => (
  <fieldset
    data-slot={slotToken("toolbar-group", inherited)}
    class={cn("m-0 inline-flex items-center gap-1 border-0 p-0", orientation === "vertical" && "flex-col", cls)}
    {...rest}>
    {fillSeparatorAxis(children, orientation)}
  </fieldset>
);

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
