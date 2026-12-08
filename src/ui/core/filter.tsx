/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX, JSXNode } from "../../render/jsx/types";
import { LABEL_DEFAULTS } from "../contracts/labels";
import { createNameAttrs } from "../contracts/naming";
import { FILTER_SCOPE, FILTER_SLOTS } from "../contracts/toggle-contract";
import type { ContainerNaming, Size } from "../contracts/types";
import { resolveButtonClasses } from "./button";
import type { FilterAppearance } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { PRESSED_PAINT } from "./utils/recipes";

interface FilterOwnProps extends Omit<JSX.IntrinsicElements["form"], "children"> {
  /** Renders a `<fieldset>` for a filter inside the consumer's own form; the clear then empties only its chips. */
  nested?: boolean | undefined;
  children?: JSXNode | undefined;
}

type FilterGroupProps = ContainerNaming & FilterGroupOwnProps;

interface FilterGroupOwnProps extends Omit<JSX.IntrinsicElements["div"], "children"> {
  children?: JSXNode | undefined;
}

// `size` is omitted from the input's own attributes before being re-declared: `<input size>` is a
// character count, and intersecting it with the button scale would leave the prop unusable as either.
interface FilterItemProps extends Omit<JSX.IntrinsicElements["input"], "type" | "children" | "size"> {
  /** Shared `name` that makes these chips one group — repeated per chip, as `ToggleGroup.Item` does. */
  name: string;
  value: string;
  /** The server-rendered choice, which the clear still empties. */
  checked?: boolean | undefined;
  size?: Size | undefined;
  appearance?: FilterAppearance | undefined;
  children?: JSXNode | undefined;
}

interface FilterResetProps extends Omit<JSX.IntrinsicElements["button"], "type" | "children"> {
  size?: Size | undefined;
  children?: JSXNode | undefined;
}

const ROOT = "group/filter m-0 flex min-w-0 flex-wrap items-center gap-2 border-0 p-0";

// The stacked variant outranks the chip's own height and padding whatever order Tailwind emits the two in.
const ITEM_STATE = "cursor-pointer has-[:checked]:border-primary group-has-[:checked]/filter:not-has-[:checked]:not-has-[:focus]:sr-only";

const RESET_STATE = "hidden group-has-[:checked]/filter:inline-flex";

const GROUP = "flex min-w-0 flex-wrap items-center gap-2";

// The form owns the reset and the radiogroup owns only the chips: `radiogroup` allows no owned child
// but a `radio`, so a reset inside it is an `aria-required-children` violation in a consumer's axe run.
const FilterRoot: FC<FilterOwnProps> = ({ nested = false, class: cls, children, "data-slot": inherited, ...rest }) => {
  const Tag = nested ? "fieldset" : "form";
  return (
    <Tag data-slot={slotToken("filter", inherited)} data-scope={FILTER_SCOPE} class={cn(ROOT, cls)} {...rest}>
      {children}
    </Tag>
  );
};

// The chips are one-of-N radios, and a `form` or `fieldset` role leaves them announced as loose
// radios belonging to nothing named — so the group is named, as APG asks a `radiogroup` to be.
const FilterGroup: FC<FilterGroupProps> = ({ label, labelledby, class: cls, children, "data-slot": inherited, ...rest }) => (
  <div
    role='radiogroup'
    {...createNameAttrs({ label, labelledby })}
    data-slot={slotToken("filter-group", inherited)}
    class={cn(GROUP, cls)}
    {...rest}>
    {children}
  </div>
);

const FilterItem: FC<FilterItemProps> = ({
  name,
  value,
  checked = false,
  size = "sm",
  appearance = "ghost",
  class: cls,
  children,
  "data-slot": inherited,
  ...rest
}) => (
  <label data-slot='filter-item' class={resolveButtonClasses({ tone: "neutral", appearance, size, class: cn(ITEM_STATE, PRESSED_PAINT, cls) })}>
    <input
      data-slot={slotToken(FILTER_SLOTS.input, inherited)}
      type='radio'
      name={name}
      value={value}
      class='sr-only'
      {...(checked ? { checked: true } : {})}
      {...rest}
    />
    {children}
  </label>
);

const FilterReset: FC<FilterResetProps> = ({ size = "sm", class: cls, children, "data-slot": inherited, "aria-label": ariaLabel, ...rest }) => (
  <button
    type='reset'
    data-slot={slotToken(FILTER_SLOTS.reset, inherited)}
    aria-label={ariaLabel}
    class={resolveButtonClasses({ tone: "neutral", appearance: "ghost", size, shape: "circle", class: cn(RESET_STATE, cls) })}
    {...rest}>
    {children ?? [ariaLabel === undefined ? <span class='sr-only'>{LABEL_DEFAULTS.filterReset}</span> : null, <span aria-hidden='true'>×</span>]}
  </button>
);

/** A one-of-N facet chooser: native radios painted as chips, the chosen one left standing beside a reset that clears it. @public */
export const Filter = Object.assign(FilterRoot, { Group: FilterGroup, Item: FilterItem, Reset: FilterReset });
