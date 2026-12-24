ALTER TABLE operational_funds ADD COLUMN allocation_end_date TEXT;
CREATE TABLE forecast_snapshots (
  account_key TEXT PRIMARY KEY,
  observed_at TEXT NOT NULL,
  state TEXT NOT NULL
);
