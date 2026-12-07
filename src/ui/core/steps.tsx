/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX, JSXNode } from "../../render/jsx/types";
import { STEP_STATE_LABELS } from "../contracts/labels";
import { createStateAttrs } from "../contracts/state-attrs";
import type { Orientation } from "../contracts/types";
import type { Tone } from "../contracts/types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { STEP_MARKER, STEP_MARKER_TONE } from "./utils/recipes";
import { toneTokens } from "./utils/tone";
import type { StepState } from "./utils/types";

interface StepsRootProps extends Omit<JSX.IntrinsicElements["ol"], "children"> {
  orientation?: Orientation | undefined;
  tone?: Tone | undefined;
  children?: JSXNode | undefined;
}

interface StepProps extends Omit<JSX.IntrinsicElements["li"], "children"> {
  state?: StepState | undefined;
  /** What the marker circle shows — a number, a glyph, a tick. */
  marker?: JSXNode | undefined;
  /** The word read for this step's state; defaults to `STEP_STATE_LABELS[state]`. */
  stateLabel?: string | undefined;
  children?: JSXNode | undefined;
}

const StepsRoot: FC<StepsRootProps> = ({ orientation = "horizontal", tone = "primary", class: cls, children, "data-slot": inherited, ...rest }) => (
  <ol
    data-slot={slotToken("steps", inherited)}
    {...createStateAttrs({ orientation })}
    class={cn(toneTokens(tone), orientation === "vertical" ? "flex flex-col gap-4" : "flex gap-4", cls)}
    {...rest}>
    {children}
  </ol>
);

const Step: FC<StepProps> = ({ state = "upcoming", marker, stateLabel, class: cls, children, "data-slot": inherited, ...rest }) => (
  <li
    data-slot={slotToken("steps-step", inherited)}
    {...createStateAttrs({ state })}
    {...(state === "current" ? { "aria-current": "step" } : {})}
    class={cn("flex items-center gap-2", cls)}
    {...rest}>
    <span data-slot='steps-marker' aria-hidden='true' class={cn(STEP_MARKER, STEP_MARKER_TONE)}>
      {marker}
    </span>
    {/* The states differ only in color, and the marker is `aria-hidden`. `aria-current` marks
        where the reader *is*; nothing else marked what is finished. */}
    <span class='sr-only'>{stateLabel ?? STEP_STATE_LABELS[state]}</span>
    <span data-slot='steps-label'>{children}</span>
  </li>
);

/** An ordered progress trail whose `Step` subcomponent carries its own completion state. @public */
export const Steps = Object.assign(StepsRoot, { Step });
