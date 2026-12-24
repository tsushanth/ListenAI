import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { hashSurveyToken, newSurveyToken, type SurveyAnswers } from '../lib/devSurvey.js';
import type { InviteRow, SubmitResult, SurveyStore, ApplyGrantDeps, GrantRow } from '../lib/devSurveyStore.js';
import type { ReferralDeps } from '../lib/devReferrals.js';

process.env.SUPABASE_URL ??= 'http://127.0.0.1:9';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test';
process.env.SUPABASE_JWT_SECRET ??= 'test';
process.env.NODE_ENV = 'test';
const routes = () => import('./devSurvey.js');

const TOKEN = newSurveyToken();
const answers = { q1: 'voice_app', q2: ['got_busy'], q3: ['rest_curl'], q4: 'elevenlabs', recommend: 'very_likely', comment: '' };

function memStore(inv: Partial<InviteRow> = {}) {
  const invite: InviteRow = { id: 'inv1', campaign: 'c', user_id: 'u1', template: 'A', survey: 'A', grant_units: 50000, expires_at: '2099-01-01T00:00:00Z', used_at: null, sent_at: null, ...inv };
  const state = { granted: 0, submits: 0, positive: false as boolean, ip: null as string | null, response: null as null | { credited_units: number; recommend: string }, rewarded: 0 as number | Error };
  const store: SurveyStore = {
    async inviteByHash(h) { return h === hashSurveyToken(TOKEN) ? invite : null; },
    async submit(_h, a: SurveyAnswers, positive, ip): Promise<SubmitResult> {
      state.submits++;
      if (invite.used_at) return { result: 'already', user_id: 'u1', survey: 'A', credited_units: state.response?.credited_units ?? 0, referral_code: state.positive ? 'abcdef1234' : null };
      if (new Date(invite.expires_at) < new Date()) return { result: 'expired' };
      invite.used_at = new Date().toISOString();
      state.granted += invite.grant_units; state.positive = positive; state.ip = ip;
      state.response = { credited_units: invite.grant_units, recommend: a.recommend };
      return { result: 'ok', user_id: 'u1', survey: 'A', credited_units: invite.grant_units, referral_code: positive ? 'abcdef1234' : null };
    },
    async latestKeyPreview() { return 'rtts_ab12cd…'; },
    async previousResponse() { return state.response; },
    async referralCode() { return state.positive ? 'abcdef1234' : null; },
    async rewardedReferralCount() { if (state.rewarded instanceof Error) throw state.rewarded; return state.rewarded; },
  };
  return { store, state, invite };
}

async function serve(router: express.Router, path: string) {
  const app = express();
  app.use(express.json());
  app.use(path, router);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`;
  return { base, close: () => server.close() };
}

test('open survey, positive submit grants once and shows the referral link; a second submit adds nothing', async () => {
  const { createDevSurveyRouter } = await routes();
  const m = memStore();
  const applied: string[][] = [];
  const s = await serve(createDevSurveyRouter({ store: m.store, applyGrants: async (ids) => { applied.push(ids ?? []); return 1; }, ip: () => '5.5.5.5' }), '/api/dev-survey');
  try {
    const open = await (await fetch(`${s.base}/${TOKEN}`)).json();
    assert.equal(open.state, 'open');
    assert.equal(open.questions.length, 5);
    const post = () => fetch(`${s.base}/${TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(answers) });
    const r1 = await (await post()).json();
    assert.equal(r1.state, 'done');
    assert.equal(r1.credited_units, 50000);
    assert.equal(r1.message, 'Done: 50,000 characters added to your key rtts_ab1…');
    assert.equal(r1.referral_link, 'https://readaloudai.org/developers?ref=abcdef1234');
    assert.equal(r1.referral_rewards_open, true, 'under the campaign cap the page may promise referral credits');
    assert.deepEqual(applied, [['survey:inv1']]);
    assert.equal(m.state.ip, '5.5.5.5');
    const r2 = await (await post()).json();
    assert.equal(r2.already, true);
    assert.equal(m.state.granted, 50000, 'credits added once');
    assert.equal(applied.length, 1, 'no second gateway push');
    const revisit = await (await fetch(`${s.base}/${TOKEN}`)).json();
    assert.equal(revisit.state, 'done');
    assert.equal(revisit.referral_link, 'https://readaloudai.org/developers?ref=abcdef1234');
  } finally { s.close(); }
});

