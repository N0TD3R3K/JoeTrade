-- Additive centralized transaction system reform.
-- Preserves bank_accounts, fund_holds, exchange_holds, ledger_transactions, and ledger_lines intact.
PRAGMA foreign_keys = ON;

-- 1. Configurable policy singleton (admin-editable via API)
CREATE TABLE transaction_system_config (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  default_settlement_delay_seconds INTEGER NOT NULL DEFAULT 172800 CHECK (typeof(default_settlement_delay_seconds) = 'integer' AND default_settlement_delay_seconds >= 0 AND default_settlement_delay_seconds <= 2592000),
  internal_transfer_instant INTEGER NOT NULL DEFAULT 1 CHECK (internal_transfer_instant IN (0, 1)),
  refund_settlement_delay_seconds INTEGER NOT NULL DEFAULT 0 CHECK (typeof(refund_settlement_delay_seconds) = 'integer' AND refund_settlement_delay_seconds >= 0 AND refund_settlement_delay_seconds <= 2592000),
  allow_instant_mode INTEGER NOT NULL DEFAULT 1 CHECK (allow_instant_mode IN (0, 1)),
  allow_sender_cancel_before_clearing INTEGER NOT NULL DEFAULT 1 CHECK (allow_sender_cancel_before_clearing IN (0, 1)),
  sender_cancel_window_seconds INTEGER NOT NULL DEFAULT 0 CHECK (typeof(sender_cancel_window_seconds) = 'integer' AND sender_cancel_window_seconds >= 0 AND sender_cancel_window_seconds <= 2592000),
  allow_p2p_refunds INTEGER NOT NULL DEFAULT 1 CHECK (allow_p2p_refunds IN (0, 1)),
  allow_partial_refunds INTEGER NOT NULL DEFAULT 1 CHECK (allow_partial_refunds IN (0, 1)),
  refund_window_seconds INTEGER NOT NULL DEFAULT 7776000 CHECK (typeof(refund_window_seconds) = 'integer' AND refund_window_seconds >= 0),
  refund_insufficient_funds_mode TEXT NOT NULL DEFAULT 'reject' CHECK (refund_insufficient_funds_mode IN ('reject', 'commitment')),
  overdraft_limit_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(overdraft_limit_cents) = 'integer' AND overdraft_limit_cents >= 0 AND overdraft_limit_cents <= 1000000000),
  transfer_fee_bps INTEGER NOT NULL DEFAULT 0 CHECK (typeof(transfer_fee_bps) = 'integer' AND transfer_fee_bps BETWEEN 0 AND 1000),
  transfer_fee_flat_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(transfer_fee_flat_cents) = 'integer' AND transfer_fee_flat_cents BETWEEN 0 AND 1000000),
  instant_fee_flat_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(instant_fee_flat_cents) = 'integer' AND instant_fee_flat_cents BETWEEN 0 AND 1000000),
  max_accounts_per_member INTEGER NOT NULL DEFAULT 10 CHECK (typeof(max_accounts_per_member) = 'integer' AND max_accounts_per_member BETWEEN 1 AND 100),
  max_accounts_per_company INTEGER NOT NULL DEFAULT 20 CHECK (typeof(max_accounts_per_company) = 'integer' AND max_accounts_per_company BETWEEN 1 AND 200),
  restrictions_apply_owner_wide INTEGER NOT NULL DEFAULT 1 CHECK (restrictions_apply_owner_wide IN (0, 1)),
  clearing_batch_size INTEGER NOT NULL DEFAULT 25 CHECK (typeof(clearing_batch_size) = 'integer' AND clearing_batch_size BETWEEN 1 AND 200),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_by TEXT
);
INSERT INTO transaction_system_config (singleton) VALUES (1);

