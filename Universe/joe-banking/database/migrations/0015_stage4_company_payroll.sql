CREATE TABLE company_weekly_employees(
 id TEXT PRIMARY KEY,company_id TEXT NOT NULL REFERENCES economy_companies(id),employee_id TEXT NOT NULL REFERENCES bank_customers(id),authorized_by TEXT NOT NULL REFERENCES bank_customers(id),weekly_cents INTEGER NOT NULL CHECK(weekly_cents>0),terms_hash TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('invited','active','ended','declined')),created_at INTEGER NOT NULL,accepted_at INTEGER,next_due INTEGER,ends_at INTEGER
);
CREATE UNIQUE INDEX weekly_employee_current ON company_weekly_employees(company_id,employee_id) WHERE state IN ('invited','active');
CREATE INDEX weekly_employee_due ON company_weekly_employees(next_due,state);
CREATE TRIGGER weekly_terms_frozen BEFORE UPDATE ON company_weekly_employees WHEN NEW.company_id IS NOT OLD.company_id OR NEW.employee_id IS NOT OLD.employee_id OR NEW.authorized_by IS NOT OLD.authorized_by OR NEW.weekly_cents IS NOT OLD.weekly_cents OR NEW.terms_hash IS NOT OLD.terms_hash BEGIN SELECT RAISE(ABORT,'WAGE_TERMS_IMMUTABLE'); END;
CREATE TABLE company_weekly_payments(schedule_id TEXT NOT NULL REFERENCES company_weekly_employees(id),due_at INTEGER NOT NULL,amount_cents INTEGER NOT NULL CHECK(amount_cents>0),ledger_id TEXT NOT NULL UNIQUE REFERENCES ledger_transactions(id),PRIMARY KEY(schedule_id,due_at));
CREATE TRIGGER weekly_receipt_frozen BEFORE UPDATE ON company_weekly_payments BEGIN SELECT RAISE(ABORT,'WAGE_RECEIPT_IMMUTABLE'); END;
CREATE TRIGGER weekly_receipt_no_delete BEFORE DELETE ON company_weekly_payments BEGIN SELECT RAISE(ABORT,'WAGE_RECEIPT_IMMUTABLE'); END;
CREATE TABLE company_native_payments(id TEXT PRIMARY KEY,company_id TEXT NOT NULL REFERENCES economy_companies(id),recipient_kind TEXT NOT NULL,recipient_id TEXT NOT NULL,amount_cents INTEGER NOT NULL,description TEXT NOT NULL,ledger_id TEXT NOT NULL UNIQUE REFERENCES ledger_transactions(id),created_at INTEGER NOT NULL);
