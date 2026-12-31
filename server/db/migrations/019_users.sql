CREATE TABLE fm_users (
  name TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK(role IN ('admin','household')),
  invitation TEXT UNIQUE,
  deadline INTEGER,
  password_hash TEXT,
  factor TEXT,
  last_step INTEGER NOT NULL DEFAULT -1,
  disabled INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX fm_owner ON fm_users(role) WHERE role='admin';

CREATE TABLE fm_sessions (
  digest TEXT PRIMARY KEY,
  name TEXT NOT NULL REFERENCES fm_users(name) ON DELETE CASCADE,
  started INTEGER NOT NULL,
  seen INTEGER NOT NULL
);
CREATE TABLE fm_recovery (
  digest TEXT PRIMARY KEY,
  name TEXT NOT NULL REFERENCES fm_users(name) ON DELETE CASCADE
);
CREATE TABLE fm_events (
  name TEXT NOT NULL,
  event TEXT NOT NULL,
  created INTEGER NOT NULL
);
