CREATE TABLE operational_fund_schedule_days (
  fund_id INTEGER NOT NULL REFERENCES operational_funds(id) ON DELETE CASCADE,
  until_cycle TEXT NOT NULL,
  allocation_day INTEGER NOT NULL,
  PRIMARY KEY (fund_id, until_cycle)
);
