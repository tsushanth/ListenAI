-- Rollback for 044_dev_survey_referrals. Redeploy a backend without the survey routes first.
-- Does NOT take back credits already added to realtimetts_free_credits.granted (run dev_revoke_free_credits per
-- identifier first if that is wanted, and DELETE /admin/owners/grant on the gateway).
DROP FUNCTION IF EXISTS dev_user_email(UUID);
DROP FUNCTION IF EXISTS dev_user_ips(UUID);
DROP FUNCTION IF EXISTS dev_referral_reward(UUID, BIGINT, INT, BIGINT);
DROP FUNCTION IF EXISTS dev_survey_submit(TEXT, TEXT, TEXT[], TEXT[], TEXT, TEXT, TEXT, BOOLEAN, TEXT, BIGINT);
DROP FUNCTION IF EXISTS dev_revoke_free_credits(TEXT);
DROP FUNCTION IF EXISTS dev_grant_free_credits(UUID, BIGINT, TEXT, TEXT, BIGINT);
DROP TABLE IF EXISTS dev_referrals;
DROP TABLE IF EXISTS dev_referral_codes;
DROP TABLE IF EXISTS dev_survey_responses;
DROP TABLE IF EXISTS dev_survey_invites;
DROP TABLE IF EXISTS dev_credit_grants;
