-- Rollback for 043_revenuecat_paid_record. Deletes the paid record: run only after redeploying a backend without the
-- RevenueCat webhook, and only if losing the rows is acceptable (they can be rebuilt from RevenueCat's event history).
BEGIN;
DROP FUNCTION IF EXISTS public.apply_revenuecat_event(JSONB);
DROP TABLE IF EXISTS public.revenuecat_entitlements;
ALTER TABLE public.revenuecat_webhook_events DROP COLUMN IF EXISTS app_user_id;
ALTER TABLE public.revenuecat_webhook_events DROP COLUMN IF EXISTS result;
COMMIT;
