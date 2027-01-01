CREATE TABLE recurring_override_versions (
  revision INTEGER PRIMARY KEY AUTOINCREMENT,
  account_key TEXT NOT NULL,
  occurrence TEXT NOT NULL,
  payload TEXT NOT NULL,
  changed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX override_history ON recurring_override_versions(account_key, occurrence, revision DESC);
