CREATE TABLE bank_company_app_grants(
 id TEXT PRIMARY KEY,company_id TEXT NOT NULL REFERENCES economy_companies(id),source_client_id TEXT NOT NULL,granted_by TEXT NOT NULL REFERENCES bank_customers(id),
 scopes_json TEXT NOT NULL CHECK(json_valid(scopes_json)),maximum_transfer_cents INTEGER NOT NULL CHECK(maximum_transfer_cents>=0),daily_budget_cents INTEGER NOT NULL CHECK(daily_budget_cents>=maximum_transfer_cents),
 expires_at INTEGER NOT NULL,created_at INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN ('active','revoked')),terms_hash TEXT NOT NULL,CHECK(expires_at>created_at)
);
CREATE UNIQUE INDEX company_app_active_grant ON bank_company_app_grants(company_id,source_client_id,granted_by) WHERE state='active';
CREATE TRIGGER app_grant_terms_immutable BEFORE UPDATE ON bank_company_app_grants WHEN NEW.id IS NOT OLD.id OR NEW.company_id IS NOT OLD.company_id OR NEW.source_client_id IS NOT OLD.source_client_id OR NEW.granted_by IS NOT OLD.granted_by OR NEW.scopes_json IS NOT OLD.scopes_json OR NEW.maximum_transfer_cents IS NOT OLD.maximum_transfer_cents OR NEW.daily_budget_cents IS NOT OLD.daily_budget_cents OR NEW.expires_at IS NOT OLD.expires_at OR NEW.created_at IS NOT OLD.created_at OR NEW.terms_hash IS NOT OLD.terms_hash OR OLD.state!='active' OR NEW.state!='revoked' BEGIN SELECT RAISE(ABORT,'APP_GRANT_TERMS_IMMUTABLE'); END;
CREATE TABLE bank_company_app_spending(
 id TEXT PRIMARY KEY,grant_id TEXT NOT NULL REFERENCES bank_company_app_grants(id),amount_cents INTEGER NOT NULL CHECK(amount_cents>0),day_key TEXT NOT NULL,occurred_at INTEGER NOT NULL,ledger_id TEXT NOT NULL UNIQUE REFERENCES ledger_transactions(id)
);
CREATE INDEX app_daily_spending ON bank_company_app_spending(grant_id,day_key);
CREATE TRIGGER app_spending_budget BEFORE INSERT ON bank_company_app_spending BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM bank_company_app_grants g WHERE g.id=NEW.grant_id AND g.state='active' AND g.expires_at>NEW.occurred_at AND NEW.amount_cents<=g.maximum_transfer_cents
 AND COALESCE((SELECT SUM(amount_cents) FROM bank_company_app_spending WHERE grant_id=g.id AND day_key=NEW.day_key),0)+NEW.amount_cents<=g.daily_budget_cents)
 THEN RAISE(ABORT,'APP_BUDGET_EXCEEDED') END;
END;
CREATE TRIGGER app_spending_no_update BEFORE UPDATE ON bank_company_app_spending BEGIN SELECT RAISE(ABORT,'APP_SPENDING_IMMUTABLE'); END;
CREATE TRIGGER app_spending_no_delete BEFORE DELETE ON bank_company_app_spending BEGIN SELECT RAISE(ABORT,'APP_SPENDING_IMMUTABLE'); END;
CREATE TABLE bank_company_app_transfers(
 id TEXT PRIMARY KEY,grant_id TEXT NOT NULL REFERENCES bank_company_app_grants(id),company_id TEXT NOT NULL REFERENCES economy_companies(id),
 recipient_kind TEXT NOT NULL CHECK(recipient_kind IN ('member','company','bank')),recipient_id TEXT NOT NULL,amount_cents INTEGER NOT NULL CHECK(amount_cents>0),reference TEXT NOT NULL,description TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('posted','bank_review','refunded')),ledger_id TEXT NOT NULL UNIQUE REFERENCES ledger_transactions(id),commitment_id TEXT UNIQUE REFERENCES bank_program_commitments(id),created_at INTEGER NOT NULL,
 refund_ledger_id TEXT UNIQUE REFERENCES ledger_transactions(id)
);
CREATE INDEX app_transfers_company ON bank_company_app_transfers(company_id,created_at DESC,id);
CREATE TABLE bank_api_checkouts(id TEXT PRIMARY KEY,company_id TEXT NOT NULL REFERENCES economy_companies(id),source_client_id TEXT NOT NULL,product_id TEXT NOT NULL REFERENCES company_plan_versions(id),created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN ('open','accepted','canceled')),authorization_id TEXT UNIQUE REFERENCES checkout_authorizations(id));
ALTER TABLE checkout_authorizations ADD COLUMN api_checkout_id TEXT REFERENCES bank_api_checkouts(id);
CREATE UNIQUE INDEX checkout_api_link ON checkout_authorizations(api_checkout_id) WHERE api_checkout_id IS NOT NULL;
