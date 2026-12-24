// Supabase side of the developer survey, referrals and extra free credits (migration 044).
import { supabase } from './supabaseClient.js';
import { config } from './config.js';
import { logger } from './logger.js';
import { FREE_CREDIT_UNITS } from './realtimeTtsBilling.js';
import type { ReferralDeps, ReferralRow } from './devReferrals.js';
import type { SurveyAnswers, SurveyKind, InviteTemplate } from './devSurvey.js';

const log = logger.child({ module: 'devSurvey' });

export interface InviteRow {
  id: string; campaign: string; user_id: string; template: InviteTemplate; survey: SurveyKind; grant_units: number;
  expires_at: string; used_at: string | null; sent_at: string | null;
}

export interface SubmitResult {
  result: 'ok' | 'already' | 'not_found' | 'expired';
  user_id?: string; survey?: SurveyKind; credited_units?: number; referral_code?: string | null;
}

export interface SurveyStore {
  inviteByHash(tokenHash: string): Promise<InviteRow | null>;
  submit(tokenHash: string, a: SurveyAnswers, positive: boolean, ip: string | null): Promise<SubmitResult>;
  latestKeyPreview(userId: string): Promise<string | null>;
  previousResponse(inviteId: string): Promise<{ credited_units: number; recommend: string } | null>;
  referralCode(userId: string): Promise<string | null>;
  /** Rewarded referrals in the whole campaign (for the campaign cap). */
  rewardedReferralCount(): Promise<number>;
}

export const supabaseSurveyStore: SurveyStore = {
  async inviteByHash(tokenHash) {
    const { data, error } = await supabase.from('dev_survey_invites')
      .select('id, campaign, user_id, template, survey, grant_units, expires_at, used_at, sent_at').eq('token_hash', tokenHash).maybeSingle();
    if (error) throw new Error(error.message);
    return (data as InviteRow | null) ?? null;
  },
  async submit(tokenHash, a, positive, ip) {
    const { data, error } = await supabase.rpc('dev_survey_submit', {
      p_token_hash: tokenHash, p_q1: a.q1, p_q2: a.q2, p_q3: a.q3, p_q4: a.q4, p_recommend: a.recommend, p_comment: a.comment,
      p_positive: positive, p_ip: ip, p_base: FREE_CREDIT_UNITS,
    });
    if (error) throw new Error(error.message);
    return data as SubmitResult;
  },
  async latestKeyPreview(userId) {
    const { data, error } = await supabase.from('realtimetts_api_keys').select('key_preview, created_at')
      .eq('user_id', userId).is('revoked_at', null).order('created_at', { ascending: false }).limit(1);
    if (error) throw new Error(error.message);
    return (data?.[0]?.key_preview as string | undefined) ?? null;
  },
  async previousResponse(inviteId) {
    const { data, error } = await supabase.from('dev_survey_responses').select('credited_units, recommend').eq('invite_id', inviteId).maybeSingle();
    if (error) throw new Error(error.message);
    return data ? { credited_units: Number(data.credited_units) || 0, recommend: String(data.recommend) } : null;
  },
  async referralCode(userId) {
    const { data, error } = await supabase.from('dev_referral_codes').select('code').eq('user_id', userId).maybeSingle();
    if (error) throw new Error(error.message);
    return (data?.code as string | undefined) ?? null;
  },
  async rewardedReferralCount() {
    const { count, error } = await supabase.from('dev_referrals').select('id', { count: 'exact', head: true }).eq('status', 'rewarded');
    if (error) throw new Error(error.message);
    return count ?? 0;
  },
};

// --------------------------------------------------------------------------
// Extra free credits -> gateway pool. The Supabase ledger row is written first (atomically with the grant); this
// pushes each not-yet-applied row to the gateway with the same identifier, which the gateway applies once.
// --------------------------------------------------------------------------
export interface GrantRow { identifier: string; user_id: string; units: number; gateway_attempts: number }

export async function postGatewayGrant(owner: string, chars: number, grantId: string, fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; status: number; body: string }> {
  if (!config.TTS_GATEWAY_ADMIN_SECRET) return { ok: false, status: 0, body: 'TTS_GATEWAY_ADMIN_SECRET is not configured' };
  const res = await fetchImpl(`${config.TTS_GATEWAY_URL}/admin/owners/grant`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.TTS_GATEWAY_ADMIN_SECRET}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ owner, chars, grantId }),
    signal: AbortSignal.timeout(10_000),
  });
  return { ok: res.ok, status: res.status, body: (await res.text().catch(() => '')).slice(0, 200) };
}

export interface ApplyGrantDeps {
  pending(limit: number, identifiers?: string[]): Promise<GrantRow[]>;
  post(owner: string, chars: number, grantId: string): Promise<{ ok: boolean; status: number; body: string }>;
  mark(identifier: string, ok: boolean, error: string | null, attempts: number): Promise<void>;
}

