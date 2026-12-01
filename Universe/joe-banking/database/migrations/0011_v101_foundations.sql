-- 1.0.1-beta foundations only. No policies, accounts, grants or money are seeded.
CREATE TABLE bank_release_policies (
 id TEXT PRIMARY KEY, release_version TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0),
 state TEXT NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','approved','retired')),
 rules_json TEXT NOT NULL CHECK(json_valid(rules_json)), approved_by TEXT REFERENCES bank_customers(id), approved_at INTEGER,
 UNIQUE(release_version,version), CHECK(state='draft' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);
CREATE TRIGGER release_policy_terms_immutable BEFORE UPDATE ON bank_release_policies
 WHEN NEW.id IS NOT OLD.id OR NEW.release_version IS NOT OLD.release_version OR NEW.version IS NOT OLD.version
 OR NEW.rules_json IS NOT OLD.rules_json OR OLD.state='retired'
 BEGIN SELECT RAISE(ABORT,'POLICY_TERMS_IMMUTABLE'); END;

CREATE TABLE bank_reserve_capital_events (
 id TEXT PRIMARY KEY, operation_key TEXT NOT NULL UNIQUE, policy_id TEXT NOT NULL REFERENCES bank_release_policies(id),
 prior_capital_cents INTEGER NOT NULL CHECK(typeof(prior_capital_cents)='integer' AND prior_capital_cents>=0),
 amount_cents INTEGER NOT NULL CHECK(typeof(amount_cents)='integer' AND amount_cents>0),
 target_capital_cents INTEGER NOT NULL CHECK(typeof(target_capital_cents)='integer' AND target_capital_cents=prior_capital_cents+amount_cents),
 ledger_id TEXT NOT NULL UNIQUE REFERENCES ledger_transactions(id), created_at INTEGER NOT NULL DEFAULT(unixepoch()),
 UNIQUE(target_capital_cents)
);
CREATE TRIGGER reserve_capital_proof BEFORE INSERT ON bank_reserve_capital_events BEGIN
 SELECT CASE WHEN NEW.prior_capital_cents!=COALESCE((SELECT MAX(target_capital_cents) FROM bank_reserve_capital_events),(SELECT initial_cents FROM bank_reserve_initializations WHERE singleton=1),0)
 OR NOT EXISTS(SELECT 1 FROM bank_release_policies WHERE id=NEW.policy_id AND state='approved')
 OR NOT EXISTS(SELECT 1 FROM ledger_transactions t JOIN ledger_lines l ON l.transaction_id=t.id WHERE t.id=NEW.ledger_id AND t.state='posted' AND l.account_id='economy-reserve' GROUP BY t.id HAVING SUM(l.amount_cents)=NEW.amount_cents)
 OR NOT EXISTS(SELECT 1 FROM ledger_lines WHERE transaction_id=NEW.ledger_id AND account_id='economy-issuance' AND amount_cents=-NEW.amount_cents)
 THEN RAISE(ABORT,'CAPITAL_PROOF_REQUIRED') END;
END;
CREATE TRIGGER reserve_capital_no_update BEFORE UPDATE ON bank_reserve_capital_events BEGIN SELECT RAISE(ABORT,'CAPITAL_EVENT_IMMUTABLE'); END;
CREATE TRIGGER reserve_capital_no_delete BEFORE DELETE ON bank_reserve_capital_events BEGIN SELECT RAISE(ABORT,'CAPITAL_EVENT_IMMUTABLE'); END;

