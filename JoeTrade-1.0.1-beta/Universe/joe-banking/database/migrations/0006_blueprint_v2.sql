-- Additive V2 workflows. No approvals, role grants, issuance or capital release.
CREATE TABLE rule_versions (
 id TEXT PRIMARY KEY, layer TEXT NOT NULL CHECK(layer IN ('JUTL','JUEP','Operational Regulations')),
 version INTEGER NOT NULL CHECK(version>0), title TEXT NOT NULL, content TEXT NOT NULL,
 terms_hash TEXT NOT NULL, config_json TEXT NOT NULL CHECK(json_valid(config_json)),
 state TEXT NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','approved','published','retired')),
 created_by TEXT NOT NULL, created_at INTEGER NOT NULL, approved_by TEXT, approved_at INTEGER,
 published_by TEXT, published_at INTEGER, effective_at INTEGER, public_location TEXT,
 supersedes_id TEXT REFERENCES rule_versions(id), UNIQUE(layer,version),
 CHECK(state NOT IN ('approved','published') OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)),
 CHECK(state!='published' OR (published_by IS NOT NULL AND published_at IS NOT NULL AND effective_at>=published_at AND public_location IS NOT NULL))
);
CREATE TRIGGER rule_terms_immutable BEFORE UPDATE ON rule_versions BEGIN
 SELECT CASE WHEN NEW.id IS NOT OLD.id OR NEW.layer IS NOT OLD.layer OR NEW.version IS NOT OLD.version
 OR NEW.title IS NOT OLD.title OR NEW.content IS NOT OLD.content OR NEW.terms_hash IS NOT OLD.terms_hash
 OR NEW.config_json IS NOT OLD.config_json OR NEW.created_by IS NOT OLD.created_by OR NEW.created_at IS NOT OLD.created_at
 OR NEW.supersedes_id IS NOT OLD.supersedes_id
 OR NOT ((OLD.state='draft' AND NEW.state='approved') OR (OLD.state='approved' AND NEW.state='published') OR (OLD.state='published' AND NEW.state='retired'))
 THEN RAISE(ABORT,'RULE_IMMUTABLE') END;
