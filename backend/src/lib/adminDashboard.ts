import { billableChars, FREE_CREDIT_UNITS } from './realtimeTtsBilling.js';
import { supabase } from './supabaseClient.js';

export type Range = '24h' | '7d' | '30d';
export const RANGE_DAYS: Record<Range, number> = { '24h': 1, '7d': 7, '30d': 30 };
export function parseRange(v: unknown): Range {
  return v === '24h' || v === '7d' || v === '30d' ? v : '7d';
}
export function parseExcludeEmails(raw: string | undefined): Set<string> {
  return new Set((raw ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean));
}

import type { GatewayKeyRequests, GatewayRequestSummary } from './ttsGatewayClient.js';
import { foldOutcomes, UNATTRIBUTED, type KeyOutcomeTotals, type OutcomeRow } from './keyOutcomes.js';

export interface AdminUser { id: string; email: string | null; created_at: string }
export interface KeyRow { user_id: string; gateway_key_id: string; created_at: string; revoked_at: string | null }
export interface UsageRow { day: string; user_id: string; chars: number; piper_chars: number; audio_seconds: number; free_chars: number; updated_at: string }
export interface FreeCreditRow { user_id: string; granted: number; used: number }
export interface BillingRow { user_id: string; active: boolean; comped?: boolean | null }
export interface SttRow { user_id: string; status: string; created_at: string }
export interface EventRow { kind: 'usage_report_failed' | 'webhook_failed'; user_id: string | null; detail: string; created_at: string }
export interface HealthItem { name: string; status: 'up' | 'down' | 'slow' | 'asleep' | 'unknown'; latencyMs?: number; detail?: string; checkedAt: string }
export interface Totals { accounts: number; activeKeys: number; newAccounts: number; kokoroChars: number; piperChars: number; sttMinutes: number; freeCharsUsed: number; creditsGranted: number; creditsUsed: number; paidCustomers: number; billedUnits: number }
export interface FunnelStage { stage: string; count: number }
export type CustomerStatus = 'paid' | 'comped' | 'at limit' | 'free';
export interface Customer { userId: string; email: string | null; signedUp: string; activeKeys: number; firstRequest: string | null; lastRequest: string | null; chars7d: number; sttMinutes7d: number; creditsLeft: number; status: CustomerStatus }
export interface AttentionItem { level: 'warn' | 'info'; text: string }
export type Section<T> = { ok: true; data: T } | { ok: false; error: string };
export interface DashboardInputs { users: AdminUser[]; keys: KeyRow[]; usage: UsageRow[]; credits: FreeCreditRow[]; billing: BillingRow[]; stt: SttRow[]; events: EventRow[]; health: HealthItem[]; now: Date; range: Range; excluded: Set<string> }

const DAY_MS = 86_400_000;
const utc = (d: Date) => d.toISOString().slice(0, 10);
const daysBack = (now: Date, n: number): string => utc(new Date(now.getTime() - (n - 1) * DAY_MS)); // first UTC day of an n-day window ending today

/** A "+...test" alias (puzzleverseai+w43test@gmail.com, someone+test@x.com) is one of our test sign-ups, never an outside user. */
export function isTestAliasEmail(email: string | null | undefined): boolean {
  return !!email && /^[^@+]+\+[^@]*test[^@]*@/i.test(email.trim());
}

/** Accounts left out of every count: ADMIN_EXCLUDE_EMAILS plus any "+test" alias (done in code; the secret is not edited). */
export function excludedUserIds(users: AdminUser[], excluded: Set<string>): Set<string> {
  return new Set(users.filter((u) => u.email && (excluded.has(u.email.trim().toLowerCase()) || isTestAliasEmail(u.email))).map((u) => u.id));
}

function accountIds(i: DashboardInputs): Set<string> {
  const ex = excludedUserIds(i.users, i.excluded);
  return new Set(i.keys.map((k) => k.user_id).filter((id) => !ex.has(id)));
}
const inRange = (day: string, i: DashboardInputs) => day >= daysBack(i.now, RANGE_DAYS[i.range]);

function paidSet(i: DashboardInputs, acc: Set<string>): Set<string> {
  return new Set(i.billing.filter((b) => b.active && !b.comped && acc.has(b.user_id)).map((b) => b.user_id));
}