CREATE TABLE bank_program_commitments (
 id TEXT PRIMARY KEY, policy_id TEXT NOT NULL REFERENCES bank_release_policies(id),
 kind TEXT NOT NULL CHECK(kind IN ('member_offer','company_offer','deposit_interest','other')),
 source_reference TEXT NOT NULL UNIQUE, original_cents INTEGER NOT NULL CHECK(typeof(original_cents)='integer' AND original_cents>0),
 remaining_cents INTEGER NOT NULL CHECK(typeof(remaining_cents)='integer' AND remaining_cents BETWEEN 0 AND original_cents),
 state TEXT NOT NULL CHECK(state IN ('reserved','consumed','released')), expires_at INTEGER, created_at INTEGER NOT NULL DEFAULT(unixepoch()),
 CHECK((state='reserved' AND remaining_cents>0) OR (state!='reserved' AND remaining_cents=0))
);
CREATE INDEX cash_commitments_due ON bank_program_commitments(state,expires_at);
CREATE TRIGGER cash_commitment_no_delete BEFORE DELETE ON bank_program_commitments BEGIN SELECT RAISE(ABORT,'COMMITMENT_IMMUTABLE'); END;
CREATE TRIGGER cash_commitment_transition BEFORE UPDATE ON bank_program_commitments
 WHEN OLD.state!='reserved' OR NEW.id IS NOT OLD.id OR NEW.policy_id IS NOT OLD.policy_id OR NEW.kind IS NOT OLD.kind
 OR NEW.source_reference IS NOT OLD.source_reference OR NEW.original_cents IS NOT OLD.original_cents
 OR NEW.created_at IS NOT OLD.created_at OR NEW.expires_at IS NOT OLD.expires_at OR NEW.remaining_cents>OLD.remaining_cents
 BEGIN SELECT RAISE(ABORT,'COMMITMENT_CONFLICT'); END;

CREATE TABLE bank_credit_applications (
 id TEXT PRIMARY KEY, borrower_kind TEXT NOT NULL CHECK(borrower_kind IN ('member','company')),
 customer_id TEXT REFERENCES bank_customers(id), company_id TEXT REFERENCES economy_companies(id),
 requested_by TEXT NOT NULL REFERENCES bank_customers(id), principal_cents INTEGER NOT NULL CHECK(typeof(principal_cents)='integer' AND principal_cents>0),
 term_weeks INTEGER NOT NULL CHECK(term_weeks IN (2,4)), purpose TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('submitted','under_review','offered','declined','withdrawn','expired')),
 created_at INTEGER NOT NULL DEFAULT(unixepoch()),
 CHECK((borrower_kind='member' AND customer_id IS NOT NULL AND company_id IS NULL) OR (borrower_kind='company' AND company_id IS NOT NULL AND customer_id IS NULL))
);
CREATE INDEX credit_applications_member ON bank_credit_applications(customer_id,state);
CREATE INDEX credit_applications_company ON bank_credit_applications(company_id,state);
CREATE TRIGGER credit_application_identity BEFORE UPDATE ON bank_credit_applications
 WHEN NEW.id IS NOT OLD.id OR NEW.borrower_kind IS NOT OLD.borrower_kind OR NEW.customer_id IS NOT OLD.customer_id
 OR NEW.company_id IS NOT OLD.company_id OR NEW.requested_by IS NOT OLD.requested_by OR NEW.principal_cents IS NOT OLD.principal_cents
 OR NEW.term_weeks IS NOT OLD.term_weeks OR NEW.purpose IS NOT OLD.purpose OR NEW.created_at IS NOT OLD.created_at
 BEGIN SELECT RAISE(ABORT,'BORROWER_TERMS_IMMUTABLE'); END;
CREATE TABLE bank_credit_offers (
 id TEXT PRIMARY KEY, application_id TEXT NOT NULL REFERENCES bank_credit_applications(id),
 policy_id TEXT NOT NULL REFERENCES bank_release_policies(id), commitment_id TEXT NOT NULL UNIQUE REFERENCES bank_program_commitments(id),
 terms_json TEXT NOT NULL CHECK(json_valid(terms_json)), terms_hash TEXT NOT NULL,
 principal_cents INTEGER NOT NULL CHECK(typeof(principal_cents)='integer' AND principal_cents>0),
 expires_at INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('offered','accepted','declined','withdrawn','expired')),
 created_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE INDEX credit_offers_due ON bank_credit_offers(state,expires_at);