END;
CREATE TABLE governance_grants (
 actor_id TEXT NOT NULL REFERENCES bank_customers(id), permission TEXT NOT NULL,
 granted_by TEXT NOT NULL, granted_at INTEGER NOT NULL, evidence TEXT NOT NULL, revoked_at INTEGER,
 PRIMARY KEY(actor_id,permission)
);
CREATE TABLE governance_access_log (
 id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, resource_type TEXT NOT NULL, resource_id TEXT NOT NULL, accessed_at INTEGER NOT NULL
);
CREATE TABLE governance_conflicts (
 id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, company_id TEXT REFERENCES economy_companies(id),
 case_id TEXT, disclosure TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE company_work_agreements (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES economy_companies(id), employee_id TEXT NOT NULL REFERENCES bank_customers(id),
 source_type TEXT NOT NULL CHECK(source_type IN ('revenue','operating_capital')),
 amount_cents INTEGER NOT NULL CHECK(typeof(amount_cents)='integer' AND amount_cents>0 AND amount_cents<=1000000000000),
 starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, due_at INTEGER NOT NULL,
 description TEXT NOT NULL, terms_hash TEXT NOT NULL, rule_id TEXT NOT NULL REFERENCES rule_versions(id),
 offered_by TEXT NOT NULL, offered_at INTEGER NOT NULL, approved_by TEXT, approved_at INTEGER,
 accepted_at INTEGER, evidence TEXT, state TEXT NOT NULL CHECK(state IN ('offered','approved','accepted','paid','declined')),
 ledger_id TEXT UNIQUE REFERENCES ledger_transactions(id), CHECK(ends_at>starts_at AND due_at>=ends_at)
);
CREATE TABLE business_contracts (
 id TEXT PRIMARY KEY, buyer_company_id TEXT NOT NULL REFERENCES economy_companies(id), seller_company_id TEXT NOT NULL REFERENCES economy_companies(id),
 title TEXT NOT NULL, terms TEXT NOT NULL, terms_hash TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
 kind TEXT NOT NULL CHECK(kind IN ('one_time','milestone','subscription')), interval_days INTEGER,
 starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, milestones_json TEXT NOT NULL CHECK(json_valid(milestones_json)),
 offered_by TEXT NOT NULL, offered_at INTEGER NOT NULL, buyer_accepted_by TEXT, seller_accepted_by TEXT,
 approved_by TEXT, approval_evidence TEXT, approved_at INTEGER, state TEXT NOT NULL CHECK(state IN ('offered','active','terminated')),
 rule_id TEXT NOT NULL REFERENCES rule_versions(id), CHECK(buyer_company_id!=seller_company_id), CHECK(ends_at>starts_at)
);
CREATE TABLE business_invoices (
 id TEXT PRIMARY KEY, contract_id TEXT NOT NULL REFERENCES business_contracts(id), period_key TEXT NOT NULL,
 amount_cents INTEGER NOT NULL CHECK(amount_cents>0), due_at INTEGER NOT NULL, delivery_evidence TEXT NOT NULL,
 issued_by TEXT NOT NULL, issued_at INTEGER NOT NULL, accepted_by TEXT, accepted_at INTEGER,
 state TEXT NOT NULL CHECK(state IN ('issued','accepted','paid')), ledger_id TEXT UNIQUE REFERENCES ledger_transactions(id),
 UNIQUE(contract_id,period_key)
);
CREATE TABLE business_refunds (
 id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL UNIQUE REFERENCES business_invoices(id), amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
 approved_by TEXT NOT NULL, approved_at INTEGER NOT NULL, reason TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','paid')), ledger_id TEXT UNIQUE REFERENCES ledger_transactions(id)
);
CREATE TABLE bank_cash_commitments (
 id TEXT PRIMARY KEY, source_type TEXT NOT NULL CHECK(source_type IN ('fiscal_budget','fine_refund')),
 source_reference TEXT NOT NULL UNIQUE, amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
 state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','settled')), created_at INTEGER NOT NULL,
 settled_at INTEGER, ledger_id TEXT REFERENCES ledger_transactions(id)
);
CREATE TRIGGER bank_commitment_transition BEFORE UPDATE ON bank_cash_commitments BEGIN
 SELECT CASE WHEN OLD.state!='active' OR NEW.state!='settled' OR NEW.settled_at IS NULL
 OR NEW.id IS NOT OLD.id OR NEW.source_type IS NOT OLD.source_type OR NEW.source_reference IS NOT OLD.source_reference
 OR NEW.amount_cents IS NOT OLD.amount_cents OR NEW.created_at IS NOT OLD.created_at
 OR NOT EXISTS(SELECT 1 FROM ledger_transactions t JOIN ledger_lines l ON l.transaction_id=t.id
 WHERE t.id=NEW.ledger_id AND t.state='draft' AND l.account_id='economy-reserve' GROUP BY t.id
 HAVING -SUM(l.amount_cents)>=OLD.amount_cents+COALESCE((SELECT SUM(amount_cents) FROM bank_cash_commitments WHERE state='settled' AND ledger_id=NEW.ledger_id),0))
 THEN RAISE(ABORT,'COMMITMENT_CONFLICT') END;
END;
CREATE TRIGGER bank_commitment_no_delete BEFORE DELETE ON bank_cash_commitments BEGIN SELECT RAISE(ABORT,'COMMITMENT_IMMUTABLE'); END;
CREATE TRIGGER reserve_commitment_post BEFORE UPDATE OF state ON ledger_transactions WHEN NEW.state='posted' BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM ledger_lines l JOIN account_balances a ON a.id=l.account_id
 WHERE l.transaction_id=NEW.id AND a.id='economy-reserve' GROUP BY a.id
 HAVING SUM(l.amount_cents)<0 AND a.available_cents+SUM(l.amount_cents)<COALESCE((SELECT SUM(amount_cents) FROM bank_cash_commitments WHERE state='active'),0))
 THEN RAISE(ABORT,'INSUFFICIENT_UNCOMMITTED_RESERVE') END;