-- 2. Monotonic human/machine-readable number sequences
CREATE TABLE bank_number_sequences (
  prefix TEXT PRIMARY KEY CHECK (prefix IN ('JBP', 'JBC', 'JBB', 'JBT', 'JBI')),
  next_value INTEGER NOT NULL CHECK (typeof(next_value) = 'integer' AND next_value >= 1)
);
INSERT INTO bank_number_sequences (prefix, next_value) VALUES
  ('JBP', 1),
  ('JBC', 1),
  ('JBB', 1),
  ('JBT', 1),
  ('JBI', 1);

-- 3. Multi-account registry with universal routable account numbers
CREATE TABLE bank_account_registry (
  account_id TEXT PRIMARY KEY REFERENCES bank_accounts(id),
  account_number TEXT NOT NULL UNIQUE,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('member', 'company', 'bank')),
  owner_id TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK (account_type IN ('checking', 'operating', 'savings', 'reserve', 'payroll', 'escrow')),
  label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'closed')),
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  closed_at INTEGER,
  CHECK (status != 'closed' OR closed_at IS NOT NULL)
);
CREATE UNIQUE INDEX one_primary_account_per_owner ON bank_account_registry(owner_type, owner_id) WHERE is_primary = 1;
CREATE INDEX account_registry_owner ON bank_account_registry(owner_type, owner_id, status);

-- Backfill existing member transaction accounts
INSERT OR IGNORE INTO bank_account_registry (account_id, account_number, owner_type, owner_id, account_type, label, status, is_primary)
SELECT
  a.id,
  'JBP-' || printf('%010d', ROW_NUMBER() OVER (ORDER BY a.id)),
  'member',
  a.customer_id,
  'checking',
  'Personal Checking',
  CASE WHEN c.status = 'closed' THEN 'closed' WHEN c.status IN ('frozen', 'suspended') THEN 'frozen' ELSE 'active' END,
  1
FROM bank_accounts a
JOIN bank_customers c ON c.id = a.customer_id
WHERE a.customer_id IS NOT NULL AND a.account_kind = 'transaction';

-- Backfill existing company operating accounts reusing receiving_directory account numbers
INSERT OR IGNORE INTO bank_account_registry (account_id, account_number, owner_type, owner_id, account_type, label, status, is_primary)
SELECT
  e.account_id,
  d.account_number,
  'company',
  e.company_id,
  'operating',
  COALESCE(NULLIF(c.display_name, ''), e.company_id) || ' Operating',
  CASE WHEN c.state = 'closed' THEN 'closed' WHEN c.state = 'suspended' THEN 'frozen' ELSE 'active' END,
  1
FROM economy_accounts e
JOIN economy_companies c ON c.id = e.company_id
JOIN receiving_directory d ON d.company_id = e.company_id AND d.kind = 'company'
WHERE e.purpose = 'company_operating';

-- Backfill bank reserve account if present
INSERT OR IGNORE INTO bank_account_registry (account_id, account_number, owner_type, owner_id, account_type, label, status, is_primary)
SELECT
  a.id,
  d.account_number,
  'bank',
  'joe-bank',
  'reserve',
  'Joe Banking Reserve',
  'active',
  1
FROM bank_accounts a
JOIN receiving_directory d ON d.kind = 'bank'
WHERE a.id = 'economy-reserve';

-- Advance sequences past backfilled values
UPDATE bank_number_sequences
SET next_value = COALESCE((SELECT COUNT(*) FROM bank_account_registry WHERE account_number LIKE 'JBP-%'), 0) + 1
WHERE prefix = 'JBP';

UPDATE bank_number_sequences
SET next_value = COALESCE((SELECT MAX(CAST(SUBSTR(account_number, 5) AS INTEGER)) FROM bank_account_registry WHERE account_number LIKE 'JBC-%'), 0) + 1
WHERE prefix = 'JBC';

UPDATE bank_number_sequences
SET next_value = MAX(
  COALESCE((SELECT MAX(id) FROM bank_receiving_accounts WHERE kind = 'company'), 0) + 1,
  next_value
)
WHERE prefix = 'JBC';