CREATE TRIGGER credit_offer_terms_immutable BEFORE UPDATE ON bank_credit_offers
 WHEN NEW.id IS NOT OLD.id OR NEW.application_id IS NOT OLD.application_id OR NEW.policy_id IS NOT OLD.policy_id
 OR NEW.commitment_id IS NOT OLD.commitment_id OR NEW.terms_json IS NOT OLD.terms_json OR NEW.terms_hash IS NOT OLD.terms_hash
 OR NEW.principal_cents IS NOT OLD.principal_cents OR NEW.expires_at IS NOT OLD.expires_at OR NEW.created_at IS NOT OLD.created_at OR OLD.state!='offered'
 BEGIN SELECT RAISE(ABORT,'CREDIT_TERMS_IMMUTABLE'); END;
CREATE TABLE bank_credit_contracts (
 id TEXT PRIMARY KEY, offer_id TEXT UNIQUE REFERENCES bank_credit_offers(id), legacy_contract_id TEXT UNIQUE REFERENCES bank_loan_contracts(id),
 borrower_kind TEXT NOT NULL CHECK(borrower_kind IN ('member','company')),
 customer_id TEXT REFERENCES bank_customers(id), company_id TEXT REFERENCES economy_companies(id),
 state TEXT NOT NULL CHECK(state IN ('active','in_grace','overdue','restructured','repaid','written_off')),
 accepted_terms_hash TEXT NOT NULL, accepted_at INTEGER NOT NULL,
 principal_outstanding_cents INTEGER NOT NULL CHECK(typeof(principal_outstanding_cents)='integer' AND principal_outstanding_cents>=0),
 receivable_account_id TEXT NOT NULL UNIQUE REFERENCES bank_accounts(id), obligation_account_id TEXT NOT NULL UNIQUE REFERENCES bank_accounts(id),
 disbursement_ledger_id TEXT NOT NULL UNIQUE REFERENCES ledger_transactions(id),
 CHECK((offer_id IS NULL)!=(legacy_contract_id IS NULL)),
 CHECK((borrower_kind='member' AND customer_id IS NOT NULL AND company_id IS NULL) OR (borrower_kind='company' AND company_id IS NOT NULL AND customer_id IS NULL))
);
CREATE VIEW v101_credit_exposure AS
 SELECT 'member' AS borrower_kind,o.customer_id AS borrower_id,l.principal_outstanding_cents,l.id AS contract_id,'legacy' AS source
 FROM bank_loan_contracts l JOIN bank_loan_offers o ON o.id=l.offer_id
 WHERE l.state='active' AND NOT EXISTS(SELECT 1 FROM bank_credit_contracts n WHERE n.legacy_contract_id=l.id)
 UNION ALL
 SELECT borrower_kind,COALESCE(customer_id,company_id),principal_outstanding_cents,id,'v101'
 FROM bank_credit_contracts WHERE state IN ('active','in_grace','overdue','restructured');
CREATE TRIGGER credit_contract_identity BEFORE UPDATE ON bank_credit_contracts
 WHEN NEW.id IS NOT OLD.id OR NEW.offer_id IS NOT OLD.offer_id OR NEW.legacy_contract_id IS NOT OLD.legacy_contract_id
 OR NEW.borrower_kind IS NOT OLD.borrower_kind OR NEW.customer_id IS NOT OLD.customer_id OR NEW.company_id IS NOT OLD.company_id
 OR NEW.accepted_terms_hash IS NOT OLD.accepted_terms_hash OR NEW.accepted_at IS NOT OLD.accepted_at
 OR NEW.receivable_account_id IS NOT OLD.receivable_account_id OR NEW.obligation_account_id IS NOT OLD.obligation_account_id
 OR NEW.disbursement_ledger_id IS NOT OLD.disbursement_ledger_id
 BEGIN SELECT RAISE(ABORT,'CREDIT_CONTRACT_IMMUTABLE'); END;

