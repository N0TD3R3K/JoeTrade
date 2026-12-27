-- Self-maintained company API token metadata (replaces JoeAuth for company API access).
ALTER TABLE bank_service_credentials
  ADD COLUMN description TEXT NOT NULL DEFAULT '';

ALTER TABLE bank_service_credentials
  ADD COLUMN rotated_from_id TEXT REFERENCES bank_service_credentials(id);

ALTER TABLE bank_service_credentials
  ADD COLUMN revoked_at INTEGER;

ALTER TABLE bank_service_credentials
  ADD COLUMN revoked_by TEXT;

ALTER TABLE bank_service_credentials
  ADD COLUMN usage_count INTEGER NOT NULL DEFAULT 0 CHECK (typeof(usage_count) = 'integer' AND usage_count >= 0);
