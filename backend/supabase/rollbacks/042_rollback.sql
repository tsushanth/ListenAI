-- Rollback for 042_listen_daily_user_id.sql. Deploy the backend from before 042 first (it does not send `user_id`).
-- Rows that differ only by account are folded together (counts added), then the 041 key and functions come back.
BEGIN;
CREATE TEMP TABLE listen_daily_fold ON COMMIT DROP AS
  SELECT day, bucket, reason, sum(ok)::int ok, sum(refused)::int refused, sum(failed)::int failed FROM public.listen_daily GROUP BY 1, 2, 3;
DELETE FROM public.listen_daily;
ALTER TABLE public.listen_daily DROP CONSTRAINT listen_daily_pkey;
DROP INDEX IF EXISTS public.idx_listen_daily_user_id;
ALTER TABLE public.listen_daily DROP CONSTRAINT IF EXISTS listen_daily_user_id_shape;
ALTER TABLE public.listen_daily DROP COLUMN user_id;
INSERT INTO public.listen_daily (day, bucket, reason, ok, refused, failed) SELECT day, bucket, reason, ok, refused, failed FROM listen_daily_fold;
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
CREATE OR REPLACE FUNCTION public.listen_daily_totals(p_day DATE)
RETURNS TABLE (ok BIGINT, installs BIGINT, no_install_id BIGINT, refused BIGINT, failed BIGINT)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT coalesce(sum(d.ok), 0), count(*) FILTER (WHERE d.bucket LIKE 'id:%' AND d.ok > 0),
         coalesce(sum(d.ok) FILTER (WHERE d.bucket = 'anon'), 0), coalesce(sum(d.refused), 0), coalesce(sum(d.failed), 0)
  FROM public.listen_daily d WHERE d.day = p_day;
$$;
REVOKE ALL ON FUNCTION public.listen_daily_add(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.listen_daily_totals(DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.listen_daily_add(JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.listen_daily_totals(DATE) TO service_role;
COMMIT;
