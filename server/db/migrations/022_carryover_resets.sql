-- A reset is a rule at one period opening. The monetary values are an
-- audit snapshot, never a second withdrawal against a replayed balance.
CREATE TABLE operational_fund_carryover_resets (
  fund_id INTEGER NOT NULL REFERENCES operational_funds(id) ON DELETE CASCADE,
  period_start TEXT NOT NULL,
  reset_on TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  carry_in_cents INTEGER NOT NULL CHECK (carry_in_cents > 0),
  before_cents INTEGER NOT NULL CHECK (before_cents > 0),
  released_cents INTEGER NOT NULL CHECK (released_cents > 0 AND released_cents <= before_cents AND released_cents <= carry_in_cents),
  PRIMARY KEY (fund_id, period_start)
);
