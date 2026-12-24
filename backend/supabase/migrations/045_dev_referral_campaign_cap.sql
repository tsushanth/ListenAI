-- 045: campaign-wide cap on referral rewards (owner, 2026-12-23).
-- At most p_campaign_cap rewarded referrals in total (20 = 2,000,000 characters, both sides), on top of the
-- per-referrer cap (10). Past either cap the referral stays recorded as 'capped' with block_reason
-- 'campaign_cap' or 'referrer_cap', and no credits are given.
-- A transaction-level advisory lock serializes rewards, so two referrers rewarded at the same moment cannot
-- push the total past the cap.

DROP FUNCTION IF EXISTS dev_referral_reward(UUID, BIGINT, INT, BIGINT);

CREATE OR REPLACE FUNCTION dev_referral_reward(p_referral UUID, p_units BIGINT, p_cap INT, p_campaign_cap INT, p_base BIGINT DEFAULT 10000) RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_ref dev_referrals%ROWTYPE; v_count INT; v_total INT;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('dev_referral_reward'));
    SELECT * INTO v_ref FROM dev_referrals WHERE id = p_referral FOR UPDATE;
    IF NOT FOUND THEN RETURN 'not_found'; END IF;
    IF v_ref.status <> 'pending' THEN RETURN v_ref.status; END IF;
    SELECT count(*) INTO v_total FROM dev_referrals WHERE status = 'rewarded';
    IF v_total >= p_campaign_cap THEN
        UPDATE dev_referrals SET status = 'capped', block_reason = 'campaign_cap' WHERE id = p_referral;
        RETURN 'capped';
    END IF;
    SELECT count(*) INTO v_count FROM dev_referrals WHERE referrer_user_id = v_ref.referrer_user_id AND status = 'rewarded';
    IF v_count >= p_cap THEN
        UPDATE dev_referrals SET status = 'capped', block_reason = 'referrer_cap' WHERE id = p_referral;
        RETURN 'capped';
    END IF;
    PERFORM dev_grant_free_credits(v_ref.referrer_user_id, p_units, 'referral:' || v_ref.id::text || ':referrer', 'referral reward (referrer)', p_base);
    PERFORM dev_grant_free_credits(v_ref.referred_user_id, p_units, 'referral:' || v_ref.id::text || ':referred', 'referral reward (referred)', p_base);
    UPDATE dev_referrals SET status = 'rewarded', rewarded_at = NOW() WHERE id = p_referral;
    RETURN 'rewarded';
END;
$$;

REVOKE ALL ON FUNCTION dev_referral_reward(UUID, BIGINT, INT, INT, BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION dev_referral_reward(UUID, BIGINT, INT, INT, BIGINT) TO service_role;