test('campaign cap reached (or count unreadable): the link is still shown, without promising credits', async () => {
  const { createDevSurveyRouter } = await routes();
  const m = memStore();
  m.state.rewarded = 20;
  const s = await serve(createDevSurveyRouter({ store: m.store, applyGrants: async () => 1, ip: () => null }), '/api/dev-survey');
  try {
    const r = await (await fetch(`${s.base}/${TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(answers) })).json();
    assert.equal(r.referral_link, 'https://readaloudai.org/developers?ref=abcdef1234');
    assert.equal(r.referral_rewards_open, false);
    assert.equal(r.credited_units, 50000, 'the survey credit itself is not affected');
    m.state.rewarded = 19;
    assert.equal((await (await fetch(`${s.base}/${TOKEN}`)).json()).referral_rewards_open, true, '19 rewarded: one still open');
    m.state.rewarded = new Error('db down');
    assert.equal((await (await fetch(`${s.base}/${TOKEN}`)).json()).referral_rewards_open, false, 'unknown count: promise nothing');
  } finally { s.close(); }
});

test('neutral or negative answer: thank-you and credit message, no referral ask', async () => {
  const { createDevSurveyRouter } = await routes();
  const m = memStore();
  const s = await serve(createDevSurveyRouter({ store: m.store, applyGrants: async () => 1, ip: () => null }), '/api/dev-survey');
  try {
    const r = await (await fetch(`${s.base}/${TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...answers, recommend: 'not_sure' }) })).json();
    assert.equal(r.referral_link, null);
    assert.equal(m.state.positive, false);
    assert.equal(r.credited_units, 50000);
  } finally { s.close(); }
});

test('check-in invite (no credits) says thank you without a credit line', async () => {
  const { createDevSurveyRouter } = await routes();
  const m = memStore({ grant_units: 0, template: 'C', survey: 'B' });
  const s = await serve(createDevSurveyRouter({ store: m.store, applyGrants: async () => { throw new Error('must not push'); }, ip: () => null }), '/api/dev-survey');
  try {
    const r = await (await fetch(`${s.base}/${TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...answers, q2: ['more_voices'], recommend: 'unlikely' }) })).json();
    assert.equal(r.credited_units, 0);
    assert.equal(r.message, 'Thank you. Your answers were saved.');
  } finally { s.close(); }
});

test('bad token 404, unknown token 404, expired 410, invalid answers 400', async () => {
  const { createDevSurveyRouter } = await routes();
  const m = memStore({ expires_at: '2000-01-01T00:00:00Z' });
  const s = await serve(createDevSurveyRouter({ store: m.store, applyGrants: async () => 1 }), '/api/dev-survey');
  try {
    assert.equal((await fetch(`${s.base}/short`)).status, 404);
    assert.equal((await fetch(`${s.base}/${newSurveyToken()}`)).status, 404);
    assert.equal((await fetch(`${s.base}/${TOKEN}`)).status, 410);
    const bad = await fetch(`${s.base}/${TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...answers, q1: 'nope' }) });
    assert.equal(bad.status, 400);
    assert.equal(m.state.submits, 0, 'invalid answers never reach the database');
  } finally { s.close(); }
});

test('referral claim needs auth and never reveals the block reason', async () => {
  const { createDevReferralRouter } = await routes();
  const deps: ReferralDeps = {
    codeOwner: async () => 'r', existingReferral: async () => null, email: async (id) => (id === 'r' ? 'puzzleverseai+w43test@gmail.com' : 'puzzleverseai+w54test@gmail.com'),
    ips: async () => [], hasSuccessfulUse: async () => false, insertReferral: async () => 'ok', pendingReferrals: async () => [], reward: async () => 'rewarded',
  };
  const auth = ((req: express.Request & { userId?: string }, res: express.Response, next: express.NextFunction) => {
    if (req.headers.authorization !== 'Bearer ok') { res.status(401).json({ error: 'Sign in required.' }); return; }
    req.userId = 'n'; next();
  }) as never;
  const s = await serve(createDevReferralRouter({ deps, auth, ip: () => null }), '/api/dev-referrals');
  try {
    assert.equal((await fetch(`${s.base}/claim`, { method: 'POST' })).status, 401);
    const r = await (await fetch(`${s.base}/claim`, { method: 'POST', headers: { authorization: 'Bearer ok', 'content-type': 'application/json' }, body: JSON.stringify({ code: 'abcdef1234' }) })).json();
    assert.deepEqual(r, { status: 'not_recorded' });
  } finally { s.close(); }
});

