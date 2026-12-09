/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX, JSXNode } from "../../render/jsx/types";
import { createStateAttrs } from "../contracts/state-attrs";
import type { MeterState } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";

interface MeterRootProps extends Omit<JSX.IntrinsicElements["div"], "children"> {
  children?: JSXNode | undefined;
}

interface MeterTrackProps extends Omit<JSX.IntrinsicElements["meter"], "children"> {
  value: number;
}

const MeterRoot: FC<MeterRootProps> = ({ class: cls, children, "data-slot": inherited, ...rest }) => (
  <div data-slot={slotToken("meter", inherited)} class={cn("flex w-full max-w-sm flex-col gap-1", cls)} {...rest}>
    {children}
  </div>
);

const MeterLabel: FC<JSX.IntrinsicElements["label"] & { for: string }> = ({
  for: target,
  class: cls,
  children,
  "data-slot": inherited,
  ...rest
}) => (
  <label data-slot={slotToken("meter-label", inherited)} for={target} class={cn("text-sm font-medium text-foreground", cls)} {...rest}>
    {children}
  </label>
);

const MeterValue: FC<JSX.IntrinsicElements["span"]> = ({ class: cls, children, "data-slot": inherited, ...rest }) => (
  <span data-slot={slotToken("meter-value", inherited)} class={cn("text-sm text-muted-foreground tabular-nums", cls)} {...rest}>
    {children}
  </span>
);

const toNumber = (raw: number | undefined, fallback: number): number =>
  // `Number.isFinite`, not `?? fallback`: the props are typed `number`, so what actually arrives from
  // a computed value is `NaN`, and every comparison against it is false.
  raw !== undefined && Number.isFinite(raw) ? raw : fallback;

const clamp = (n: number, low: number, high: number): number => Math.min(Math.max(n, low), high);

// Computed here rather than left to the engine: no browser exposes the band to CSS in a form they
// all agree on, and the clamping order below is HTML's own.
/** Which band the value falls in, by HTML's meter algorithm — the fill color follows it. @internal */
export function meterState(attrs: Pick<MeterTrackProps, "value" | "min" | "max" | "low" | "high" | "optimum">): MeterState {
  const min = toNumber(attrs.min, 0);
  const max = Math.max(toNumber(attrs.max, 1), min);
  const value = clamp(toNumber(attrs.value, 0), min, max);
  const low = clamp(toNumber(attrs.low, min), min, max);
  const high = clamp(toNumber(attrs.high, max), low, max);
  const optimum = clamp(toNumber(attrs.optimum, (min + max) / 2), min, max);

  if (optimum < low) {
    if (value <= low) return "optimum";
    return value <= high ? "suboptimum" : "poor";
  }
  if (optimum > high) {
    if (value >= high) return "optimum";
    return value >= low ? "suboptimum" : "poor";
  }
  return value >= low && value <= high ? "optimum" : "suboptimum";
}

const MeterTrack: FC<MeterTrackProps> = ({ class: cls, "data-slot": inherited, ...rest }) => (
  <meter
    data-slot={slotToken("meter-track", inherited)}
    {...createStateAttrs({ state: meterState(rest) })}
    class={cn("h-2 w-full rounded-selector bg-border", cls)}
    {...rest}
  />
);

/** A scalar measurement within a known range, on native `<meter>`. @public */
export const Meter = Object.assign(MeterRoot, { Label: MeterLabel, Value: MeterValue, Track: MeterTrack });
