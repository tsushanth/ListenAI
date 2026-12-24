// Admin view of the developer survey: counts per answer (per survey), invites, credits granted, referrals.
import { supabase } from './supabaseClient.js';
import { REFERRAL_ALERT_AT, REFERRAL_CAMPAIGN_CAP, REFERRAL_GRANT_UNITS, surveyQuestions, type SurveyKind } from './devSurvey.js';

export interface ResponseRow { survey: SurveyKind; campaign: string; q1: string; q2: string[]; q3: string[]; q4: string; recommend: string; comment: string | null; credited_units: number; created_at: string; user_id: string }
export interface InviteSummaryRow { template: string; survey: string; sent_at: string | null; used_at: string | null; campaign: string }
export interface GrantSummaryRow { reason: string; units: number; gateway_applied_at: string | null; gateway_error: string | null }
export interface ReferralAdminRow { id: string; referrer_user_id: string; referred_user_id: string; status: string; block_reason: string | null; created_at: string; rewarded_at: string | null }

export interface ResultsDeps {
  responses(): Promise<ResponseRow[]>;
  invites(): Promise<InviteSummaryRow[]>;
  grants(): Promise<GrantSummaryRow[]>;
  referrals(): Promise<ReferralAdminRow[]>;
  email(userId: string): Promise<string | null>;
}

export const maskEmail = (e: string | null | undefined): string => {
  const s = String(e ?? '');
  const at = s.lastIndexOf('@');
  return at < 1 ? '(no email)' : `${s[0]}***${s.slice(at)}`;
};

/** Campaign-wide referral counter (admin tab and the Mac mini alert poller). */
export function referralCampaignStatus(rewarded: number) {
  return {
    rewarded,
    cap: REFERRAL_CAMPAIGN_CAP,
    remaining: Math.max(0, REFERRAL_CAMPAIGN_CAP - rewarded),
    chars_granted: rewarded * 2 * REFERRAL_GRANT_UNITS,
    chars_cap: REFERRAL_CAMPAIGN_CAP * 2 * REFERRAL_GRANT_UNITS,
    rewards_open: rewarded < REFERRAL_CAMPAIGN_CAP,
    alert_at: [...REFERRAL_ALERT_AT],
  };
}

export async function buildSurveyResults(deps: ResultsDeps) {
  const [responses, invites, grants, referrals] = await Promise.all([deps.responses(), deps.invites(), deps.grants(), deps.referrals()]);
  const surveys = (['A', 'B'] as SurveyKind[]).map((kind) => {
    const rows = responses.filter((r) => r.survey === kind);
    const questions = surveyQuestions(kind).map((q) => ({
      id: q.id, text: q.text, multi: q.multi,
      counts: q.options.map((o) => ({
        value: o.value, label: o.label,
        count: rows.filter((r) => { const v = (r as unknown as Record<string, unknown>)[q.id]; return Array.isArray(v) ? v.includes(o.value) : v === o.value; }).length,
      })),
    }));
    return {
      survey: kind, responses: rows.length, questions,
      comments: rows.filter((r) => r.comment).map((r) => ({ at: r.created_at, text: r.comment as string })),
    };
  });
  const byTemplate: Record<string, { invites: number; sent: number; answered: number }> = {};
  for (const i of invites) {
    const t = (byTemplate[i.template] ??= { invites: 0, sent: 0, answered: 0 });
    t.invites++; if (i.sent_at) t.sent++; if (i.used_at) t.answered++;
  }
  const sum = (rows: GrantSummaryRow[]) => rows.reduce((a, g) => a + Number(g.units || 0), 0);
  const emails = new Map<string, string>();
  for (const id of new Set(referrals.flatMap((r) => [r.referrer_user_id, r.referred_user_id]))) {
    emails.set(id, maskEmail(await deps.email(id).catch(() => null)));
  }
  return {
    generated_at: new Date().toISOString(),
    surveys,
    invites: byTemplate,
    credits: {
      survey_units: sum(grants.filter((g) => g.reason.startsWith('survey'))),
      referral_units: sum(grants.filter((g) => g.reason.startsWith('referral'))),
      not_on_gateway: grants.filter((g) => !g.gateway_applied_at).length,
      gateway_errors: grants.filter((g) => g.gateway_error).map((g) => g.gateway_error),
    },
    referrals: {
      campaign: referralCampaignStatus(referrals.filter((r) => r.status === 'rewarded').length),
      counts: ['pending', 'blocked', 'rewarded', 'capped'].reduce((a, s) => ({ ...a, [s]: referrals.filter((r) => r.status === s).length }), {} as Record<string, number>),
      rows: referrals.map((r) => ({
        id: r.id.slice(0, 8), referrer: emails.get(r.referrer_user_id), referred: emails.get(r.referred_user_id),
        status: r.status, block_reason: r.block_reason, created_at: r.created_at, rewarded_at: r.rewarded_at,
      })),
    },
  };
}

const rows = async <T>(q: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> => {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as T[];
};

export const defaultResultsDeps: ResultsDeps = {
  responses: () => rows<ResponseRow>(supabase.from('dev_survey_responses').select('survey, campaign, q1, q2, q3, q4, recommend, comment, credited_units, created_at, user_id').order('created_at', { ascending: false }).limit(2000)),
  invites: () => rows<InviteSummaryRow>(supabase.from('dev_survey_invites').select('template, survey, sent_at, used_at, campaign').limit(5000)),
  grants: () => rows<GrantSummaryRow>(supabase.from('dev_credit_grants').select('reason, units, gateway_applied_at, gateway_error').limit(5000)),
  referrals: () => rows<ReferralAdminRow>(supabase.from('dev_referrals').select('id, referrer_user_id, referred_user_id, status, block_reason, created_at, rewarded_at').order('created_at', { ascending: false }).limit(1000)),
  async email(userId) {
    const { data, error } = await supabase.rpc('dev_user_email', { p_user: userId });
    if (error) throw new Error(error.message);
    return (data as string | null) ?? null;
  },
};
