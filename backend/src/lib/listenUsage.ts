// Daily totals of Android listening, the only server-side trace the app's reader leaves: every cloud listening session starts
// with POST /api/realtime-tts/authorize. Counted: sessions granted, distinct installs, requests refused (quota, rate limit,
// unknown voice) and failed (upstream or server error).
//
// Every row, granted, refused or failed, carries the install it came from: bucket 'id:<hash>' from the app's X-Install-Id header
// (the quota's own hash, lib/ttsQuota.ts installBucket), or 'anon' when the request had no valid id. Refused and failed requests
// also carry their reason in the `reason` column ('<status>_<error code>', e.g. '402_free_limit_reached', '429_rate_limited',
// '502_realtime_tts_gateway_unreachable'), so the totals show WHY the cloud voice was refused and for which install.
// The reason is the error code of the answer (fixed server strings, never user text), cleaned to [a-z0-9_]. Granted rows: reason ''.
// Rows written before migration 041 kept the reason in the bucket ('r:<reason>' or '-') and no install; they are left as they are.
//
// Counters are collected in memory and ADDED to the database every few minutes (and on shutdown), so a restart or a second
// machine does not lose or overwrite the day. The reporter then gets the database totals (idempotent per app/day/metric).
// Stored per row: a day, a hashed install id (never the id itself or an address), a reason, the account id when the caller
// was signed in (`user_id`, the Supabase user id the server verified from the Authorization bearer token, plain like every other
// user_id column in this database; '' otherwise; owner decision 2026-12-18, privacy policy section 3), and counts. Requests
// without an install id share one 'anon' row per reason and account. Account deletion removes the account's rows
// (accountDeletionStore). Tester-bypass requests are not counted.
//
// Never throws: it sits next to the authorize route and must not disturb it.
import type { NextFunction, Request, Response } from 'express';
import { isTtsTestBypass } from './ttsTestBypass.js';
import { installBucket } from './ttsQuota.js';

export type ListenOutcome = 'ok' | 'refused' | 'failed';
export interface ListenRow { day: string; bucket: string; reason: string; user_id: string; ok: number; refused: number; failed: number }
export interface ListenTotals { ok: number; installs: number; no_install_id: number; refused: number; failed: number }
export interface ListenDeps {
  add(rows: ListenRow[]): Promise<void>;
  totals(day: string): Promise<ListenTotals>;
  post(day: string, items: Array<{ metric: string; value: number }>): Promise<void>;
  now(): Date;
}

/** Rows held between flushes; beyond this, new installs are counted together under 'overflow' (memory bound). */
const MAX_PENDING_ROWS = 20_000;
const ANON = 'anon';
const OTHER = '-';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A verified account id as stored: a lowercase UUID, else '' (not signed in, or anything unexpected). */
export function listenUserId(v: unknown): string {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return UUID_RE.test(s) ? s : '';
}

export class ListenUsage {
  private pending = new Map<string, ListenRow>();

  constructor(private now: () => number = Date.now) {}

  /**
   * `bucket` is the hashed install bucket ('id:…') of the request, whatever its outcome, else null (stored as 'anon'). `reason`
   * (refused/failed only) is a cleaned code from [refusalReason]; without one it is '-'. Granted rows have reason ''. `userId` is
   * the verified account id of a signed-in caller, else null/''.
   */
  record(outcome: ListenOutcome, bucket: string | null, reason?: string | null, userId?: string | null): void {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const key = bucket && bucket.startsWith('id:') ? bucket : ANON;
    const why = outcome === 'ok' ? '' : reason || OTHER;
    this.merge({ day, bucket: key, reason: why, user_id: listenUserId(userId), ok: outcome === 'ok' ? 1 : 0, refused: outcome === 'refused' ? 1 : 0, failed: outcome === 'failed' ? 1 : 0 });
  }

  private merge(row: ListenRow): void {
    let bucket = row.bucket;
    let userId = row.user_id;
    if (!this.pending.has(`${row.day} ${bucket} ${row.reason} ${userId}`) && this.pending.size >= MAX_PENDING_ROWS) { bucket = 'overflow'; userId = ''; }
    const key = `${row.day} ${bucket} ${row.reason} ${userId}`;
    const cur = this.pending.get(key);
    if (!cur) this.pending.set(key, { ...row, bucket, user_id: userId });
    else { cur.ok += row.ok; cur.refused += row.refused; cur.failed += row.failed; }
  }

  size(): number {
    return this.pending.size;
  }

