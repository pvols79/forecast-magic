-- NULL preserves read-only access for all existing grants.
ALTER TABLE oauth_grants ADD COLUMN checkpoint_admin TEXT;
-- Keep attribution on the immutable checkpoint after grant cleanup.
ALTER TABLE forecast_validations ADD COLUMN approved_by TEXT;
ALTER TABLE forecast_validations ADD COLUMN oauth_grant_id TEXT;
