-- @y-core/forge/auth/issuer — the tables auth-forge composes after `@y-core/forge/auth/schema.sql`: the apps it signs in, who may use
-- each, who is invited to one, the session each app holds under a browser's parent session, and the record of every change to an app or
-- its access.

CREATE TABLE IF NOT EXISTS auth_clients (
  id BLOB PRIMARY KEY NOT NULL,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,
  post_logout_uris TEXT NOT NULL,
  secret_hash BLOB NOT NULL,
  previous_secret_hash BLOB,
  disabled_at INTEGER,
  access_policy TEXT NOT NULL DEFAULT 'invite' CHECK (access_policy IN ('open', 'invite')),
  default_role TEXT,
  roles TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (length(secret_hash) = 32 AND (previous_secret_hash IS NULL OR length(previous_secret_hash) = 32)),
  CHECK (access_policy = 'invite' OR default_role IS NOT NULL)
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

CREATE TABLE IF NOT EXISTS auth_client_invitations (
  id BLOB PRIMARY KEY NOT NULL CHECK (length(id) = 16),
  client_id BLOB NOT NULL REFERENCES auth_clients (id) ON DELETE CASCADE,
  email_key TEXT NOT NULL,
  role TEXT NOT NULL,
  admin_id BLOB,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  UNIQUE (client_id, email_key)
) STRICT;

CREATE INDEX IF NOT EXISTS auth_client_invitations_client_id ON auth_client_invitations (client_id, id);
CREATE INDEX IF NOT EXISTS auth_client_invitations_expires_at ON auth_client_invitations (expires_at);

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

CREATE TABLE IF NOT EXISTS auth_client_events (
  id BLOB PRIMARY KEY NOT NULL CHECK (length(id) = 16),
  client_id BLOB NOT NULL REFERENCES auth_clients (id) ON DELETE CASCADE,
  user_id BLOB,
  admin_id BLOB,
  action TEXT NOT NULL CHECK (action IN ('client-created','client-updated','client-disabled','client-enabled','client-access-changed','client-roles-changed','secret-rotated','secret-retired','grant-added','grant-role-changed','grant-revoked','grant-auto','invitation-added','invitation-canceled','invitation-claimed')),
  at INTEGER NOT NULL,
  CHECK ((action IN ('grant-added','grant-role-changed','grant-revoked','grant-auto','invitation-claimed')) = (user_id IS NOT NULL)),
  CHECK (action NOT IN ('grant-auto','invitation-claimed') OR admin_id IS NULL)
) STRICT;

CREATE INDEX IF NOT EXISTS auth_client_events_client_id ON auth_client_events (client_id, id);
CREATE INDEX IF NOT EXISTS auth_client_events_admin ON auth_client_events (id) WHERE admin_id IS NOT NULL;
