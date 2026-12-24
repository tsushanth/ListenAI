// Developer API survey (public, token in the path, no login), referral claims (signed in) and the admin results.
//   GET  /api/dev-survey/:token          -> { state: 'open'|'done'|'expired', survey, questions, ... }
//   POST /api/dev-survey/:token          -> { state: 'done', credited_units, message, key_prefix, referral_link? }
//   POST /api/dev-referrals/claim        -> { status }   (Supabase bearer; body { code })
//   GET  /api/admin/dev-survey           -> counts per answer, invites, credits, referrals (admin bearer; 404 otherwise)
//   POST /api/admin/dev-survey/ops/{plan,mint,mark-sent,cleanup-user}   (Bearer DEV_SURVEY_OPS_KEY; 404 otherwise)
//        used by backend/scripts/dev-survey-send.mjs on the Mac mini; never sends email itself.
import { Router, type Request, type Response, type NextFunction } from 'express';
import { logger } from '../lib/logger.js';
import { clientIp } from '../lib/cost/clientIp.js';
import { isAdminBearer } from '../lib/adminBearer.js';
import { requireRealAuth } from './ttsApiKeys.js';
import {
  REFERRAL_CAMPAIGN_CAP, TOKEN_RE, creditedMessage, hashSurveyToken, isPositive, keyPrefix, referralLink, surveyQuestions, validateAnswers,
} from '../lib/devSurvey.js';
import { claimReferral, type ReferralDeps } from '../lib/devReferrals.js';
import {
  applyPendingGrants, supabaseReferralDeps, supabaseSurveyStore, type SurveyStore,
} from '../lib/devSurveyStore.js';
import { buildSurveyResults, defaultResultsDeps, type ResultsDeps } from '../lib/devSurveyResults.js';
import { secretMatches } from '../lib/sharedSecret.js';
import { OpsError, cleanupUserOps, markSentOps, mintOps, planOps, referralStatusOps } from '../lib/devSurveyOps.js';

const log = logger.child({ module: 'devSurvey.route' });

const wrap = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction): void => {
  fn(req, res).catch(next);
};

export interface DevSurveyRouterDeps {
  store?: SurveyStore;
  applyGrants?: (identifiers?: string[]) => Promise<number>;
  ip?: (req: Request) => string | null;
  now?: () => Date;
}

const NOT_FOUND = { state: 'not_found', error: 'This survey link is not valid. Check that the whole link was copied.' };
const EXPIRED = { state: 'expired', error: 'This survey link has expired.' };

export function createDevSurveyRouter(d: DevSurveyRouterDeps = {}): Router {
  const store = d.store ?? supabaseSurveyStore;
  const applyGrants = d.applyGrants ?? ((ids?: string[]) => applyPendingGrants(undefined, ids));
  const ipOf = d.ip ?? ((req: Request) => { const ip = clientIp(req); return ip === 'unknown' ? null : ip; });
  const now = d.now ?? (() => new Date());
  const router = Router();

  async function referralRewardsOpen(): Promise<boolean> {
    try { return (await store.rewardedReferralCount()) < REFERRAL_CAMPAIGN_CAP; } catch { return false; }
  }

  async function doneBody(userId: string, credited: number, code: string | null | undefined, already: boolean) {
    const prefix = keyPrefix(await store.latestKeyPreview(userId).catch(() => null));
    return {
      state: 'done',
      already,
      credited_units: credited,
      key_prefix: prefix,
      message: credited > 0 ? creditedMessage(credited, prefix) : 'Thank you. Your answers were saved.',
      referral_link: code ? referralLink(code) : null,
      // false once the campaign cap is reached (or the count cannot be read): the page then shows the link
      // without promising credits. Sign-ups through the link are still recorded.
      referral_rewards_open: code ? await referralRewardsOpen() : false,
    };
  }

  router.get('/:token', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const token = String(req.params.token ?? '');
    if (!TOKEN_RE.test(token)) { res.status(404).json(NOT_FOUND); return; }
    const inv = await store.inviteByHash(hashSurveyToken(token));
    if (!inv) { res.status(404).json(NOT_FOUND); return; }
    if (inv.used_at) {
      const prev = await store.previousResponse(inv.id);
      const code = prev && isPositive(prev.recommend) ? await store.referralCode(inv.user_id) : null;
      res.json(await doneBody(inv.user_id, prev?.credited_units ?? 0, code, true));
      return;
    }
    if (new Date(inv.expires_at) < now()) { res.status(410).json(EXPIRED); return; }
    res.json({ state: 'open', survey: inv.survey, grant_units: Number(inv.grant_units) || 0, questions: surveyQuestions(inv.survey) });
  }));

  router.post('/:token', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const token = String(req.params.token ?? '');
    if (!TOKEN_RE.test(token)) { res.status(404).json(NOT_FOUND); return; }
    const tokenHash = hashSurveyToken(token);
    const inv = await store.inviteByHash(tokenHash);
    if (!inv) { res.status(404).json(NOT_FOUND); return; }
    const v = validateAnswers(inv.survey, req.body);
    if (!v.ok) { res.status(400).json({ state: 'open', error: v.error }); return; }
    const r = await store.submit(tokenHash, v.value, isPositive(v.value.recommend), ipOf(req));
    if (r.result === 'not_found') { res.status(404).json(NOT_FOUND); return; }
    if (r.result === 'expired') { res.status(410).json(EXPIRED); return; }
    const credited = Number(r.credited_units) || 0;
    // Push this grant to the gateway now, so the key can use it straight away. A failure is retried by the sweep.
    if (r.result === 'ok' && credited > 0) {
      const applied = await applyGrants([`survey:${inv.id}`]).catch(() => 0);
      if (applied < 1) log.warn({ invite: inv.id }, 'survey credit stored but not yet on the gateway; the sweep retries');
    }
    log.info({ invite: inv.id, survey: inv.survey, result: r.result, credited }, 'dev survey submitted');
    res.json(await doneBody(inv.user_id, credited, r.referral_code, r.result === 'already'));
  }));

  return router;
}

