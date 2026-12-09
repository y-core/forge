import { D1_BOOKMARK_PATTERN } from "../db/bookmark";

/** The bookmark a dump's name carries, unanchored: D1's own, or `local-<epoch ms>` for a dump of local D1, which keeps none. @internal */
export const BACKUP_BOOKMARK_PATTERN = `(?:${D1_BOOKMARK_PATTERN}|local-\\d+)`;
