/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX } from "../../render/jsx/types";
import { createScopeAttrs } from "../contracts/scope-attrs";
import { SLIDER_SCOPE } from "../contracts/slider-contract";
import { createStateAttrs } from "../contracts/state-attrs";
import type { SliderAction } from "../contracts/types";
import type { Size } from "../contracts/types";
import { createPresentationAttrs } from "../contracts/vocabulary";
import { mergeFieldControlProps, fieldStateProps } from "./field";
import type { FieldDescriptor } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { FIELD_SIZE } from "./utils/recipes";

type SliderProps = Omit<JSX.IntrinsicElements["input"], "children" | "size" | "type"> & {
  field?: FieldDescriptor | undefined;
  output?: boolean | undefined;
  orientation?: "horizontal" | "vertical" | undefined;
  size?: Size | undefined;
  invalid?: boolean | undefined;
  busy?: boolean | undefined;
};

/** HTML's "valid floating-point number": no leading `+`, no whitespace, no bare trailing `.`. */
const VALID_FLOAT = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function toNumber(raw: string | number | readonly string[] | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const s = String(raw);
  if (!VALID_FLOAT.test(s)) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

/** Scrubs binary-float noise: `17 * 0.3` is `5.1000000000000005`, but the browser shows `5.1`. */
function scrub(n: number): number {
  return Number(n.toPrecision(15));
}

/** Applies the HTML value-sanitization algorithm for `input[type=range]`, returning the value the browser will itself settle on. @internal */
export function sanitizeRangeValue(attrs: Pick<JSX.IntrinsicElements["input"], "min" | "max" | "step" | "value">): string {
  const min = toNumber(attrs.min) ?? 0;
  const maxRaw = toNumber(attrs.max) ?? 100;
  const max = maxRaw < min ? min : maxRaw;

  const stepAny = attrs.step !== undefined && String(attrs.step).toLowerCase() === "any";
  const stepNum = toNumber(attrs.step);
  const step = stepAny ? undefined : stepNum !== undefined && stepNum > 0 ? stepNum : 1;

  const value = toNumber(attrs.value) ?? min + (max - min) / 2;
  // The `value` term is load-bearing: with no `min`, HTML aligns a value to itself and never snaps
  // it away.
  const base = toNumber(attrs.min) ?? toNumber(attrs.value) ?? 0;

  const clamped = Math.min(Math.max(value, min), max);
  if (step === undefined) return String(scrub(clamped));

  // The quotient is scrubbed before rounding as well as after: `0.35 / 0.1` is 3.4999999999999996,
  // which rounds down where the browser rounds a tie up.
  let snapped = scrub(base + Math.round(scrub((clamped - base) / step)) * step);
  if (snapped > max) snapped = scrub(base + Math.floor(scrub((max - base) / step)) * step);
  if (snapped < min) snapped = scrub(base + Math.ceil(scrub((min - base) / step)) * step);
  return String(snapped);
}

// The track and thumb are painted by the `::-webkit-slider-runnable-track` / `::-moz-range-track`
// rules in `forge-ui.css`, and `cursor-pointer` stays out of the `state-busy` literal it conflicts with.
const SLIDER_BASE = "state-disabled state-busy state-invalid w-full appearance-none rounded-full bg-transparent focus-ring";
const SLIDER_VERTICAL = "[writing-mode:vertical-lr] [direction:rtl] h-22 w-8";

/** A range `<input>`, optionally paired with an `<output>` readout of its value. @public */
export const Slider: FC<SliderProps> = ({
  class: cls,
  field,
  output,
  orientation = "horizontal",
  size = "md",
  invalid = false,
  busy = false,
  "data-slot": inherited,
  ...props
}) => {
  const resolved = field ? mergeFieldControlProps(props, field) : props;
  const isVertical = orientation === "vertical";
  const sliderCls = cn(SLIDER_BASE, "cursor-pointer", FIELD_SIZE[size], isVertical && SLIDER_VERTICAL, cls);
  // Published beside the class rather than left to it: whether an engine derives orientation for its
  // accessibility tree from `writing-mode` is unverified, and the attribute costs nothing.
  const axis = isVertical ? { "aria-orientation": "vertical", ...createStateAttrs({ orientation }) } : {};
  const state = fieldStateProps(invalid, busy);
  if (!output) {
    return (
      <input
        data-slot={slotToken("slider", inherited)}
        type='range'
        {...createPresentationAttrs({ size })}
        {...axis}
        class={sliderCls}
        {...resolved}
        {...state}
      />
    );
  }

  const bound = typeof resolved["data-field"] === "string" ? resolved["data-field"] : undefined;
  const control = (
    <input
      data-slot={slotToken("slider", inherited)}
      type='range'
      {...createPresentationAttrs({ size })}
      {...axis}
      class={sliderCls}
      {...(bound === undefined ? createScopeAttrs<SliderAction>({ onInput: "sync" }) : {})}
      {...resolved}
      {...state}
    />
  );
  const readout = sanitizeRangeValue(resolved);
  return (
    <div
      data-slot='slider-wrapper'
      data-scope={bound === undefined ? SLIDER_SCOPE : undefined}
      class={cn("flex gap-2", isVertical ? "flex-col items-center" : "items-center")}>
      {control}
      <output data-slot='slider-output' aria-live='off' data-field={bound} class='text-sm text-muted-foreground tabular-nums'>
        {readout}
      </output>
    </div>
  );
};
