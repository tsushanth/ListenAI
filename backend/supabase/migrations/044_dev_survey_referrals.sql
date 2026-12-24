-- ============================================================================
-- Migration 044: developer API survey (single-use links that grant free characters) and referrals.
--
-- dev_credit_grants      ledger of extra free credits, one row per grant identifier (idempotent). Each row raises
--                        realtimetts_free_credits.granted and is then pushed to the gateway's per-owner pool
--                        (POST /admin/owners/grant, same identifier); gateway_applied_at records that step.
-- dev_survey_invites     one row per emailed survey link. Only the SHA-256 of the token is stored.
-- dev_survey_responses   the answers, keyed by account id (no email). One per invite.
-- dev_referral_codes     a personal code, made only after a positive survey answer.
-- dev_referrals          one row per referred account (each counts once), with status and block reason.
--
-- SECURITY: RLS on, service_role only, anon/authenticated revoked (same pattern as 027/034).
-- Rollback: backend/supabase/rollbacks/044_rollback.sql
-- ============================================================================

CREATE TABLE IF NOT EXISTS dev_credit_grants (
    identifier          TEXT PRIMARY KEY,
    user_id             UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    units               BIGINT NOT NULL CHECK (units > 0 AND units <= 1000000),
    reason              TEXT NOT NULL,
    gateway_applied_at  TIMESTAMPTZ,
    gateway_attempts    INT NOT NULL DEFAULT 0,
    gateway_error       TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_dev_credit_grants_pending ON dev_credit_grants(created_at) WHERE gateway_applied_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_dev_credit_grants_user ON dev_credit_grants(user_id);

CREATE TABLE IF NOT EXISTS dev_survey_invites (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    campaign     TEXT NOT NULL,
    user_id      UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    template     TEXT NOT NULL CHECK (template IN ('A', 'B', 'C')),
    survey       TEXT NOT NULL CHECK (survey IN ('A', 'B')),
    grant_units  BIGINT NOT NULL DEFAULT 0 CHECK (grant_units >= 0 AND grant_units <= 1000000),
    token_hash   TEXT NOT NULL UNIQUE,
    expires_at   TIMESTAMPTZ NOT NULL,
    sent_at      TIMESTAMPTZ,
    used_at      TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (campaign, user_id)
);

CREATE TABLE IF NOT EXISTS dev_survey_responses (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    invite_id       UUID NOT NULL UNIQUE REFERENCES dev_survey_invites(id) ON DELETE CASCADE,
    user_id         UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    campaign        TEXT NOT NULL,
    survey          TEXT NOT NULL CHECK (survey IN ('A', 'B')),
    q1              TEXT NOT NULL,
    q2              TEXT[] NOT NULL,
    q3              TEXT[] NOT NULL,
    q4              TEXT NOT NULL,
    recommend       TEXT NOT NULL,
    comment         TEXT CHECK (comment IS NULL OR length(comment) <= 2000),
    credited_units  BIGINT NOT NULL DEFAULT 0,
    submit_ip       TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_dev_survey_responses_campaign ON dev_survey_responses(campaign);

CREATE TABLE IF NOT EXISTS dev_referral_codes (
    user_id     UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    code        TEXT NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9]{8,16}$'),
    source      TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS dev_referrals (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code              TEXT NOT NULL,
    referrer_user_id  UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    referred_user_id  UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
    status            TEXT NOT NULL CHECK (status IN ('pending', 'blocked', 'rewarded', 'capped')),
    block_reason      TEXT,
    claim_ip          TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    rewarded_at       TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_dev_referrals_referrer ON dev_referrals(referrer_user_id);
CREATE INDEX IF NOT EXISTS idx_dev_referrals_pending ON dev_referrals(created_at) WHERE status = 'pending';

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['dev_credit_grants', 'dev_survey_invites', 'dev_survey_responses', 'dev_referral_codes', 'dev_referrals'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS "Service role only on %s" ON %I', t, t);
    EXECUTE format('CREATE POLICY "Service role only on %s" ON %I FOR ALL TO service_role USING (true) WITH CHECK (true)', t, t);
    EXECUTE format('REVOKE ALL ON %I FROM anon, authenticated', t);
  END LOOP;
END $$;

-- Adds p_units to the user's free credits once per p_identifier. Returns true when granted now, false when this
-- identifier was already granted. A user with no credit row gets p_base (the standard grant) + p_units.
CREATE OR REPLACE FUNCTION dev_grant_free_credits(
    p_user UUID, p_units BIGINT, p_identifier TEXT, p_reason TEXT, p_base BIGINT DEFAULT 10000
) RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_inserted INT;
BEGIN
    IF p_units IS NULL OR p_units <= 0 OR p_units > 1000000 THEN
        RAISE EXCEPTION 'units out of range';
    END IF;
    INSERT INTO dev_credit_grants (identifier, user_id, units, reason)
    VALUES (p_identifier, p_user, p_units, p_reason)
    ON CONFLICT (identifier) DO NOTHING;
    GET DIAGNOSTICS v_inserted = ROW_COUNT;
    IF v_inserted = 0 THEN
        RETURN false;
    END IF;
    INSERT INTO realtimetts_free_credits (user_id, granted)
    VALUES (p_user, GREATEST(p_base, 0) + p_units)
    ON CONFLICT (user_id) DO UPDATE
        SET granted = realtimetts_free_credits.granted + p_units, updated_at = NOW();
    RETURN true;
END;
$$;

-- Takes a grant back (test cleanup / mistakes): lowers granted by the units (never below used) and deletes the row.
CREATE OR REPLACE FUNCTION dev_revoke_free_credits(p_identifier TEXT) RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_user UUID; v_units BIGINT;
BEGIN
    DELETE FROM dev_credit_grants WHERE identifier = p_identifier RETURNING user_id, units INTO v_user, v_units;
    IF v_user IS NULL THEN
        RETURN 0;
    END IF;
    UPDATE realtimetts_free_credits SET granted = GREATEST(used, granted - v_units), updated_at = NOW() WHERE user_id = v_user;
    RETURN v_units;
END;
$$;

-- Single-use submit. Locks the invite, refuses an expired one, and on a repeat returns the earlier result without
-- granting again. p_positive makes (or returns) the user's referral code.
CREATE OR REPLACE FUNCTION dev_survey_submit(
    p_token_hash TEXT, p_q1 TEXT, p_q2 TEXT[], p_q3 TEXT[], p_q4 TEXT, p_recommend TEXT, p_comment TEXT,
    p_positive BOOLEAN, p_ip TEXT, p_base BIGINT DEFAULT 10000
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_inv dev_survey_invites%ROWTYPE;
    v_granted BOOLEAN := false;
    v_code TEXT;
    v_prev dev_survey_responses%ROWTYPE;
BEGIN
    SELECT * INTO v_inv FROM dev_survey_invites WHERE token_hash = p_token_hash FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('result', 'not_found');
    END IF;
    IF v_inv.used_at IS NOT NULL THEN
        SELECT * INTO v_prev FROM dev_survey_responses WHERE invite_id = v_inv.id;
        SELECT code INTO v_code FROM dev_referral_codes WHERE user_id = v_inv.user_id;
        RETURN jsonb_build_object('result', 'already', 'user_id', v_inv.user_id, 'survey', v_inv.survey,
            'credited_units', COALESCE(v_prev.credited_units, 0),
            'referral_code', CASE WHEN v_prev.recommend IN ('very_likely', 'likely') THEN v_code END);
    END IF;
    IF v_inv.expires_at < NOW() THEN
        RETURN jsonb_build_object('result', 'expired');
    END IF;

    IF v_inv.grant_units > 0 THEN
        v_granted := dev_grant_free_credits(v_inv.user_id, v_inv.grant_units, 'survey:' || v_inv.id::text, 'survey ' || v_inv.campaign, p_base);
    END IF;
    INSERT INTO dev_survey_responses (invite_id, user_id, campaign, survey, q1, q2, q3, q4, recommend, comment, credited_units, submit_ip)
    VALUES (v_inv.id, v_inv.user_id, v_inv.campaign, v_inv.survey, p_q1, p_q2, p_q3, p_q4, p_recommend, NULLIF(p_comment, ''),
            CASE WHEN v_granted THEN v_inv.grant_units ELSE 0 END, p_ip);
    UPDATE dev_survey_invites SET used_at = NOW() WHERE id = v_inv.id;

    IF p_positive THEN
        INSERT INTO dev_referral_codes (user_id, code, source)
        VALUES (v_inv.user_id, substr(replace(gen_random_uuid()::text, '-', ''), 1, 10), 'survey ' || v_inv.campaign)
        ON CONFLICT (user_id) DO NOTHING;
        SELECT code INTO v_code FROM dev_referral_codes WHERE user_id = v_inv.user_id;
    END IF;
    RETURN jsonb_build_object('result', 'ok', 'user_id', v_inv.user_id, 'survey', v_inv.survey,
        'credited_units', CASE WHEN v_granted THEN v_inv.grant_units ELSE 0 END, 'referral_code', v_code);
END;
$$;

-- Rewards one pending referral: both accounts get p_units, unless the referrer already has p_cap rewarded
-- referrals (status becomes 'capped'). Serialised per referrer by locking the referrer's code row.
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

-- Addresses an account was seen from: sign-in sessions (auth.sessions.ip), referral claims and survey submits.
-- Used only for the self-referral check.
CREATE OR REPLACE FUNCTION dev_user_ips(p_user UUID) RETURNS SETOF TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT DISTINCT ip FROM (
        SELECT host(s.ip) AS ip FROM auth.sessions s WHERE s.user_id = p_user AND s.ip IS NOT NULL
        UNION ALL SELECT r.claim_ip FROM dev_referrals r WHERE r.referred_user_id = p_user AND r.claim_ip IS NOT NULL
        UNION ALL SELECT x.submit_ip FROM dev_survey_responses x WHERE x.user_id = p_user AND x.submit_ip IS NOT NULL
    ) a WHERE ip IS NOT NULL AND ip <> '';
$$;

-- Email of an account, for the self-referral check only (the service role cannot read auth.users over the API).
CREATE OR REPLACE FUNCTION dev_user_email(p_user UUID) RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT lower(email) FROM auth.users WHERE id = p_user;
$$;

DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'dev_grant_free_credits(UUID, BIGINT, TEXT, TEXT, BIGINT)',
    'dev_revoke_free_credits(TEXT)',
    'dev_survey_submit(TEXT, TEXT, TEXT[], TEXT[], TEXT, TEXT, TEXT, BOOLEAN, TEXT, BIGINT)',
    'dev_referral_reward(UUID, BIGINT, INT, BIGINT)',
    'dev_user_ips(UUID)',
    'dev_user_email(UUID)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;
