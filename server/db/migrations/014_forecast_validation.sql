CREATE TABLE forecast_validations (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 account_key TEXT NOT NULL,
 verified_at TEXT NOT NULL,
 saved_at TEXT NOT NULL,
 working_balance_cents INTEGER NOT NULL,
 evidence_reason TEXT NOT NULL
);
CREATE INDEX forecast_validation_account ON forecast_validations(account_key, id DESC);
