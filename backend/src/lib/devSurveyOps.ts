// Operator actions for the developer survey email (plan, mint a link, mark sent, clean up a test account). Called over
// HTTPS by backend/scripts/dev-survey-send.mjs through POST /api/admin/dev-survey/ops/* (DEV_SURVEY_OPS_KEY).
// Never sends email. The run-once guard per recipient is dev_survey_invites.sent_at: a sent invite is never re-minted.
import { supabase } from './supabaseClient.js';
import { config } from './config.js';
import { hashSurveyToken, newSurveyToken, surveyLink, SURVEY_GRANT_UNITS, type InviteTemplate } from './devSurvey.js';
import { planRecipients, type KeyHolder } from './devSurveyRecipients.js';
import { referralCampaignStatus } from './devSurveyResults.js';

const PT_BR_EVALUATOR = 'f6e6dbe2-44cc-4a16-aeec-6f3917dd8004'; // 12-01 200,000-character allowance
const OWN_EMAILS = ['t.sushanth@gmail.com', 'puzzleverseai@gmail.com'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class OpsError extends Error { constructor(message: string, public status = 400) { super(message); } }
const must = <T>(r: { data: T; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data; };

async function allUsers(): Promise<Map<string, string | null>> {
  const m = new Map<string, string | null>();
  for (let page = 1; page < 50; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(error.message);
    for (const u of data.users) m.set(u.id, u.email ?? null);
    if (data.users.length < 1000) break;
  }
  return m;
}

export async function planOps(opts: { newSinceIso?: string } = {}) {
  const keys = must(await supabase.from('realtimetts_api_keys').select('user_id, key_preview, created_at, revoked_at').order('created_at')) as Array<{ user_id: string; key_preview: string; created_at: string; revoked_at: string | null }>;
  const usage = must(await supabase.from('realtimetts_usage_daily').select('user_id, day, chars, free_chars, audio_seconds').order('day')) as Array<{ user_id: string; day: string; chars: number; free_chars: number; audio_seconds: number }>;
  const calls = must(await supabase.from('realtimetts_first_call').select('user_id, status, created_at').eq('status', 200).order('created_at')) as Array<{ user_id: string; created_at: string }>;
  const credits = must(await supabase.from('realtimetts_free_credits').select('user_id, used, updated_at')) as Array<{ user_id: string; used: number; updated_at: string }>;
  const emails = await allUsers();
  const firstUse = new Map<string, string>();
  const days = new Map<string, Set<string>>();
  const addDay = (u: string, d: string) => { (days.get(u) ?? days.set(u, new Set()).get(u)!).add(d); const p = firstUse.get(u); if (!p || d < p) firstUse.set(u, d); };
  for (const u of usage) if (u.chars > 0 || u.free_chars > 0 || u.audio_seconds > 0) addDay(u.user_id, u.day);
  for (const c of calls) addDay(c.user_id, c.created_at.slice(0, 10));
  // Usage from before the daily ledger existed shows only as used free credits.
  for (const c of credits) if (Number(c.used) > 0 && !firstUse.has(c.user_id)) firstUse.set(c.user_id, c.updated_at.slice(0, 10));
  const holders = new Map<string, KeyHolder>();
  for (const k of keys) {
    const h = holders.get(k.user_id) ?? { user_id: k.user_id, email: emails.get(k.user_id) ?? null, first_key_at: k.created_at, key_preview: null, first_use_day: firstUse.get(k.user_id) ?? null, use_days: days.get(k.user_id)?.size ?? 0 };
    if (!k.revoked_at) h.key_preview = k.key_preview;
    holders.set(k.user_id, h);
  }
  const env = (s: string | undefined) => (s ?? '').split(',').map((e) => e.trim()).filter(Boolean);
  return planRecipients([...holders.values()], {
    ownEmails: [...OWN_EMAILS, ...env(process.env.ADMIN_EMAILS), ...env(process.env.ADMIN_EXCLUDE_EMAILS)],
    newSinceIso: opts.newSinceIso ?? '2026-12-23T00:00:00Z',
    checkInUserIds: [PT_BR_EVALUATOR],
  });
}

export async function mintOps(a: { campaign?: unknown; user_id?: unknown; template?: unknown; grant?: unknown; days?: unknown }) {
  const campaign = typeof a.campaign === 'string' ? a.campaign : '';
  const user = typeof a.user_id === 'string' ? a.user_id : '';
  const template = a.template as InviteTemplate;
  if (!/^[a-z0-9-]{3,60}$/.test(campaign) || !UUID.test(user) || !['A', 'B', 'C'].includes(template)) {
    throw new OpsError('mint needs campaign (a-z0-9-), user_id (uuid) and template A|B|C');
  }
  const grant = a.grant !== undefined ? Number(a.grant) : template === 'C' ? 0 : SURVEY_GRANT_UNITS;
  if (!Number.isInteger(grant) || grant < 0 || grant > 1_000_000) throw new OpsError('grant must be 0..1000000');
  const days = Number(a.days ?? 45);
  if (!Number.isFinite(days) || days < 1 || days > 120) throw new OpsError('days must be 1..120');
  const token = newSurveyToken();
  const existing = must(await supabase.from('dev_survey_invites').select('id, used_at, sent_at').eq('campaign', campaign).eq('user_id', user).maybeSingle()) as { id: string; used_at: string | null; sent_at: string | null } | null;
  // Run-once guard: an invite that was emailed (or answered) is never minted again, so it can never be sent twice.
  if (existing?.sent_at || existing?.used_at) throw new OpsError(`already sent: invite ${existing.id}`, 409);
  const row = {
    campaign, user_id: user, template, survey: template === 'A' ? 'A' : 'B', grant_units: grant,
    token_hash: hashSurveyToken(token), expires_at: new Date(Date.now() + days * 86_400_000).toISOString(),
  };
  // A re-mint replaces the token (the old link stops working) and keeps the same invite id.
  const saved = must(await supabase.from('dev_survey_invites').upsert(row, { onConflict: 'campaign,user_id' }).select('id').single()) as { id: string };
  return { invite_id: saved.id, link: surveyLink(token), replaced: !!existing };
}

export async function markSentOps(a: { invite_id?: unknown }) {
  const id = typeof a.invite_id === 'string' ? a.invite_id : '';
  if (!UUID.test(id)) throw new OpsError('mark-sent needs invite_id (uuid)');
  const rows = must(await supabase.from('dev_survey_invites').update({ sent_at: new Date().toISOString() }).eq('id', id).is('sent_at', null).select('id')) as unknown[];
  return { ok: true, updated: rows.length };
}

async function gatewayUngrant(owner: string, grantId: string): Promise<number> {
  if (!config.TTS_GATEWAY_ADMIN_SECRET) return 0;
  const r = await fetch(`${config.TTS_GATEWAY_URL}/admin/owners/grant`, {
    method: 'DELETE', headers: { Authorization: `Bearer ${config.TTS_GATEWAY_ADMIN_SECRET}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ owner, grantId }),
  });
  return r.status;
}

// For our own test accounts only: removes that user's invite, answers, referral code, referrals and the survey/referral
// credits (Supabase and gateway).
export async function cleanupUserOps(a: { campaign?: unknown; user_id?: unknown }) {
  const campaign = typeof a.campaign === 'string' ? a.campaign : '';
  const user = typeof a.user_id === 'string' ? a.user_id : '';
  if (!campaign || !UUID.test(user)) throw new OpsError('cleanup-user needs campaign and user_id (uuid)');
  const invites = must(await supabase.from('dev_survey_invites').select('id').eq('campaign', campaign).eq('user_id', user)) as Array<{ id: string }>;
  const refs = must(await supabase.from('dev_referrals').select('id').or(`referrer_user_id.eq.${user},referred_user_id.eq.${user}`)) as Array<{ id: string }>;
  const ids = [
    ...invites.map((i) => `survey:${i.id}`),
    ...refs.flatMap((r) => [`referral:${r.id}:referrer`, `referral:${r.id}:referred`]),
  ];
  const grants = must(await supabase.from('dev_credit_grants').select('identifier, user_id').in('identifier', ids.length ? ids : ['-'])) as Array<{ identifier: string; user_id: string }>;
  const report: Record<string, unknown> = { grants: [] };
  for (const g of grants) {
    const gw = await gatewayUngrant(g.user_id, g.identifier);
    const units = must(await supabase.rpc('dev_revoke_free_credits', { p_identifier: g.identifier }));
    (report.grants as unknown[]).push({ identifier: g.identifier, gateway_status: gw, units });
  }
  must(await supabase.from('dev_referrals').delete().in('id', refs.length ? refs.map((r) => r.id) : ['00000000-0000-0000-0000-000000000000']).select('id'));
  must(await supabase.from('dev_referral_codes').delete().eq('user_id', user).select('user_id'));
  must(await supabase.from('dev_survey_invites').delete().eq('campaign', campaign).eq('user_id', user).select('id')); // answers cascade
  report.invites = invites.length;
  report.referrals = refs.length;
  return report;
}


/** Campaign-wide referral counter, polled by the Mac mini to email the owner at 15 and 20 rewarded referrals. */
export async function referralStatusOps() {
  const { count, error } = await supabase.from('dev_referrals').select('id', { count: 'exact', head: true }).eq('status', 'rewarded');
  if (error) throw new Error(error.message);
  return referralCampaignStatus(count ?? 0);
}