END;
-- Prevent the same settlement debit being attributed to several larger claims.
DROP TRIGGER company_commitment_immutable;
CREATE TRIGGER company_commitment_immutable BEFORE UPDATE ON company_cash_commitments BEGIN
 SELECT CASE WHEN OLD.state!='active' OR NEW.state!='settled' OR NEW.id IS NOT OLD.id OR NEW.company_id IS NOT OLD.company_id
 OR NEW.kind IS NOT OLD.kind OR NEW.source_reference IS NOT OLD.source_reference OR NEW.amount_cents IS NOT OLD.amount_cents
 OR NEW.created_at IS NOT OLD.created_at OR NOT EXISTS(SELECT 1 FROM ledger_transactions t JOIN ledger_lines l ON l.transaction_id=t.id
 JOIN economy_accounts a ON a.account_id=l.account_id AND a.company_id=OLD.company_id AND a.purpose='company_operating'
 WHERE t.id=NEW.settlement_ledger_id AND t.state='draft' GROUP BY t.id
 HAVING -SUM(l.amount_cents)>=OLD.amount_cents+COALESCE((SELECT SUM(amount_cents) FROM company_cash_commitments
 WHERE company_id=OLD.company_id AND state='settled' AND settlement_ledger_id=NEW.settlement_ledger_id),0))
 THEN RAISE(ABORT,'COMMITMENT_CONFLICT') END;
