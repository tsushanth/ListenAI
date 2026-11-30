-- Rollback of migration 038 (cost guard counters). Safe while COST_GUARD_MODE=report: the guard then logs store_unavailable and allows.
DROP FUNCTION IF EXISTS public.cost_guard_prune(INTEGER);
DROP FUNCTION IF EXISTS public.cost_guard_snapshot(DATE, INTEGER);
DROP FUNCTION IF EXISTS public.cost_guard_release(DATE, JSONB);
DROP FUNCTION IF EXISTS public.cost_guard_book(DATE, JSONB, BOOLEAN);
DROP TABLE IF EXISTS public.cost_guard_counters;