UPDATE bank_number_sequences
SET next_value = COALESCE((SELECT MAX(CAST(SUBSTR(account_number, 5) AS INTEGER)) FROM bank_account_registry WHERE account_number LIKE 'JBB-%'), 0) + 1
WHERE prefix = 'JBB';

-- Auto-register new member primary transaction accounts (covers ensurePersonalAccounts & local-demo.sql)
CREATE TRIGGER registry_auto_member_primary AFTER INSERT ON bank_accounts
WHEN NEW.customer_id IS NOT NULL AND NEW.account_kind = 'transaction'
BEGIN
  INSERT OR IGNORE INTO bank_account_registry (account_id, account_number, owner_type, owner_id, account_type, label, status, is_primary)
  VALUES (
    NEW.id,
    'JBP-' || printf('%010d', (SELECT next_value FROM bank_number_sequences WHERE prefix = 'JBP')),
    'member',
    NEW.customer_id,
    'checking',
    'Personal Checking',
    'active',
    1
  );
  UPDATE bank_number_sequences SET next_value = next_value + 1
  WHERE prefix = 'JBP' AND EXISTS (SELECT 1 FROM bank_account_registry WHERE account_id = NEW.id);
END;

-- Auto-register new company primary operating accounts (reuses JBC- number from receiving_directory)
CREATE TRIGGER registry_auto_company_primary AFTER INSERT ON economy_accounts
WHEN NEW.purpose = 'company_operating' AND NEW.company_id IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO bank_account_registry (account_id, account_number, owner_type, owner_id, account_type, label, status, is_primary)
  SELECT
    NEW.account_id,
    COALESCE(
      (SELECT account_number FROM receiving_directory WHERE company_id = NEW.company_id AND kind = 'company'),
      'JBC-' || printf('%010d', (SELECT next_value FROM bank_number_sequences WHERE prefix = 'JBC'))
    ),
    'company',
    NEW.company_id,
    'operating',
    COALESCE(NULLIF((SELECT display_name FROM economy_companies WHERE id = NEW.company_id), ''), NEW.company_id) || ' Operating',
    'active',
    1;
  UPDATE bank_number_sequences
  SET next_value = MAX(
    next_value + 1,
    COALESCE((SELECT CAST(SUBSTR(account_number, 5) AS INTEGER) FROM bank_account_registry WHERE account_id = NEW.account_id AND account_number LIKE 'JBC-%'), 0) + 1
  )
  WHERE prefix = 'JBC';
END;

-- Auto-register bank reserve account when initialized later
CREATE TRIGGER registry_auto_bank_reserve AFTER INSERT ON bank_accounts
WHEN NEW.id = 'economy-reserve'
BEGIN
  INSERT OR IGNORE INTO bank_account_registry (account_id, account_number, owner_type, owner_id, account_type, label, status, is_primary)
  SELECT
    NEW.id,
    COALESCE(
      (SELECT account_number FROM receiving_directory WHERE kind = 'bank'),
      'JBB-' || printf('%010d', (SELECT next_value FROM bank_number_sequences WHERE prefix = 'JBB'))
    ),
    'bank',
    'joe-bank',
    'reserve',
    'Joe Banking Reserve',
    'active',
    1;
  UPDATE bank_number_sequences
  SET next_value = MAX(
    next_value + 1,
    COALESCE((SELECT CAST(SUBSTR(account_number, 5) AS INTEGER) FROM bank_account_registry WHERE account_id = NEW.id AND account_number LIKE 'JBB-%'), 0) + 1
  )
  WHERE prefix = 'JBB';
END;

-- 4. Transfer holds (additive alongside fund_holds & exchange_holds)
CREATE TABLE transfer_holds (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES bank_accounts(id),
  transfer_id TEXT NOT NULL UNIQUE,
  amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents > 0 AND amount_cents <= 1000000000000),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'settled', 'released')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  resolved_at INTEGER
);
CREATE INDEX transfer_holds_account ON transfer_holds(account_id, status);

