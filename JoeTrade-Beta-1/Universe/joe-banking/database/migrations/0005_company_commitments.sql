-- Obligation attribution only: no cash, holdings, capital or policy is changed.
CREATE TABLE company_cash_commitments (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES economy_companies(id),
  kind TEXT NOT NULL CHECK(kind IN ('refund','fixed_wage','payroll_budget','invoice')),
  source_reference TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK(typeof(amount_cents)='integer' AND amount_cents>0 AND amount_cents<=1000000000000),
  state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','settled')),
  created_at INTEGER NOT NULL,
  settled_at INTEGER,
  settlement_ledger_id TEXT REFERENCES ledger_transactions(id),
  UNIQUE(kind,source_reference),
  CHECK((state='active' AND settled_at IS NULL AND settlement_ledger_id IS NULL)
     OR (state='settled' AND settled_at IS NOT NULL AND settlement_ledger_id IS NOT NULL))
);
CREATE INDEX company_commitments_active ON company_cash_commitments(company_id,state);

-- Existing pending full refunds already represent approved obligations. Attribute
-- each once; these records are not holds in fund_holds and do not duplicate cash.
INSERT INTO company_cash_commitments(id,company_id,kind,source_reference,amount_cents,created_at)
SELECT 'refund:'||o.id,s.company_id,'refund',o.id,p.amount_cents,unixepoch()
FROM commerce_operations o JOIN checkout_authorizations a ON a.id=o.authorization_id
JOIN company_plan_versions p ON p.id=a.plan_version_id
JOIN company_services s ON s.id=p.service_id WHERE o.kind='refund' AND o.state='pending';

CREATE VIEW company_spending_balances AS
SELECT b.*, c.id AS company_id,
 COALESCE((SELECT SUM(m.amount_cents) FROM company_cash_commitments m WHERE m.company_id=c.id AND m.state='active'),0) AS committed_cents,
 MAX(0,b.available_cents-COALESCE((SELECT SUM(m.amount_cents) FROM company_cash_commitments m WHERE m.company_id=c.id AND m.state='active'),0)) AS spendable_cents
FROM economy_companies c JOIN economy_accounts e ON e.company_id=c.id AND e.purpose='company_operating'
JOIN account_balances b ON b.id=e.account_id;

CREATE TRIGGER company_commitment_immutable BEFORE UPDATE ON company_cash_commitments BEGIN
 SELECT CASE WHEN OLD.state!='active' OR NEW.state!='settled'
  OR NEW.id IS NOT OLD.id OR NEW.company_id IS NOT OLD.company_id OR NEW.kind IS NOT OLD.kind
  OR NEW.source_reference IS NOT OLD.source_reference OR NEW.amount_cents IS NOT OLD.amount_cents
  OR NEW.created_at IS NOT OLD.created_at
  OR NOT EXISTS(SELECT 1 FROM ledger_transactions t JOIN ledger_lines l ON l.transaction_id=t.id
     JOIN economy_accounts a ON a.account_id=l.account_id AND a.company_id=OLD.company_id AND a.purpose='company_operating'
     WHERE t.id=NEW.settlement_ledger_id AND t.state='draft'
     GROUP BY t.id HAVING SUM(l.amount_cents)<=-OLD.amount_cents)
 THEN RAISE(ABORT,'COMMITMENT_CONFLICT') END;
END;
CREATE TRIGGER company_commitment_no_delete BEFORE DELETE ON company_cash_commitments BEGIN
 SELECT RAISE(ABORT,'COMMITMENT_IMMUTABLE');
END;

-- At posting, protect obligations against discretionary spending even when an
-- application read raced another operation. A payment settling its OWN recorded
-- obligation may use its reservation, including when other obligations remain
-- underfunded. It never grants a discretionary debit or an overdraft.
CREATE TRIGGER company_commitment_post BEFORE UPDATE OF state ON ledger_transactions WHEN NEW.state='posted' BEGIN
 SELECT CASE WHEN EXISTS(
  SELECT 1 FROM ledger_lines l JOIN company_spending_balances b ON b.id=l.account_id
  WHERE l.transaction_id=NEW.id GROUP BY b.id
  HAVING SUM(l.amount_cents)<0 AND b.committed_cents>0 AND b.available_cents+SUM(l.amount_cents)<b.committed_cents
   AND -SUM(l.amount_cents)>COALESCE((SELECT SUM(m.amount_cents) FROM company_cash_commitments m
     WHERE m.company_id=b.company_id AND m.state='settled' AND m.settlement_ledger_id=NEW.id),0)
 ) THEN RAISE(ABORT,'INSUFFICIENT_UNCOMMITTED_FUNDS') END;
END;
