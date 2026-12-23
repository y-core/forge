/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX, JSXNode } from "../../render/jsx/types";
import { LABEL_DEFAULTS } from "../contracts/labels";
import { NUMBER_FIELD_INPUT_SLOT, NUMBER_FIELD_SCOPE, NUMBER_FIELD_STEPPER_SLOTS } from "../contracts/number-field-contract";
import type { Size } from "../contracts/types";
import { createPresentationAttrs } from "../contracts/vocabulary";
import { buttonBox } from "./button";
import { createFieldStateProps } from "./field";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { FIELD_SIZE } from "./utils/recipes";

interface NumberFieldRootProps extends Omit<JSX.IntrinsicElements["div"], "children"> {
  children?: JSXNode | undefined;
}

type NumberFieldInputProps = Omit<JSX.IntrinsicElements["input"], "children" | "size" | "type"> & {
  size?: Size | undefined;
  invalid?: boolean | undefined;
  busy?: boolean | undefined;
};

interface NumberFieldButtonProps extends Omit<JSX.IntrinsicElements["button"], "children"> {
  /** Accessible name for the stepper. Defaults to `LABEL_DEFAULTS.numberFieldDecrement` / `.numberFieldIncrement`. */
  label?: string | undefined;
  size?: Size | undefined;
  children?: JSXNode | undefined;
}

const stepperPaint = cn("cursor-pointer border-input bg-background text-foreground hover:bg-accent");

const NumberFieldRoot: FC<NumberFieldRootProps> = ({ class: cls, children, "data-slot": inherited, ...rest }) => (
  <div data-slot={slotToken("number-field", inherited)} data-scope={NUMBER_FIELD_SCOPE} class={cn("inline-flex items-center gap-1", cls)} {...rest}>
    {children}
  </div>
);

const NumberFieldInput: FC<NumberFieldInputProps> = ({
  class: cls,
  size = "md",
  invalid = false,
  busy = false,
  "data-slot": inherited,
  ...rest
}) => (
  <input
    type='number'
    data-slot={slotToken(NUMBER_FIELD_INPUT_SLOT, inherited)}
    {...createPresentationAttrs({ size })}
    class={cn("state-busy state-disabled field-chrome w-20 state-invalid text-end tabular-nums focus-ring", FIELD_SIZE[size], cls)}
    {...rest}
    {...createFieldStateProps(invalid, busy)}
  />
);

const NumberFieldDecrement: FC<NumberFieldButtonProps> = ({
  label = LABEL_DEFAULTS.numberFieldDecrement,
  size = "md",
  class: cls,
  children,
  "data-slot": inherited,
  type,
  ...rest
}) => (
  <button
    type={type ?? "button"}
    data-slot={slotToken(NUMBER_FIELD_STEPPER_SLOTS.decrement, inherited)}
    aria-label={label}
    tabindex={-1}
    class={cn(buttonBox({ size, shape: "icon" }), stepperPaint, cls)}
    {...rest}>
    {children ?? "−"}
  </button>
);

const NumberFieldIncrement: FC<NumberFieldButtonProps> = ({
  label = LABEL_DEFAULTS.numberFieldIncrement,
  size = "md",
  class: cls,
  children,
  "data-slot": inherited,
  type,
  ...rest
}) => (
  <button
    type={type ?? "button"}
    data-slot={slotToken(NUMBER_FIELD_STEPPER_SLOTS.increment, inherited)}
    aria-label={label}
    tabindex={-1}
    class={cn(buttonBox({ size, shape: "icon" }), stepperPaint, cls)}
    {...rest}>
    {children ?? "+"}
  </button>
);

/** A numeric input with optional styled stepper buttons. @public */
export const NumberField = Object.assign(NumberFieldRoot, {
  Input: NumberFieldInput,
  Decrement: NumberFieldDecrement,
  Increment: NumberFieldIncrement,
});
