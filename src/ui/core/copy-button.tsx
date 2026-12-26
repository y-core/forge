/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC } from "../../render/jsx/types";
import { COPY_BUTTON_ATTRS, COPY_BUTTON_SCOPE } from "../contracts/copy-button-contract";
import { LABEL_DEFAULTS } from "../contracts/labels";
import { createScopeAttrs } from "../contracts/scope-attrs";
import { resolveButtonClasses } from "./button";
import type { CopyButtonProps } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";

/** A button that writes `value` to the clipboard then speaks the outcome through `<Announcer />` and shows it briefly in color with a corner mark; hidden in print. @public */
export const CopyButton: FC<CopyButtonProps> = ({
  value,
  copiedMessage = LABEL_DEFAULTS.copyButtonCopied,
  failedMessage = LABEL_DEFAULTS.copyButtonFailed,
  tone = "neutral",
  appearance = "outline",
  size,
  shape,
  class: cls,
  children = LABEL_DEFAULTS.copyButton,
  "data-slot": inherited,
  ...rest
}) => (
  <button
    type='button'
    data-slot={slotToken("copy-button", inherited)}
    class={resolveButtonClasses({ tone, appearance, size, shape, class: cn("relative print:hidden", cls) })}
    data-scope={COPY_BUTTON_SCOPE}
    {...{ [COPY_BUTTON_ATTRS.value]: value, [COPY_BUTTON_ATTRS.copied]: copiedMessage, [COPY_BUTTON_ATTRS.failed]: failedMessage }}
    {...createScopeAttrs<"copy">({ onClick: "copy" })}
    {...rest}>
    {children}
  </button>
);
