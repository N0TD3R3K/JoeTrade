-- Dormant 1.0.1-beta contracts. Legacy books and minute pricing stay unchanged.
ALTER TABLE orders ADD COLUMN pricing_model TEXT NOT NULL DEFAULT 'legacy' CHECK(pricing_model IN ('legacy','v101'));
ALTER TABLE orders ADD COLUMN eligible_tick_key TEXT;
CREATE TABLE market_order_acceptances (
 sequence INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
 accepted_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE TRIGGER v101_order_acceptance AFTER INSERT ON orders WHEN NEW.pricing_model='v101' BEGIN
 INSERT INTO market_order_acceptances(order_id) VALUES(NEW.id);
END;
CREATE TRIGGER v101_order_terms_immutable BEFORE UPDATE ON orders
 WHEN NEW.pricing_model IS NOT OLD.pricing_model OR (OLD.pricing_model='v101' AND
 (NEW.user_id IS NOT OLD.user_id OR NEW.asset_id IS NOT OLD.asset_id OR NEW.side IS NOT OLD.side
 OR NEW.limit_price_cents IS NOT OLD.limit_price_cents OR NEW.quantity IS NOT OLD.quantity OR NEW.eligible_tick_key IS NOT OLD.eligible_tick_key))
 BEGIN SELECT RAISE(ABORT,'ORDER_TERMS_IMMUTABLE'); END;
CREATE TRIGGER order_acceptance_no_update BEFORE UPDATE ON market_order_acceptances BEGIN SELECT RAISE(ABORT,'ACCEPTANCE_IMMUTABLE'); END;
CREATE TRIGGER order_acceptance_no_delete BEFORE DELETE ON market_order_acceptances BEGIN SELECT RAISE(ABORT,'ACCEPTANCE_IMMUTABLE'); END;
CREATE INDEX v101_active_book ON orders(asset_id,pricing_model,status,side,limit_price_cents);

ALTER TABLE assets ADD COLUMN price_model TEXT NOT NULL DEFAULT 'legacy_quote' CHECK(price_model IN ('legacy_quote','trade'));
ALTER TABLE assets ADD COLUMN last_trade_price_cents INTEGER CHECK(last_trade_price_cents IS NULL OR last_trade_price_cents>0);
ALTER TABLE assets ADD COLUMN last_trade_at INTEGER;
ALTER TABLE assets ADD COLUMN reference_price_cents INTEGER CHECK(reference_price_cents IS NULL OR reference_price_cents>0);
ALTER TABLE assets ADD COLUMN first_public_session TEXT;
ALTER TABLE assets ADD COLUMN limit_halt_session TEXT;
ALTER TABLE assets ADD COLUMN limit_halt_direction TEXT CHECK(limit_halt_direction IS NULL OR limit_halt_direction IN ('up','down'));
ALTER TABLE assets ADD COLUMN limit_halt_at INTEGER;

CREATE TABLE market_batches_v101 (
 id TEXT PRIMARY KEY, tick_key TEXT NOT NULL UNIQUE, market_tick_id TEXT NOT NULL UNIQUE REFERENCES market_ticks(id),
 state TEXT NOT NULL CHECK(state IN ('planning','settling','complete','failed')),
 snapshot_max_sequence INTEGER NOT NULL CHECK(snapshot_max_sequence>=0), market_revision INTEGER NOT NULL CHECK(market_revision>=0),
 lease_expires_at INTEGER NOT NULL, summary_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(summary_json)),
 created_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE TABLE market_fill_intents_v101 (
 id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES market_batches_v101(id),
 fill_sequence INTEGER NOT NULL CHECK(fill_sequence>0), buy_order_id TEXT NOT NULL REFERENCES orders(id), sell_order_id TEXT NOT NULL REFERENCES orders(id),
 quantity_units INTEGER NOT NULL CHECK(typeof(quantity_units)='integer' AND quantity_units>0),
 execution_price_cents INTEGER NOT NULL CHECK(typeof(execution_price_cents)='integer' AND execution_price_cents>0),
 idempotency_key TEXT NOT NULL UNIQUE, bank_operation_id TEXT UNIQUE,
 exchange_operation_id TEXT UNIQUE REFERENCES financial_operations(id),
 state TEXT NOT NULL CHECK(state IN ('planned','bank_pending','bank_committed','complete','failed')),
 evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)), UNIQUE(parent_id,fill_sequence), CHECK(buy_order_id!=sell_order_id)
);
CREATE INDEX market_fills_pending ON market_fill_intents_v101(parent_id,state,fill_sequence);
CREATE TRIGGER market_batch_identity BEFORE UPDATE ON market_batches_v101
 WHEN NEW.id IS NOT OLD.id OR NEW.tick_key IS NOT OLD.tick_key OR NEW.market_tick_id IS NOT OLD.market_tick_id
 OR NEW.snapshot_max_sequence IS NOT OLD.snapshot_max_sequence OR NEW.market_revision IS NOT OLD.market_revision
 OR NEW.created_at IS NOT OLD.created_at OR OLD.state IN ('complete','failed')
 BEGIN SELECT RAISE(ABORT,'TICK_SNAPSHOT_IMMUTABLE'); END;
