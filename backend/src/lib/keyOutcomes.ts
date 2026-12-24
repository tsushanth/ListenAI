// Per developer API key, per UTC day request outcomes (ReadAloud API usage report, owner 2026-12-24).
// The realtime-tts gateway counts them in memory (gateway/keyOutcomes.js) and keeps them next to its key store; this
// module pulls GET /admin/outcomes every 10 minutes and upserts the ABSOLUTE counts into Supabase
// api_key_daily_outcomes (migration 046), so repeating a pull is harmless. It also folds the stored rows into one line
// per key for the admin dashboard.
// Stored (and nothing else): day, gateway key id, route, engine, counts by status class, 401/402 counts by reason,
// p50/p95 latency and the latency histogram. Never a body, text, raw key, voice name or IP address.
import { config } from './config.js';
import { logger } from './logger.js';
import { supabase } from './supabaseClient.js';

const log = logger.child({ module: 'keyOutcomes' });

export const UNATTRIBUTED = 'unattributed';
// Must match gateway/keyOutcomes.js BOUNDS (ms upper bounds; one extra bucket above the last).
export const LATENCY_BOUNDS = [10, 25, 50, 75, 100, 150, 200, 300, 400, 500, 750, 1000, 1500, 2000, 3000, 5000, 7500, 10000, 20000, 30000, 60000, 120000, 300000];

export interface OutcomeRow {
  day: string; key_id: string; route: string; engine: string;
  requests: number; status_2xx: number; status_4xx: number; status_5xx: number;
  unauthorized: Record<string, number>; payment_required: Record<string, number>;
  p50_ms: number | null; p95_ms: number | null; latency_hist: number[]; last_at: string | null;
}

const n = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.floor(Number(v)) : 0);
const counts = (v: unknown): Record<string, number> => {
  const out: Record<string, number> = {};
  if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (n(x) > 0) out[String(k).slice(0, 60)] = n(x);
  return out;
};
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

/** Keeps only the fields we store, with types and lengths checked; drops rows without a day/key/route. */
export function cleanOutcomeRows(raw: unknown): OutcomeRow[] {
  const rows = Array.isArray(raw) ? raw : [];
  const out: OutcomeRow[] = [];
  for (const r of rows as Array<Record<string, unknown>>) {
    if (!r || typeof r !== 'object') continue;
    const day = str(r.day, 10), key_id = str(r.key_id, 64), route = str(r.route, 100);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !key_id || !route) continue;
    out.push({
      day, key_id, route, engine: str(r.engine, 40),
      requests: n(r.requests), status_2xx: n(r.status_2xx), status_4xx: n(r.status_4xx), status_5xx: n(r.status_5xx),
      unauthorized: counts(r.unauthorized), payment_required: counts(r.payment_required),
      p50_ms: r.p50_ms == null ? null : n(r.p50_ms), p95_ms: r.p95_ms == null ? null : n(r.p95_ms),
      latency_hist: Array.isArray(r.latency_hist) ? (r.latency_hist as unknown[]).slice(0, LATENCY_BOUNDS.length + 1).map(n) : [],
      last_at: typeof r.last_at === 'string' && !Number.isNaN(Date.parse(r.last_at)) ? r.last_at : null,
    });
  }
  return out;
}

export async function fetchGatewayOutcomes(since: string, fetchImpl: typeof fetch = fetch): Promise<OutcomeRow[]> {
  if (!config.TTS_GATEWAY_ADMIN_SECRET) throw new Error('TTS_GATEWAY_ADMIN_SECRET is not configured');
  const res = await fetchImpl(`${config.TTS_GATEWAY_URL}/admin/outcomes?since=${encodeURIComponent(since)}`, {
    headers: { Authorization: `Bearer ${config.TTS_GATEWAY_ADMIN_SECRET}` },
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 404) throw new Error('the gateway has no outcome counters yet (older gateway)');
  if (!res.ok) throw new Error(`gateway outcomes: HTTP ${res.status}`);
  const body = (await res.json()) as { rows?: unknown };
  return cleanOutcomeRows(body?.rows);
}

export interface DrainDeps {
  now(): Date;
  fetchRows(since: string): Promise<OutcomeRow[]>;
  upsert(rows: Array<OutcomeRow & { updated_at: string }>): Promise<void>;
}

export const defaultDrainDeps: DrainDeps = {
  now: () => new Date(),
  fetchRows: (since) => fetchGatewayOutcomes(since),
  async upsert(rows) {
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await supabase.from('api_key_daily_outcomes').upsert(rows.slice(i, i + 500), { onConflict: 'day,key_id,route,engine' });
      if (error) throw new Error(error.message);
    }
  },
};