export function buildTotals(i: DashboardInputs): Totals {
  const acc = accountIds(i);
  const keys = i.keys.filter((k) => acc.has(k.user_id));
  const firstKey = new Map<string, string>();
  for (const k of keys) { const cur = firstKey.get(k.user_id); if (!cur || k.created_at < cur) firstKey.set(k.user_id, k.created_at); }
  const since = new Date(`${daysBack(i.now, RANGE_DAYS[i.range])}T00:00:00Z`).toISOString();
  const rows = i.usage.filter((u) => acc.has(u.user_id) && inRange(u.day, i));
  const sum = (f: (u: UsageRow) => number) => rows.reduce((s, u) => s + f(u), 0);
  const creditsBy = new Map(i.credits.map((c) => [c.user_id, c]));
  const credit = (id: string) => creditsBy.get(id) ?? { user_id: id, granted: FREE_CREDIT_UNITS, used: 0 }; // billing treats a missing row as the full free grant
  const credits = [...acc].map(credit);
  const payers = paidSet(i, acc);
  return {
    accounts: acc.size,
    activeKeys: keys.filter((k) => k.revoked_at === null).length,
    newAccounts: [...firstKey.values()].filter((c) => c >= since).length,
    kokoroChars: sum((u) => u.chars - u.piper_chars),
    piperChars: sum((u) => u.piper_chars),
    sttMinutes: sum((u) => u.audio_seconds) / 60,
    freeCharsUsed: sum((u) => u.free_chars),
    creditsGranted: credits.reduce((s, c) => s + c.granted, 0),
    creditsUsed: credits.reduce((s, c) => s + c.used, 0),
    paidCustomers: payers.size,
    billedUnits: rows.filter((u) => payers.has(u.user_id)).reduce((s, u) => s + billableChars({ chars: u.chars, piperChars: u.piper_chars, audioSeconds: u.audio_seconds }), 0),
  };
}

const usedUp = (c: FreeCreditRow | undefined) => !!c && c.granted > 0 && c.used >= c.granted;

export function buildFunnel(i: DashboardInputs): FunnelStage[] {
  const acc = accountIds(i);
  const credits = new Map(i.credits.map((c) => [c.user_id, c]));
  const payers = paidSet(i, acc);
  // The ledger starts empty at ship, so a first request is also evidenced by spent free credits or a paid card.
  const withUse = new Set<string>([
    ...i.usage.filter((u) => acc.has(u.user_id) && (u.chars > 0 || u.audio_seconds > 0 || u.free_chars > 0)).map((u) => u.user_id),
    ...[...acc].filter((id) => (credits.get(id)?.used ?? 0) > 0),
    ...payers,
  ]);
  return [
    { stage: 'Created a key', count: acc.size },
    { stage: 'Made a first request', count: withUse.size },
    { stage: 'Used up free credits', count: [...acc].filter((id) => usedUp(credits.get(id))).length },
    { stage: 'Added a card', count: payers.size },
  ];
}

export function buildCustomers(i: DashboardInputs): Customer[] {
  const acc = accountIds(i);
  const emails = new Map(i.users.map((u) => [u.id, u]));
  const credits = new Map(i.credits.map((c) => [c.user_id, c]));
  const paid = new Set(i.billing.filter((b) => b.active && !b.comped).map((b) => b.user_id));
  const comped = new Set(i.billing.filter((b) => b.active && b.comped).map((b) => b.user_id));
  const since7 = daysBack(i.now, 7);
  return [...acc].map((id): Customer => {
    const rows = i.usage.filter((u) => u.user_id === id);
    const recent = rows.filter((u) => u.day >= since7);
    const c = credits.get(id);
    const days = rows.map((u) => u.day).sort();
    const last = rows.map((u) => u.updated_at).sort().pop() ?? null;
    return {
      userId: id,
      email: emails.get(id)?.email ?? null,
      signedUp: emails.get(id)?.created_at ?? '',
      activeKeys: i.keys.filter((k) => k.user_id === id && k.revoked_at === null).length,
      firstRequest: days[0] ?? null,
      lastRequest: last,
      chars7d: recent.reduce((s, u) => s + u.chars + u.free_chars, 0),
      sttMinutes7d: recent.reduce((s, u) => s + u.audio_seconds, 0) / 60,
      creditsLeft: c ? Math.max(0, c.granted - c.used) : FREE_CREDIT_UNITS,
      status: comped.has(id) ? 'comped' : paid.has(id) ? 'paid' : usedUp(c) ? 'at limit' : 'free',
    };
  }).sort((a, b) => (b.lastRequest ?? '').localeCompare(a.lastRequest ?? ''));
}