-- 5. Universal bills / invoices & line items
CREATE TABLE bank_bills (
  id TEXT PRIMARY KEY,
  bill_number TEXT NOT NULL UNIQUE,
  issuer_type TEXT NOT NULL CHECK (issuer_type IN ('member', 'company', 'bank')),
  issuer_id TEXT NOT NULL,
  issuer_account_id TEXT NOT NULL REFERENCES bank_accounts(id),
  recipient_type TEXT NOT NULL CHECK (recipient_type IN ('member', 'company')),
  recipient_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  external_reference TEXT NOT NULL DEFAULT '',
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents > 0 AND amount_cents <= 1000000000000),
  due_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'payment_pending', 'paid', 'overdue', 'cancelled')),
  payment_transfer_id TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  issued_at INTEGER,
  paid_at INTEGER,
  cancelled_at INTEGER
);
CREATE INDEX bank_bills_issuer ON bank_bills(issuer_type, issuer_id, status, created_at DESC);
CREATE INDEX bank_bills_recipient ON bank_bills(recipient_type, recipient_id, status, due_at);
CREATE INDEX bank_bills_due ON bank_bills(status, due_at);

CREATE TABLE bank_bill_lines (
  id TEXT PRIMARY KEY,
  bill_id TEXT NOT NULL REFERENCES bank_bills(id),
  position INTEGER NOT NULL CHECK (position >= 0),
  description TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (typeof(quantity) = 'integer' AND quantity > 0),
  unit_amount_cents INTEGER NOT NULL CHECK (typeof(unit_amount_cents) = 'integer' AND unit_amount_cents > 0),
  line_total_cents INTEGER NOT NULL CHECK (typeof(line_total_cents) = 'integer' AND line_total_cents = quantity * unit_amount_cents),
  UNIQUE (bill_id, position)
);

CREATE TRIGGER bill_lines_draft_only_insert BEFORE INSERT ON bank_bill_lines BEGIN
  SELECT CASE WHEN (SELECT status FROM bank_bills WHERE id = NEW.bill_id) != 'draft'
    THEN RAISE(ABORT, 'BILL_IMMUTABLE') END;
END;
CREATE TRIGGER bill_lines_draft_only_update BEFORE UPDATE ON bank_bill_lines BEGIN
  SELECT CASE WHEN (SELECT status FROM bank_bills WHERE id = OLD.bill_id) != 'draft'
    THEN RAISE(ABORT, 'BILL_IMMUTABLE') END;
END;
CREATE TRIGGER bill_lines_draft_only_delete BEFORE DELETE ON bank_bill_lines BEGIN
  SELECT CASE WHEN (SELECT status FROM bank_bills WHERE id = OLD.bill_id) != 'draft'
    THEN RAISE(ABORT, 'BILL_IMMUTABLE') END;
END;
CREATE TRIGGER bank_bills_no_delete BEFORE DELETE ON bank_bills BEGIN
  SELECT RAISE(ABORT, 'BILL_IMMUTABLE');
END;
CREATE TRIGGER bank_bills_immutable_terms BEFORE UPDATE ON bank_bills
WHEN OLD.status != 'draft' AND (
  NEW.id IS NOT OLD.id OR NEW.bill_number IS NOT OLD.bill_number
  OR NEW.issuer_type IS NOT OLD.issuer_type OR NEW.issuer_id IS NOT OLD.issuer_id
  OR NEW.issuer_account_id IS NOT OLD.issuer_account_id
  OR NEW.recipient_type IS NOT OLD.recipient_type OR NEW.recipient_id IS NOT OLD.recipient_id
  OR NEW.amount_cents IS NOT OLD.amount_cents OR NEW.due_at IS NOT OLD.due_at
  OR NEW.created_at IS NOT OLD.created_at
)
BEGIN
  SELECT RAISE(ABORT, 'BILL_IMMUTABLE');
END;