/** Pulls yesterday and today (UTC) from the gateway and upserts them. Never throws; returns rows written or -1. */
export async function drainKeyOutcomes(deps: DrainDeps = defaultDrainDeps): Promise<number> {
  try {
    const now = deps.now();
    const since = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
    const rows = await deps.fetchRows(since);
    if (rows.length === 0) return 0;
    const at = now.toISOString();
    await deps.upsert(rows.map((r) => ({ ...r, updated_at: at })));
    return rows.length;
  } catch (err) {
    log.warn({ err: err instanceof Error ? err.message : String(err) }, 'key outcomes drain failed (non-critical; retried next pass)');
    return -1;
  }
}

/** Percentile from a merged histogram: the upper bound of the bucket holding it. */
export function percentileOf(hist: number[], q: number): number | null {
  const total = hist.reduce((s, x) => s + x, 0);
  if (!total) return null;
  const want = Math.max(1, Math.ceil(q * total));
  let c = 0;
  for (let i = 0; i < hist.length; i++) {
    c += hist[i] ?? 0;
    if (c >= want) return i < LATENCY_BOUNDS.length ? LATENCY_BOUNDS[i]! : LATENCY_BOUNDS[LATENCY_BOUNDS.length - 1]! * 2;
  }
  return null;
}

export interface KeyOutcomeTotals {
  requests: number; status2xx: number; status4xx: number; status5xx: number;
  unauthorized: Record<string, number>; paymentRequired: Record<string, number>;
  routes: Record<string, number>; engines: Record<string, number>;
  p50Ms: number | null; p95Ms: number | null; lastAt: string | null; days: number;
}

const addInto = (into: Record<string, number>, from: Record<string, number>) => { for (const [k, v] of Object.entries(from ?? {})) into[k] = (into[k] ?? 0) + (Number(v) || 0); };

/** Folds a key's day x route x engine rows into one line. */
export function foldOutcomes(rows: OutcomeRow[]): KeyOutcomeTotals {
  const t: KeyOutcomeTotals = { requests: 0, status2xx: 0, status4xx: 0, status5xx: 0, unauthorized: {}, paymentRequired: {}, routes: {}, engines: {}, p50Ms: null, p95Ms: null, lastAt: null, days: 0 };
  const hist = new Array(LATENCY_BOUNDS.length + 1).fill(0) as number[];
  const days = new Set<string>();
  for (const r of rows) {
    t.requests += r.requests; t.status2xx += r.status_2xx; t.status4xx += r.status_4xx; t.status5xx += r.status_5xx;
    addInto(t.unauthorized, r.unauthorized); addInto(t.paymentRequired, r.payment_required);
    t.routes[r.route] = (t.routes[r.route] ?? 0) + r.requests;
    const eng = r.engine || '(none)';
    t.engines[eng] = (t.engines[eng] ?? 0) + r.requests;
    (r.latency_hist ?? []).forEach((x, i) => { if (i < hist.length) hist[i] = (hist[i] ?? 0) + (Number(x) || 0); });
    if (r.last_at && (!t.lastAt || r.last_at > t.lastAt)) t.lastAt = r.last_at;
    days.add(r.day);
  }
  t.p50Ms = percentileOf(hist, 0.5); t.p95Ms = percentileOf(hist, 0.95); t.days = days.size;
  return t;
}
