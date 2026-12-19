-- Migration 043: server-side record of who pays through RevenueCat (Google Play / App Store / RevenueCat web billing).
-- Owner approval 2026-12-18 ("yes add the webhook secret"). Fed by POST /api/webhooks/revenuecat (routes/revenuecatWebhook.ts).
--
-- Replaces the shape created by hand from the never-merged PR #141 (revenuecat_entitlements keyed by a Supabase user uuid).
-- That table was EMPTY in production when this ran (checked 2026-12-18), so it is dropped and recreated, not migrated.
-- Most ReadAloud buyers never sign in: their RevenueCat app_user_id is "$RCAnonymousID:...". So rows are keyed by
-- app_user_id, and user_id is filled only when app_user_id / original_app_user_id / aliases name exactly one account uuid.
--
-- Two kinds of field:
--   * state (status, expires_at, canceled_at, ...): follows the NEWEST event by event_timestamp_ms (older events arriving
--     late never overwrite it; result 'stale').
--   * paid facts (ever_paid, first_paid_at, last_paid_at, user_id link, aliases): only ever grow, whatever the order.
-- Repeat deliveries: revenuecat_webhook_events.event_id is the ledger; a second delivery of an id changes nothing ('duplicate').
-- Rollback: supabase/rollbacks/043_rollback.sql
BEGIN;

DROP FUNCTION IF EXISTS public.apply_revenuecat_event(text, text, uuid, bigint, text, text, text, text, timestamptz, timestamptz, text);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'revenuecat_entitlements') THEN
    IF EXISTS (SELECT 1 FROM public.revenuecat_entitlements) THEN
      RAISE EXCEPTION 'revenuecat_entitlements is not empty: refusing to drop it';
    END IF;
    DROP TABLE public.revenuecat_entitlements;
  END IF;
END $$;