-- 6. Unified commercial transfers
CREATE TABLE bank_transfers (
  id TEXT PRIMARY KEY,
  transaction_number TEXT NOT NULL UNIQUE,
  source_account_id TEXT NOT NULL REFERENCES bank_accounts(id),
  destination_account_id TEXT NOT NULL REFERENCES bank_accounts(id),
  amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents > 0 AND amount_cents <= 1000000000000),
  fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(fee_cents) = 'integer' AND fee_cents >= 0 AND fee_cents <= 1000000000000),
  currency TEXT NOT NULL DEFAULT 'J$' CHECK (currency = 'J$'),
  category TEXT NOT NULL CHECK (category IN ('transfer', 'payment', 'bill_payment', 'payroll', 'refund', 'reversal', 'internal_transfer', 'fee')),
  memo TEXT NOT NULL DEFAULT '' CHECK (length(memo) <= 500),
  external_reference TEXT NOT NULL DEFAULT '' CHECK (length(external_reference) <= 180),
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json) AND length(metadata_json) <= 4096),
  initiator_type TEXT NOT NULL CHECK (initiator_type IN ('member', 'company_manager', 'service_app', 'system')),
  initiator_id TEXT NOT NULL,
  settlement_mode TEXT NOT NULL CHECK (settlement_mode IN ('instant', 'standard', 'scheduled')),
  settle_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'clearing', 'settled', 'failed', 'cancelled', 'partially_refunded', 'reversed')),
  failure_reason TEXT,
  hold_id TEXT UNIQUE REFERENCES transfer_holds(id),
  ledger_transaction_id TEXT UNIQUE REFERENCES ledger_transactions(id),
  parent_transfer_id TEXT REFERENCES bank_transfers(id),
  bill_id TEXT REFERENCES bank_bills(id),
  idempotency_key TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  clearing_at INTEGER,
  settled_at INTEGER,
  resolved_at INTEGER,
  CHECK (source_account_id != destination_account_id),
  UNIQUE (initiator_type, initiator_id, idempotency_key)
);
CREATE INDEX bank_transfers_due ON bank_transfers(status, settle_at);
CREATE INDEX bank_transfers_source ON bank_transfers(source_account_id, created_at DESC, id);
CREATE INDEX bank_transfers_dest ON bank_transfers(destination_account_id, created_at DESC, id);
CREATE INDEX bank_transfers_parent ON bank_transfers(parent_transfer_id) WHERE parent_transfer_id IS NOT NULL;
CREATE INDEX bank_transfers_bill ON bank_transfers(bill_id) WHERE bill_id IS NOT NULL;

CREATE TRIGGER bank_transfers_no_delete BEFORE DELETE ON bank_transfers BEGIN
  SELECT RAISE(ABORT, 'TRANSFER_IMMUTABLE');
END;

CREATE TRIGGER bank_transfers_immutable_fields BEFORE UPDATE ON bank_transfers
WHEN NEW.id IS NOT OLD.id OR NEW.transaction_number IS NOT OLD.transaction_number
  OR NEW.source_account_id IS NOT OLD.source_account_id OR NEW.destination_account_id IS NOT OLD.destination_account_id
  OR NEW.amount_cents IS NOT OLD.amount_cents OR NEW.fee_cents IS NOT OLD.fee_cents
  OR NEW.currency IS NOT OLD.currency OR NEW.category IS NOT OLD.category
  OR NEW.initiator_type IS NOT OLD.initiator_type OR NEW.initiator_id IS NOT OLD.initiator_id
  OR NEW.parent_transfer_id IS NOT OLD.parent_transfer_id OR NEW.bill_id IS NOT OLD.bill_id
  OR NEW.idempotency_key IS NOT OLD.idempotency_key OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'TRANSFER_IMMUTABLE');
END;