export const MAX_GATEWAY_ATTEMPTS = 50;

export const defaultApplyGrantDeps: ApplyGrantDeps = {
  async pending(limit, identifiers) {
    let q = supabase.from('dev_credit_grants').select('identifier, user_id, units, gateway_attempts')
      .is('gateway_applied_at', null).lt('gateway_attempts', MAX_GATEWAY_ATTEMPTS).order('created_at').limit(limit);
    if (identifiers) q = q.in('identifier', identifiers);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return (data ?? []) as GrantRow[];
  },
  post: (owner, chars, grantId) => postGatewayGrant(owner, chars, grantId),
  async mark(identifier, ok, err, attempts) {
    const { error } = await supabase.from('dev_credit_grants').update(
      ok ? { gateway_applied_at: new Date().toISOString(), gateway_error: null, gateway_attempts: attempts }
        : { gateway_error: err?.slice(0, 300) ?? null, gateway_attempts: attempts },
    ).eq('identifier', identifier);
    if (error) throw new Error(error.message);
  },
};

/** Pushes pending grants to the gateway. Returns how many were applied. Never throws. */
export async function applyPendingGrants(deps: ApplyGrantDeps = defaultApplyGrantDeps, identifiers?: string[]): Promise<number> {
  let applied = 0;
  let rows: GrantRow[] = [];
  try { rows = await deps.pending(100, identifiers); } catch (err) { log.warn({ err: String(err) }, 'could not list pending credit grants'); return 0; }
  for (const g of rows) {
    const attempts = (g.gateway_attempts || 0) + 1;
    try {
      const r = await deps.post(g.user_id, Number(g.units), g.identifier);
      await deps.mark(g.identifier, r.ok, r.ok ? null : `HTTP ${r.status} ${r.body}`, attempts);
      if (r.ok) applied++;
      else log.error({ identifier: g.identifier, status: r.status }, 'gateway refused a credit grant');
    } catch (err) {
      log.error({ identifier: g.identifier, err: String(err) }, 'credit grant to gateway failed');
      await deps.mark(g.identifier, false, String(err), attempts).catch(() => undefined);
    }
  }
  return applied;
}

// --------------------------------------------------------------------------
// Referrals
// --------------------------------------------------------------------------
export const supabaseReferralDeps: ReferralDeps = {
  async codeOwner(code) {
    const { data, error } = await supabase.from('dev_referral_codes').select('user_id').eq('code', code).maybeSingle();
    if (error) throw new Error(error.message);
    return (data?.user_id as string | undefined) ?? null;
  },
  async existingReferral(referredId) {
    const { data, error } = await supabase.from('dev_referrals').select('status').eq('referred_user_id', referredId).maybeSingle();
    if (error) throw new Error(error.message);
    return data ? { status: String(data.status) } : null;
  },
  async email(userId) {
    const { data, error } = await supabase.rpc('dev_user_email', { p_user: userId });
    if (error) throw new Error(error.message);
    return (data as string | null) ?? null;
  },
  async ips(userId) {
    const { data, error } = await supabase.rpc('dev_user_ips', { p_user: userId });
    if (error) throw new Error(error.message);
    return ((data ?? []) as unknown[]).map((x) => (typeof x === 'string' ? x : String((x as Record<string, unknown>)?.dev_user_ips ?? ''))).filter(Boolean);
  },
  async hasSuccessfulUse(userId, since) {
    let u = supabase.from('realtimetts_usage_daily').select('day').eq('user_id', userId)
      .or('chars.gt.0,free_chars.gt.0,audio_seconds.gt.0').limit(1);
    if (since) u = u.gte('day', since.slice(0, 10));
    let f = supabase.from('realtimetts_first_call').select('id').eq('user_id', userId).eq('status', 200).limit(1);
    if (since) f = f.gte('created_at', since);
    const [a, b] = await Promise.all([u, f]);
    if (a.error) throw new Error(a.error.message);
    if (b.error) throw new Error(b.error.message);
    return (a.data?.length ?? 0) > 0 || (b.data?.length ?? 0) > 0;
  },
  async insertReferral(row) {
    const { error } = await supabase.from('dev_referrals').insert(row);
    if (error) {
      if (error.code === '23505') return 'duplicate';
      throw new Error(error.message);
    }
    return 'ok';
  },
  async pendingReferrals(limit) {
    const { data, error } = await supabase.from('dev_referrals').select('id, referrer_user_id, referred_user_id, status, created_at')
      .eq('status', 'pending').order('created_at').limit(limit);
    if (error) throw new Error(error.message);
    return (data ?? []) as ReferralRow[];
  },
  async reward(referralId, units, cap, campaignCap) {
    const { data, error } = await supabase.rpc('dev_referral_reward', { p_referral: referralId, p_units: units, p_cap: cap, p_campaign_cap: campaignCap, p_base: FREE_CREDIT_UNITS });
    if (error) throw new Error(error.message);
    return String(data);
  },
};
