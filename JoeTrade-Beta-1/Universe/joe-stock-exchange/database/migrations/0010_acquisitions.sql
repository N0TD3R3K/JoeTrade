-- Quotes and consents only; no cash or ownership migration.
CREATE TABLE company_acquisition_quotes (
 id TEXT PRIMARY KEY, asset_id TEXT NOT NULL REFERENCES assets(id), proposer_id TEXT NOT NULL REFERENCES users(id),
 buyer_id TEXT NOT NULL REFERENCES users(id), snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json)),
 terms_hash TEXT NOT NULL, rule_id TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('quoted','complete','cancelled')), settlement_operation TEXT UNIQUE
);
CREATE TABLE company_acquisition_consents (
 quote_id TEXT NOT NULL REFERENCES company_acquisition_quotes(id), user_id TEXT NOT NULL REFERENCES users(id),
 terms_hash TEXT NOT NULL, accepted_at INTEGER NOT NULL, PRIMARY KEY(quote_id,user_id)
);
