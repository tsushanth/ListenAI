-- Rollback for 045_dev_referral_campaign_cap: restores the 044 reward function (per-referrer cap only).
-- Deploy a backend that calls the 4-argument dev_referral_reward first.
DROP FUNCTION IF EXISTS dev_referral_reward(UUID, BIGINT, INT, INT, BIGINT);
CREATE OR REPLACE FUNCTION dev_referral_reward(p_referral UUID, p_units BIGINT, p_cap INT, p_base BIGINT DEFAULT 10000) RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_ref dev_referrals%ROWTYPE; v_count INT;
BEGIN
    SELECT * INTO v_ref FROM dev_referrals WHERE id = p_referral;
    IF NOT FOUND THEN RETURN 'not_found'; END IF;
    PERFORM 1 FROM dev_referral_codes WHERE user_id = v_ref.referrer_user_id FOR UPDATE;
    SELECT * INTO v_ref FROM dev_referrals WHERE id = p_referral FOR UPDATE;
    IF v_ref.status <> 'pending' THEN RETURN v_ref.status; END IF;
    SELECT count(*) INTO v_count FROM dev_referrals WHERE referrer_user_id = v_ref.referrer_user_id AND status = 'rewarded';
    IF v_count >= p_cap THEN
        UPDATE dev_referrals SET status = 'capped' WHERE id = p_referral;
        RETURN 'capped';
    END IF;
    PERFORM dev_grant_free_credits(v_ref.referrer_user_id, p_units, 'referral:' || v_ref.id::text || ':referrer', 'referral reward (referrer)', p_base);
    PERFORM dev_grant_free_credits(v_ref.referred_user_id, p_units, 'referral:' || v_ref.id::text || ':referred', 'referral reward (referred)', p_base);
    UPDATE dev_referrals SET status = 'rewarded', rewarded_at = NOW() WHERE id = p_referral;
    RETURN 'rewarded';
END;
$$;
REVOKE ALL ON FUNCTION dev_referral_reward(UUID, BIGINT, INT, BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION dev_referral_reward(UUID, BIGINT, INT, BIGINT) TO service_role;
