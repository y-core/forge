-- @y-core/forge/auth/relying — the one table a central-mode app composes instead of `@y-core/forge/auth/schema.sql`: how far it has
-- read auth-forge's deletion feed, and when the tombstone it stands on was written.

CREATE TABLE IF NOT EXISTS auth_deletion_cursor (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_seq INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_deleted_at INTEGER
) STRICT;
