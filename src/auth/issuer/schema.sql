-- @y-core/forge/auth/issuer — the tables auth-forge composes after `@y-core/forge/auth/schema.sql`: the apps it signs in, who may use
-- each, and the session each app holds under a browser's parent session.

CREATE TABLE IF NOT EXISTS auth_clients (
  id BLOB PRIMARY KEY NOT NULL,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,
  post_logout_uris TEXT NOT NULL,
  secret_hash BLOB NOT NULL,
  previous_secret_hash BLOB,
  disabled_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (length(secret_hash) = 32 AND (previous_secret_hash IS NULL OR length(previous_secret_hash) = 32))
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS auth_clients_slug ON auth_clients (slug);

CREATE TABLE IF NOT EXISTS auth_client_grants (
  user_id BLOB NOT NULL REFERENCES auth_users (id) ON DELETE CASCADE,
  client_id BLOB NOT NULL REFERENCES auth_clients (id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, client_id)
) STRICT;

CREATE INDEX IF NOT EXISTS auth_client_grants_client_id ON auth_client_grants (client_id, user_id);

CREATE TABLE IF NOT EXISTS auth_client_sessions (
  id BLOB NOT NULL CHECK (length(id) = 16),
  token_hash BLOB PRIMARY KEY NOT NULL CHECK (length(token_hash) = 32),
  client_id BLOB NOT NULL REFERENCES auth_clients (id) ON DELETE CASCADE,
  parent_id BLOB NOT NULL REFERENCES auth_sessions (id) ON DELETE CASCADE,
  signed_in_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS auth_client_sessions_id ON auth_client_sessions (id);
CREATE INDEX IF NOT EXISTS auth_client_sessions_parent_id ON auth_client_sessions (parent_id);
CREATE INDEX IF NOT EXISTS auth_client_sessions_client_id ON auth_client_sessions (client_id);
