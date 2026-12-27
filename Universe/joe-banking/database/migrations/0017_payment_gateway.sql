-- Additive Merchant Payment Gateway & Automated Billing Platform.
-- Builds directly on 0016_transaction_system_reform.sql without modifying existing ledger tables.
PRAGMA foreign_keys = ON;

-- 1. Configurable gateway policy singleton (admin-editable)
CREATE TABLE gateway_config (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  default_session_ttl_seconds INTEGER NOT NULL DEFAULT 1800 CHECK (typeof(default_session_ttl_seconds) = 'integer' AND default_session_ttl_seconds BETWEEN 300 AND 86400),
  min_session_ttl_seconds INTEGER NOT NULL DEFAULT 300 CHECK (typeof(min_session_ttl_seconds) = 'integer' AND min_session_ttl_seconds >= 60),
  max_session_ttl_seconds INTEGER NOT NULL DEFAULT 86400 CHECK (typeof(max_session_ttl_seconds) = 'integer' AND max_session_ttl_seconds <= 604800),
  manual_capture_max_seconds INTEGER NOT NULL DEFAULT 604800 CHECK (typeof(manual_capture_max_seconds) = 'integer' AND manual_capture_max_seconds BETWEEN 3600 AND 2592000),
  dunning_schedule_json TEXT NOT NULL DEFAULT '[86400,259200,604800]' CHECK (json_valid(dunning_schedule_json)),
  dunning_exhausted_action TEXT NOT NULL DEFAULT 'paused' CHECK (dunning_exhausted_action IN ('paused', 'cancelled')),
  webhook_max_attempts INTEGER NOT NULL DEFAULT 6 CHECK (typeof(webhook_max_attempts) = 'integer' AND webhook_max_attempts BETWEEN 1 AND 20),
  webhook_timeout_ms INTEGER NOT NULL DEFAULT 5000 CHECK (typeof(webhook_timeout_ms) = 'integer' AND webhook_timeout_ms BETWEEN 1000 AND 15000),
  webhook_backoff_json TEXT NOT NULL DEFAULT '[60,300,900,3600,21600,86400]' CHECK (json_valid(webhook_backoff_json)),
  allow_manual_capture INTEGER NOT NULL DEFAULT 1 CHECK (allow_manual_capture IN (0, 1)),
  allow_embedded_checkout INTEGER NOT NULL DEFAULT 1 CHECK (allow_embedded_checkout IN (0, 1)),
  allow_usage_mandates INTEGER NOT NULL DEFAULT 1 CHECK (allow_usage_mandates IN (0, 1)),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_by TEXT
);
INSERT INTO gateway_config (singleton) VALUES (1);

-- 2. Dedicated monotonic sequences for mandates (JBM) and subscriptions (JBS)
CREATE TABLE gateway_number_sequences (
  prefix TEXT PRIMARY KEY CHECK (prefix IN ('JBM', 'JBS')),
  next_value INTEGER NOT NULL CHECK (typeof(next_value) = 'integer' AND next_value >= 1)
);
INSERT INTO gateway_number_sequences (prefix, next_value) VALUES
  ('JBM', 1),
  ('JBS', 1);

-- 3. Merchant integrations
CREATE TABLE gateway_merchants (
  company_id TEXT PRIMARY KEY REFERENCES economy_companies(id),
  default_settlement_account_id TEXT NOT NULL REFERENCES bank_accounts(id),
  display_name TEXT NOT NULL,
  support_url TEXT NOT NULL DEFAULT '',
  allowed_redirect_origins_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(allowed_redirect_origins_json)),
  allowed_embed_origins_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(allowed_embed_origins_json)),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