CREATE TRIGGER bank_transfers_refund_guard BEFORE INSERT ON bank_transfers
WHEN NEW.parent_transfer_id IS NOT NULL
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM bank_transfers p
    WHERE p.id = NEW.parent_transfer_id
      AND p.parent_transfer_id IS NULL
      AND p.status IN ('settled', 'partially_refunded')
      AND p.source_account_id = NEW.destination_account_id
      AND p.destination_account_id = NEW.source_account_id
  ) THEN RAISE(ABORT, 'INVALID_REFUND_TARGET') END;
  SELECT CASE WHEN (
    COALESCE((SELECT SUM(c.amount_cents) FROM bank_transfers c
      WHERE c.parent_transfer_id = NEW.parent_transfer_id
        AND c.status NOT IN ('failed', 'cancelled')), 0) + NEW.amount_cents
  ) > (SELECT p.amount_cents FROM bank_transfers p WHERE p.id = NEW.parent_transfer_id)
  THEN RAISE(ABORT, 'REFUND_EXCEEDS_ORIGINAL') END;
END;

-- 7. Update account_balances & cash_restriction_rules views
DROP VIEW account_balances;
CREATE VIEW account_balances AS
SELECT
  a.*,
  COALESCE((SELECT SUM(amount_cents) FROM fund_holds WHERE account_id = a.id AND status = 'active'), 0)
  + COALESCE((SELECT SUM(remaining_cents) FROM exchange_holds WHERE account_id = a.id AND status = 'active'), 0)
  + COALESCE((SELECT SUM(amount_cents) FROM transfer_holds WHERE account_id = a.id AND status = 'active'), 0) AS held_cents,
  a.posted_cents
  - COALESCE((SELECT SUM(amount_cents) FROM fund_holds WHERE account_id = a.id AND status = 'active'), 0)
  - COALESCE((SELECT SUM(remaining_cents) FROM exchange_holds WHERE account_id = a.id AND status = 'active'), 0)
  - COALESCE((SELECT SUM(amount_cents) FROM transfer_holds WHERE account_id = a.id AND status = 'active'), 0) AS available_cents,
  COALESCE((SELECT SUM(amount_cents) FROM bank_transfers WHERE destination_account_id = a.id AND status IN ('pending', 'clearing')), 0) AS pending_in_cents
FROM bank_accounts a;

DROP VIEW cash_restriction_rules;
CREATE VIEW cash_restriction_rules AS
SELECT r.*, a.id AS account_id
FROM financial_restrictions r
JOIN bank_accounts a
  ON (r.subject_type = 'member' AND (
    a.customer_id = r.subject_id
    OR ((SELECT restrictions_apply_owner_wide FROM transaction_system_config WHERE singleton = 1) = 1
        AND EXISTS (SELECT 1 FROM bank_account_registry reg WHERE reg.account_id = a.id AND reg.owner_type = 'member' AND reg.owner_id = r.subject_id))
  ))
  OR (r.subject_type = 'company' AND (
    EXISTS (SELECT 1 FROM economy_accounts ea WHERE ea.account_id = a.id AND ea.purpose = 'company_operating' AND ea.company_id = r.subject_id)
    OR ((SELECT restrictions_apply_owner_wide FROM transaction_system_config WHERE singleton = 1) = 1
        AND EXISTS (SELECT 1 FROM bank_account_registry reg WHERE reg.account_id = a.id AND reg.owner_type = 'company' AND reg.owner_id = r.subject_id))
  ))
LEFT JOIN financial_decisions d ON d.id = r.decision_id
WHERE r.scope IN ('cash', 'all_assets')
  AND (r.asset_id IS NULL OR r.asset_id = 'cash')
  AND r.released_at IS NULL
  AND (r.decision_id IS NULL OR (d.state IN ('issued', 'final', 'reduced') AND d.notice_at IS NOT NULL));

-- Registry immutability and close guards (defined after transfer_holds & bank_transfers)
CREATE TRIGGER account_registry_no_delete BEFORE DELETE ON bank_account_registry BEGIN
  SELECT RAISE(ABORT, 'ACCOUNT_REGISTRY_IMMUTABLE');
END;

