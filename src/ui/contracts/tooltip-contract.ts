/** Resumable-scope name the Tooltip root stamps, resumed eagerly. @public */
export const TOOLTIP_SCOPE = "tooltip";

/** Marks a tooltip whose controller has mounted, retiring the CSS-only hover fallback. @public */
export const TOOLTIP_MOUNTED_ATTR = "data-tooltip-mounted";

/** The `data-slot` of a Tooltip's trigger and of the popup its controller shows. @internal */
export const TOOLTIP_SLOTS: Readonly<Record<"trigger" | "content", string>> = { trigger: "tooltip-trigger", content: "tooltip-content" };