export function buildAttention(i: DashboardInputs, customers: Customer[]): AttentionItem[] {
  const out: AttentionItem[] = [];
  if (!i.users.some((u) => u.email && i.excluded.has(u.email.trim().toLowerCase()))) out.push({ level: 'info', text: 'No accounts are excluded: ADMIN_EXCLUDE_EMAILS is unset or matches nobody' });
  for (const h of i.health) {
    if (h.status === 'down') out.push({ level: 'warn', text: `${h.name} is down` });
    if (h.status === 'slow') out.push({ level: 'warn', text: `${h.name} is slow (${h.latencyMs} ms)` });
  }
  for (const c of customers) if (c.status === 'at limit') out.push({ level: 'warn', text: `${c.email ?? c.userId} is out of free credits and has no card` });
  const today = utc(i.now), prior = new Set(Array.from({ length: 7 }, (_, n) => utc(new Date(i.now.getTime() - (n + 1) * DAY_MS))));
  for (const c of customers) {
    const rows = i.usage.filter((u) => u.user_id === c.userId);
    const todayChars = rows.filter((u) => u.day === today).reduce((s, u) => s + u.chars + u.free_chars, 0);
    const priorAvg = rows.filter((u) => prior.has(u.day)).reduce((s, u) => s + u.chars + u.free_chars, 0) / 7;
    if (todayChars >= 100_000 && todayChars >= 5 * priorAvg) out.push({ level: 'warn', text: `${c.email ?? c.userId}: usage spike` });
  }
  const hourAgo = new Date(i.now.getTime() - 3_600_000).toISOString();
  const ex = excludedUserIds(i.users, i.excluded);
  const failed = i.stt.filter((s) => s.status === 'failed' && s.created_at >= hourAgo && !ex.has(s.user_id)).length;
  if (failed >= 3) out.push({ level: 'warn', text: `Batch STT: ${failed} failed requests in the last hour` });
  const dayAgo = new Date(i.now.getTime() - DAY_MS).toISOString();
  const recent = i.events.filter((e) => e.created_at >= dayAgo);
  const byUser = new Map<string, number>();
  for (const e of recent) {
    if (e.kind !== 'usage_report_failed' || !e.user_id || ex.has(e.user_id)) continue;
    byUser.set(e.user_id, (byUser.get(e.user_id) ?? 0) + 1);
  }
  for (const [uid, n] of byUser) {
    const email = i.users.find((u) => u.id === uid)?.email ?? uid;
    out.push({ level: 'warn', text: `${email}: usage report failed ${n}x in the last 24h (that usage may not have been billed)` });
  }
  const hooks = recent.filter((e) => e.kind === 'webhook_failed').length;
  if (hooks > 0) out.push({ level: 'warn', text: `Stripe webhook handler failed ${hooks}x in the last 24h (Stripe retries, so this may be one event)` });
  return out;
}

// Per-key request outcomes from the gateway's request log. Only keys that belong to a counted account are listed (the
// gateway also serves internal products and our own excluded accounts); every other key is folded into `otherKeys`.
export interface KeyRequests {
  keyId: string; userId: string; email: string | null; revoked: boolean;
  requests: number; errors: number; byStatus: Record<string, number>;
  lastStatus: number | null; lastAt: string | null; lastRoute: string | null; lastError: string | null; p50Ms: number | null;
}
export interface RequestOutcomes {
  retentionDays: number; recording: boolean; keys: KeyRequests[];
  /** Requests with an API-key-shaped value that matched no key (a mistyped or truncated key). */
  unattributed: { requests: number; errors: number; byStatus: Record<string, number>; lastAt: string | null; lastStatus: number | null } | null;
  otherKeys: { keys: number; requests: number };
}