CREATE TRIGGER account_registry_validate_update BEFORE UPDATE ON bank_account_registry BEGIN
  SELECT CASE WHEN
    NEW.account_id IS NOT OLD.account_id OR NEW.account_number IS NOT OLD.account_number
    OR NEW.owner_type IS NOT OLD.owner_type OR NEW.owner_id IS NOT OLD.owner_id
    OR NEW.account_type IS NOT OLD.account_type OR NEW.created_at IS NOT OLD.created_at
    THEN RAISE(ABORT, 'ACCOUNT_REGISTRY_IMMUTABLE') END;
  SELECT CASE WHEN NEW.status = 'closed' AND OLD.status != 'closed' AND (
    (SELECT posted_cents FROM bank_accounts WHERE id = NEW.account_id) != 0
    OR EXISTS (SELECT 1 FROM fund_holds WHERE account_id = NEW.account_id AND status = 'active')
    OR EXISTS (SELECT 1 FROM exchange_holds WHERE account_id = NEW.account_id AND status = 'active')
    OR EXISTS (SELECT 1 FROM transfer_holds WHERE account_id = NEW.account_id AND status = 'active')
    OR EXISTS (SELECT 1 FROM bank_transfers WHERE (source_account_id = NEW.account_id OR destination_account_id = NEW.account_id) AND status IN ('pending', 'clearing'))
  ) THEN RAISE(ABORT, 'ACCOUNT_NOT_EMPTY') END;
END;

-- Transfer hold triggers (defined after account_balances & cash_restriction_rules)
CREATE TRIGGER transfer_hold_validate BEFORE INSERT ON transfer_holds BEGIN
  SELECT CASE WHEN NEW.status != 'active' OR NOT EXISTS (
    SELECT 1 FROM bank_account_registry r
    JOIN account_balances a ON a.id = r.account_id
    WHERE r.account_id = NEW.account_id AND r.status = 'active'
      AND a.available_cents + (SELECT overdraft_limit_cents FROM transaction_system_config WHERE singleton = 1) >= NEW.amount_cents
  ) THEN RAISE(ABORT, 'INSUFFICIENT_FUNDS') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM account_balances a
    JOIN cash_restriction_rules r ON r.account_id = a.id
    LEFT JOIN financial_decisions d ON d.id = r.decision_id
    WHERE a.id = NEW.account_id
      AND r.starts_at <= NEW.created_at
      AND (r.expires_at IS NULL OR r.expires_at > NEW.created_at)
      AND (r.decision_id IS NULL OR d.appeal_deadline <= NEW.created_at)
    GROUP BY a.id
    HAVING a.available_cents - NEW.amount_cents < MIN(a.posted_cents, SUM(COALESCE(r.amount_cents, a.posted_cents)))
  ) THEN RAISE(ABORT, 'FINANCIAL_RESTRICTION') END;
END;

CREATE TRIGGER transfer_hold_transition BEFORE UPDATE ON transfer_holds BEGIN
  SELECT CASE WHEN OLD.status != 'active' OR NEW.status NOT IN ('settled', 'released') OR NEW.resolved_at IS NULL
    OR NEW.id IS NOT OLD.id OR NEW.account_id IS NOT OLD.account_id
    OR NEW.transfer_id IS NOT OLD.transfer_id OR NEW.amount_cents IS NOT OLD.amount_cents
    OR NEW.created_at IS NOT OLD.created_at
    THEN RAISE(ABORT, 'HOLD_CONFLICT') END;
END;

CREATE TRIGGER transfer_hold_no_delete BEFORE DELETE ON transfer_holds BEGIN
  SELECT RAISE(ABORT, 'HOLD_IMMUTABLE');
END;

