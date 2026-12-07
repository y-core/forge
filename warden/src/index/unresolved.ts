import type { Database } from "bun:sqlite";

import type { Corpus } from "../types";

/** One edge out of, or into, a chunk or document. @public */
export interface Related {
  /** `defers`, `cites`, `governs`, or the same with `-by` for an inbound edge. */
  kind: string;
  /** The id at the other end; absent when the citation resolved to nothing. */
  id?: string;
  /** What the document actually wrote. */
  raw: string;
}

interface Row {
  kind: string;
  from_id: string;
  to_id: string | null;
  raw: string;
}

/** Every relation whose target resolved to nothing — the gate warns on these. @public */
export function listUnresolvedRelations(db: Database, corpora?: readonly Corpus[]): Related[] {
  // The corpus is read off the id's own prefix rather than joined back to `source`: an edge's
  // `from_id` is a chunk id in one corpus and a source id in another, and both spell the corpus first.
  const scope = corpora === undefined ? "" : ` AND (${corpora.map(() => "from_id LIKE ? ESCAPE '\\'").join(" OR ")})`;
  return db
    .query<Row, string[]>(`SELECT kind, from_id, to_id, raw FROM relation WHERE to_id IS NULL${scope} ORDER BY from_id, raw`)
    .all(...(corpora ?? []).map((corpus) => `${corpus}:%`))
    .map((row) => ({ kind: row.kind, id: row.from_id, raw: row.raw }));
}
