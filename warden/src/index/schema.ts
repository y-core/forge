/** The DDL of the gate's in-memory index, holding only the columns its checks query. @public */
export const SCHEMA = `
CREATE TABLE source (
  id     INTEGER PRIMARY KEY,
  corpus TEXT NOT NULL,
  tree   TEXT,
  path   TEXT NOT NULL,
  UNIQUE (corpus, tree, path)
);

CREATE TABLE chunk (
  rowid     INTEGER PRIMARY KEY,
  id        TEXT NOT NULL UNIQUE,
  source_id INTEGER NOT NULL REFERENCES source(id) ON DELETE CASCADE,
  section   TEXT NOT NULL,
  gloss     TEXT NOT NULL
);

CREATE INDEX chunk_by_source ON chunk (source_id);

CREATE TABLE relation (
  from_id TEXT NOT NULL,
  kind    TEXT NOT NULL,
  to_id   TEXT,
  raw     TEXT NOT NULL
);

CREATE INDEX relation_from ON relation (from_id);
CREATE INDEX relation_to ON relation (to_id);
`;
