-- Apply to a NEW empty migrated database; no test identities or test activity.
-- Reference inventory is loaded by the launch tool before this normalization.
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
