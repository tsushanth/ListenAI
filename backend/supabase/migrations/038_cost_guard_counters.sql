-- backend/supabase/migrations/038_cost_guard_counters.sql
-- ============================================================================
-- Migration 038: durable, atomic counters for the cost guard (src/lib/cost). PROPOSED, NOT APPLIED: the owner applies it by hand in the
-- Supabase SQL editor BEFORE COST_GUARD_MODE is set to enforce. Additive and idempotent: new objects only.
--
-- Without this migration the default (COST_GUARD_MODE=report) keeps working: every book call fails, the guard logs "store_unavailable"
-- and lets the request through. In enforce mode a PAID feature then fails closed (503) and a free feature fails open.
--
-- One row per (UTC day, scope, key). `scope` says what is counted (id:<feature> per caller, ah:/ad:<feature> per address per hour/day,
-- fb per-feature dollars, gb global dollars, wd/dn would-deny and denied counts), `key` is a hash (never an address or an id).
-- Money is micro-USD (1 USD = 1,000,000). SECURITY: RLS on, one service_role policy, everything revoked from anon/authenticated.
-- Rollback: supabase/rollbacks/038_rollback.sql
-- ============================================================================
BEGIN;

CREATE TABLE IF NOT EXISTS public.cost_guard_counters (
    day        DATE        NOT NULL,
    scope      TEXT        NOT NULL CHECK (scope ~ '^[a-z_]{1,8}(:[a-z_]{1,24})?$'),
    key        TEXT        NOT NULL CHECK (char_length(key) BETWEEN 1 AND 64),
    n          BIGINT      NOT NULL DEFAULT 0 CHECK (n >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (day, scope, key)
);
ALTER TABLE public.cost_guard_counters ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Service role only on cost_guard_counters" ON public.cost_guard_counters;
CREATE POLICY "Service role only on cost_guard_counters" ON public.cost_guard_counters FOR ALL TO service_role USING (true) WITH CHECK (true);
REVOKE ALL ON public.cost_guard_counters FROM PUBLIC, anon, authenticated;

-- Books every item of one request, all or nothing. p_items: [{"scope":..,"key":..,"amount":..,"cap":..}, ...] (1 to 12 items, no repeats).
--   p_enforce = true : each counter is raised only if n + amount <= cap. If any counter would pass its cap, NOTHING is added and the
--                      answer is {"ok":false,"failed":<index of the first failing item in p_items>,"used":<that counter's value>}.
--   p_enforce = false: report mode, counters are raised without a cap check.
--   Success: {"ok":true,"used":{"0":n0,"1":n1,...}} with the new value of each counter, by index.
-- Atomic: the row is locked by the conflicting INSERT, the cap is re-checked after the lock, and rows are taken in sorted order so
-- parallel callers cannot deadlock or pass a cap together.
CREATE OR REPLACE FUNCTION public.cost_guard_book(p_day DATE, p_items JSONB, p_enforce BOOLEAN DEFAULT TRUE)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    it          RECORD;
    v_n         BIGINT;
    v_used      JSONB := '{}'::jsonb;
    v_fail_idx  INTEGER;
    v_fail_scope TEXT;
    v_fail_key  TEXT;
    v_cur       BIGINT;
BEGIN
    IF p_day IS NULL OR p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 12 THEN
        RAISE EXCEPTION 'invalid arguments';
    END IF;
    BEGIN
        FOR it IN
            SELECT (e.ord - 1)::int AS idx, e.v ->> 'scope' AS scope, e.v ->> 'key' AS key,
                   (e.v ->> 'amount')::bigint AS amount, (e.v ->> 'cap')::bigint AS cap
              FROM jsonb_array_elements(p_items) WITH ORDINALITY AS e(v, ord)
             ORDER BY 2, 3
        LOOP
            IF it.scope IS NULL OR it.key IS NULL OR it.amount IS NULL OR it.cap IS NULL OR it.amount < 0 OR it.cap < 0 THEN
                RAISE EXCEPTION 'invalid arguments';
            END IF;
            v_fail_idx := it.idx; v_fail_scope := it.scope; v_fail_key := it.key;
            IF p_enforce AND it.amount > it.cap THEN
                RAISE EXCEPTION 'cost_guard_cap' USING ERRCODE = 'CG001';
            END IF;
            INSERT INTO public.cost_guard_counters AS c (day, scope, key, n) VALUES (p_day, it.scope, it.key, it.amount)
            ON CONFLICT (day, scope, key) DO UPDATE SET n = c.n + EXCLUDED.n, updated_at = NOW()
                WHERE (NOT p_enforce) OR c.n + EXCLUDED.n <= it.cap
            RETURNING c.n INTO v_n;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'cost_guard_cap' USING ERRCODE = 'CG001';
            END IF;
            v_used := v_used || jsonb_build_object(it.idx::text, v_n);
        END LOOP;
    EXCEPTION WHEN SQLSTATE 'CG001' THEN
        -- The block's inserts and updates are rolled back by the handler; read the failing counter as it is now.
        SELECT n INTO v_cur FROM public.cost_guard_counters WHERE day = p_day AND scope = v_fail_scope AND key = v_fail_key;
        RETURN jsonb_build_object('ok', false, 'failed', v_fail_idx, 'used', COALESCE(v_cur, 0));
    END;
    RETURN jsonb_build_object('ok', true, 'used', v_used);
END;
$$;

-- Gives amounts back (the upstream call never ran). Never below zero. p_items: [{"scope":..,"key":..,"amount":..}, ...]
CREATE OR REPLACE FUNCTION public.cost_guard_release(p_day DATE, p_items JSONB)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE it RECORD;
BEGIN
    IF p_day IS NULL OR p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) > 12 THEN
        RAISE EXCEPTION 'invalid arguments';
    END IF;
    FOR it IN
        SELECT e.v ->> 'scope' AS scope, e.v ->> 'key' AS key, (e.v ->> 'amount')::bigint AS amount
          FROM jsonb_array_elements(p_items) AS e(v) ORDER BY 1, 2
    LOOP
        IF it.scope IS NULL OR it.key IS NULL OR it.amount IS NULL OR it.amount < 0 THEN RAISE EXCEPTION 'invalid arguments'; END IF;
        UPDATE public.cost_guard_counters SET n = GREATEST(0, n - it.amount), updated_at = NOW()
         WHERE day = p_day AND scope = it.scope AND key = it.key;
    END LOOP;
END;
$$;

-- One day's counters for the admin read: at most p_limit rows per scope, largest first.
CREATE OR REPLACE FUNCTION public.cost_guard_snapshot(p_day DATE, p_limit INTEGER DEFAULT 20)
RETURNS TABLE (scope TEXT, key TEXT, n BIGINT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT r.scope, r.key, r.n FROM (
        SELECT c.scope, c.key, c.n, row_number() OVER (PARTITION BY c.scope ORDER BY c.n DESC, c.key) AS rn
          FROM public.cost_guard_counters c WHERE c.day = p_day
    ) r WHERE r.rn <= GREATEST(1, LEAST(COALESCE(p_limit, 20), 200)) ORDER BY r.scope, r.n DESC;
$$;

CREATE OR REPLACE FUNCTION public.cost_guard_prune(p_keep_days INTEGER DEFAULT 35)
RETURNS VOID
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
    DELETE FROM public.cost_guard_counters WHERE day < (NOW() AT TIME ZONE 'utc')::date - GREATEST(7, COALESCE(p_keep_days, 35));
$$;

REVOKE ALL ON FUNCTION public.cost_guard_book(DATE, JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cost_guard_release(DATE, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cost_guard_snapshot(DATE, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cost_guard_prune(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cost_guard_book(DATE, JSONB, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.cost_guard_release(DATE, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.cost_guard_snapshot(DATE, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.cost_guard_prune(INTEGER) TO service_role;

COMMIT;
