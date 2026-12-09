/** Resumable-scope name the Filter root stamps, resumed eagerly. @public */
export const FILTER_SCOPE = "filter";

/** The `data-slot` of a Filter's choice inputs and of its clear button, which the client scope empties them from. @internal */
export const FILTER_SLOTS: Readonly<Record<"input" | "reset", string>> = { input: "filter-input", reset: "filter-reset" };
