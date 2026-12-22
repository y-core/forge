/** D1's bookmark grammar, unanchored: four hex groups, the last 16 to 64 digits long. @internal */
export const D1_BOOKMARK_PATTERN = "[0-9a-fA-F]{8}-[0-9a-fA-F]{8}-[0-9a-fA-F]{8}-[0-9a-fA-F]{16,64}";

const BOOKMARK = new RegExp(`^${D1_BOOKMARK_PATTERN}$`);

/** Whether a value has D1's bookmark grammar. @internal */
export function isD1Bookmark(value: string): boolean {
  return BOOKMARK.test(value);
}
