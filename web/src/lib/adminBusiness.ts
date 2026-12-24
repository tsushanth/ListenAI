export type Section<T> = { ok: true; data: T } | { ok: false; error: string }
export type HealthStatus = 'up' | 'down' | 'slow' | 'asleep' | 'unknown'
export interface HealthItem { name: string; status: HealthStatus; latencyMs?: number; detail?: string; checkedAt: string }
export interface Totals { accounts: number; activeKeys: number; newAccounts: number; kokoroChars: number; piperChars: number; sttMinutes: number; freeCharsUsed: number; creditsGranted: number; creditsUsed: number; paidCustomers: number; billedUnits: number }
export interface FunnelStage { stage: string; count: number }
export type CustomerStatus = 'paid' | 'comped' | 'at limit' | 'free'
export interface Customer { userId: string; email: string | null; signedUp: string; activeKeys: number; firstRequest: string | null; lastRequest: string | null; chars7d: number; sttMinutes7d: number; creditsLeft: number; status: CustomerStatus }
export interface AttentionItem { level: 'warn' | 'info'; text: string }
export interface SeriesRow { day: string; newAccounts: number; chars: number; sttMinutes: number }
export interface DashboardData {
  generatedAt: string; range: '24h' | '7d' | '30d'; usageSince: string | null
  attention: Section<AttentionItem[]>; health: Section<HealthItem[]>; totals: Section<Totals>
  funnel: Section<FunnelStage[]>; customers: Section<Customer[]>; series: Section<SeriesRow[]>
  /** Per-key request outcomes from the gateway request log. Optional: an older backend does not send it. */
  requests?: Section<RequestOutcomes>
  /** Per-key daily outcome counters (Supabase api_key_daily_outcomes). Optional: an older backend does not send it. */
  keyOutcomes?: Section<KeyOutcomes>
}
export interface KeyOutcomeTotals {
  requests: number; status2xx: number; status4xx: number; status5xx: number
  unauthorized: Record<string, number>; paymentRequired: Record<string, number>
  routes: Record<string, number>; engines: Record<string, number>
  p50Ms: number | null; p95Ms: number | null; lastAt: string | null; days: number
}
export interface KeyOutcomeLine extends KeyOutcomeTotals { keyId: string; userId: string; email: string | null; revoked: boolean }
export interface KeyOutcomes { keys: KeyOutcomeLine[]; unattributed: KeyOutcomeTotals | null; otherKeys: { keys: number; requests: number } }

/** "invalid_api_key x3 · http_401 x1", largest first; '—' when empty. `limit` keeps the top entries. */
export function fmtCounts(counts: Record<string, number> | null | undefined, limit = 3): string {
  const e = Object.entries(counts ?? {}).filter(([, n]) => n > 0).sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
  if (!e.length) return '—'
  const shown = e.slice(0, limit).map(([k, n]) => `${k} x${n}`)
  return e.length > limit ? `${shown.join(' · ')} · +${e.length - limit} more` : shown.join(' · ')
}
export interface KeyRequests {
  keyId: string; userId: string; email: string | null; revoked: boolean
  requests: number; errors: number; byStatus: Record<string, number>
  lastStatus: number | null; lastAt: string | null; lastRoute: string | null; lastError: string | null; p50Ms: number | null
}
export interface RequestOutcomes {
  retentionDays: number; recording: boolean; keys: KeyRequests[]
  unattributed: { requests: number; errors: number; byStatus: Record<string, number>; lastAt: string | null; lastStatus: number | null } | null
  otherKeys: { keys: number; requests: number }
}

/** "200 x3 · 401 x2", success first then errors, each status ascending. */
export function fmtStatusCounts(byStatus: Record<string, number> | null | undefined): string {
  const e = Object.entries(byStatus ?? {}).filter(([, n]) => n > 0).sort(([a], [b]) => Number(a) - Number(b))
  return e.length ? e.map(([s, n]) => `${s} x${n}`).join(' · ') : '—'
}
/** Tone of a last status: 2xx/101 good, 4xx/5xx warn. */
export function httpTone(status: number | null | undefined): 'good' | 'warn' | 'muted' {
  if (status == null) return 'muted'
  return status >= 400 ? 'warn' : 'good'
}

export const fmtNumber = (n: number): string => (Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '—')
export function fmtChars(n: number): string {
  if (!Number.isFinite(n)) return '—'
  const abs = Math.abs(n)
  const sign = n < 0 ? '-' : ''
  const rounded1k = Math.round(abs / 1_000)
  if (rounded1k >= 1_000) return `${sign}${(abs / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (abs >= 1_000) return `${sign}${rounded1k}k`
  return `${sign}${String(Math.round(abs))}`
}
export function fmtMinutes(min: number): string {
  if (!Number.isFinite(min)) return '—'
  const rounded = Math.round(min * 10) / 10
  if (rounded >= 120) return `${(min / 60).toFixed(1).replace(/\.0$/, '')} h`
  return `${rounded} min`
}
export function fmtAgo(iso: string | null, now: number = Date.now()): string {
  if (!iso) return 'never'
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return '—'
  const s = Math.max(0, (now - ms) / 1000)
  if (s < 90) return `${Math.round(s)}s ago`
  if (s < 5400) return `${Math.round(s / 60)}m ago`
  if (s < 172800) return `${Math.round(s / 3600)}h ago`
  return `${Math.round(s / 86400)}d ago`
}
export function statusTone(s: CustomerStatus | HealthStatus): 'good' | 'warn' | 'muted' {
  if (s === 'paid' || s === 'up') return 'good'
  if (s === 'at limit' || s === 'down' || s === 'slow') return 'warn'
  return 'muted'
}
export function funnelPercent(stages: FunnelStage[]): Array<FunnelStage & { pct: number }> {
  const first = stages[0]?.count ?? 0
  return stages.map((s) => ({ ...s, pct: first > 0 ? Math.min(100, Math.round((s.count / first) * 100)) : 0 }))
}
export function sortCustomers(rows: Customer[], key: keyof Customer, dir: 'asc' | 'desc'): Customer[] {
  const sign = dir === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    const x = a[key] as unknown, y = b[key] as unknown
    if (x == null && y == null) return 0
    if (x == null) return 1
    if (y == null) return -1
    return (x < y ? -1 : x > y ? 1 : 0) * sign
  })
}
export function isDashboardData(x: unknown): x is DashboardData {
  if (typeof x !== 'object' || x === null) return false
  const o = x as Record<string, unknown>
  if (o.range !== '24h' && o.range !== '7d' && o.range !== '30d') return false
  if (typeof o.generatedAt !== 'string') return false
  return ['attention', 'health', 'totals', 'funnel', 'customers', 'series'].every((k) => {
    const v = o[k]
    return typeof v === 'object' && v !== null && typeof (v as Record<string, unknown>).ok === 'boolean'
  })
}
