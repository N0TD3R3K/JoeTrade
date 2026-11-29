-- Private-company metadata and routing addresses. No balances, shares, grants,
-- policy approvals, or existing ownership rights change in this migration.
ALTER TABLE login_transactions ADD COLUMN return_path TEXT NOT NULL DEFAULT '/';
CREATE TABLE private_company_profiles (
 company_id TEXT PRIMARY KEY REFERENCES economy_companies(id),
 owner_id TEXT NOT NULL REFERENCES bank_customers(id),
 handle TEXT UNIQUE COLLATE NOCASE NOT NULL,
 description TEXT NOT NULL,created_at INTEGER NOT NULL
);
CREATE TABLE bank_receiving_accounts (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 kind TEXT NOT NULL CHECK(kind IN ('company','bank')),
 company_id TEXT UNIQUE REFERENCES economy_companies(id),created_at INTEGER NOT NULL,
 CHECK((kind='company' AND company_id IS NOT NULL) OR (kind='bank' AND company_id IS NULL))
);
CREATE UNIQUE INDEX one_bank_receiving_account ON bank_receiving_accounts(kind) WHERE kind='bank';
INSERT INTO bank_receiving_accounts(kind,created_at) VALUES('bank',unixepoch());
INSERT INTO bank_receiving_accounts(kind,company_id,created_at)
 SELECT 'company',id,unixepoch() FROM economy_companies ORDER BY id;
CREATE TRIGGER company_receiving_registration AFTER INSERT ON economy_companies BEGIN
 INSERT INTO bank_receiving_accounts(kind,company_id,created_at) VALUES('company',NEW.id,unixepoch());
END;
CREATE TRIGGER receiving_account_immutable BEFORE UPDATE ON bank_receiving_accounts BEGIN SELECT RAISE(ABORT,'RECEIVING_ACCOUNT_IMMUTABLE'); END;
CREATE TRIGGER receiving_account_no_delete BEFORE DELETE ON bank_receiving_accounts BEGIN SELECT RAISE(ABORT,'RECEIVING_ACCOUNT_IMMUTABLE'); END;
CREATE VIEW receiving_directory AS SELECT a.id,a.kind,a.company_id,
 CASE WHEN a.kind='bank' THEN 'JBB-' ELSE 'JBC-' END || printf('%010d',a.id) AS account_number,
 CASE WHEN a.kind='bank' THEN 'Joe Banking' ELSE c.display_name END AS display_name,
 p.handle,p.description,p.owner_id,CASE WHEN a.kind='bank' THEN 'active' ELSE c.state END AS state
 FROM bank_receiving_accounts a LEFT JOIN economy_companies c ON c.id=a.company_id
 LEFT JOIN private_company_profiles p ON p.company_id=c.id;
CREATE TABLE company_payment_links (
 id TEXT PRIMARY KEY,company_id TEXT NOT NULL REFERENCES economy_companies(id),
 receiving_id INTEGER NOT NULL REFERENCES bank_receiving_accounts(id),title TEXT NOT NULL,terms TEXT NOT NULL,
 amount_cents INTEGER NOT NULL CHECK(typeof(amount_cents)='integer' AND amount_cents BETWEEN 1 AND 1000000000000),
 terms_hash TEXT NOT NULL,created_by TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER,
 state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','disabled'))
);
CREATE TRIGGER payment_link_terms_immutable BEFORE UPDATE ON company_payment_links BEGIN
 SELECT CASE WHEN NEW.id IS NOT OLD.id OR NEW.company_id IS NOT OLD.company_id OR NEW.receiving_id IS NOT OLD.receiving_id
 OR NEW.title IS NOT OLD.title OR NEW.terms IS NOT OLD.terms OR NEW.amount_cents IS NOT OLD.amount_cents OR NEW.terms_hash IS NOT OLD.terms_hash
 OR NEW.created_by IS NOT OLD.created_by OR NEW.created_at IS NOT OLD.created_at OR NEW.expires_at IS NOT OLD.expires_at
 OR OLD.state!='active' OR NEW.state!='disabled' THEN RAISE(ABORT,'PAYMENT_LINK_IMMUTABLE') END;
