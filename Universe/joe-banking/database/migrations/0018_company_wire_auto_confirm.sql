-- Configurable automatic confirmation window for company-initiated outbound wires/transfers.
ALTER TABLE transaction_system_config
  ADD COLUMN company_wire_auto_confirm_enabled INTEGER NOT NULL DEFAULT 1 CHECK (company_wire_auto_confirm_enabled IN (0, 1));

ALTER TABLE transaction_system_config
  ADD COLUMN company_wire_auto_confirm_seconds INTEGER NOT NULL DEFAULT 86400 CHECK (typeof(company_wire_auto_confirm_seconds) = 'integer' AND company_wire_auto_confirm_seconds >= 0 AND company_wire_auto_confirm_seconds <= 2592000);
