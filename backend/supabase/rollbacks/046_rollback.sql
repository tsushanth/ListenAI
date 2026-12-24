-- Rollback for 046_api_key_daily_outcomes. Deploy a backend without the outcomes drain first (it only logs a warning
-- when the table is missing, so order is not critical).
DROP TABLE IF EXISTS api_key_daily_outcomes;
