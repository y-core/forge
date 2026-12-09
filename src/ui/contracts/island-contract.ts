/** The attribute a resumable island's serialized state is written to and read from. @public */
export const ISLAND_STATE_ATTR = "data-island-state";

/** The same attribute as a `dataset` key, derived from it. @public */
export const islandStateKey = ISLAND_STATE_ATTR.slice(5).replaceAll(/-(\w)/g, (_, c: string) => c.toUpperCase());
