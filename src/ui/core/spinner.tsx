/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX } from "../../render/jsx/types";
import { ANNOUNCED_SLOTS } from "../contracts/announcer-contract";
import { LABEL_DEFAULTS } from "../contracts/labels";
import type { Size } from "../contracts/types";
import type { ForgeIcon } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";

interface SpinnerProps extends Omit<JSX.IntrinsicElements["span"], "children"> {
  icon: ForgeIcon<"spinner">;
  size?: Size | undefined;
  label?: string | undefined;
}

const SIZE_CLASSES: Record<Size, string> = { sm: "size-4", md: "size-6", lg: "size-8" };

/** A spinning busy indicator whose visually hidden label is announced on the busy channel while its request runs. @public */
export const Spinner: FC<SpinnerProps> = ({
  icon: Icon,
  size = "md",
  label = LABEL_DEFAULTS.spinner,
  class: cls,
  "data-slot": inherited,
  ...rest
}) => (
  <span data-slot={slotToken(ANNOUNCED_SLOTS.spinner, inherited)} class={cn("inline-flex items-center justify-center", cls)} {...rest}>
    <Icon name='spinner' class={cn("motion-safe:animate-spin", SIZE_CLASSES[size])} />
    <span class='sr-only motion-reduce:not-sr-only'>{label}</span>
  </span>
);
