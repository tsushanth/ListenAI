-- backend/supabase/migrations/042_listen_daily_user_id.sql
-- Migration 042: listen_daily rows carry the signed-in account (owner decision 2026-12-18, win-back D9; privacy policy section 3
-- updated the same day). `user_id` is the Supabase user id the backend verified from the bearer token on
-- POST /api/realtime-tts/authorize, plain like every other user_id column here; '' when the caller was not signed in.
-- Account deletion removes an account's rows (accountDeletionStore USER_ROW_TARGETS). Additive: existing rows get ''.
-- listen_daily_add accepts rows with or without `user_id`, so the running backend keeps working: apply BEFORE deploying.
-- listen_daily_totals counts installs as DISTINCT buckets (one install can now have a row per account on a day).
-- Rollback: supabase/rollbacks/042_rollback.sql
BEGIN;

ALTER TABLE public.listen_daily ADD COLUMN IF NOT EXISTS user_id TEXT NOT NULL DEFAULT '';
ALTER TABLE public.listen_daily DROP CONSTRAINT IF EXISTS listen_daily_user_id_shape;
ALTER TABLE public.listen_daily ADD CONSTRAINT listen_daily_user_id_shape
  CHECK (user_id = '' OR user_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
ALTER TABLE public.listen_daily DROP CONSTRAINT listen_daily_pkey;
ALTER TABLE public.listen_daily ADD CONSTRAINT listen_daily_pkey PRIMARY KEY (day, bucket, reason, user_id);
CREATE INDEX IF NOT EXISTS idx_listen_daily_user_id ON public.listen_daily (user_id) WHERE user_id <> '';

CREATE OR REPLACE FUNCTION public.listen_daily_add(p_rows JSONB) RETURNS VOID
LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  INSERT INTO public.listen_daily AS d (day, bucket, reason, user_id, ok, refused, failed)
  SELECT r.day, r.bucket, coalesce(r.reason, ''), coalesce(r.user_id, ''), sum(r.ok), sum(r.refused), sum(r.failed)
  FROM jsonb_to_recordset(p_rows) AS r(day DATE, bucket TEXT, reason TEXT, user_id TEXT, ok INTEGER, refused INTEGER, failed INTEGER)
  GROUP BY r.day, r.bucket, coalesce(r.reason, ''), coalesce(r.user_id, '')
  ON CONFLICT (day, bucket, reason, user_id) DO UPDATE SET ok = d.ok + excluded.ok, refused = d.refused + excluded.refused, failed = d.failed + excluded.failed;
  DELETE FROM public.listen_daily WHERE day < (now() AT TIME ZONE 'utc')::date - 180;
$$;

CREATE OR REPLACE FUNCTION public.listen_daily_totals(p_day DATE)
RETURNS TABLE (ok BIGINT, installs BIGINT, no_install_id BIGINT, refused BIGINT, failed BIGINT)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT coalesce(sum(d.ok), 0),
         count(DISTINCT d.bucket) FILTER (WHERE d.bucket LIKE 'id:%' AND d.ok > 0),
         coalesce(sum(d.ok) FILTER (WHERE d.bucket = 'anon'), 0),
         coalesce(sum(d.refused), 0),
         coalesce(sum(d.failed), 0)
  FROM public.listen_daily d WHERE d.day = p_day;
$$;
REVOKE ALL ON FUNCTION public.listen_daily_add(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.listen_daily_totals(DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.listen_daily_add(JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.listen_daily_totals(DATE) TO service_role;

COMMIT;