END;
CREATE TABLE fiscal_budgets (
 id TEXT PRIMARY KEY, purpose TEXT NOT NULL CHECK(purpose IN ('procurement','hardship','ubi','fiscal_reserve')),
 period_key TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
 recipient_type TEXT NOT NULL CHECK(recipient_type IN ('member','company','reserve')), recipient_id TEXT NOT NULL,
 evidence TEXT NOT NULL, proposed_by TEXT NOT NULL, proposed_at INTEGER NOT NULL, approved_by TEXT, approved_at INTEGER,
 rule_id TEXT NOT NULL REFERENCES rule_versions(id), state TEXT NOT NULL CHECK(state IN ('proposed','approved','paid','rejected')),
 ledger_id TEXT UNIQUE REFERENCES ledger_transactions(id), program_key TEXT NOT NULL UNIQUE
);
CREATE TABLE clearing_attributions (
 id TEXT PRIMARY KEY, ledger_line_id TEXT NOT NULL REFERENCES ledger_lines(id),
 category TEXT NOT NULL CHECK(category IN ('issuer_proceeds','buyer_fee','seller_fee','settlement_spread','unsettled_or_refundable','unknown_ownership')),
 owner_type TEXT NOT NULL CHECK(owner_type IN ('system','member','company','unknown')), owner_id TEXT,
 amount_cents INTEGER NOT NULL CHECK(amount_cents>0), protected_cents INTEGER NOT NULL CHECK(protected_cents>=0 AND protected_cents<=amount_cents),
 evidence TEXT NOT NULL, classified_by TEXT NOT NULL, classified_at INTEGER NOT NULL
);
CREATE TABLE clearing_returns (
 id TEXT PRIMARY KEY, attribution_id TEXT NOT NULL REFERENCES clearing_attributions(id), amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
 proposed_by TEXT NOT NULL, approved_by TEXT, evidence TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('proposed','paid')),
 ledger_id TEXT UNIQUE REFERENCES ledger_transactions(id)
);
CREATE TABLE financial_reports (
 id TEXT PRIMARY KEY, reporter_id TEXT NOT NULL REFERENCES bank_customers(id), subject TEXT NOT NULL,
 body TEXT NOT NULL, evidence TEXT NOT NULL, created_at INTEGER NOT NULL,
 state TEXT NOT NULL DEFAULT 'submitted' CHECK(state IN ('submitted','reviewing','closed'))
);
CREATE TABLE financial_cases (
 id TEXT PRIMARY KEY, report_id TEXT REFERENCES financial_reports(id), respondent_type TEXT NOT NULL CHECK(respondent_type IN ('member','company')),
 respondent_id TEXT NOT NULL, article TEXT NOT NULL, investigator_id TEXT NOT NULL, conduct_reference TEXT NOT NULL, conduct_at INTEGER NOT NULL,
 allegations TEXT NOT NULL, evidence_summary TEXT NOT NULL, counter_evidence TEXT NOT NULL,
 rule_id TEXT NOT NULL REFERENCES rule_versions(id), opened_at INTEGER NOT NULL, notice_at INTEGER,
 response_due_at INTEGER, state TEXT NOT NULL CHECK(state IN ('open','decided','appealed','closed')), UNIQUE(respondent_type,respondent_id,conduct_reference)
);
CREATE TABLE case_entries (
 id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES financial_cases(id), author_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('response','evidence','notice','review')), body TEXT NOT NULL, created_at INTEGER NOT NULL,
 visibility TEXT NOT NULL CHECK(visibility IN ('party','staff'))
);
CREATE TABLE financial_decisions (
 id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES financial_cases(id), decided_by TEXT NOT NULL, decided_at INTEGER NOT NULL,
 severity INTEGER NOT NULL CHECK(severity BETWEEN 0 AND 4), findings TEXT NOT NULL, evidence TEXT NOT NULL,
 fine_cents INTEGER NOT NULL CHECK(fine_cents>=0), notice_at INTEGER, appeal_deadline INTEGER,
 state TEXT NOT NULL CHECK(state IN ('issued','appealed','final','overturned','reduced')),
 second_reviewer TEXT, repeat_decision_id TEXT REFERENCES financial_decisions(id), effective_severity INTEGER, effective_fine_cents INTEGER,
 sanctions_materialized INTEGER NOT NULL DEFAULT 0 CHECK(sanctions_materialized IN (0,1)), supersedes_id TEXT UNIQUE REFERENCES financial_decisions(id)
);
CREATE TABLE financial_appeals (
 id TEXT PRIMARY KEY, decision_id TEXT NOT NULL UNIQUE REFERENCES financial_decisions(id), author_id TEXT NOT NULL,
 grounds TEXT NOT NULL, extension_reason TEXT NOT NULL, submitted_at INTEGER NOT NULL,
 reviewed_by TEXT, reviewed_at INTEGER, outcome TEXT CHECK(outcome IN ('affirm','reduce','overturn','remand')), reasons TEXT
);
CREATE TABLE financial_restrictions (
 id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES financial_cases(id), decision_id TEXT REFERENCES financial_decisions(id),
 subject_type TEXT NOT NULL CHECK(subject_type IN ('member','company')), subject_id TEXT NOT NULL,
 kind TEXT NOT NULL, scope TEXT NOT NULL CHECK(scope IN ('cash','trading','corporate','borrowing','procurement','administrative','assistance','all_assets')),
 asset_id TEXT, amount_cents INTEGER CHECK(amount_cents>0), starts_at INTEGER NOT NULL, expires_at INTEGER,
 imposed_by TEXT NOT NULL, reasons TEXT NOT NULL, released_at INTEGER, reviewed_by TEXT,
 CHECK(expires_at IS NULL OR expires_at>starts_at)
);
CREATE INDEX restrictions_active ON financial_restrictions(subject_type,subject_id,starts_at,expires_at);
CREATE TABLE restriction_exceptions (
 id TEXT PRIMARY KEY, restriction_id TEXT NOT NULL REFERENCES financial_restrictions(id), source_reference TEXT NOT NULL,
 amount_cents INTEGER NOT NULL CHECK(amount_cents>0), approved_by TEXT NOT NULL, evidence TEXT NOT NULL,
 expires_at INTEGER NOT NULL, ledger_id TEXT UNIQUE REFERENCES ledger_transactions(id)
);
CREATE TABLE financial_bill_items (
 id TEXT PRIMARY KEY, decision_id TEXT NOT NULL UNIQUE REFERENCES financial_decisions(id), case_id TEXT NOT NULL REFERENCES financial_cases(id),
 debtor_type TEXT NOT NULL CHECK(debtor_type IN ('member','company')), debtor_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind='financial_misconduct_penalty'), article TEXT NOT NULL, severity INTEGER NOT NULL,
 rule_id TEXT NOT NULL REFERENCES rule_versions(id), assessed_cents INTEGER NOT NULL CHECK(assessed_cents>=0),
 due_at INTEGER, state TEXT NOT NULL CHECK(state IN ('appeal_window','appealed','collectible','overturned','paid'))
);
CREATE TABLE fine_payments (
 id TEXT PRIMARY KEY, bill_id TEXT NOT NULL REFERENCES financial_bill_items(id), amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
 ledger_id TEXT UNIQUE NOT NULL REFERENCES ledger_transactions(id)
);
CREATE TABLE fine_refunds (
 id TEXT PRIMARY KEY, bill_id TEXT NOT NULL REFERENCES financial_bill_items(id), amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
 state TEXT NOT NULL CHECK(state IN ('pending','paid')), ledger_id TEXT UNIQUE REFERENCES ledger_transactions(id), UNIQUE(bill_id,id)
);
CREATE TABLE v2_formation_receipts (
 asset_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES bank_customers(id), rule_id TEXT NOT NULL REFERENCES rule_versions(id),
 contribution_cents INTEGER NOT NULL CHECK(contribution_cents=500000), locked_cents INTEGER NOT NULL CHECK(locked_cents=100000),
 operating_cents INTEGER NOT NULL CHECK(operating_cents=400000), ledger_id TEXT UNIQUE NOT NULL REFERENCES ledger_transactions(id),
 terms_hash TEXT NOT NULL
);
CREATE TABLE company_acquisition_receipts (
 id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES economy_companies(id), buyer_id TEXT NOT NULL REFERENCES bank_customers(id),
 quote_hash TEXT NOT NULL, rule_id TEXT NOT NULL REFERENCES rule_versions(id), price_cents INTEGER NOT NULL CHECK(price_cents>=0),
 ledger_id TEXT UNIQUE REFERENCES ledger_transactions(id), created_at INTEGER NOT NULL
);
CREATE TABLE due_period_jobs (
 queue TEXT NOT NULL, subject_id TEXT NOT NULL, period_key TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'due' CHECK(state IN ('due','complete')),
 created_at INTEGER NOT NULL, PRIMARY KEY(queue,subject_id,period_key)
);
CREATE VIEW cash_restriction_rules AS
 SELECT r.*,a.id AS account_id FROM financial_restrictions r JOIN bank_accounts a
 ON (r.subject_type='member' AND r.subject_id=a.customer_id)
 OR (r.subject_type='company' AND EXISTS(SELECT 1 FROM economy_accounts ea WHERE ea.account_id=a.id AND ea.purpose='company_operating' AND ea.company_id=r.subject_id))
 LEFT JOIN financial_decisions d ON d.id=r.decision_id
 WHERE r.scope IN ('cash','all_assets') AND (r.asset_id IS NULL OR r.asset_id='cash') AND r.released_at IS NULL
 AND (r.decision_id IS NULL OR (d.state IN ('issued','final','reduced') AND d.notice_at IS NOT NULL));
