-- Scope evidence only. No existing decision, restriction or money is changed.
ALTER TABLE financial_decisions ADD COLUMN scope_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(scope_json));
ALTER TABLE financial_decisions ADD COLUMN original_scope_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(original_scope_json));