-- 8. Ledger posting guard for multi-accounts (status + configurable overdraft)
CREATE TRIGGER registry_account_post BEFORE UPDATE OF state ON ledger_transactions
WHEN NEW.state = 'posted'
BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM ledger_lines l
    JOIN bank_account_registry r ON r.account_id = l.account_id
    WHERE l.transaction_id = NEW.id AND r.status = 'closed'
  ) THEN RAISE(ABORT, 'ACCOUNT_CLOSED') END;
  SELECT CASE WHEN NEW.transaction_type NOT LIKE '%refund%' AND NEW.transaction_type NOT IN ('system_reversal', 'core_refund')
    AND EXISTS (
      SELECT 1 FROM (SELECT account_id, SUM(amount_cents) AS net FROM ledger_lines WHERE transaction_id = NEW.id GROUP BY account_id) l
      JOIN bank_account_registry r ON r.account_id = l.account_id
      WHERE l.net < 0 AND r.status != 'active'
    ) THEN RAISE(ABORT, 'ACCOUNT_FROZEN') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM ledger_lines l
    JOIN bank_account_registry r ON r.account_id = l.account_id
    JOIN account_balances a ON a.id = r.account_id
    WHERE l.transaction_id = NEW.id
      AND NOT EXISTS (
        SELECT 1 FROM economy_accounts ea
        WHERE ea.account_id = r.account_id
          AND ea.purpose IN ('bank_reserve', 'company_operating', 'company_capital', 'legacy_capital')
      )
    GROUP BY a.id
    HAVING a.available_cents + SUM(l.amount_cents) < -(SELECT overdraft_limit_cents FROM transaction_system_config WHERE singleton = 1)
  ) THEN RAISE(ABORT, 'INSUFFICIENT_FUNDS') END;
END;

-- 9. Autonomous headless service / company API credentials
CREATE TABLE bank_service_credentials (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('member', 'company')),
  owner_id TEXT NOT NULL,
  allowed_account_ids_json TEXT CHECK (allowed_account_ids_json IS NULL OR json_valid(allowed_account_ids_json)),
  scopes_json TEXT NOT NULL CHECK (json_valid(scopes_json)),
  max_transfer_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(max_transfer_cents) = 'integer' AND max_transfer_cents >= 0),
  daily_budget_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(daily_budget_cents) = 'integer' AND daily_budget_cents >= max_transfer_cents),
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'revoked')),
  expires_at INTEGER,
  created_by TEXT NOT NULL REFERENCES bank_customers(id),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  last_used_at INTEGER
);
CREATE INDEX service_credentials_owner ON bank_service_credentials(owner_type, owner_id, state);

CREATE TABLE bank_service_credential_spending (
  id TEXT PRIMARY KEY,
  credential_id TEXT NOT NULL REFERENCES bank_service_credentials(id),
  amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents > 0),
  day_key TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  transfer_id TEXT NOT NULL UNIQUE REFERENCES bank_transfers(id)
);
CREATE INDEX service_credential_daily_spending ON bank_service_credential_spending(credential_id, day_key);

CREATE TRIGGER service_credential_budget BEFORE INSERT ON bank_service_credential_spending BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM bank_service_credentials c
    WHERE c.id = NEW.credential_id
      AND c.state = 'active'
      AND (c.expires_at IS NULL OR c.expires_at > NEW.occurred_at)
      AND NEW.amount_cents <= c.max_transfer_cents
      AND COALESCE((SELECT SUM(s.amount_cents) FROM bank_service_credential_spending s WHERE s.credential_id = c.id AND s.day_key = NEW.day_key), 0) + NEW.amount_cents <= c.daily_budget_cents
  ) THEN RAISE(ABORT, 'CREDENTIAL_BUDGET_EXCEEDED') END;
END;
CREATE TRIGGER service_credential_spending_no_update BEFORE UPDATE ON bank_service_credential_spending BEGIN
  SELECT RAISE(ABORT, 'CREDENTIAL_SPENDING_IMMUTABLE');
END;
CREATE TRIGGER service_credential_spending_no_delete BEFORE DELETE ON bank_service_credential_spending BEGIN
  SELECT RAISE(ABORT, 'CREDENTIAL_SPENDING_IMMUTABLE');
END;
