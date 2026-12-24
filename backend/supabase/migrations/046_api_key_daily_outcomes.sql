-- 046: per developer API key, per UTC day request outcomes (ReadAloud API usage report, owner 2026-12-24).
-- Source: the realtime-tts gateway counts outcomes in memory and keeps them in outcomes-daily.json next to its key
-- store; the backend pulls GET /admin/outcomes every 10 minutes and upserts the ABSOLUTE counts here (idempotent).
-- One row per (day, key_id, route, engine). key_id is the gateway key id, or 'unattributed' for an rtts_-shaped key
-- that matched no key.
-- Stored (and nothing else): day, gateway key id, route (method + path with ids replaced), engine name, request
-- counts by status class, 401 and 402 counts by reason, p50/p95 latency and the latency histogram behind them.
-- Never a request body, text, raw key, voice name or IP address.
-- SECURITY: RLS on, one service_role policy, anon/authenticated revoked (same pattern as 033/034/035).
CREATE TABLE IF NOT EXISTS api_key_daily_outcomes (
    day               DATE        NOT NULL,
    key_id            TEXT        NOT NULL CHECK (char_length(key_id) BETWEEN 1 AND 64),
    route             TEXT        NOT NULL CHECK (char_length(route) <= 100),
    engine            TEXT        NOT NULL DEFAULT '' CHECK (char_length(engine) <= 40),
    requests          INTEGER     NOT NULL DEFAULT 0 CHECK (requests >= 0),
    status_2xx        INTEGER     NOT NULL DEFAULT 0 CHECK (status_2xx >= 0),
    status_4xx        INTEGER     NOT NULL DEFAULT 0 CHECK (status_4xx >= 0),
    status_5xx        INTEGER     NOT NULL DEFAULT 0 CHECK (status_5xx >= 0),
    unauthorized      JSONB       NOT NULL DEFAULT '{}'::jsonb,
    payment_required  JSONB       NOT NULL DEFAULT '{}'::jsonb,
    p50_ms            INTEGER,
    p95_ms            INTEGER,
    latency_hist      INTEGER[]   NOT NULL DEFAULT '{}',
    last_at           TIMESTAMPTZ,
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (day, key_id, route, engine)
);
CREATE INDEX IF NOT EXISTS idx_api_key_daily_outcomes_key_day ON api_key_daily_outcomes(key_id, day DESC);

ALTER TABLE api_key_daily_outcomes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Service role only on api_key_daily_outcomes" ON api_key_daily_outcomes;
CREATE POLICY "Service role only on api_key_daily_outcomes" ON api_key_daily_outcomes
    FOR ALL TO service_role USING (true) WITH CHECK (true);
REVOKE ALL ON api_key_daily_outcomes FROM anon, authenticated;