END;
CREATE TABLE direct_payments (
 id TEXT PRIMARY KEY,payer_id TEXT NOT NULL REFERENCES bank_customers(id),
 receiving_id INTEGER NOT NULL REFERENCES bank_receiving_accounts(id),company_id TEXT REFERENCES economy_companies(id),
 kind TEXT NOT NULL CHECK(kind IN ('service','owner_funding','bank_manual')),
 amount_cents INTEGER NOT NULL CHECK(typeof(amount_cents)='integer' AND amount_cents BETWEEN 1 AND 1000000000000),
 description TEXT NOT NULL,reference TEXT NOT NULL,terms_hash TEXT NOT NULL,
 payment_link_id TEXT REFERENCES company_payment_links(id),ledger_id TEXT UNIQUE NOT NULL REFERENCES ledger_transactions(id),
 created_at INTEGER NOT NULL
);
CREATE TABLE direct_payment_refunds (
 id TEXT PRIMARY KEY,payment_id TEXT UNIQUE NOT NULL REFERENCES direct_payments(id),
 amount_cents INTEGER NOT NULL CHECK(amount_cents>0),reason TEXT NOT NULL,authorized_by TEXT NOT NULL,
 created_at INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN ('pending','paid')),
 ledger_id TEXT UNIQUE REFERENCES ledger_transactions(id)
);
CREATE TABLE bank_payment_reviews (
 id TEXT PRIMARY KEY,payment_id TEXT NOT NULL REFERENCES direct_payments(id),reviewed_by TEXT NOT NULL,
 note TEXT NOT NULL,created_at INTEGER NOT NULL
);
CREATE VIEW unallocated_bank_receipts AS SELECT COALESCE(SUM(p.amount_cents),0) AS amount_cents
 FROM direct_payments p WHERE p.kind='bank_manual'
 AND NOT EXISTS(SELECT 1 FROM direct_payment_refunds r WHERE r.payment_id=p.id AND r.state='paid');
CREATE TRIGGER protect_manual_bank_receipts BEFORE UPDATE OF state ON ledger_transactions WHEN NEW.state='posted' BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM ledger_lines l JOIN account_balances a ON a.id=l.account_id
 WHERE l.transaction_id=NEW.id AND a.id='economy-reserve' GROUP BY a.id
 HAVING SUM(l.amount_cents)<0 AND a.available_cents+SUM(l.amount_cents)<
 (SELECT amount_cents FROM unallocated_bank_receipts)+(SELECT amount_cents FROM contested_fine_cash)
 +COALESCE((SELECT SUM(amount_cents) FROM bank_cash_commitments WHERE state='active'),0))
 THEN RAISE(ABORT,'INSUFFICIENT_UNALLOCATED_BANK_CASH') END;
END;
CREATE TRIGGER direct_payment_no_update BEFORE UPDATE ON direct_payments BEGIN SELECT RAISE(ABORT,'DIRECT_PAYMENT_IMMUTABLE'); END;
CREATE TRIGGER direct_payment_no_delete BEFORE DELETE ON direct_payments BEGIN SELECT RAISE(ABORT,'DIRECT_PAYMENT_IMMUTABLE'); END;
CREATE TRIGGER direct_payment_valid_receipt BEFORE INSERT ON direct_payments BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM receiving_directory d WHERE d.id=NEW.receiving_id
  AND d.company_id IS NEW.company_id AND ((d.kind='bank' AND NEW.kind='bank_manual') OR (d.kind='company' AND NEW.kind IN ('service','owner_funding'))))
 OR NOT EXISTS(SELECT 1 FROM ledger_transactions t WHERE t.id=NEW.ledger_id AND t.state='posted' AND t.transaction_type='economy_receiving_payment')
 OR (SELECT COUNT(*) FROM ledger_lines WHERE transaction_id=NEW.ledger_id)!=2
 OR NOT EXISTS(SELECT 1 FROM ledger_lines l JOIN bank_accounts a ON a.id=l.account_id WHERE l.transaction_id=NEW.ledger_id
  AND a.customer_id=NEW.payer_id AND a.account_kind='transaction' AND l.amount_cents=-NEW.amount_cents)
 OR NOT EXISTS(SELECT 1 FROM ledger_lines l WHERE l.transaction_id=NEW.ledger_id AND l.amount_cents=NEW.amount_cents
  AND l.account_id=CASE WHEN NEW.kind='bank_manual' THEN 'economy-reserve' ELSE 'company:'||NEW.company_id||':operating' END)
 THEN RAISE(ABORT,'DIRECT_PAYMENT_INVALID_RECEIPT') END;
