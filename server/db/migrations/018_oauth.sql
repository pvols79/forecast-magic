CREATE TABLE oauth_clients (
  id TEXT PRIMARY KEY,
  issuer TEXT NOT NULL,
  redirects TEXT NOT NULL,
  created INTEGER NOT NULL
);

CREATE TABLE oauth_grants (
  id TEXT PRIMARY KEY,
  client TEXT NOT NULL REFERENCES oauth_clients(id),
  redirect TEXT NOT NULL,
  challenge TEXT NOT NULL,
  code_hash TEXT UNIQUE NOT NULL,
  created INTEGER NOT NULL,
  access_hash TEXT UNIQUE,
  access_until INTEGER,
  refresh_hash TEXT UNIQUE,
  refresh_until INTEGER,
  last_used INTEGER,
  revoked INTEGER,
  reason TEXT
);

CREATE TABLE oauth_used_refresh (
  digest TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE
);