-- 4. Webhook endpoints & delivery log
CREATE TABLE gateway_webhook_endpoints (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES economy_companies(id),
  url TEXT NOT NULL,
  signing_secret TEXT NOT NULL,
  secret_prefix TEXT NOT NULL,
  events_json TEXT NOT NULL DEFAULT '["*"]' CHECK (json_valid(events_json)),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX gateway_webhooks_company ON gateway_webhook_endpoints(company_id, status);

CREATE TABLE gateway_webhook_deliveries (
  id TEXT PRIMARY KEY,
  endpoint_id TEXT NOT NULL REFERENCES gateway_webhook_endpoints(id),
  company_id TEXT NOT NULL REFERENCES economy_companies(id),
  event_id TEXT NOT NULL,
  event_kind TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed', 'dead_letter')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 6 CHECK (max_attempts >= 1),
  next_attempt_at INTEGER NOT NULL DEFAULT (unixepoch()),
  last_http_status INTEGER,
  last_error TEXT,
  delivered_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (endpoint_id, event_id)
);
CREATE INDEX gateway_deliveries_due ON gateway_webhook_deliveries(status, next_attempt_at);
CREATE INDEX gateway_deliveries_company ON gateway_webhook_deliveries(company_id, created_at DESC);

-- 5. Checkout sessions (one-time payment, standalone mandate setup, or combined)
CREATE TABLE gateway_checkout_sessions (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES economy_companies(id),
  destination_account_id TEXT NOT NULL REFERENCES bank_accounts(id),
  mode TEXT NOT NULL CHECK (mode IN ('payment', 'setup', 'payment_with_mandate')),
  client_token_hash TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  amount_cents INTEGER CHECK (amount_cents IS NULL OR (typeof(amount_cents) = 'integer' AND amount_cents > 0 AND amount_cents <= 1000000000000)),
  currency TEXT NOT NULL DEFAULT 'J$' CHECK (currency = 'J$'),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  line_items_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(line_items_json)),
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json) AND length(metadata_json) <= 4096),
  capture_mode TEXT NOT NULL DEFAULT 'automatic' CHECK (capture_mode IN ('automatic', 'manual')),
  settlement_mode TEXT NOT NULL DEFAULT 'standard' CHECK (settlement_mode IN ('standard', 'instant')),
  mandate_terms_json TEXT CHECK (mandate_terms_json IS NULL OR json_valid(mandate_terms_json)),
  return_url TEXT NOT NULL,
  cancel_url TEXT NOT NULL,
  payer_customer_id TEXT REFERENCES bank_customers(id),
  payer_account_id TEXT REFERENCES bank_accounts(id),
  capture_hold_id TEXT UNIQUE REFERENCES transfer_holds(id),
  capture_expires_at INTEGER,
  transfer_id TEXT UNIQUE REFERENCES bank_transfers(id),
  mandate_id TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'declined', 'expired', 'awaiting_capture', 'processing', 'completed', 'failed', 'cancelled')),
  expires_at INTEGER NOT NULL,
  authorized_at INTEGER,
  completed_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (company_id, idempotency_key),
  CHECK ((mode = 'setup' AND amount_cents IS NULL) OR (mode != 'setup' AND amount_cents IS NOT NULL))
);
CREATE INDEX gateway_checkout_company ON gateway_checkout_sessions(company_id, created_at DESC);
CREATE INDEX gateway_checkout_due ON gateway_checkout_sessions(status, expires_at);
CREATE INDEX gateway_checkout_capture_due ON gateway_checkout_sessions(status, capture_expires_at) WHERE status = 'awaiting_capture';

CREATE TRIGGER gateway_checkout_no_delete BEFORE DELETE ON gateway_checkout_sessions BEGIN
  SELECT RAISE(ABORT, 'CHECKOUT_IMMUTABLE');
END;