CREATE TRIGGER financial_restriction_post BEFORE UPDATE OF state ON ledger_transactions WHEN NEW.state='posted' BEGIN
 SELECT CASE WHEN EXISTS(
 SELECT 1 FROM (SELECT account_id,SUM(amount_cents) AS net FROM ledger_lines WHERE transaction_id=NEW.id GROUP BY account_id) l
 JOIN account_balances a ON a.id=l.account_id JOIN cash_restriction_rules r ON r.account_id=a.id
 LEFT JOIN financial_decisions d ON d.id=r.decision_id
 LEFT JOIN restriction_exceptions x ON x.restriction_id=r.id AND x.ledger_id=NEW.id AND x.amount_cents=-l.net AND x.expires_at>=NEW.created_at
 WHERE l.net<0 AND r.starts_at<=NEW.created_at AND (r.expires_at IS NULL OR r.expires_at>NEW.created_at)
 AND (r.decision_id IS NULL OR d.appeal_deadline<=NEW.created_at) AND x.id IS NULL
 GROUP BY a.id HAVING a.available_cents+l.net<MIN(a.posted_cents,SUM(COALESCE(r.amount_cents,a.posted_cents)))
 ) THEN RAISE(ABORT,'FINANCIAL_RESTRICTION') END;
END;
CREATE TRIGGER financial_restriction_hold BEFORE INSERT ON fund_holds BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM account_balances a JOIN cash_restriction_rules r ON r.account_id=a.id
 LEFT JOIN financial_decisions d ON d.id=r.decision_id
 WHERE a.id=NEW.account_id AND r.starts_at<=NEW.created_at AND (r.expires_at IS NULL OR r.expires_at>NEW.created_at)
 AND (r.decision_id IS NULL OR d.appeal_deadline<=NEW.created_at)
 GROUP BY a.id HAVING a.available_cents-NEW.amount_cents<MIN(a.posted_cents,SUM(COALESCE(r.amount_cents,a.posted_cents))))
 THEN RAISE(ABORT,'FINANCIAL_RESTRICTION') END;
