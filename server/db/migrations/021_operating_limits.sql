-- Keep rollover_cap_cents as the legacy limit on the entire carry.
ALTER TABLE operational_funds ADD COLUMN accumulation_cap_cents INTEGER
  CHECK (accumulation_cap_cents IS NULL OR accumulation_cap_cents >= 0);
ALTER TABLE operational_funds ADD COLUMN opening_cap_cents INTEGER
  CHECK (opening_cap_cents IS NULL OR opening_cap_cents >= 0);

-- Snapshot the rule used to enter each recorded period. Older versions
-- retained no policy history. The existing configuration is the baseline.
ALTER TABLE operational_fund_allocation_history ADD COLUMN rollover_policy TEXT;
UPDATE operational_fund_allocation_history AS h
SET rollover_policy = (
  SELECT json_object('rolloverMode', rollover_mode, 'rolloverCapCents', rollover_cap_cents)
  FROM operational_funds WHERE id = h.fund_id AND fund_type = 'operating'
);
