// Per-app daily caps on the synthesis routes under /api/tts, for callers that send `X-App-Id` (today: Lullaby Haven, `lullaby-haven`).
//
// Mounted in index.ts AFTER the old per-minute limiters and requireAuth, so only a request that got past them is booked. It uses the
// cost guard (lib/cost/guard.ts) with the feature named by APP_FEATURES, so the counters, modes, kill switch and admin read are the
// existing ones:
//
//   COST_GUARD_MODE_TTS_LULLABY   off | report | enforce, default REPORT: books and logs `would_deny`, never refuses. Enforcing needs this flag
//                                 itself; COST_GUARD_MODE=enforce alone does not enforce it (FeatureDef.optIn).
//   COST_KILL_SWITCH + COST_KILL_FEATURES=tts_lullaby   answers 503 TTS_PAUSED for this app only (applies in every mode).
//   COST_TTS_LULLABY_{INSTALL,ANON,ADDR}_DAILY, _ADDR_HOURLY, COST_BUDGET_TTS_LULLABY_USD   lower the caps without a deploy.
//
// Who is counted: a verified signed install token or access token counts per install / user; a caller with neither (every Lullaby
// phone today: it sends X-Device-ID, which is only a claim) counts per address (Fly-Client-IP). The whole app also shares one daily
// dollar budget. The X-App-Id value is a claim too: a caller that drops it is not in scope here (it still meets the old limiters).
//
// A request that ends in an error status (the route refused it, validation failed, synthesis failed) is given back, so a retry after
// a failure does not use up the day. Fails open, in report AND enforce mode: if anything in here throws, or the counters (or the token
// check) take longer than the deadline below, the request goes on as if this file did not exist and is logged `allowed_degraded`;
// when the counters answer with an error the free-feature rule applies (allowed and logged as degraded). The only refusals are real
// ones: a cap that was hit (429 / 503 TTS_UNAVAILABLE) and the kill switch (503 TTS_PAUSED).
//
// Why a deadline: the Supabase client retries a failed network call 5 times with back-off (about 16 s in all) and a hung connection
// has no limit of its own, so "the store is down" would otherwise hold every Lullaby narration for that long before it fails open.
//   COST_APP_QUOTA_DEADLINE_MS   how long this layer may take before the request is let through (default 1500, allowed 50 to 10000).
import type { Request, Response, NextFunction } from 'express';
import { costGuard as defaultGuard, type CostGuard, type Deny, type Who } from '../lib/cost/guard.js';
import { resolveWho, type TokenVerifier } from '../lib/cost/identity.js';
import { clientIp } from '../lib/cost/clientIp.js';
import { APP_FEATURES, type FeatureName } from '../lib/cost/config.js';

/** Paths (relative to the /api/tts mount) that start a synthesis. Status polling, cancel, preview and estimate are not booked. */
const SYNTHESIS_PATHS = new Set(['/', '/stream', '/job', '/cloned', '/job-cloned']);

/** The feature for this request's `X-App-Id`, or undefined when the request is out of scope. */
export function appFeatureOf(req: Pick<Request, 'method' | 'path' | 'headers'>) {
  if (req.method !== 'POST' || !SYNTHESIS_PATHS.has(req.path)) return undefined;
  const raw = req.headers['x-app-id'];
  if (typeof raw !== 'string') return undefined;
  const id = raw.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(APP_FEATURES, id) ? APP_FEATURES[id] : undefined;
}

/** The refusal the Lullaby client understands: 429 or 503 plus Retry-After (it honours only those two). */
export function refusalBody(d: Deny, who: Who): { status: 429 | 503; body: Record<string, unknown> } {
  if (d.reason === 'kill_switch') return { status: 503, body: { error: 'TTS_PAUSED', retryAfterSeconds: d.retryAfterSeconds } };
  if (d.reason === 'feature_budget' || d.reason === 'global_budget' || d.reason === 'store_unavailable') {
    return { status: 503, body: { error: 'TTS_UNAVAILABLE', scope: 'app_day', retryAfterSeconds: d.retryAfterSeconds } };
  }
  const scope = d.reason === 'identity_daily' && who.kind !== 'anon' ? 'device_day' : 'address';
  return { status: 429, body: { error: 'QUOTA_EXCEEDED', scope, retryAfterSeconds: d.retryAfterSeconds } };
}

const DEFAULT_DEADLINE_MS = 1500;
const TIMED_OUT = Symbol('app_quota_deadline');

/** The deadline in ms: `override`, else COST_APP_QUOTA_DEADLINE_MS, else 1500; a value outside 50..10000 is ignored. */
export function deadlineMsOf(env: NodeJS.ProcessEnv, override?: number): number {
  for (const v of [override, env.COST_APP_QUOTA_DEADLINE_MS === undefined ? undefined : Number(env.COST_APP_QUOTA_DEADLINE_MS)]) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 50 && v <= 10_000) return v;
  }
  return DEFAULT_DEADLINE_MS;
}

export function createAppQuota(deps: { guard?: CostGuard; verify?: TokenVerifier; deadlineMs?: number; env?: NodeJS.ProcessEnv; log?: (line: Record<string, unknown>) => void } = {}) {
  const guard = deps.guard ?? defaultGuard;
  const log = deps.log ?? ((line: Record<string, unknown>) => console.log(JSON.stringify(line)));
  const degraded = (feature: FeatureName | undefined, reason: string, err?: unknown) => {
    try { log({ event: 'cost_guard', feature, decision: 'allowed_degraded', reason, err: err === undefined ? undefined : err instanceof Error ? err.message : String(err) }); } catch { /* logging never breaks a request */ }
  };
  return async function appQuota(req: Request, res: Response, next: NextFunction): Promise<void> {
    let passed = false;
    let feature: FeatureName | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      feature = appFeatureOf(req);
      if (!feature) { passed = true; return next(); }
      const f = feature;
      const work = (async () => {
        const who = await resolveWho(req, { verify: deps.verify });
        return { who, g: await guard.admit({ feature: f, who, ip: clientIp(req) }) };
      })();
      work.catch(() => undefined); // if the deadline wins, a later failure of this call must not become an unhandled rejection
      const raced = await Promise.race([
        work,
        new Promise<typeof TIMED_OUT>((resolve) => { timer = setTimeout(() => resolve(TIMED_OUT), deadlineMsOf(deps.env ?? process.env, deps.deadlineMs)); }),
      ]);
      if (raced === TIMED_OUT) { passed = true; degraded(feature, 'quota_timeout'); return next(); }
      const { who, g } = raced;
      if (!g.ok) {
        passed = true; // the answer is ours from here; the catch below must not also call next()
        const { status, body } = refusalBody(g, who);
        res.set('Retry-After', String(g.retryAfterSeconds));
        res.status(status).json({ ...body, message: g.message });
        return;
      }
      // Give the booking back when the request ends without a synthesis (any 4xx or 5xx, from a later limiter or the route itself).
      res.once('finish', () => { if (res.statusCode >= 400) void guard.release(g).catch(() => undefined); });
      passed = true;
      next();
    } catch (err) {
      // Never let the quota layer break narration: carry on as if it were not mounted. (A throw after next() ran must not call it twice.)
      if (!passed) { passed = true; degraded(feature, 'quota_error', err); next(); }
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}

export const appQuota = createAppQuota();