export function buildRequestOutcomes(i: DashboardInputs, g: GatewayRequestSummary): RequestOutcomes {
  const acc = accountIds(i);
  const byKey = new Map(i.keys.map((k) => [k.gateway_key_id, k]));
  const emails = new Map(i.users.map((u) => [u.id, u.email]));
  const keys: KeyRequests[] = [];
  const other = { keys: 0, requests: 0 };
  for (const e of g.keys as GatewayKeyRequests[]) {
    const k = byKey.get(e.id);
    if (!k || !acc.has(k.user_id)) { other.keys++; other.requests += e.requests || 0; continue; }
    keys.push({
      keyId: e.id, userId: k.user_id, email: emails.get(k.user_id) ?? null, revoked: k.revoked_at !== null,
      requests: e.requests || 0, errors: e.errors || 0, byStatus: e.by_status ?? {},
      lastStatus: e.last_status ?? null, lastAt: e.last_at ?? null, lastRoute: e.last_route ?? null, lastError: e.last_error ?? null, p50Ms: e.p50_ms ?? null,
    });
  }
  keys.sort((a, b) => (b.lastAt ?? '').localeCompare(a.lastAt ?? ''));
  const u = g.unattributed;
  return {
    retentionDays: g.retention_days, recording: g.recording, keys,
    unattributed: u ? { requests: u.requests || 0, errors: u.errors || 0, byStatus: u.by_status ?? {}, lastAt: u.last_at ?? null, lastStatus: u.last_status ?? null } : null,
    otherKeys: other,
  };
}

// Per key daily outcome counters (gateway keyOutcomes.js -> Supabase api_key_daily_outcomes), folded over the range.
// Only keys of counted accounts are listed; the rest are folded into otherKeys, like buildRequestOutcomes.
export interface KeyOutcomeLine extends KeyOutcomeTotals { keyId: string; userId: string; email: string | null; revoked: boolean }
export interface KeyOutcomes { keys: KeyOutcomeLine[]; unattributed: KeyOutcomeTotals | null; otherKeys: { keys: number; requests: number } }

export function buildKeyOutcomes(i: DashboardInputs, rows: OutcomeRow[]): KeyOutcomes {
  const acc = accountIds(i);
  const byKey = new Map(i.keys.map((k) => [k.gateway_key_id, k]));
  const emails = new Map(i.users.map((u) => [u.id, u.email]));
  const from = daysBack(i.now, RANGE_DAYS[i.range]);
  const groups = new Map<string, OutcomeRow[]>();
  for (const r of rows) {
    if (r.day < from) continue;
    if (!groups.has(r.key_id)) groups.set(r.key_id, []);
    groups.get(r.key_id)!.push(r);
  }
  const keys: KeyOutcomeLine[] = [];
  const other = { keys: 0, requests: 0 };
  let unattributed: KeyOutcomeTotals | null = null;
  for (const [id, rs] of groups) {
    const t = foldOutcomes(rs);
    if (id === UNATTRIBUTED) { unattributed = t; continue; }
    const k = byKey.get(id);
    if (!k || !acc.has(k.user_id)) { other.keys++; other.requests += t.requests; continue; }
    keys.push({ keyId: id, userId: k.user_id, email: emails.get(k.user_id) ?? null, revoked: k.revoked_at !== null, ...t });
  }
  keys.sort((a, b) => (b.lastAt ?? '').localeCompare(a.lastAt ?? ''));
  return { keys, unattributed, otherKeys: other };
}

export function buildSeries(i: DashboardInputs) {
  const acc = accountIds(i);
  const n = RANGE_DAYS[i.range];
  const firstKey = new Map<string, string>();
  for (const k of i.keys) if (acc.has(k.user_id)) { const cur = firstKey.get(k.user_id); if (!cur || k.created_at < cur) firstKey.set(k.user_id, k.created_at); }
  return Array.from({ length: n }, (_, idx) => {
    const day = utc(new Date(i.now.getTime() - (n - 1 - idx) * DAY_MS));
    const rows = i.usage.filter((u) => u.day === day && acc.has(u.user_id));
    return {
      day,
      newAccounts: [...firstKey.values()].filter((c) => c.slice(0, 10) === day).length,
      chars: rows.reduce((s, u) => s + u.chars, 0),
      sttMinutes: rows.reduce((s, u) => s + u.audio_seconds, 0) / 60,
    };
  });
}

export async function fetchAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>, size = 1000,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += size) {
    const { data, error } = await page(from, from + size - 1);
    if (error) throw new Error(error.message);
    const rows = data ?? [];
    out.push(...rows);
    if (rows.length < size) return out;
  }
}

export async function section<T>(fn: () => Promise<T> | T): Promise<Section<T>> {
  try { return { ok: true, data: await fn() }; } catch (e) { return { ok: false, error: (e instanceof Error ? e.message : String(e)) || 'failed' }; }
}

