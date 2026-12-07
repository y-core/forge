/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX } from "../../render/jsx/types";
import type { Size, Tone } from "../contracts/types";
import { createPresentationAttrs } from "../contracts/vocabulary";
import type { BadgeAppearance } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";
import { cva } from "./utils/cva";
import { resolveToneSurfaceClasses } from "./utils/tone";

type BadgeProps = JSX.IntrinsicElements["span"] & {
  tone?: Tone | undefined;
  appearance?: BadgeAppearance | undefined;
  size?: Extract<Size, "sm" | "md"> | undefined;
};

const badgeBox = cva({
  base: "inline-flex items-center rounded-selector border-field font-medium",
  variants: { size: { sm: "px-2 py-px text-[0.6875rem]", md: "px-2.5 py-0.5 text-xs" } },
  defaultVariants: { size: "md" },
});

/** A small pill-shaped label for a status, count, or category. @public */
export const Badge: FC<BadgeProps> = ({
  tone = "neutral",
  appearance = "soft",
  size = "md",
  class: cls,
  children,
  "data-slot": inherited,
  ...rest
}) => (
  <span
    data-slot={slotToken("badge", inherited)}
    {...createPresentationAttrs({ tone, appearance })}
    class={cn(badgeBox({ size }), resolveToneSurfaceClasses({ tone, appearance }), cls)}
    {...rest}>
    {children}
  </span>
);
