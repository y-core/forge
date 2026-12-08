-- The app's own data: a user's id is a plain column with no foreign key, since the accounts live on the auth host.
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL,
  body TEXT NOT NULL
) STRICT;