export interface DashboardDeps {
  now(): Date;
  listUsers(): Promise<AdminUser[]>;
  listKeys(): Promise<KeyRow[]>;
  listUsage(sinceDay: string): Promise<UsageRow[]>;
  listFreeCredits(): Promise<FreeCreditRow[]>;
  listBilling(): Promise<BillingRow[]>;
  listRecentStt(sinceIso: string): Promise<SttRow[]>;
  /** Failure log (usage_report_failed / webhook_failed) since the given time. Optional: absent means no events. */
  listEvents?(sinceIso: string): Promise<EventRow[]>;
  /** Active probes (network). Started at t0 in parallel with the data fetch; optional so tests can omit it. */
  startProbes?(): Promise<HealthItem[]>;
  /** Final health list; receives the active probe results when startProbes is provided. */
  probes(usage: UsageRow[], stt: SttRow[], active?: HealthItem[]): Promise<HealthItem[]>;
  firstUsageDay(): Promise<string | null>;
  /** Gateway request log summary (GET /admin/requests). Optional: absent means the section reports "not connected". */
  listGatewayRequests?(): Promise<GatewayRequestSummary>;
  /** Daily outcome counters (api_key_daily_outcomes) since the given UTC day. Optional: absent means "not connected". */
  listKeyOutcomes?(sinceDay: string): Promise<OutcomeRow[]>;
}
export interface DashboardResponse {
  generatedAt: string; range: Range; usageSince: string | null;
  attention: Section<AttentionItem[]>; health: Section<HealthItem[]>; totals: Section<Totals>;
  funnel: Section<FunnelStage[]>; customers: Section<Customer[]>; series: Section<ReturnType<typeof buildSeries>>;
  requests: Section<RequestOutcomes>;
  keyOutcomes: Section<KeyOutcomes>;
}

export async function buildDashboard(deps: DashboardDeps, opts: { range: Range; excludeEmails: Set<string> }): Promise<DashboardResponse> {
  const now = deps.now();
  const range = opts.range;
  const sinceDay = utc(new Date(now.getTime() - 30 * DAY_MS)); // one fetch covers 24h/7d/30d and the spike baseline
  const activeP = deps.startProbes ? section(() => deps.startProbes!()) : null; // t0: probes overlap the data fetch
  const [users, keys, usage, credits, billing, stt] = await Promise.all([
    section(() => deps.listUsers()), section(() => deps.listKeys()), section(() => deps.listUsage(sinceDay)),
    section(() => deps.listFreeCredits()), section(() => deps.listBilling()), section(() => deps.listRecentStt(new Date(now.getTime() - 3_600_000).toISOString())),
  ]);
  const outcomesP = section(() => (deps.listKeyOutcomes ? deps.listKeyOutcomes(sinceDay) : Promise.reject(new Error('the daily outcome counters are not connected'))));
  const gatewayReqP = section(() => (deps.listGatewayRequests ? deps.listGatewayRequests() : Promise.reject(new Error('the gateway request log is not connected'))));
  const events = await section(() => (deps.listEvents ? deps.listEvents(new Date(now.getTime() - DAY_MS).toISOString()) : Promise.resolve([] as EventRow[])));
  const first = await section(() => deps.firstUsageDay());
  const activeRes = activeP ? await activeP : null;
  const health = await section(async () => {
    if (activeRes && !activeRes.ok) throw new Error(activeRes.error);
    return deps.probes(usage.ok ? usage.data : [], stt.ok ? stt.data : [], activeRes?.ok ? activeRes.data : undefined);
  });
  const need = <T extends { ok: boolean }>(...s: T[]) => s.find((x) => !x.ok) as ({ ok: false; error: string } | undefined);
  const build = <T>(deps_: Array<Section<any>>, f: (i: DashboardInputs) => T): Section<T> => {
    const bad = need(...deps_);
    if (bad) return { ok: false, error: bad.error };
    const i: DashboardInputs = {
      users: users.ok ? users.data : [], keys: keys.ok ? keys.data : [], usage: usage.ok ? usage.data : [], credits: credits.ok ? credits.data : [],
      billing: billing.ok ? billing.data : [], stt: stt.ok ? stt.data : [], events: events.ok ? events.data : [], health: health.ok ? health.data : [], now, range, excluded: opts.excludeEmails,
    };
    try { return { ok: true, data: f(i) }; } catch (e) { return { ok: false, error: (e as Error).message }; }
  };
  const customers = build([users, keys, usage, credits, billing], (i) => buildCustomers(i));
  return {
    generatedAt: now.toISOString(), range,
    usageSince: first.ok ? first.data : null,
    health,
    totals: build([users, keys, usage, credits, billing], (i) => buildTotals(i)),
    funnel: build([users, keys, usage, credits, billing], (i) => buildFunnel(i)),
    customers,
    series: build([users, keys, usage], (i) => buildSeries(i)),
    requests: await (async () => {
      const g = await gatewayReqP;
      return g.ok ? build([users, keys], (i) => buildRequestOutcomes(i, g.data)) : ({ ok: false, error: g.error } as const);
    })(),
    keyOutcomes: await (async () => {
      const o = await outcomesP;
      return o.ok ? build([users, keys], (i) => buildKeyOutcomes(i, o.data)) : ({ ok: false, error: o.error } as const);
    })(),
    attention: build([users, keys, usage, credits, billing], (i) => {
      const items = buildAttention(i, customers.ok ? customers.data : []);
      if (!health.ok) items.push({ level: 'warn', text: `Could not check worker health: ${health.error}` });
      if (!stt.ok) items.push({ level: 'warn', text: `Could not check batch STT failures: ${stt.error}` });
      if (!events.ok) items.push({ level: 'warn', text: `Could not read the failure log: ${events.error}` });
      return items;
    }),
  };
}

