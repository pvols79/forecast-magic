CREATE TABLE forecast_recurring_window (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  earliest_missing TEXT NOT NULL
);
