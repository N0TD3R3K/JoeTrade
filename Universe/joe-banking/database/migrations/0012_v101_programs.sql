-- Installation is inert: activation and capital issuance are explicit commands.
CREATE TABLE bank_release_runtime(singleton INTEGER PRIMARY KEY CHECK(singleton=1),policy_id TEXT REFERENCES bank_release_policies(id));
INSERT INTO bank_release_runtime(singleton) VALUES(1);
ALTER TABLE bank_credit_contracts ADD COLUMN interest_due_cents INTEGER NOT NULL DEFAULT 0 CHECK(interest_due_cents>=0);
ALTER TABLE bank_credit_contracts ADD COLUMN fee_due_cents INTEGER NOT NULL DEFAULT 0 CHECK(fee_due_cents BETWEEN 0 AND 1000);
ALTER TABLE bank_credit_contracts ADD COLUMN checkpoint_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bank_credit_contracts ADD COLUMN remainder_units INTEGER NOT NULL DEFAULT 0 CHECK(remainder_units BETWEEN 0 AND 604799999999);
CREATE TABLE bank_credit_payments(
 id TEXT PRIMARY KEY,contract_id TEXT NOT NULL REFERENCES bank_credit_contracts(id),paid_at INTEGER NOT NULL,
 principal_cents INTEGER NOT NULL CHECK(principal_cents>=0),interest_cents INTEGER NOT NULL CHECK(interest_cents>=0),fee_cents INTEGER NOT NULL CHECK(fee_cents>=0),
 ledger_id TEXT NOT NULL UNIQUE REFERENCES ledger_transactions(id)
);
CREATE INDEX credit_payment_evidence ON bank_credit_payments(contract_id,paid_at);
CREATE TRIGGER credit_payment_no_update BEFORE UPDATE ON bank_credit_payments BEGIN SELECT RAISE(ABORT,'PAYMENT_IMMUTABLE'); END;
CREATE TRIGGER credit_payment_no_delete BEFORE DELETE ON bank_credit_payments BEGIN SELECT RAISE(ABORT,'PAYMENT_IMMUTABLE'); END;
ALTER TABLE bank_savings_contracts ADD COLUMN funded_until INTEGER;
ALTER TABLE bank_savings_contracts ADD COLUMN earned_cents INTEGER NOT NULL DEFAULT 0 CHECK(earned_cents>=0);
ALTER TABLE bank_savings_contracts ADD COLUMN accrual_from INTEGER;
ALTER TABLE bank_savings_accruals ADD COLUMN evidence_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(evidence_json));
CREATE UNIQUE INDEX one_active_demand ON bank_savings_contracts(customer_id) WHERE kind='demand' AND state='active';
CREATE TABLE bank_release_notices(
 id TEXT PRIMARY KEY,customer_id TEXT NOT NULL REFERENCES bank_customers(id),kind TEXT NOT NULL,reference TEXT NOT NULL,
 message TEXT NOT NULL,created_at INTEGER NOT NULL,UNIQUE(customer_id,kind,reference)
);
CREATE INDEX release_notices_owner ON bank_release_notices(customer_id,created_at DESC);
CREATE TABLE bank_fixed_plan_replacements(
 old_plan_id TEXT PRIMARY KEY REFERENCES company_plan_versions(id),new_plan_id TEXT NOT NULL REFERENCES company_plan_versions(id),created_at INTEGER NOT NULL,operation_id TEXT NOT NULL UNIQUE
);
CREATE TABLE bank_billing_replacement_notifications(subscription_id TEXT PRIMARY KEY REFERENCES company_subscriptions(id),old_plan_id TEXT NOT NULL,new_plan_id TEXT NOT NULL,customer_id TEXT NOT NULL,delivered INTEGER NOT NULL DEFAULT 0 CHECK(delivered IN (0,1)));
ALTER TABLE company_subscriptions ADD COLUMN paid_through INTEGER;

-- Cash owed to existing programs is protected even from older spending paths.
-- Consuming/releasing an operation's own commitment must share the posting batch.
CREATE TRIGGER release_protected_cash BEFORE UPDATE OF state ON ledger_transactions WHEN NEW.state='posted' BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM ledger_lines l JOIN bank_accounts a ON a.id=l.account_id JOIN bank_savings_contracts s ON s.account_id=a.id
 WHERE l.transaction_id=NEW.id GROUP BY a.id HAVING a.posted_cents+SUM(l.amount_cents)<0)
 THEN RAISE(ABORT,'INSUFFICIENT_SAVINGS_PRINCIPAL') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM ledger_lines l JOIN account_balances a ON a.id=l.account_id
 WHERE l.transaction_id=NEW.id AND a.id='economy-reserve' GROUP BY a.id
 HAVING SUM(l.amount_cents)<0 AND a.available_cents+SUM(l.amount_cents)<
 (SELECT amount_cents FROM unallocated_bank_receipts)+(SELECT amount_cents FROM contested_fine_cash)
 +COALESCE((SELECT SUM(amount_cents) FROM bank_cash_commitments WHERE state='active'),0)
 +COALESCE((SELECT SUM(remaining_cents) FROM bank_program_commitments WHERE state='reserved'),0))
 THEN RAISE(ABORT,'INSUFFICIENT_PROTECTED_PROGRAM_CASH') END;
 SELECT CASE WHEN NEW.transaction_type IN ('economy_loan_disbursement','economy_v101_credit_disbursement')
 AND (SELECT policy_id FROM bank_release_runtime WHERE singleton=1) IS NOT NULL
 AND EXISTS(SELECT 1 FROM ledger_lines l JOIN account_balances a ON a.id=l.account_id WHERE l.transaction_id=NEW.id AND a.id='economy-reserve'
 GROUP BY a.id HAVING a.available_cents+SUM(l.amount_cents)<45000000+
 (SELECT amount_cents FROM unallocated_bank_receipts)+(SELECT amount_cents FROM contested_fine_cash)
 +COALESCE((SELECT SUM(amount_cents) FROM bank_cash_commitments WHERE state='active'),0)
 +COALESCE((SELECT SUM(remaining_cents) FROM bank_program_commitments WHERE state='reserved'),0))
 THEN RAISE(ABORT,'INSUFFICIENT_RESERVE_FLOOR') END;
END;

-- Immutable accrual evidence survives top-ups and rate checkpoints.
CREATE TABLE bank_savings_checkpoints(id TEXT PRIMARY KEY,contract_id TEXT NOT NULL REFERENCES bank_savings_contracts(id),from_at INTEGER NOT NULL,to_at INTEGER NOT NULL CHECK(to_at>from_at),principal_cents INTEGER NOT NULL CHECK(principal_cents>=0),segments_json TEXT NOT NULL CHECK(json_valid(segments_json)),earned_cents INTEGER NOT NULL CHECK(earned_cents>=0),remainder_before INTEGER NOT NULL,remainder_after INTEGER NOT NULL,UNIQUE(contract_id,from_at));
CREATE TRIGGER savings_checkpoint_no_update BEFORE UPDATE ON bank_savings_checkpoints BEGIN SELECT RAISE(ABORT,'SAVINGS_CHECKPOINT_IMMUTABLE'); END;
CREATE TRIGGER savings_checkpoint_no_delete BEFORE DELETE ON bank_savings_checkpoints BEGIN SELECT RAISE(ABORT,'SAVINGS_CHECKPOINT_IMMUTABLE'); END;