export const defaultDashboardDeps: DashboardDeps = {
  now: () => new Date(),
  async listUsers() {
    const out: AdminUser[] = [];
    for (let page = 1; ; page++) {
      const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
      if (error) throw new Error(error.message);
      out.push(...data.users.map((u) => ({ id: u.id, email: u.email ?? null, created_at: u.created_at })));
      if (data.users.length < 1000) return out;
    }
  },
  listKeys: () => fetchAll<KeyRow>((f, t) => supabase.from('realtimetts_api_keys').select('user_id, gateway_key_id, created_at, revoked_at').order('created_at').order('gateway_key_id').range(f, t)),
  listUsage: (sinceDay) => fetchAll<UsageRow>((f, t) => supabase.from('realtimetts_usage_daily').select('day, user_id, chars, piper_chars, audio_seconds, free_chars, updated_at').gte('day', sinceDay).order('day').order('user_id').range(f, t)),
  listFreeCredits: () => fetchAll<FreeCreditRow>((f, t) => supabase.from('realtimetts_free_credits').select('user_id, granted, used').order('user_id').range(f, t)),
  listBilling: () => fetchAll<BillingRow>((f, t) => supabase.from('realtimetts_billing').select('user_id, active, comped').order('user_id').range(f, t)),
  listRecentStt: (sinceIso) => fetchAll<SttRow>((f, t) => supabase.from('stt_transcriptions').select('user_id, status, created_at').gte('created_at', sinceIso).order('created_at').order('id').range(f, t)),
  listEvents: (sinceIso) => fetchAll<EventRow>((f, t) => supabase.from('realtimetts_event_log').select('kind, user_id, detail, created_at').gte('created_at', sinceIso).order('created_at').order('id').range(f, t)),
  async listGatewayRequests() {
    const { fetchGatewayRequestSummary } = await import('./ttsGatewayClient.js');
    return fetchGatewayRequestSummary();
  },
  async listKeyOutcomes(sinceDay) {
    const { cleanOutcomeRows } = await import('./keyOutcomes.js');
    const rows = await fetchAll<Record<string, unknown>>((f, t) => supabase.from('api_key_daily_outcomes')
      .select('day, key_id, route, engine, requests, status_2xx, status_4xx, status_5xx, unauthorized, payment_required, p50_ms, p95_ms, latency_hist, last_at')
      .gte('day', sinceDay).order('day').order('key_id').order('route').order('engine').range(f, t));
    return cleanOutcomeRows(rows);
  },
  async firstUsageDay() {
    const { data, error } = await supabase.from('realtimetts_usage_daily').select('day').order('day', { ascending: true }).limit(1);
    if (error) throw new Error(error.message);
    return (data as Array<{ day: string }> | null)?.[0]?.day ?? null;
  },
  async startProbes() {
    const h = await import('./adminHealth.js');
    return Promise.all(h.parseProbeTargets().map((t) => h.probeTarget(t)));
  },
  async probes(usage, stt, active) {
    const h = await import('./adminHealth.js');
    return [...(active ?? []), ...h.passiveHealth({ usage, stt, now: new Date() })];
  },
};
