-- FIRST BETA INITIALIZATION ONLY, after every migration on a NEW empty database.
-- Fails on a second run; no customer identities, grants or test activity.
CREATE TABLE beta_initialization (version TEXT PRIMARY KEY,initialized_at INTEGER NOT NULL);
INSERT INTO beta_initialization VALUES('beta-1',unixepoch());
CREATE TABLE beta_empty_guard (ok INTEGER CHECK(ok=1));
INSERT INTO beta_empty_guard SELECT CASE WHEN
 (SELECT COUNT(*) FROM bank_customers)=0 AND (SELECT COUNT(*) FROM ledger_transactions)=0
 AND (SELECT COUNT(*) FROM economy_companies)=0 AND (SELECT COUNT(*) FROM economy_policy_versions)=0 THEN 1 ELSE 0 END;
DROP TABLE beta_empty_guard;
INSERT INTO bank_customers(id,display_name,username,email,role,status)
 VALUES('beta-bootstrap-system','Beta initialization record','beta.bootstrap','bootstrap@joetrade.invalid','administrator','suspended');
INSERT INTO economy_policy_versions(id,version,state,rules_json,approved_by,approved_at)
 VALUES('beta-policy-1',1,'approved','{"designVersion":"economy-v2","initialRatePpm":10000,"lendingBudgetCents":0,"redistributionBudgetCents":0,"openingGrantsEnabled":false,"loans":[]}','beta-bootstrap-system',unixepoch());
UPDATE economy_runtime SET active_policy_id='beta-policy-1',rate_ppm=10000,rate_version=1,rate_checkpoint=unixepoch() WHERE singleton=1;
INSERT INTO economy_rate_history(version,rate_ppm,effective_at) VALUES(1,10000,unixepoch());
INSERT INTO bank_accounts(id,account_kind) VALUES('economy-reserve','internal_clearing'),('economy-issuance','internal_clearing');
INSERT INTO economy_accounts(account_id,purpose) VALUES('economy-reserve','bank_reserve'),('economy-issuance','issuance');
INSERT INTO ledger_transactions(id,transaction_type,business_reference,description,actor_id)
 VALUES('beta-opening-reserve','economy_reserve_initialization','beta-1:opening-reserve','Owner-requested first beta bank reserve','beta-bootstrap-system');
INSERT INTO ledger_lines(id,transaction_id,account_id,amount_cents) VALUES
 ('beta-reserve-debit','beta-opening-reserve','economy-issuance',-10000000),
 ('beta-reserve-credit','beta-opening-reserve','economy-reserve',10000000);
UPDATE ledger_transactions SET state='posted' WHERE id='beta-opening-reserve';
INSERT INTO bank_reserve_initializations(singleton,initial_cents,policy_id,ledger_transaction_id) VALUES(1,10000000,'beta-policy-1','beta-opening-reserve');