export function createDevReferralRouter(d: { deps?: ReferralDeps; ip?: (req: Request) => string | null; auth?: typeof requireRealAuth } = {}): Router {
  const deps = d.deps ?? supabaseReferralDeps;
  const ipOf = d.ip ?? ((req: Request) => { const ip = clientIp(req); return ip === 'unknown' ? null : ip; });
  const router = Router();
  router.use(d.auth ?? requireRealAuth);
  router.post('/claim', wrap(async (req, res) => {
    const userId = (req as Request & { userId?: string }).userId!;
    const r = await claimReferral(deps, req.body?.code, userId, ipOf(req));
    log.info({ status: r.status, reason: 'reason' in r ? r.reason : undefined }, 'referral claim');
    // The caller only learns whether it was recorded; block reasons are for the admin page.
    res.json({ status: r.status === 'pending' ? 'recorded' : 'not_recorded' });
  }));
  return router;
}

export interface OpsHandlers {
  plan: (b: { new_since?: string }) => Promise<unknown>;
  mint: (b: Record<string, unknown>) => Promise<unknown>;
  'mark-sent': (b: Record<string, unknown>) => Promise<unknown>;
  'cleanup-user': (b: Record<string, unknown>) => Promise<unknown>;
  'referral-status': (b: Record<string, unknown>) => Promise<unknown>;
}
const defaultOps: OpsHandlers = {
  plan: (b) => planOps({ newSinceIso: typeof b.new_since === 'string' ? b.new_since : undefined }),
  mint: (b) => mintOps(b),
  'mark-sent': (b) => markSentOps(b),
  'cleanup-user': (b) => cleanupUserOps(b),
  'referral-status': () => referralStatusOps(),
};

export function createDevSurveyAdminRouter(d: { isAdmin?: (a?: string) => Promise<boolean>; deps?: ResultsDeps; opsKey?: () => string | undefined; ops?: OpsHandlers } = {}): Router {
  const isAdmin = d.isAdmin ?? ((a?: string) => isAdminBearer(a));
  const deps = d.deps ?? defaultResultsDeps;
  const opsKey = d.opsKey ?? (() => process.env.DEV_SURVEY_OPS_KEY);
  const ops = d.ops ?? defaultOps;
  const router = Router();
  router.post('/ops/:action', wrap(async (req, res) => {
    const given = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const action = String(req.params.action) as keyof OpsHandlers;
    if (!secretMatches(given, opsKey()) || !Object.prototype.hasOwnProperty.call(ops, action)) { res.status(404).type('text/plain').send('Not found'); return; }
    try {
      res.set('Cache-Control', 'no-store').json(await ops[action]((req.body ?? {}) as Record<string, unknown>));
    } catch (err) {
      const status = err instanceof OpsError ? err.status : 500;
      if (status === 500) log.error({ action, err: String(err) }, 'dev survey ops failed');
      res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
    }
  }));
  router.get('/', wrap(async (req, res) => {
    let ok = false;
    try { ok = await isAdmin(req.headers.authorization); } catch { ok = false; }
    if (!ok) { res.status(404).type('text/plain').send('Not found'); return; }
    res.set('Cache-Control', 'no-store').json(await buildSurveyResults(deps));
  }));
  router.all('/', (_req, res) => { res.status(404).type('text/plain').send('Not found'); });
  return router;
}

export const devSurveyRouter = createDevSurveyRouter();
export const devReferralRouter = createDevReferralRouter();
export const devSurveyAdminRouter = createDevSurveyAdminRouter();
