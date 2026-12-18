-- Rollback for 041_listen_daily_reason.sql. Deploy the backend from before 041 first (it does not send `reason`).
-- Rows that differ only by reason are folded together (counts added), then the old key and function come back.
BEGIN;
CREATE TEMP TABLE listen_daily_fold ON COMMIT DROP AS
  SELECT day, CASE WHEN reason = '' THEN bucket ELSE 'r:' || reason END AS bucket, sum(ok)::int ok, sum(refused)::int refused, sum(failed)::int failed
  FROM public.listen_daily GROUP BY 1, 2;
DELETE FROM public.listen_daily;
ALTER TABLE public.listen_daily DROP CONSTRAINT listen_daily_pkey;
ALTER TABLE public.listen_daily DROP CONSTRAINT IF EXISTS listen_daily_reason_len;
ALTER TABLE public.listen_daily DROP COLUMN reason;
INSERT INTO public.listen_daily (day, bucket, ok, refused, failed) SELECT day, left(bucket, 40), sum(ok), sum(refused), sum(failed) FROM listen_daily_fold GROUP BY 1, 2;
ALTER TABLE public.listen_daily ADD CONSTRAINT listen_daily_pkey PRIMARY KEY (day, bucket);
CREATE OR REPLACE FUNCTION public.listen_daily_add(p_rows JSONB) RETURNS VOID
LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  INSERT INTO public.listen_daily AS d (day, bucket, ok, refused, failed)
  SELECT r.day, r.bucket, sum(r.ok), sum(r.refused), sum(r.failed)
  FROM jsonb_to_recordset(p_rows) AS r(day DATE, bucket TEXT, ok INTEGER, refused INTEGER, failed INTEGER)
  GROUP BY r.day, r.bucket
  ON CONFLICT (day, bucket) DO UPDATE SET ok = d.ok + excluded.ok, refused = d.refused + excluded.refused, failed = d.failed + excluded.failed;
  DELETE FROM public.listen_daily WHERE day < (now() AT TIME ZONE 'utc')::date - 180;
$$;
REVOKE ALL ON FUNCTION public.listen_daily_add(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.listen_daily_add(JSONB) TO service_role;
COMMIT;
