/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC } from "../../render/jsx/types";
import { LABEL_DEFAULTS } from "../contracts/labels";
import { PRINT_BUTTON_SCOPE } from "../contracts/print-button-contract";
import { createScopeAttrs } from "../contracts/scope-attrs";
import { resolveButtonClasses } from "./button";
import type { PrintButtonProps } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";

/** A button that opens the browser's print dialog for the page; hidden in print. @public */
export const PrintButton: FC<PrintButtonProps> = ({
  tone = "neutral",
  appearance = "outline",
  size,
  shape,
  class: cls,
  children = LABEL_DEFAULTS.printButton,
  "data-slot": inherited,
  ...rest
}) => (
  <button
    type='button'
    data-slot={slotToken("print-button", inherited)}
    class={resolveButtonClasses({ tone, appearance, size, shape, class: cn("print:hidden", cls) })}
    data-scope={PRINT_BUTTON_SCOPE}
    {...createScopeAttrs<"print">({ onClick: "print" })}
    {...rest}>
    {children}
  </button>
);