-- 6. Billing mandates (fixed recurring & usage-based authorizations)
CREATE TABLE gateway_mandates (
  id TEXT PRIMARY KEY,
  mandate_number TEXT NOT NULL UNIQUE,
  company_id TEXT NOT NULL REFERENCES economy_companies(id),
  destination_account_id TEXT NOT NULL REFERENCES bank_accounts(id),
  customer_id TEXT NOT NULL REFERENCES bank_customers(id),
  funding_account_id TEXT NOT NULL REFERENCES bank_accounts(id),
  kind TEXT NOT NULL CHECK (kind IN ('fixed_recurring', 'usage_based')),
  fixed_amount_cents INTEGER CHECK (fixed_amount_cents IS NULL OR (typeof(fixed_amount_cents) = 'integer' AND fixed_amount_cents > 0)),
  interval_days INTEGER CHECK (interval_days IS NULL OR (typeof(interval_days) = 'integer' AND interval_days BETWEEN 1 AND 366)),
  max_charge_cents INTEGER NOT NULL CHECK (typeof(max_charge_cents) = 'integer' AND max_charge_cents > 0 AND max_charge_cents <= 1000000000000),
  period_cap_cents INTEGER CHECK (period_cap_cents IS NULL OR (typeof(period_cap_cents) = 'integer' AND period_cap_cents >= max_charge_cents)),
  period_days INTEGER CHECK (period_days IS NULL OR (typeof(period_days) = 'integer' AND period_days BETWEEN 1 AND 366)),
  terms_summary TEXT NOT NULL,
  terms_hash TEXT NOT NULL,
  checkout_session_id TEXT UNIQUE REFERENCES gateway_checkout_sessions(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'revoked', 'expired')),
  expires_at INTEGER,
  revoked_at INTEGER,
  revoked_by TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX gateway_mandates_customer ON gateway_mandates(customer_id, status, created_at DESC);
CREATE INDEX gateway_mandates_company ON gateway_mandates(company_id, status, created_at DESC);

CREATE TRIGGER gateway_mandate_no_delete BEFORE DELETE ON gateway_mandates BEGIN
  SELECT RAISE(ABORT, 'MANDATE_IMMUTABLE');
END;
CREATE TRIGGER gateway_mandate_revoked_terminal BEFORE UPDATE ON gateway_mandates
WHEN OLD.status = 'revoked' AND NEW.status != 'revoked'
BEGIN
  SELECT RAISE(ABORT, 'MANDATE_REVOKED');
END;

-- 7. JoeBank-managed recurring subscriptions
CREATE TABLE gateway_subscriptions (
  id TEXT PRIMARY KEY,
  subscription_number TEXT NOT NULL UNIQUE,
  mandate_id TEXT NOT NULL REFERENCES gateway_mandates(id),
  company_id TEXT NOT NULL REFERENCES economy_companies(id),
  customer_id TEXT NOT NULL REFERENCES bank_customers(id),
  title TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents > 0),
  interval_days INTEGER NOT NULL CHECK (typeof(interval_days) = 'integer' AND interval_days BETWEEN 1 AND 366),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'past_due', 'paused', 'cancelled', 'ended')),
  current_period_start INTEGER NOT NULL,
  current_period_end INTEGER NOT NULL,
  next_charge_at INTEGER,
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  next_retry_at INTEGER,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK (cancel_at_period_end IN (0, 1)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  cancelled_at INTEGER
);
CREATE INDEX gateway_subs_due ON gateway_subscriptions(status, next_charge_at, next_retry_at);
CREATE INDEX gateway_subs_customer ON gateway_subscriptions(customer_id, status, created_at DESC);
CREATE INDEX gateway_subs_company ON gateway_subscriptions(company_id, status, created_at DESC);

-- 8. Mandate charge audit log
CREATE TABLE gateway_mandate_charges (
  id TEXT PRIMARY KEY,
  mandate_id TEXT NOT NULL REFERENCES gateway_mandates(id),
  subscription_id TEXT REFERENCES gateway_subscriptions(id),
  bill_id TEXT REFERENCES bank_bills(id),
  transfer_id TEXT UNIQUE REFERENCES bank_transfers(id),
  amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents > 0),
  description TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
  failure_code TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (mandate_id, idempotency_key)
);
CREATE INDEX gateway_charges_mandate ON gateway_mandate_charges(mandate_id, created_at DESC);

CREATE TRIGGER gateway_charge_no_delete BEFORE DELETE ON gateway_mandate_charges BEGIN
  SELECT RAISE(ABORT, 'CHARGE_IMMUTABLE');
END;