END;
CREATE TRIGGER exception_single_payment BEFORE UPDATE OF ledger_id ON restriction_exceptions BEGIN
 SELECT CASE WHEN OLD.ledger_id IS NOT NULL OR NEW.id IS NOT OLD.id OR NEW.restriction_id IS NOT OLD.restriction_id
 OR NEW.source_reference IS NOT OLD.source_reference OR NEW.amount_cents IS NOT OLD.amount_cents OR NEW.approved_by IS NOT OLD.approved_by
 OR NEW.evidence IS NOT OLD.evidence OR NEW.expires_at IS NOT OLD.expires_at
 OR NOT EXISTS(SELECT 1 FROM ledger_transactions WHERE id=NEW.ledger_id AND state='draft')
 THEN RAISE(ABORT,'EXCEPTION_IMMUTABLE') END;
END;
ALTER TABLE bank_rate_operations ADD COLUMN failure_reason TEXT;
CREATE TABLE economy_scheduler_health(singleton INTEGER PRIMARY KEY CHECK(singleton=1),started_at INTEGER,completed_at INTEGER,error TEXT);
ALTER TABLE fiscal_budgets ADD COLUMN acceptance_evidence TEXT;
CREATE TABLE fiscal_payment_lines (
 id TEXT PRIMARY KEY,budget_id TEXT NOT NULL REFERENCES fiscal_budgets(id),amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
 due_at INTEGER NOT NULL,state TEXT NOT NULL DEFAULT 'due' CHECK(state IN ('due','paid')),ledger_id TEXT UNIQUE REFERENCES ledger_transactions(id),
 UNIQUE(budget_id,due_at)
);
CREATE TABLE procurement_refunds (
 id TEXT PRIMARY KEY,budget_id TEXT UNIQUE NOT NULL REFERENCES fiscal_budgets(id),amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
 reason TEXT NOT NULL,authorized_by TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('pending','paid')),
 ledger_id TEXT UNIQUE REFERENCES ledger_transactions(id)
);
CREATE TABLE restitution_orders (
 id TEXT PRIMARY KEY,case_id TEXT NOT NULL REFERENCES financial_cases(id),decision_id TEXT NOT NULL REFERENCES financial_decisions(id),
 payer_type TEXT NOT NULL CHECK(payer_type IN ('member','company')),payer_id TEXT NOT NULL,
 recipient_type TEXT NOT NULL CHECK(recipient_type IN ('member','company')),recipient_id TEXT NOT NULL,
 original_ledger_id TEXT NOT NULL REFERENCES ledger_transactions(id),original_line_id TEXT NOT NULL REFERENCES ledger_lines(id),
 amount_cents INTEGER NOT NULL CHECK(amount_cents>0),reason TEXT NOT NULL,ordered_by TEXT NOT NULL,ordered_at INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('owed','paid','cancelled')),ledger_id TEXT UNIQUE REFERENCES ledger_transactions(id)
);
CREATE TRIGGER clearing_cash_nonnegative BEFORE UPDATE OF state ON ledger_transactions WHEN NEW.state='posted' BEGIN
 SELECT CASE WHEN (SELECT posted_cents FROM bank_accounts WHERE id='joese-clearing')+
 COALESCE((SELECT SUM(amount_cents) FROM ledger_lines WHERE transaction_id=NEW.id AND account_id='joese-clearing'),0)<0
 THEN RAISE(ABORT,'INSUFFICIENT_CLEARING_FUNDS') END;
