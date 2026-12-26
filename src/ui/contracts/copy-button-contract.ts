/** The scope name `CopyButton` stamps and `ui/core/client` registers. @public */
export const COPY_BUTTON_SCOPE = "copy-button";

/** The attributes a `CopyButton` carries its text and its two spoken outcomes on. @public */
export const COPY_BUTTON_ATTRS = { value: "data-copy-value", copied: "data-copy-copied", failed: "data-copy-failed" } as const;

/** The `data-state` a `CopyButton` carries while it shows an outcome, which `forge-ui.css` paints. @internal */
export const COPY_BUTTON_STATES = { copied: "copied", failed: "failed" } as const;

/** How long a `CopyButton` shows an outcome before returning to rest. @internal */
export const COPY_BUTTON_RESET_MS = 1600;
