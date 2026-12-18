-- backend/supabase/migrations/041_listen_daily_reason.sql
-- Migration 041: every listen_daily row names its install. Refused and failed rows used to carry their reason IN the bucket
-- ('r:<reason>' or '-') and therefore no install; the reason now has its own column and the bucket is always the hashed install
-- ('id:...') or 'anon'. Additive: existing rows keep reason '' and are not rewritten (they cannot be attributed to an install).
-- listen_daily_totals is unchanged (same sums). listen_daily_add accepts rows with or without `reason`, so the backend before
-- this change keeps working once this is applied: apply it BEFORE deploying the backend that sends `reason`.
-- Rollback: supabase/rollbacks/041_rollback.sql
BEGIN;

ALTER TABLE public.listen_daily ADD COLUMN IF NOT EXISTS reason TEXT NOT NULL DEFAULT '';
ALTER TABLE public.listen_daily DROP CONSTRAINT IF EXISTS listen_daily_reason_len;
ALTER TABLE public.listen_daily ADD CONSTRAINT listen_daily_reason_len CHECK (char_length(reason) <= 40);
ALTER TABLE public.listen_daily DROP CONSTRAINT listen_daily_pkey;
ALTER TABLE public.listen_daily ADD CONSTRAINT listen_daily_pkey PRIMARY KEY (day, bucket, reason);

CREATE OR REPLACE FUNCTION public.listen_daily_add(p_rows JSONB) RETURNS VOID
LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  INSERT INTO public.listen_daily AS d (day, bucket, reason, ok, refused, failed)
  SELECT r.day, r.bucket, coalesce(r.reason, ''), sum(r.ok), sum(r.refused), sum(r.failed)
  FROM jsonb_to_recordset(p_rows) AS r(day DATE, bucket TEXT, reason TEXT, ok INTEGER, refused INTEGER, failed INTEGER)
  GROUP BY r.day, r.bucket, coalesce(r.reason, '')
  ON CONFLICT (day, bucket, reason) DO UPDATE SET ok = d.ok + excluded.ok, refused = d.refused + excluded.refused, failed = d.failed + excluded.failed;
  DELETE FROM public.listen_daily WHERE day < (now() AT TIME ZONE 'utc')::date - 180;
$$;
REVOKE ALL ON FUNCTION public.listen_daily_add(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.listen_daily_add(JSONB) TO service_role;

COMMIT;
