/** Resumable-scope name the Tabs root stamps and the client scope registers. @public */
export const TABS_SCOPE = "tabs";

/** A tab, by role. @public */
export const TAB_SELECTOR = "[role='tab']";

/** The tablist a {@link TAB_SELECTOR} match belongs to. @public */
export const TABLIST_SELECTOR = "[role='tablist']";

/** Marks a tab set whose controller has mounted, retiring the `:target` fallback. @public */
export const TABS_MOUNTED_ATTR = "data-tabs-mounted";

/** Attribute carrying whether a tab set selects a tab on focus (`automatic`) or on activation (`manual`). @internal */
export const TABS_ACTIVATION_ATTR = "data-activation";