CREATE TABLE public.revenuecat_entitlements (
  app_user_id       TEXT PRIMARY KEY,
  user_id           UUID,                       -- the Supabase account, when RevenueCat knows it
  aliases           TEXT[]      NOT NULL DEFAULT '{}',
  status            TEXT        NOT NULL CHECK (status IN ('active', 'expired')),
  plan_id           TEXT        NOT NULL DEFAULT 'basic' CHECK (plan_id IN ('free', 'basic', 'pro', 'unlimited')),
  product_id        TEXT,
  entitlement_ids   TEXT[]      NOT NULL DEFAULT '{}',
  store             TEXT,
  environment       TEXT,
  period_type       TEXT,                       -- TRIAL / INTRO / NORMAL / PROMOTIONAL / PREPAID
  expires_at        TIMESTAMPTZ,
  will_renew        BOOLEAN,
  canceled_at       TIMESTAMPTZ,
  cancel_reason     TEXT,
  billing_issue_at  TIMESTAMPTZ,
  refunded_at       TIMESTAMPTZ,
  ever_paid         BOOLEAN     NOT NULL DEFAULT false,   -- a real paid period (not a free trial) was seen at least once
  first_paid_at     TIMESTAMPTZ,
  last_paid_at      TIMESTAMPTZ,
  last_event_id     TEXT,
  last_event_type   TEXT,
  last_event_ts_ms  BIGINT      NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_revenuecat_entitlements_user_id ON public.revenuecat_entitlements (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX idx_revenuecat_entitlements_aliases ON public.revenuecat_entitlements USING gin (aliases);

CREATE TABLE IF NOT EXISTS public.revenuecat_webhook_events (
  event_id    TEXT PRIMARY KEY,
  event_type  TEXT NOT NULL,
  user_id     UUID,
  event_ts_ms BIGINT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.revenuecat_webhook_events ADD COLUMN IF NOT EXISTS app_user_id TEXT;
ALTER TABLE public.revenuecat_webhook_events ADD COLUMN IF NOT EXISTS result TEXT;

ALTER TABLE public.revenuecat_entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.revenuecat_webhook_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.revenuecat_entitlements FROM anon, authenticated;
REVOKE ALL ON public.revenuecat_webhook_events FROM anon, authenticated;
GRANT ALL ON public.revenuecat_entitlements TO service_role;
GRANT ALL ON public.revenuecat_webhook_events TO service_role;

-- p: { event_id, event_type, event_ts_ms, app_user_id, user_id?, aliases[], log_only?, paid?, state: {...only the keys to set} }
CREATE OR REPLACE FUNCTION public.apply_revenuecat_event(p JSONB) RETURNS TEXT
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_ts      BIGINT := (p->>'event_ts_ms')::BIGINT;
  v_app     TEXT   := p->>'app_user_id';
  v_user    UUID   := NULLIF(p->>'user_id', '')::UUID;
  v_aliases TEXT[] := COALESCE(ARRAY(SELECT jsonb_array_elements_text(COALESCE(p->'aliases', '[]'::jsonb))), '{}');
  v_paid    BOOLEAN := COALESCE((p->>'paid')::BOOLEAN, false);
  v_paid_at TIMESTAMPTZ := to_timestamp(v_ts / 1000.0);
  s         JSONB  := COALESCE(p->'state', '{}'::jsonb);
  e         public.revenuecat_entitlements%ROWTYPE;
  v_result  TEXT;
BEGIN
  INSERT INTO public.revenuecat_webhook_events (event_id, event_type, user_id, app_user_id, event_ts_ms)
  VALUES (p->>'event_id', p->>'event_type', v_user, v_app, v_ts)
  ON CONFLICT (event_id) DO NOTHING;
  IF NOT FOUND THEN RETURN 'duplicate'; END IF;

  IF COALESCE((p->>'log_only')::BOOLEAN, false) OR v_app IS NULL THEN
    UPDATE public.revenuecat_webhook_events SET result = 'logged' WHERE event_id = p->>'event_id';
    RETURN 'logged';
  END IF;

  SELECT * INTO e FROM public.revenuecat_entitlements WHERE app_user_id = v_app FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.revenuecat_entitlements (
      app_user_id, user_id, aliases, status, plan_id, product_id, entitlement_ids, store, environment, period_type,
      expires_at, will_renew, canceled_at, cancel_reason, billing_issue_at, refunded_at,
      ever_paid, first_paid_at, last_paid_at, last_event_id, last_event_type, last_event_ts_ms)
    VALUES (
      v_app, v_user, v_aliases, COALESCE(s->>'status', 'active'), COALESCE(s->>'plan_id', 'basic'), s->>'product_id',
      COALESCE(ARRAY(SELECT jsonb_array_elements_text(COALESCE(s->'entitlement_ids', '[]'::jsonb))), '{}'),
      s->>'store', s->>'environment', s->>'period_type',
      (s->>'expires_at')::TIMESTAMPTZ, (s->>'will_renew')::BOOLEAN, (s->>'canceled_at')::TIMESTAMPTZ, s->>'cancel_reason',
      (s->>'billing_issue_at')::TIMESTAMPTZ, (s->>'refunded_at')::TIMESTAMPTZ,
      v_paid, CASE WHEN v_paid THEN v_paid_at END, CASE WHEN v_paid THEN v_paid_at END,
      p->>'event_id', p->>'event_type', v_ts);
    v_result := 'applied';
  ELSE
    -- Paid facts and links: grow regardless of order.
    UPDATE public.revenuecat_entitlements SET
      user_id       = COALESCE(e.user_id, v_user),
      aliases       = ARRAY(SELECT DISTINCT unnest(e.aliases || v_aliases)),
      ever_paid     = e.ever_paid OR v_paid,
      first_paid_at = CASE WHEN v_paid THEN LEAST(COALESCE(e.first_paid_at, v_paid_at), v_paid_at) ELSE e.first_paid_at END,
      last_paid_at  = CASE WHEN v_paid THEN GREATEST(COALESCE(e.last_paid_at, v_paid_at), v_paid_at) ELSE e.last_paid_at END,
      refunded_at   = COALESCE(e.refunded_at, (s->>'refunded_at')::TIMESTAMPTZ),
      updated_at    = now()
    WHERE app_user_id = v_app;

    IF v_ts >= e.last_event_ts_ms THEN
      -- State: only the keys the event carries; absent keys keep their value.
      UPDATE public.revenuecat_entitlements SET
        status           = CASE WHEN s ? 'status'           THEN s->>'status'                        ELSE status END,
        plan_id          = CASE WHEN s ? 'plan_id'          THEN s->>'plan_id'                       ELSE plan_id END,
        product_id       = CASE WHEN s ? 'product_id'       THEN s->>'product_id'                    ELSE product_id END,
        entitlement_ids  = CASE WHEN s ? 'entitlement_ids'
                                THEN COALESCE(ARRAY(SELECT jsonb_array_elements_text(s->'entitlement_ids')), '{}') ELSE entitlement_ids END,
        store            = CASE WHEN s ? 'store'            THEN s->>'store'                         ELSE store END,
        environment      = CASE WHEN s ? 'environment'      THEN s->>'environment'                   ELSE environment END,
        period_type      = CASE WHEN s ? 'period_type'      THEN s->>'period_type'                   ELSE period_type END,
        expires_at       = CASE WHEN s ? 'expires_at'       THEN (s->>'expires_at')::TIMESTAMPTZ     ELSE expires_at END,
        will_renew       = CASE WHEN s ? 'will_renew'       THEN (s->>'will_renew')::BOOLEAN         ELSE will_renew END,
        canceled_at      = CASE WHEN s ? 'canceled_at'      THEN (s->>'canceled_at')::TIMESTAMPTZ    ELSE canceled_at END,
        cancel_reason    = CASE WHEN s ? 'cancel_reason'    THEN s->>'cancel_reason'                 ELSE cancel_reason END,
        billing_issue_at = CASE WHEN s ? 'billing_issue_at' THEN (s->>'billing_issue_at')::TIMESTAMPTZ ELSE billing_issue_at END,
        last_event_id    = p->>'event_id',
        last_event_type  = p->>'event_type',
        last_event_ts_ms = v_ts
      WHERE app_user_id = v_app;
      v_result := 'applied';
    ELSE
      v_result := 'stale';
    END IF;
  END IF;

  UPDATE public.revenuecat_webhook_events SET result = v_result WHERE event_id = p->>'event_id';
  RETURN v_result;
END $$;

REVOKE ALL ON FUNCTION public.apply_revenuecat_event(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_revenuecat_event(JSONB) TO service_role;

COMMIT;
