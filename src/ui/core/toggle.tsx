/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX, JSXNode } from "../../render/jsx/types";
import type { Size } from "../contracts/types";
import { createPresentationAttrs } from "../contracts/vocabulary";
import { buttonBox } from "./button";
import { createFieldStateProps } from "./field";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { pressedPaint } from "./utils/recipes";

type ToggleProps = Omit<JSX.IntrinsicElements["input"], "children" | "size" | "type"> & {
  pressed?: boolean | undefined;
  size?: Size | undefined;
  invalid?: boolean | undefined;
  busy?: boolean | undefined;
  children?: JSXNode | undefined;
};

const togglePaint = cn(
  "state-invalid border-input bg-transparent text-foreground hover:bg-accent hover:text-accent-foreground",
  pressedPaint,
  "cursor-pointer",
);

/** A two-state button backed by a native checkbox. @public */
export const Toggle: FC<ToggleProps> = ({
  pressed = false,
  size = "md",
  invalid = false,
  busy = false,
  class: cls,
  children,
  "data-slot": inherited,
  ...rest
}) => (
  <label data-slot='toggle' {...createPresentationAttrs({ size })} class={cn(buttonBox({ size }), togglePaint, cls)}>
    {/* `sr-only`, not `hidden`: the input has to stay focusable and stay in the form's submission. */}
    <input
      data-slot={slotToken("toggle-input", inherited)}
      type='checkbox'
      class='sr-only'
      {...(pressed ? { checked: true } : {})}
      {...rest}
      {...createFieldStateProps(invalid, busy)}
    />
    {children}
  </label>
);
