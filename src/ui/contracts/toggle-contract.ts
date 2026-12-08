/** Resumable-scope name a `ToggleGroup` stamps, for the roving focus a checkbox group lacks. Eager. @public */
export const TOGGLE_GROUP_SCOPE = "toggle-group";

/** The focusable element inside each `ToggleGroup.Item`, which roving focus moves between. @public */
export const TOGGLE_GROUP_ITEM_SELECTOR = "[data-slot~='toggle-group-input']";

/** Marks a `ToggleGroup` of checkboxes rather than radios, the one that needs the roving focus. @internal */
export const TOGGLE_GROUP_MULTIPLE_ATTR = "data-multiple";

/** Resumable-scope name the Tooltip root stamps. Eager. @public */
export const TOOLTIP_SCOPE = "tooltip";

/** Marks a tooltip whose controller has mounted, retiring the CSS-only hover fallback. @public */
export const TOOLTIP_MOUNTED_ATTR = "data-tooltip-mounted";

/** Resumable-scope name the Filter root stamps, for a clear that empties a server-rendered choice. Eager. @public */
export const FILTER_SCOPE = "filter";

/** The `data-slot` of a Filter's choice inputs and of its clear button, which the client scope empties them from. @internal */
export const FILTER_SLOTS: Readonly<Record<"input" | "reset", string>> = { input: "filter-input", reset: "filter-reset" };

/** The `data-slot` of a Tooltip's trigger and of the popup its controller shows. @internal */
export const TOOLTIP_SLOTS: Readonly<Record<"trigger" | "content", string>> = { trigger: "tooltip-trigger", content: "tooltip-content" };