CREATE TABLE bank_credit_installments (
 contract_id TEXT NOT NULL REFERENCES bank_credit_contracts(id), installment_number INTEGER NOT NULL CHECK(installment_number>0),
 due_at INTEGER NOT NULL, principal_cents INTEGER NOT NULL CHECK(typeof(principal_cents)='integer' AND principal_cents>0),
 principal_paid_cents INTEGER NOT NULL DEFAULT 0 CHECK(typeof(principal_paid_cents)='integer' AND principal_paid_cents BETWEEN 0 AND principal_cents),
 PRIMARY KEY(contract_id,installment_number)
);
CREATE INDEX credit_installments_due ON bank_credit_installments(due_at,contract_id);
CREATE TABLE bank_credit_late_assessments (
 contract_id TEXT PRIMARY KEY REFERENCES bank_credit_contracts(id), cutoff_at INTEGER NOT NULL,
 overdue_principal_cents INTEGER NOT NULL CHECK(typeof(overdue_principal_cents)='integer' AND overdue_principal_cents>0),
 fee_cents INTEGER NOT NULL CHECK(typeof(fee_cents)='integer' AND fee_cents BETWEEN 0 AND 1000),
 evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)), created_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE TRIGGER credit_late_no_update BEFORE UPDATE ON bank_credit_late_assessments BEGIN SELECT RAISE(ABORT,'LATE_ASSESSMENT_IMMUTABLE'); END;
CREATE TRIGGER credit_late_no_delete BEFORE DELETE ON bank_credit_late_assessments BEGIN SELECT RAISE(ABORT,'LATE_ASSESSMENT_IMMUTABLE'); END;

CREATE TABLE bank_savings_contracts (
 id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES bank_customers(id), policy_id TEXT NOT NULL REFERENCES bank_release_policies(id),
 kind TEXT NOT NULL CHECK(kind IN ('demand','fixed')), state TEXT NOT NULL CHECK(state IN ('active','matured','redeemed','funding_returned')),
 account_id TEXT NOT NULL UNIQUE REFERENCES bank_accounts(id), principal_cents INTEGER NOT NULL CHECK(typeof(principal_cents)='integer' AND principal_cents>=0),
 weekly_rate_ppm INTEGER CHECK(weekly_rate_ppm IS NULL OR (typeof(weekly_rate_ppm)='integer' AND weekly_rate_ppm>0)),
 term_weeks INTEGER CHECK(term_weeks IS NULL OR term_weeks IN (2,4,8)),
 terms_json TEXT NOT NULL CHECK(json_valid(terms_json)), terms_hash TEXT NOT NULL,
 accepted_at INTEGER NOT NULL, maturity_at INTEGER, checkpoint_at INTEGER NOT NULL,
 remainder_units INTEGER NOT NULL DEFAULT 0 CHECK(typeof(remainder_units)='integer' AND remainder_units BETWEEN 0 AND 604799999999),
 commitment_id TEXT NOT NULL REFERENCES bank_program_commitments(id),
 CHECK((kind='demand' AND term_weeks IS NULL AND weekly_rate_ppm IS NULL AND maturity_at IS NULL) OR
       (kind='fixed' AND term_weeks IS NOT NULL AND weekly_rate_ppm IS NOT NULL AND maturity_at>accepted_at))
);
CREATE INDEX savings_due ON bank_savings_contracts(state,maturity_at,checkpoint_at);
CREATE TRIGGER savings_terms_immutable BEFORE UPDATE ON bank_savings_contracts
 WHEN NEW.id IS NOT OLD.id OR NEW.customer_id IS NOT OLD.customer_id OR NEW.policy_id IS NOT OLD.policy_id
 OR NEW.kind IS NOT OLD.kind OR NEW.account_id IS NOT OLD.account_id OR NEW.weekly_rate_ppm IS NOT OLD.weekly_rate_ppm
 OR NEW.term_weeks IS NOT OLD.term_weeks OR NEW.terms_json IS NOT OLD.terms_json OR NEW.terms_hash IS NOT OLD.terms_hash
 OR NEW.accepted_at IS NOT OLD.accepted_at OR NEW.maturity_at IS NOT OLD.maturity_at OR NEW.checkpoint_at<OLD.checkpoint_at
 OR (OLD.kind='fixed' AND NEW.state='active' AND NEW.principal_cents IS NOT OLD.principal_cents)
 OR OLD.state!='active'
 BEGIN SELECT RAISE(ABORT,'SAVINGS_TERMS_IMMUTABLE'); END;
