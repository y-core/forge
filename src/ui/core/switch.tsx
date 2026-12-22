/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX, PropsWithChildren } from "../../render/jsx/types";
import type { Size } from "../contracts/types";
import { createPresentationAttrs } from "../contracts/vocabulary";
import { mergeFieldControlProps, createFieldStateProps } from "./field";
import type { FieldDescriptor } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";

type SwitchProps = Omit<JSX.IntrinsicElements["input"], "size" | "type"> & {
  field?: FieldDescriptor | undefined;
  /** Which side of the track the label sits on. */
  labelPlacement?: "before" | "after" | undefined;
  size?: Size | undefined;
  invalid?: boolean | undefined;
  busy?: boolean | undefined;
};

// `peer-focus-visible:` rather than `focus-ring-outset`: the track is the input's *sibling*, which `&:has()`
// cannot reach. The ring is outside it for that utility's reason — the track is the whole control.
const switchTrack = cn(
  // warden-allow forge-ui-recipe-respelled — the track is the input's sibling, which the `&:has()` recipe cannot reach
  "relative shrink-0 rounded-selector bg-track peer-checked:bg-primary peer-focus-visible:ring-2 peer-focus-visible:ring-ring motion-safe:transition-colors",
);
// Logical `start-0.5`, so the thumb still rests at the inline start under `dir="rtl"`; the travel is
// `translate-x-*`, physical in every writing mode, so it takes an `rtl:` twin instead.
const SWITCH_THUMB = "absolute start-0.5 top-0.5 rounded-selector bg-background motion-safe:transition-transform";

const TRACK_SIZE = { sm: "h-4 w-7", md: "h-5 w-9", lg: "h-6 w-11" } as const;
const THUMB_SIZE = {
  sm: "size-3 group-has-checked/switch:translate-x-3 group-has-checked/switch:rtl:-translate-x-3",
  md: "size-4 group-has-checked/switch:translate-x-4 group-has-checked/switch:rtl:-translate-x-4",
  lg: "size-5 group-has-checked/switch:translate-x-5 group-has-checked/switch:rtl:-translate-x-5",
} as const;

/** A labeled on/off toggle backed by a native checkbox with the `switch` role. @public */
export const Switch: FC<PropsWithChildren<SwitchProps>> = ({
  class: cls,
  field,
  children,
  labelPlacement = "after",
  size = "md",
  invalid = false,
  busy = false,
  "data-slot": inherited,
  ...props
}) => {
  const resolved = field ? mergeFieldControlProps(props, field) : props;
  const state = createFieldStateProps(invalid, busy);
  const bare = children === undefined || children === null;

  return (
    <label
      data-slot='switch'
      {...createPresentationAttrs({ labelPlacement })}
      {...createPresentationAttrs({ size })}
      class={cn(
        "group/switch state-busy state-disabled inline-flex min-h-control-sm w-fit items-center gap-2 state-invalid",
        bare && "min-w-control-sm justify-center",
        labelPlacement === "before" && "flex-row-reverse",
        cls,
      )}>
      {/* eslint-disable-next-line jsx-a11y/role-has-required-aria-props -- a native checkbox supplies `aria-checked` from its own checkedness; writing it would desync on toggle. */}
      <input data-slot={slotToken("switch-input", inherited)} type='checkbox' role='switch' class='peer sr-only' {...resolved} {...state} />
      <span data-slot='switch-track' aria-hidden='true' class={cn(switchTrack, TRACK_SIZE[size])}>
        <span data-slot='switch-thumb' class={cn(SWITCH_THUMB, THUMB_SIZE[size])} />
      </span>
      {children}
    </label>
  );
};