CREATE TRIGGER market_batch_complete_guard BEFORE UPDATE OF state ON market_batches_v101
 WHEN NEW.state='complete' AND EXISTS(SELECT 1 FROM market_fill_intents_v101 WHERE parent_id=NEW.id AND state NOT IN ('complete','failed'))
 BEGIN SELECT RAISE(ABORT,'TICK_CHILDREN_PENDING'); END;
CREATE TRIGGER fill_intent_terms_immutable BEFORE UPDATE ON market_fill_intents_v101
 WHEN NEW.id IS NOT OLD.id OR NEW.parent_id IS NOT OLD.parent_id OR NEW.fill_sequence IS NOT OLD.fill_sequence
 OR NEW.buy_order_id IS NOT OLD.buy_order_id OR NEW.sell_order_id IS NOT OLD.sell_order_id
 OR NEW.quantity_units IS NOT OLD.quantity_units OR NEW.execution_price_cents IS NOT OLD.execution_price_cents
 OR NEW.idempotency_key IS NOT OLD.idempotency_key OR NEW.evidence_json IS NOT OLD.evidence_json
 OR (OLD.bank_operation_id IS NOT NULL AND NEW.bank_operation_id IS NOT OLD.bank_operation_id)
 OR (OLD.exchange_operation_id IS NOT NULL AND NEW.exchange_operation_id IS NOT OLD.exchange_operation_id)
 OR OLD.state IN ('complete','failed')
 BEGIN SELECT RAISE(ABORT,'FILL_INTENT_IMMUTABLE'); END;
CREATE TRIGGER fill_intent_transition BEFORE UPDATE OF state ON market_fill_intents_v101
 WHEN NEW.state!=OLD.state AND NOT (
   (OLD.state='planned' AND NEW.state IN ('bank_pending','failed')) OR
   (OLD.state='bank_pending' AND NEW.state IN ('bank_committed','failed')) OR
   (OLD.state='bank_committed' AND NEW.state='complete'))
 BEGIN SELECT RAISE(ABORT,'FILL_STATE_CONFLICT'); END;

CREATE TABLE market_candles_v101 (
 asset_id TEXT NOT NULL REFERENCES assets(id), series TEXT NOT NULL CHECK(series IN ('trade','indicative','legacy_quote')),
 interval_key TEXT NOT NULL CHECK(interval_key IN ('minute','day','week','month')), start_at INTEGER NOT NULL,end_at INTEGER NOT NULL CHECK(end_at>start_at),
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
CREATE TABLE market_event_targets_v101 (
 event_id TEXT NOT NULL REFERENCES news_events(id),asset_id TEXT NOT NULL REFERENCES assets(id),
 series TEXT NOT NULL CHECK(series='indicative'),state TEXT NOT NULL CHECK(state IN ('pending','applied','expired')),
 consumed_batch_id TEXT REFERENCES market_batches_v101(id),expires_at INTEGER,
 PRIMARY KEY(event_id,asset_id,series),CHECK((state='applied' AND consumed_batch_id IS NOT NULL) OR (state!='applied' AND consumed_batch_id IS NULL))
);

CREATE TABLE company_public_offerings_v101 (
 id TEXT PRIMARY KEY,bank_company_id TEXT NOT NULL UNIQUE,owner_user_id TEXT NOT NULL REFERENCES users(id),
 ticker TEXT NOT NULL UNIQUE,asset_id TEXT UNIQUE REFERENCES assets(id),
 state TEXT NOT NULL CHECK(state IN ('draft','reviewed','funding_reserved','publishing','offering_open','offering_complete','paused','withdrawn')),
 cash_snapshot_cents INTEGER NOT NULL CHECK(typeof(cash_snapshot_cents)='integer' AND cash_snapshot_cents>=500000),
 total_shares INTEGER NOT NULL CHECK(typeof(total_shares)='integer' AND total_shares BETWEEN 1 AND 1000000),
 public_shares INTEGER NOT NULL CHECK(typeof(public_shares)='integer' AND public_shares BETWEEN 1 AND total_shares AND public_shares*2>=total_shares),
 sold_shares INTEGER NOT NULL DEFAULT 0 CHECK(typeof(sold_shares)='integer' AND sold_shares BETWEEN 0 AND public_shares),
 initial_price_cents INTEGER NOT NULL CHECK(typeof(initial_price_cents)='integer' AND initial_price_cents>=500),
 locked_capital_cents INTEGER NOT NULL CHECK(locked_capital_cents=100000),terms_hash TEXT NOT NULL,
 capital_operation_id TEXT UNIQUE,created_at INTEGER NOT NULL DEFAULT(unixepoch()),
 CHECK(initial_price_cents*public_shares BETWEEN 250000 AND 1000000000000),
 CHECK(initial_price_cents*total_shares BETWEEN cash_snapshot_cents AND 1000000000000)
);
