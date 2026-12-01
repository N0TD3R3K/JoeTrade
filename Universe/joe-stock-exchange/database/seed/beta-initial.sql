-- Apply to a NEW empty migrated database; no test identities or test activity.
-- Reference inventory is loaded by the launch tool before this normalization.
-- The file also refuses human accounts or trading activity if run outside the tool.
CREATE TABLE beta_exchange_empty_guard (ok INTEGER CHECK(ok=1));
INSERT INTO beta_exchange_empty_guard SELECT CASE WHEN
 NOT EXISTS(SELECT 1 FROM users WHERE id!='usr-joese-issuer')
 AND NOT EXISTS(SELECT 1 FROM trades)
 AND NOT EXISTS(SELECT 1 FROM orders WHERE user_id!='usr-joese-issuer')
 AND NOT EXISTS(SELECT 1 FROM financial_operations)
 THEN 1 ELSE 0 END;
DROP TABLE beta_exchange_empty_guard;
CREATE TABLE beta_initialization (version TEXT PRIMARY KEY,initialized_at INTEGER NOT NULL);
INSERT INTO beta_initialization VALUES('beta-1',unixepoch());
UPDATE assets SET open_price_cents=current_price_cents,high_price_cents=current_price_cents,
 low_price_cents=current_price_cents,close_price_cents=current_price_cents,
 previous_close_cents=current_price_cents,below_one_close_count=0,
 tick_hour_key=NULL,tick_hour_open_cents=NULL,market_session_date=NULL;
DELETE FROM news_events;
DELETE FROM price_points;
INSERT INTO price_points(id,asset_id,price_cents,recorded_at)
 SELECT 'beta-start-'||id,id,current_price_cents,CURRENT_TIMESTAMP FROM assets;