END;
ALTER TABLE restitution_orders ADD COLUMN correction_of TEXT REFERENCES restitution_orders(id);
CREATE UNIQUE INDEX restitution_correction_once ON restitution_orders(correction_of);
DROP VIEW company_spending_balances;
CREATE VIEW company_spending_balances AS
SELECT b.*,c.id AS company_id,
 COALESCE((SELECT SUM(m.amount_cents) FROM company_cash_commitments m WHERE m.company_id=c.id AND m.state='active'),0)
 +COALESCE((SELECT SUM(r.amount_cents) FROM restitution_orders r JOIN financial_decisions d ON d.id=r.decision_id WHERE r.payer_type='company' AND r.payer_id=c.id AND r.state='owed' AND (r.correction_of IS NOT NULL OR d.state IN ('final','reduced'))),0) AS committed_cents,
 MAX(0,b.available_cents-COALESCE((SELECT SUM(m.amount_cents) FROM company_cash_commitments m WHERE m.company_id=c.id AND m.state='active'),0)
 -COALESCE((SELECT SUM(r.amount_cents) FROM restitution_orders r JOIN financial_decisions d ON d.id=r.decision_id WHERE r.payer_type='company' AND r.payer_id=c.id AND r.state='owed' AND (r.correction_of IS NOT NULL OR d.state IN ('final','reduced'))),0)) AS spendable_cents
FROM economy_companies c JOIN economy_accounts e ON e.company_id=c.id AND e.purpose='company_operating' JOIN account_balances b ON b.id=e.account_id;
DROP TRIGGER company_commitment_post;
CREATE TRIGGER company_commitment_post BEFORE UPDATE OF state ON ledger_transactions WHEN NEW.state='posted' BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM ledger_lines l JOIN company_spending_balances b ON b.id=l.account_id WHERE l.transaction_id=NEW.id GROUP BY b.id
 HAVING SUM(l.amount_cents)<0 AND b.committed_cents>0 AND b.available_cents+SUM(l.amount_cents)<b.committed_cents
 AND -SUM(l.amount_cents)>COALESCE((SELECT SUM(m.amount_cents) FROM company_cash_commitments m WHERE m.company_id=b.company_id AND m.state='settled' AND m.settlement_ledger_id=NEW.id),0)
 +COALESCE((SELECT SUM(r.amount_cents) FROM restitution_orders r WHERE r.payer_type='company' AND r.payer_id=b.company_id AND r.state='paid' AND r.ledger_id=NEW.id),0))
 THEN RAISE(ABORT,'INSUFFICIENT_UNCOMMITTED_FUNDS') END;
END;
-- Previously collected, newly contested penalties cannot fund a loan or another
-- expense while independent review is pending. The same money is not income twice.
CREATE VIEW contested_fine_cash AS
SELECT COALESCE(SUM(MAX(0,(SELECT COALESCE(SUM(p.amount_cents),0) FROM fine_payments p WHERE p.bill_id=b.id)
 -(SELECT COALESCE(SUM(r.amount_cents),0) FROM fine_refunds r WHERE r.bill_id=b.id AND r.state='paid'))),0) AS amount_cents
FROM financial_bill_items b JOIN financial_decisions d ON d.id=b.decision_id WHERE d.state='appealed';
CREATE TRIGGER contested_fine_reserve_post BEFORE UPDATE OF state ON ledger_transactions WHEN NEW.state='posted' BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM ledger_lines l JOIN account_balances a ON a.id=l.account_id WHERE l.transaction_id=NEW.id AND a.id='economy-reserve' GROUP BY a.id
 HAVING SUM(l.amount_cents)<0 AND a.available_cents+SUM(l.amount_cents)<(SELECT amount_cents FROM contested_fine_cash)+COALESCE((SELECT SUM(amount_cents) FROM bank_cash_commitments WHERE state='active'),0))
 THEN RAISE(ABORT,'PROTECTED_APPEAL_CASH') END;
END;