test('admin results: 404 unless admin; counts per answer', async () => {
  const { createDevSurveyAdminRouter } = await routes();
  const deps = {
    responses: async () => [
      { survey: 'A' as const, campaign: 'c', q1: 'ai_agent', q2: ['got_busy', 'docs_unclear'], q3: ['python'], q4: 'nothing_yet', recommend: 'likely', comment: 'more voices', credited_units: 50000, created_at: '2027-01-05', user_id: 'u' },
      { survey: 'A' as const, campaign: 'c', q1: 'ai_agent', q2: ['got_busy'], q3: ['js_ts'], q4: 'elevenlabs', recommend: 'unlikely', comment: null, credited_units: 50000, created_at: '2027-01-05', user_id: 'v' },
    ],
    invites: async () => [{ template: 'A', survey: 'A', sent_at: 'x', used_at: 'y', campaign: 'c' }, { template: 'A', survey: 'A', sent_at: 'x', used_at: null, campaign: 'c' }],
    grants: async () => [{ reason: 'survey c', units: 50000, gateway_applied_at: 'x', gateway_error: null }, { reason: 'referral reward (referrer)', units: 50000, gateway_applied_at: null, gateway_error: 'HTTP 500' }],
    referrals: async () => [{ id: '12345678-aaaa', referrer_user_id: 'u', referred_user_id: 'w', status: 'blocked', block_reason: 'same_email', created_at: 'x', rewarded_at: null }],
    email: async (id: string) => `${id}person@gmail.com`,
  };
  const s = await serve(createDevSurveyAdminRouter({ isAdmin: async (a) => a === 'Bearer admin', deps }), '/api/admin/dev-survey');
  try {
    assert.equal((await fetch(s.base)).status, 404);
    const r = await (await fetch(s.base, { headers: { authorization: 'Bearer admin' } })).json();
    const a = r.surveys[0];
    assert.equal(a.responses, 2);
    const q2 = a.questions.find((q: { id: string }) => q.id === 'q2');
    assert.equal(q2.counts.find((c: { value: string }) => c.value === 'got_busy').count, 2);
    assert.equal(q2.counts.find((c: { value: string }) => c.value === 'docs_unclear').count, 1);
    assert.deepEqual(r.invites.A, { invites: 2, sent: 2, answered: 1 });
    assert.equal(r.credits.survey_units, 50000);
    assert.equal(r.credits.not_on_gateway, 1);
    assert.equal(r.referrals.counts.blocked, 1);
    assert.deepEqual(r.referrals.campaign, { rewarded: 0, cap: 20, remaining: 20, chars_granted: 0, chars_cap: 2000000, rewards_open: true, alert_at: [15, 20] });
    assert.equal(r.referrals.rows[0].referrer, 'u***@gmail.com');
    assert.equal(r.surveys[1].responses, 0);
  } finally { s.close(); }
});

test('applyPendingGrants pushes each pending grant with its identifier and records failures', async () => {
  const { applyPendingGrants } = await import('../lib/devSurveyStore.js');
  const marks: Array<[string, boolean, string | null, number]> = [];
  const posts: Array<[string, number, string]> = [];
  const deps: ApplyGrantDeps = {
    pending: async (): Promise<GrantRow[]> => [{ identifier: 'survey:a', user_id: 'u1', units: 50000, gateway_attempts: 0 }, { identifier: 'survey:b', user_id: 'u2', units: 50000, gateway_attempts: 3 }],
    post: async (o, c, g) => { posts.push([o, c, g]); return g === 'survey:a' ? { ok: true, status: 200, body: '{}' } : { ok: false, status: 503, body: 'down' }; },
    mark: async (i, ok, e, n) => { marks.push([i, ok, e, n]); },
  };
  assert.equal(await applyPendingGrants(deps), 1);
  assert.deepEqual(posts, [['u1', 50000, 'survey:a'], ['u2', 50000, 'survey:b']]);
  assert.deepEqual(marks, [['survey:a', true, null, 1], ['survey:b', false, 'HTTP 503 down', 4]]);
});

test('ops endpoints: 404 without the ops key or for an unknown action; errors keep their status', async () => {
  const { createDevSurveyAdminRouter } = await routes();
  const { OpsError } = await import('../lib/devSurveyOps.js');
  const calls: string[] = [];
  const ops = {
    plan: async () => { calls.push('plan'); return { recipients: [], excluded: [] }; },
    mint: async () => { throw new OpsError('already sent: invite x', 409); },
    'mark-sent': async () => ({ ok: true }),
    'cleanup-user': async () => ({}),
    'referral-status': async () => ({ rewarded: 0 }),
  };
  const s = await serve(createDevSurveyAdminRouter({ isAdmin: async () => false, opsKey: () => 'k'.repeat(32), ops }), '/api/admin/dev-survey');
  const post = (path: string, key?: string) => fetch(`${s.base}/ops/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) }, body: '{}' });
  try {
    assert.equal((await post('plan')).status, 404);
    assert.equal((await post('plan', 'wrong')).status, 404);
    assert.equal((await post('toString', 'k'.repeat(32))).status, 404);
    const ok = await post('plan', 'k'.repeat(32));
    assert.equal(ok.status, 200);
    assert.deepEqual(calls, ['plan']);
    const dup = await post('mint', 'k'.repeat(32));
    assert.equal(dup.status, 409);
    assert.match((await dup.json()).error, /already sent/);
  } finally { s.close(); }
  const unset = await serve(createDevSurveyAdminRouter({ isAdmin: async () => false, opsKey: () => undefined, ops }), '/api/admin/dev-survey');
  try {
    assert.equal((await fetch(`${unset.base}/ops/plan`, { method: 'POST', headers: { authorization: 'Bearer undefined' } })).status, 404, 'unset key never matches');
  } finally { unset.close(); }
});
