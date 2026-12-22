/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX } from "../../render/jsx/types";
import type { Orientation } from "../contracts/types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { ruleBox } from "./utils/recipes";

interface SeparatorProps extends Omit<JSX.IntrinsicElements["hr"], "children"> {
  orientation?: Orientation | undefined;
}

// `h-auto` is what makes `self-stretch` reach an `<hr>` at all: preflight sets `height: 0` on it, and
// no alignment can grow a box whose height is already definite.
const verticalClass = cn("h-auto w-px self-stretch");

/** A horizontal or vertical rule. @public */
export const Separator: FC<SeparatorProps> = ({ orientation = "horizontal", class: cls, "data-slot": inherited, ...rest }) => (
  <hr
    data-slot={slotToken("separator", inherited)}
    aria-orientation={orientation}
    class={cn(orientation === "horizontal" ? "h-px w-full" : verticalClass, ruleBox, cls)}
    {...rest}
  />
);
