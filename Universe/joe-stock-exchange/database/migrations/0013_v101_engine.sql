-- Explicit closed-session cutover; installation never switches a live market.
CREATE TABLE market_model_runtime(singleton INTEGER PRIMARY KEY CHECK(singleton=1),model TEXT NOT NULL CHECK(model IN ('legacy','cutover','v101')),changed_at INTEGER,actor_id TEXT);
INSERT INTO market_model_runtime(singleton,model) VALUES(1,'legacy');
-- Estimates are current display state, not an append-only second price tape.
CREATE TABLE market_indicative_runtime(singleton INTEGER PRIMARY KEY CHECK(singleton=1),revision INTEGER NOT NULL,quotes_json TEXT NOT NULL CHECK(json_valid(quotes_json)));
INSERT INTO market_indicative_runtime VALUES(1,0,'{}');
CREATE TABLE market_engine_health(singleton INTEGER PRIMARY KEY CHECK(singleton=1),heartbeat_at INTEGER NOT NULL,bindings_ready INTEGER NOT NULL CHECK(bindings_ready IN (0,1)),error TEXT);
ALTER TABLE market_batches_v101 ADD COLUMN lease_token TEXT;
ALTER TABLE market_batches_v101 ADD COLUMN snapshot_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(snapshot_json));
CREATE TRIGGER market_snapshot_frozen BEFORE UPDATE OF snapshot_json ON market_batches_v101 WHEN OLD.state!='planning' AND NEW.snapshot_json IS NOT OLD.snapshot_json BEGIN SELECT RAISE(ABORT,'TICK_SNAPSHOT_IMMUTABLE'); END;
ALTER TABLE orders ADD COLUMN primary_offering_id TEXT REFERENCES company_public_offerings_v101(id);
ALTER TABLE orders ADD COLUMN gross_filled_cents INTEGER NOT NULL DEFAULT 0 CHECK(gross_filled_cents>=0);
ALTER TABLE orders ADD COLUMN fee_paid_cents INTEGER NOT NULL DEFAULT 0 CHECK(fee_paid_cents>=0);
ALTER TABLE assets ADD COLUMN bank_company_id TEXT;
ALTER TABLE trades ADD COLUMN model_version TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE trades ADD COLUMN tick_key TEXT;
ALTER TABLE trades ADD COLUMN effective_at INTEGER;
CREATE INDEX v101_open_orders ON orders(pricing_model,status,asset_id,side,limit_price_cents);
CREATE INDEX v101_primary_order_lookup ON orders(primary_offering_id,status);
CREATE INDEX v101_execution_time ON trades(asset_id,model_version,effective_at,id);
CREATE INDEX trades_series_history ON trades(asset_id,model_version,executed_at,id);
CREATE TABLE market_lease_assertions(parent_id TEXT NOT NULL REFERENCES market_batches_v101(id),phase TEXT NOT NULL,lease_token TEXT NOT NULL,PRIMARY KEY(parent_id,phase));
CREATE TRIGGER market_assert_live_lease BEFORE INSERT ON market_lease_assertions BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM market_batches_v101 b JOIN financial_mutex m ON m.id='market' AND m.operation_id=b.market_tick_id
 WHERE b.id=NEW.parent_id AND (b.state='settling' OR (NEW.phase='abort' AND b.state='planning')) AND b.lease_token=NEW.lease_token AND b.lease_expires_at>unixepoch())
 THEN RAISE(ABORT,'STALE_TICK_LEASE') END;
END;
CREATE TRIGGER market_assert_live_lease_update BEFORE UPDATE ON market_lease_assertions BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM market_batches_v101 b JOIN financial_mutex m ON m.id='market' AND m.operation_id=b.market_tick_id
 WHERE b.id=NEW.parent_id AND (b.state='settling' OR (NEW.phase='abort' AND b.state='planning')) AND b.lease_token=NEW.lease_token AND b.lease_expires_at>unixepoch())
 THEN RAISE(ABORT,'STALE_TICK_LEASE') END;
END;

-- Preserve Stage 1 data while adding bounded hourly chart rollups.
ALTER TABLE market_candles_v101 RENAME TO market_candles_stage1;
CREATE TABLE market_candles_v101 (
 asset_id TEXT NOT NULL REFERENCES assets(id), series TEXT NOT NULL CHECK(series IN ('trade','indicative','legacy_quote')),
 interval_key TEXT NOT NULL CHECK(interval_key IN ('minute','hour','day','week','month')), start_at INTEGER NOT NULL,end_at INTEGER NOT NULL CHECK(end_at>start_at),
 open_cents INTEGER,high_cents INTEGER,low_cents INTEGER,close_cents INTEGER,
 volume_units INTEGER NOT NULL CHECK(typeof(volume_units)='integer' AND volume_units>=0),
 trade_count INTEGER NOT NULL CHECK(typeof(trade_count)='integer' AND trade_count>=0),
 carried INTEGER NOT NULL CHECK(carried IN (0,1)),complete INTEGER NOT NULL CHECK(complete IN (0,1)),revision INTEGER NOT NULL CHECK(revision>=0),
 PRIMARY KEY(asset_id,series,interval_key,start_at),
 CHECK((open_cents IS NULL AND high_cents IS NULL AND low_cents IS NULL AND close_cents IS NULL AND trade_count=0) OR
 (open_cents IS NOT NULL AND high_cents IS NOT NULL AND low_cents IS NOT NULL AND close_cents IS NOT NULL AND open_cents>0 AND low_cents>0 AND low_cents<=open_cents AND low_cents<=close_cents AND high_cents>=open_cents AND high_cents>=close_cents)),
 CHECK(carried=0 OR (trade_count=0 AND volume_units=0))
 ,CHECK(trade_count!=0 OR volume_units=0)
);
INSERT INTO market_candles_v101 SELECT * FROM market_candles_stage1;
DROP TABLE market_candles_stage1;
