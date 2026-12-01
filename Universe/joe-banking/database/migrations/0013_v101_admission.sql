-- Retain canceled admission history while permitting a fresh owner application.
ALTER TABLE bank_company_admissions RENAME TO bank_company_admissions_stage1;
CREATE TABLE bank_company_admissions(
 id TEXT PRIMARY KEY,company_id TEXT NOT NULL REFERENCES economy_companies(id),exchange_offering_id TEXT NOT NULL UNIQUE,
 state TEXT NOT NULL CHECK(state IN ('reserved','publishing','public','canceled','recovery')),
 cash_snapshot_cents INTEGER NOT NULL CHECK(cash_snapshot_cents>=500000),lock_cents INTEGER NOT NULL CHECK(lock_cents=100000),terms_hash TEXT NOT NULL,
 lock_ledger_id TEXT UNIQUE REFERENCES ledger_transactions(id),created_at INTEGER NOT NULL,
 owner_id TEXT REFERENCES bank_customers(id),terms_json TEXT CHECK(terms_json IS NULL OR json_valid(terms_json)),exchange_asset_id TEXT UNIQUE
);
INSERT INTO bank_company_admissions(id,company_id,exchange_offering_id,state,cash_snapshot_cents,lock_cents,terms_hash,lock_ledger_id,created_at)
 SELECT id,company_id,exchange_offering_id,state,cash_snapshot_cents,lock_cents,terms_hash,lock_ledger_id,created_at FROM bank_company_admissions_stage1;
DROP TABLE bank_company_admissions_stage1;
CREATE UNIQUE INDEX active_company_admission ON bank_company_admissions(company_id) WHERE state!='canceled';
CREATE TABLE bank_admission_cancellations(
 admission_id TEXT PRIMARY KEY REFERENCES bank_company_admissions(id),
 ledger_id TEXT NOT NULL UNIQUE REFERENCES ledger_transactions(id) DEFERRABLE INITIALLY DEFERRED,
 actor_id TEXT NOT NULL REFERENCES bank_customers(id),created_at INTEGER NOT NULL
);
CREATE TABLE bank_primary_receipts(
 operation_id TEXT PRIMARY KEY REFERENCES exchange_operations(id),admission_id TEXT NOT NULL REFERENCES bank_company_admissions(id),buyer_id TEXT NOT NULL REFERENCES bank_customers(id),
 quantity INTEGER NOT NULL CHECK(typeof(quantity)='integer' AND quantity>0),price_cents INTEGER NOT NULL CHECK(typeof(price_cents)='integer' AND price_cents>=500),
 net_cents INTEGER NOT NULL CHECK(typeof(net_cents)='integer' AND net_cents>0),created_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE INDEX primary_receipts_supply ON bank_primary_receipts(admission_id);
CREATE TRIGGER primary_finite_supply BEFORE INSERT ON bank_primary_receipts BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM bank_company_admissions a WHERE a.id=NEW.admission_id AND a.state='public' AND a.owner_id!=NEW.buyer_id
 AND json_extract(a.terms_json,'$.initialPriceCents')<=NEW.price_cents
 AND COALESCE((SELECT SUM(quantity) FROM bank_primary_receipts WHERE admission_id=a.id),0)+NEW.quantity<=json_extract(a.terms_json,'$.publicShares'))
 THEN RAISE(ABORT,'PRIMARY_INVENTORY_CONFLICT') END;
END;
CREATE TRIGGER primary_receipts_immutable BEFORE UPDATE ON bank_primary_receipts BEGIN SELECT RAISE(ABORT,'PRIMARY_RECEIPT_IMMUTABLE'); END;
CREATE TRIGGER primary_receipts_no_delete BEFORE DELETE ON bank_primary_receipts BEGIN SELECT RAISE(ABORT,'PRIMARY_RECEIPT_IMMUTABLE'); END;
CREATE TRIGGER admission_terms_immutable BEFORE UPDATE ON bank_company_admissions WHEN
 NEW.id IS NOT OLD.id OR NEW.company_id IS NOT OLD.company_id OR NEW.exchange_offering_id IS NOT OLD.exchange_offering_id
 OR NEW.owner_id IS NOT OLD.owner_id OR NEW.terms_json IS NOT OLD.terms_json OR NEW.terms_hash IS NOT OLD.terms_hash
 OR NEW.cash_snapshot_cents IS NOT OLD.cash_snapshot_cents OR NEW.lock_cents IS NOT OLD.lock_cents OR NEW.lock_ledger_id IS NOT OLD.lock_ledger_id
 OR NEW.created_at IS NOT OLD.created_at OR OLD.state IN ('public','canceled')
 BEGIN SELECT RAISE(ABORT,'ADMISSION_TERMS_IMMUTABLE'); END;
DROP TRIGGER economy_validate_post;
CREATE TRIGGER economy_validate_post BEFORE UPDATE OF state ON ledger_transactions WHEN NEW.state='posted' BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM ledger_lines l JOIN economy_accounts e ON e.account_id=l.account_id JOIN account_balances a ON a.id=e.account_id
 WHERE l.transaction_id=NEW.id AND e.purpose IN ('bank_reserve','company_operating','company_capital','legacy_capital')
 GROUP BY a.id HAVING a.available_cents+SUM(l.amount_cents)<0) THEN RAISE(ABORT,'INSUFFICIENT_ECONOMY_FUNDS') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM ledger_lines l JOIN economy_accounts e ON e.account_id=l.account_id
 WHERE l.transaction_id=NEW.id AND e.purpose IN ('company_capital','legacy_capital') GROUP BY e.account_id
 HAVING SUM(l.amount_cents)<0 AND NOT (SUM(l.amount_cents)=-100000 AND EXISTS(
 SELECT 1 FROM bank_admission_cancellations x JOIN bank_company_admissions a ON a.id=x.admission_id JOIN ledger_lines original ON original.transaction_id=a.lock_ledger_id
 WHERE x.ledger_id=NEW.id AND x.actor_id=NEW.actor_id AND a.company_id=e.company_id AND a.state='canceled'
 AND NEW.transaction_type='economy_v101_admission_cancel' AND original.account_id=e.account_id AND original.amount_cents=100000
 ))) THEN RAISE(ABORT,'CAPITAL_LOCKED') END;
END;
