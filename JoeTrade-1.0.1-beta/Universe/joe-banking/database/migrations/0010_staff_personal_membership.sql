-- Staff privileges do not remove verified personal membership.
-- Preserve restrictions, ledger history, balances and one-time grant records.

DROP TRIGGER hold_validate;
CREATE TRIGGER hold_validate BEFORE INSERT ON fund_holds BEGIN
  SELECT CASE WHEN NEW.status != 'active' OR NOT EXISTS (
    SELECT 1 FROM account_balances a JOIN bank_customers c ON c.id = a.customer_id
    WHERE a.id = NEW.account_id AND a.account_kind = 'transaction'
      AND c.status = 'active' AND (c.role='member' OR c.joe_auth_user_id IS NOT NULL) AND a.available_cents >= NEW.amount_cents
  ) THEN RAISE(ABORT, 'INSUFFICIENT_FUNDS') END;
END;


DROP TRIGGER wire_validate;
CREATE TRIGGER wire_validate BEFORE INSERT ON member_wires BEGIN
  SELECT CASE WHEN NEW.status != 'pending_receiver' OR NEW.resolved_at IS NOT NULL OR NEW.resolved_by IS NOT NULL
    OR NOT EXISTS (SELECT 1 FROM bank_customers WHERE id = NEW.sender_customer_id AND (role='member' OR joe_auth_user_id IS NOT NULL) AND status = 'active')
    OR NOT EXISTS (SELECT 1 FROM bank_customers WHERE id = NEW.receiver_customer_id AND (role='member' OR joe_auth_user_id IS NOT NULL) AND status = 'active')
    OR NOT EXISTS (SELECT 1 FROM bank_accounts WHERE customer_id = NEW.receiver_customer_id AND account_kind = 'transaction')
    OR NOT EXISTS (SELECT 1 FROM fund_holds h JOIN bank_accounts a ON a.id = h.account_id
      WHERE h.id = NEW.hold_id AND a.customer_id = NEW.sender_customer_id AND h.status = 'active'
        AND h.purpose = 'member_wire' AND h.external_reference = NEW.id AND h.amount_cents = NEW.amount_cents)
    THEN RAISE(ABORT, 'WIRE_NOT_ALLOWED') END;
END;


DROP TRIGGER wire_validate_resolution;
CREATE TRIGGER wire_validate_resolution BEFORE UPDATE ON member_wires BEGIN
  SELECT CASE WHEN OLD.status != 'pending_receiver' OR NEW.status NOT IN ('accepted', 'declined', 'cancelled_by_sender')
    OR NEW.id IS NOT OLD.id OR NEW.sender_customer_id IS NOT OLD.sender_customer_id
    OR NEW.receiver_customer_id IS NOT OLD.receiver_customer_id OR NEW.amount_cents IS NOT OLD.amount_cents
    OR NEW.memo IS NOT OLD.memo OR NEW.hold_id IS NOT OLD.hold_id OR NEW.created_at IS NOT OLD.created_at
    OR NEW.resolved_at IS NULL OR NEW.resolved_by IS NULL
    THEN RAISE(ABORT, 'WIRE_CONFLICT') END;
  SELECT CASE WHEN
    (NEW.status = 'cancelled_by_sender' AND NEW.resolved_by != OLD.sender_customer_id)
    OR (NEW.status IN ('accepted', 'declined') AND NEW.resolved_by != OLD.receiver_customer_id)
    OR NOT EXISTS (SELECT 1 FROM bank_customers WHERE id = NEW.resolved_by AND (role='member' OR joe_auth_user_id IS NOT NULL) AND status = 'active')
    OR (NEW.status = 'accepted' AND (
      NOT EXISTS (SELECT 1 FROM bank_customers WHERE id = NEW.sender_customer_id AND (role='member' OR joe_auth_user_id IS NOT NULL) AND status = 'active')
      OR NOT EXISTS (SELECT 1 FROM bank_customers WHERE id = NEW.receiver_customer_id AND (role='member' OR joe_auth_user_id IS NOT NULL) AND status = 'active')))
    THEN RAISE(ABORT, 'WIRE_NOT_ALLOWED') END;
END;


DROP TRIGGER exchange_hold_validate;
CREATE TRIGGER exchange_hold_validate BEFORE INSERT ON exchange_holds BEGIN
 SELECT CASE WHEN NEW.status!='active' OR NEW.remaining_cents!=NEW.amount_cents OR NOT EXISTS (
 SELECT 1 FROM account_balances a JOIN bank_customers c ON c.id=a.customer_id WHERE a.id=NEW.account_id AND c.id=NEW.customer_id AND (c.role='member' OR c.joe_auth_user_id IS NOT NULL) AND c.status='active' AND a.account_kind='transaction' AND a.available_cents>=NEW.amount_cents
 ) THEN RAISE(ABORT,'INSUFFICIENT_FUNDS') END;
END;


DROP TRIGGER active_member_post;
CREATE TRIGGER active_member_post BEFORE UPDATE OF state ON ledger_transactions WHEN NEW.state='posted' AND NEW.transaction_type IN ('exchange_payment','exchange_capital','exchange_settlement') BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM ledger_lines l JOIN bank_accounts a ON a.id=l.account_id JOIN bank_customers c ON c.id=a.customer_id WHERE l.transaction_id=NEW.id AND (c.status!='active' OR (c.role!='member' AND c.joe_auth_user_id IS NULL))) THEN RAISE(ABORT,'MEMBER_UNAVAILABLE') END;
END;


DROP TRIGGER economy_post_active_member;
CREATE TRIGGER economy_post_active_member BEFORE UPDATE OF state ON ledger_transactions WHEN NEW.state='posted' AND NEW.transaction_type LIKE 'economy_%' BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM ledger_lines l JOIN bank_accounts a ON a.id=l.account_id JOIN bank_customers c ON c.id=a.customer_id
 WHERE l.transaction_id=NEW.id AND ((c.role!='member' AND c.joe_auth_user_id IS NULL) OR c.status!='active')) THEN RAISE(ABORT,'MEMBER_UNAVAILABLE') END;
END;


-- Missing personal accounts start at zero. This migration never issues money.
INSERT OR IGNORE INTO bank_accounts(id,customer_id,account_kind)
 SELECT id||'-transaction',id,'transaction' FROM bank_customers
 WHERE joe_auth_user_id IS NOT NULL AND status IN ('active','frozen');
INSERT OR IGNORE INTO bank_accounts(id,customer_id,account_kind)
 SELECT id||'-flexible_deposit',id,'flexible_deposit' FROM bank_customers
 WHERE joe_auth_user_id IS NOT NULL AND status IN ('active','frozen');
