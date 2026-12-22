/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import type { FC } from "../../render/jsx/types";
import { DOWNLOAD_BUTTON_ATTRS, DOWNLOAD_BUTTON_SCOPE } from "../contracts/download-button-contract";
import { LABEL_DEFAULTS } from "../contracts/labels";
import { createScopeAttrs } from "../contracts/scope-attrs";
import { resolveButtonClasses } from "./button";
import type { DownloadButtonProps } from "./types";
import { slotToken } from "./utils/as-child";
import { cn } from "./utils/cn";

// eslint-disable-next-line eslint/no-control-regex -- refusing C0/C1 control characters is the point
const SAFE_FILENAME = /^(?!\.)[^/\\<>:"|?*\u0000-\u001f\u007f-\u009f]{1,250}\.[A-Za-z0-9]{1,10}$/;

/** A button that saves `value` as a file named `filename` and speaks the outcome through `<Announcer />`; hidden in print. @public */
export const DownloadButton: FC<DownloadButtonProps> = ({
  value,
  filename,
  mediaType = "text/plain;charset=utf-8",
  startedMessage = LABEL_DEFAULTS.downloadButtonStarted,
  failedMessage = LABEL_DEFAULTS.downloadButtonFailed,
  tone = "neutral",
  appearance = "outline",
  size,
  shape,
  class: cls,
  children = LABEL_DEFAULTS.downloadButton,
  "data-slot": inherited,
  ...rest
}) => {
  // The name is the caller's own constant, so a bad one is a programming error (ERROR_HANDLING.md §5a).
  if (!SAFE_FILENAME.test(filename)) {
    throw new RangeError(`<DownloadButton> filename ${JSON.stringify(filename)} is not one basename with an extension.`);
  }
  return (
    <button
      type='button'
      data-slot={slotToken("download-button", inherited)}
      class={resolveButtonClasses({ tone, appearance, size, shape, class: cn("print:hidden", cls) })}
      data-scope={DOWNLOAD_BUTTON_SCOPE}
      {...{
        [DOWNLOAD_BUTTON_ATTRS.value]: value,
        [DOWNLOAD_BUTTON_ATTRS.filename]: filename,
        [DOWNLOAD_BUTTON_ATTRS.mediaType]: mediaType,
        [DOWNLOAD_BUTTON_ATTRS.started]: startedMessage,
        [DOWNLOAD_BUTTON_ATTRS.failed]: failedMessage,
      }}
      {...createScopeAttrs<"download">({ onClick: "download" })}
      {...rest}>
      {children}
    </button>
  );
};
