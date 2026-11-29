-- Persist hourly and daily anchors independently from minute tick frequency.
ALTER TABLE assets ADD COLUMN tick_hour_key TEXT;
ALTER TABLE assets ADD COLUMN tick_hour_open_cents INTEGER;
ALTER TABLE assets ADD COLUMN market_session_date TEXT;
