/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC, JSX } from "../../render/jsx/types";
import type { Orientation } from "../contracts/types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";

type ProgressName =
  | { label: string; "aria-label"?: string | undefined; "aria-labelledby"?: string | undefined }
  | { label?: string | undefined; "aria-label": string; "aria-labelledby"?: string | undefined }
  | { label?: string | undefined; "aria-label"?: string | undefined; "aria-labelledby": string };

type ProgressProps = Omit<JSX.IntrinsicElements["progress"], "children" | "aria-label" | "aria-labelledby"> & {
  orientation?: Orientation | undefined;
} & ProgressName;

/** A native `<progress>` bar for a task with a known total, horizontal or vertical, named by `label`, `aria-label` or `aria-labelledby`. @public */
export const Progress: FC<ProgressProps> = ({
  class: cls,
  label,
  "aria-label": ariaLabel,
  orientation = "horizontal",
  "data-slot": inherited,
  ...props
}) => {
  const resolvedAriaLabel = ariaLabel ?? label;
  return (
    <progress
      data-slot={slotToken("progress", inherited)}
      aria-label={resolvedAriaLabel}
      class={cn(
        orientation === "vertical" ? "h-full w-2 [direction:rtl] [writing-mode:vertical-lr]" : "h-2 w-full",
        "appearance-none rounded-selector bg-border",
        cls,
      )}
      {...props}
    />
  );
};
