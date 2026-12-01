-- Bound recovery publication lookups by the exact immutable minute key.
CREATE INDEX v101_trades_tick ON trades(tick_key,asset_id) WHERE model_version='v101';
