/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX, PropsWithChildren } from "../../render/jsx/types";
import { createNameAttrs } from "../contracts/naming";
import { createStateAttrs } from "../contracts/state-attrs";
import { TOGGLE_GROUP_MULTIPLE_ATTR, TOGGLE_GROUP_SCOPE } from "../contracts/toggle-contract";
import type { ContainerNaming, Orientation } from "../contracts/types";
import type { Size } from "../contracts/types";
import { resolveButtonClasses } from "./button";
import type { ToggleGroupType } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { fillPartProps } from "./utils/part-props";
import { pressedPaint } from "./utils/recipes";

type ToggleGroupProps = ContainerNaming &
  JSX.IntrinsicElements["fieldset"] & { orientation?: Orientation | undefined; type?: ToggleGroupType | undefined };

// `size` is omitted from the input's own attributes before being re-declared: `<input size>` is a
// character count, and intersecting it with the button scale would leave the prop unusable as either.
type ToggleGroupItemProps = Omit<JSX.IntrinsicElements["input"], "type" | "children" | "size"> & {
  /** Shared `name` that makes these items one group — repeated per item, as `RadioGroup.Item` does. */
  name: string;
  value: string;
  /** Must match the group's `type`: `single` renders a radio, `multiple` a checkbox; defaults to `"single"`. */
  type?: ToggleGroupType | undefined;
  pressed?: boolean | undefined;
  size?: Size | undefined;
};

const groupBase = cn("group/toggle-group m-0 flex min-w-0 justify-center border-0 p-0");

const itemBase = cn(
  // warden-allow forge-ui-one-radius — a joined group's segment squares its inner corners so the group keeps one radius
  "cursor-pointer rounded-none border-input bg-transparent hover:text-accent-foreground",
  "group-data-[orientation=horizontal]/toggle-group:border-s-0",
  "group-data-[orientation=horizontal]/toggle-group:first:border-s-(length:--border-width)",
  "group-data-[orientation=horizontal]/toggle-group:first:rounded-s-field",
  "group-data-[orientation=horizontal]/toggle-group:last:rounded-e-field",
  "group-data-[orientation=vertical]/toggle-group:border-t-0",
  "group-data-[orientation=vertical]/toggle-group:first:border-t-(length:--border-width)",
  "group-data-[orientation=vertical]/toggle-group:first:rounded-t-field",
  "group-data-[orientation=vertical]/toggle-group:last:rounded-b-field",
);

const ToggleGroupRoot: FC<PropsWithChildren<ToggleGroupProps>> = ({
  class: cls,
  orientation = "horizontal",
  type = "single",
  label,
  labelledby,
  children,
  "data-slot": inherited,
  ...rest
}) => (
  <fieldset
    {...createNameAttrs({ label, labelledby })}
    data-slot={slotToken("toggle-group", inherited)}
    data-scope={TOGGLE_GROUP_SCOPE}
    {...(type === "multiple" ? { [TOGGLE_GROUP_MULTIPLE_ATTR]: "" } : {})}
    {...createStateAttrs({ orientation })}
    class={cn(groupBase, orientation === "vertical" && "flex-col", cls)}
    {...rest}>
    {fillPartProps(children, new Map([[ToggleGroupItem, { type }]]))}
  </fieldset>
);

const ToggleGroupItem: FC<PropsWithChildren<ToggleGroupItemProps>> = ({
  class: cls,
  name,
  value,
  type = "single",
  pressed,
  size = "sm",
  children,
  "data-slot": inherited,
  ...rest
}) => (
  <label
    data-slot='toggle-group-item'
    class={resolveButtonClasses({ tone: "neutral", appearance: "ghost", size, class: cn(itemBase, pressedPaint, cls) })}>
    <input
      data-slot={slotToken("toggle-group-input", inherited)}
      type={type === "multiple" ? "checkbox" : "radio"}
      name={name}
      value={value}
      class='sr-only'
      {...(pressed ? { checked: true } : {})}
      {...rest}
    />
    {children}
  </label>
);

/** A segmented row or column of toggle buttons backed by native radios or checkboxes, with an `Item` subcomponent. @public */
export const ToggleGroup = Object.assign(ToggleGroupRoot, { Item: ToggleGroupItem });
