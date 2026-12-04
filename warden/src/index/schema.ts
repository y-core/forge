/** Bumped whenever the tables change shape, a mismatch rebuilding rather than migrating. @public */
export const SCHEMA_VERSION = "6";

/** Bumped whenever chunking, glossing or weighting changes what the same documents would produce. @public */
export const INDEXER_VERSION = "11";

/** The full DDL, run inside one transaction on a fresh database. @public */
export const SCHEMA = `
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE source (
  id          INTEGER PRIMARY KEY,
  corpus      TEXT NOT NULL,
  tree        TEXT,
  path        TEXT NOT NULL,
  title       TEXT NOT NULL,
  description TEXT NOT NULL,
  weight      REAL NOT NULL,
  size        INTEGER NOT NULL,
  mtime       REAL NOT NULL,
  hash        TEXT NOT NULL,
  UNIQUE (corpus, tree, path)
);

CREATE TABLE chunk (
  rowid        INTEGER PRIMARY KEY,
  id           TEXT NOT NULL UNIQUE,
  source_id    INTEGER NOT NULL REFERENCES source(id) ON DELETE CASCADE,
  section      TEXT NOT NULL,
  title        TEXT NOT NULL,
  heading_path TEXT NOT NULL,
  gloss        TEXT NOT NULL,
  rules        TEXT NOT NULL,
  body         TEXT NOT NULL,
  ordinal      INTEGER NOT NULL,
  searchable   INTEGER NOT NULL,
  line         INTEGER NOT NULL,
  end_line     INTEGER NOT NULL
);

CREATE INDEX chunk_by_source ON chunk (source_id, ordinal);

CREATE TABLE relation (
  from_id TEXT NOT NULL,
  kind    TEXT NOT NULL,
  to_id   TEXT,
  raw     TEXT NOT NULL
);

CREATE INDEX relation_from ON relation (from_id);
CREATE INDEX relation_to ON relation (to_id);
`;