END;
CREATE TRIGGER direct_refund_valid_insert BEFORE INSERT ON direct_payment_refunds BEGIN
 SELECT CASE WHEN NEW.state!='pending' OR NEW.ledger_id IS NOT NULL OR NOT EXISTS(SELECT 1 FROM direct_payments p
  WHERE p.id=NEW.payment_id AND p.kind!='owner_funding' AND p.amount_cents=NEW.amount_cents)
 THEN RAISE(ABORT,'DIRECT_REFUND_INVALID') END;
END;
CREATE TRIGGER direct_refund_immutable BEFORE UPDATE ON direct_payment_refunds BEGIN
 SELECT CASE WHEN OLD.state!='pending' OR NEW.state!='paid' OR NEW.id IS NOT OLD.id OR NEW.payment_id IS NOT OLD.payment_id
 OR NEW.amount_cents IS NOT OLD.amount_cents OR NEW.reason IS NOT OLD.reason OR NEW.authorized_by IS NOT OLD.authorized_by OR NEW.created_at IS NOT OLD.created_at
 OR NOT EXISTS(SELECT 1 FROM ledger_transactions t WHERE t.id=NEW.ledger_id AND t.state='draft' AND t.transaction_type='economy_receiving_refund')
 OR (SELECT COUNT(*) FROM ledger_lines WHERE transaction_id=NEW.ledger_id)!=2
 OR NOT EXISTS(SELECT 1 FROM ledger_lines l JOIN bank_accounts a ON a.id=l.account_id JOIN direct_payments p ON p.id=OLD.payment_id
  WHERE l.transaction_id=NEW.ledger_id AND a.customer_id=p.payer_id AND a.account_kind='transaction' AND l.amount_cents=OLD.amount_cents)
 OR NOT EXISTS(SELECT 1 FROM ledger_lines l JOIN direct_payments p ON p.id=OLD.payment_id WHERE l.transaction_id=NEW.ledger_id
  AND l.amount_cents=-OLD.amount_cents AND l.account_id=CASE WHEN p.kind='bank_manual' THEN 'economy-reserve' ELSE 'company:'||p.company_id||':operating' END)
 THEN RAISE(ABORT,'DIRECT_REFUND_IMMUTABLE') END;
END;
CREATE TRIGGER direct_refund_no_delete BEFORE DELETE ON direct_payment_refunds BEGIN SELECT RAISE(ABORT,'DIRECT_REFUND_IMMUTABLE'); END;
CREATE TRIGGER payment_link_no_delete BEFORE DELETE ON company_payment_links BEGIN SELECT RAISE(ABORT,'PAYMENT_LINK_IMMUTABLE'); END;
CREATE TRIGGER bank_review_no_update BEFORE UPDATE ON bank_payment_reviews BEGIN SELECT RAISE(ABORT,'BANK_REVIEW_IMMUTABLE'); END;
CREATE TRIGGER bank_review_no_delete BEFORE DELETE ON bank_payment_reviews BEGIN SELECT RAISE(ABORT,'BANK_REVIEW_IMMUTABLE'); END;
