ALTER TABLE operational_funds ADD COLUMN predictive_planning INTEGER NOT NULL DEFAULT 0 CHECK (predictive_planning IN (0,1));