CREATE TABLE bank_savings_accruals (
 id TEXT PRIMARY KEY, contract_id TEXT NOT NULL REFERENCES bank_savings_contracts(id),
 from_at INTEGER NOT NULL, to_at INTEGER NOT NULL CHECK(to_at>from_at), rate_version INTEGER NOT NULL,
 earned_cents INTEGER NOT NULL CHECK(typeof(earned_cents)='integer' AND earned_cents>=0),
 remainder_units INTEGER NOT NULL CHECK(typeof(remainder_units)='integer' AND remainder_units BETWEEN 0 AND 604799999999),
 ledger_id TEXT UNIQUE REFERENCES ledger_transactions(id), UNIQUE(contract_id,from_at,to_at),
 CHECK(earned_cents=0 OR ledger_id IS NOT NULL)
);
CREATE TRIGGER savings_accrual_posted_proof BEFORE INSERT ON bank_savings_accruals WHEN NEW.earned_cents>0 BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM ledger_transactions t JOIN ledger_lines l ON l.transaction_id=t.id JOIN bank_savings_contracts s ON s.id=NEW.contract_id
 WHERE t.id=NEW.ledger_id AND t.state='posted' AND l.account_id=s.account_id GROUP BY t.id HAVING SUM(l.amount_cents)=NEW.earned_cents)
 OR NOT EXISTS(SELECT 1 FROM ledger_lines WHERE transaction_id=NEW.ledger_id AND account_id='economy-reserve' AND amount_cents=-NEW.earned_cents)
 THEN RAISE(ABORT,'ACCRUAL_POSTED_PROOF_REQUIRED') END;
END;
CREATE TRIGGER savings_accrual_no_update BEFORE UPDATE ON bank_savings_accruals BEGIN SELECT RAISE(ABORT,'ACCRUAL_IMMUTABLE'); END;
CREATE TRIGGER savings_accrual_no_overlap BEFORE INSERT ON bank_savings_accruals BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM bank_savings_accruals WHERE contract_id=NEW.contract_id AND from_at<NEW.to_at AND to_at>NEW.from_at)
 THEN RAISE(ABORT,'ACCRUAL_INTERVAL_OVERLAP') END;
END;
CREATE TRIGGER savings_accrual_no_delete BEFORE DELETE ON bank_savings_accruals BEGIN SELECT RAISE(ABORT,'ACCRUAL_IMMUTABLE'); END;

CREATE TABLE bank_company_admissions (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL UNIQUE REFERENCES economy_companies(id), exchange_offering_id TEXT NOT NULL UNIQUE,
 state TEXT NOT NULL CHECK(state IN ('reserved','publishing','public','canceled','recovery')),
 cash_snapshot_cents INTEGER NOT NULL CHECK(typeof(cash_snapshot_cents)='integer' AND cash_snapshot_cents>=500000),
 lock_cents INTEGER NOT NULL CHECK(lock_cents=100000), terms_hash TEXT NOT NULL,
 lock_ledger_id TEXT UNIQUE REFERENCES ledger_transactions(id), created_at INTEGER NOT NULL DEFAULT(unixepoch())
);

CREATE TABLE bank_contacts (
 id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id TEXT NOT NULL REFERENCES bank_customers(id),
 recipient_type TEXT NOT NULL CHECK(recipient_type IN ('member','company','bank')),
 recipient_id TEXT NOT NULL, nickname TEXT NOT NULL DEFAULT '' CHECK(length(nickname)<=80),
 created_at INTEGER NOT NULL DEFAULT(unixepoch()), updated_at INTEGER NOT NULL DEFAULT(unixepoch()),
 UNIQUE(owner_id,recipient_type,recipient_id)
);
CREATE INDEX bank_contacts_owner ON bank_contacts(owner_id,id DESC);
CREATE TRIGGER contact_identity_immutable BEFORE UPDATE ON bank_contacts
 WHEN NEW.id IS NOT OLD.id OR NEW.owner_id IS NOT OLD.owner_id OR NEW.recipient_type IS NOT OLD.recipient_type
 OR NEW.recipient_id IS NOT OLD.recipient_id OR NEW.created_at IS NOT OLD.created_at
 BEGIN SELECT RAISE(ABORT,'CONTACT_IDENTITY_IMMUTABLE'); END;