  /** Adds what is pending to the database; on failure it is kept for the next try. Resolves true when nothing is left. */
  async flush(deps: Pick<ListenDeps, 'add'>, log: (msg: string) => void = console.warn): Promise<boolean> {
    if (this.pending.size === 0) return true;
    const rows = [...this.pending.values()];
    this.pending = new Map();
    try {
      await deps.add(rows);
      return true;
    } catch (err) {
      for (const r of rows) this.merge(r);
      log(`[listenUsage] could not store counts: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }
}

export const listenUsage = new ListenUsage();

/** Which outcome a finished authorize response was. */
export function listenOutcome(status: number): ListenOutcome | null {
  if (status >= 200 && status < 300) return 'ok';
  if (status === 503 || (status >= 400 && status < 500)) return 'refused';
  if (status >= 500) return 'failed';
  return null;
}

/**
 * '<status>_<code>' from an answer's `error` field, lowercased and cleaned to [a-z0-9_], at most 36 characters (the bucket column
 * holds 40 with the 'r:' prefix). No usable code: just the status. Only the server's own fixed error strings reach this.
 */
export function refusalReason(status: number, error: unknown): string {
  const code = typeof error === 'string' ? error.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') : '';
  return (code ? `${status}_${code}` : String(status)).slice(0, 36).replace(/_+$/, '');
}

/**
 * Mounted before the rate limiters, so their refusals are counted too. The install is read from the request's own X-Install-Id
 * header (hashed), so a request refused before the route ran (rate limit) or by it (free limit, quota) still names its install.
 * Without a valid header, a bucket the route set (res.locals.listenBucket, e.g. from a signed install token) is used, else 'anon'.
 * The account id comes only from res.locals.listenUserId, which the route sets after verifying the bearer token; requests
 * refused before the route ran (rate limiters) are install-only.
 */
export function countListening(usage: ListenUsage = listenUsage) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method === 'POST' && req.path === '/authorize' && !isTtsTestBypass(req)) {
      // Keep the `error` code of the JSON answer (the route's and the limiters' refusals both go through res.json).
      let errorCode: unknown;
      const json = res.json.bind(res);
      res.json = ((body?: unknown) => {
        if (body && typeof body === 'object' && 'error' in body) errorCode = (body as { error?: unknown }).error;
        return json(body);
      }) as typeof res.json;
      res.on('finish', () => {
        const outcome = listenOutcome(res.statusCode);
        if (!outcome) return;
        const bucket = installBucket(req.get('x-install-id')) ?? (typeof res.locals.listenBucket === 'string' ? res.locals.listenBucket : null);
        usage.record(outcome, bucket, outcome === 'ok' ? null : refusalReason(res.statusCode, errorCode), listenUserId(res.locals.listenUserId));
      });
    }
    next();
  };
}

export function listenMetrics(t: ListenTotals): Array<{ metric: string; value: number }> {
  return [
    { metric: 'listen.authorize_ok', value: t.ok },
    { metric: 'listen.installs', value: t.installs },
    { metric: 'listen.authorize_no_install_id', value: t.no_install_id },
    { metric: 'listen.authorize_refused', value: t.refused },
    { metric: 'listen.authorize_failed', value: t.failed },
  ];
}

/**
 * Stores what is pending, then posts today's and yesterday's totals (yesterday gets its final value after midnight UTC).
 * A day with no traffic posts zeros, so silence is visible. Never throws. Returns the days posted.
 */
export async function pushListenTotals(deps: ListenDeps, usage: ListenUsage = listenUsage, log: (msg: string) => void = console.warn): Promise<string[]> {
  const posted: string[] = [];
  await usage.flush(deps, log);
  const now = deps.now().getTime();
  for (const day of [new Date(now - 86_400_000), new Date(now)].map((d) => d.toISOString().slice(0, 10))) {
    try {
      await deps.post(day, listenMetrics(await deps.totals(day)));
      posted.push(day);
    } catch (err) {
      log(`[listenUsage] could not post ${day}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return posted;
}

export const defaultListenDeps: ListenDeps = {
  now: () => new Date(),
  // supabaseClient and reporterUsage are imported on use: they need the full backend environment, which tests do not have.
  async add(rows) {
    const { supabase } = await import('./supabaseClient.js');
    const { error } = await supabase.rpc('listen_daily_add', { p_rows: rows });
    if (error) throw new Error(error.message);
  },
  async totals(day) {
    const { supabase } = await import('./supabaseClient.js');
    const { data, error } = await supabase.rpc('listen_daily_totals', { p_day: day });
    if (error) throw new Error(error.message);
    const row = (Array.isArray(data) ? data[0] : data) ?? {};
    return {
      ok: Number(row.ok ?? 0), installs: Number(row.installs ?? 0), no_install_id: Number(row.no_install_id ?? 0),
      refused: Number(row.refused ?? 0), failed: Number(row.failed ?? 0),
    };
  },
  async post(day, items) {
    const key = process.env.FAILURE_REPORTER_KEY;
    if (!key) return;
    const { usageUrlFrom } = await import('./reporterUsage.js');
    const res = await fetch(usageUrlFrom(process.env.FAILURE_REPORTER_URL), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Report-Key': key },
      body: JSON.stringify(items.map((i) => ({ ...i, day }))),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`reporter usage ${res.status}`);
  },
};
