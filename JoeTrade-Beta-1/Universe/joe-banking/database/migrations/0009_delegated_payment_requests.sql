-- A delegated service may request checkout, but cannot authorize a debit.
CREATE TABLE delegated_payment_requests (
 id TEXT PRIMARY KEY,customer_id TEXT NOT NULL REFERENCES bank_customers(id),
 source_app TEXT NOT NULL,source_client_id TEXT NOT NULL,receiving_id INTEGER NOT NULL REFERENCES bank_receiving_accounts(id),
 amount_cents INTEGER NOT NULL CHECK(typeof(amount_cents)='integer' AND amount_cents BETWEEN 1 AND 1000000000000),
 description TEXT NOT NULL,reference TEXT NOT NULL,terms_hash TEXT NOT NULL,
 created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL CHECK(expires_at>created_at),
 request_key TEXT NOT NULL,request_hash TEXT NOT NULL,UNIQUE(customer_id,source_client_id,request_key)
);
ALTER TABLE direct_payments ADD COLUMN delegated_request_id TEXT REFERENCES delegated_payment_requests(id);
CREATE UNIQUE INDEX one_delegated_request_payment ON direct_payments(delegated_request_id) WHERE delegated_request_id IS NOT NULL;
CREATE TRIGGER delegated_request_no_update BEFORE UPDATE ON delegated_payment_requests BEGIN SELECT RAISE(ABORT,'DELEGATED_REQUEST_IMMUTABLE'); END;
CREATE TRIGGER delegated_request_no_delete BEFORE DELETE ON delegated_payment_requests BEGIN SELECT RAISE(ABORT,'DELEGATED_REQUEST_IMMUTABLE'); END;
CREATE TRIGGER delegated_receipt_valid BEFORE INSERT ON direct_payments WHEN NEW.delegated_request_id IS NOT NULL BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM delegated_payment_requests r WHERE r.id=NEW.delegated_request_id
 AND r.customer_id=NEW.payer_id AND r.receiving_id=NEW.receiving_id AND r.amount_cents=NEW.amount_cents
 AND r.description=NEW.description AND r.reference=NEW.reference AND r.expires_at>NEW.created_at AND NEW.kind!='owner_funding')
 THEN RAISE(ABORT,'DELEGATED_RECEIPT_INVALID') END;
END;
