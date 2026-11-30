// The cost guard: one question before anything that spends money (or a scarce resource) runs: may this caller do this now?
//
// Layers, all booked in ONE atomic database call (store.ts):
//   1. the caller's own daily cap      signed-in user, signed install, or (no proof) the address's anonymous allowance
//   2. the address, per hour           the real client address (clientIp.ts), so one address cannot loop fresh identities
//   3. the address, per day            sized for a carrier NAT / household, much larger than one identity's cap
//   4. the feature's daily dollars     booked at a list price per call
//   5. the whole product's daily dollars   a ceiling written in code that the environment can only lower
// plus the kill switch (config.ts), checked first and needing no database.
//
// Modes (config.ts): off = does nothing; report (DEFAULT) = books and counts everything, refuses nothing, logs and counts what it
// WOULD refuse; enforce = refuses. When the database cannot be reached: a PAID feature fails CLOSED in enforce mode (the caller gets a
// 503 and must use its free path), a free feature fails open (and says `degraded`, so the caller can use its own fallback limiter).
import { createHash } from 'node:crypto';
import { readCostConfig, FEATURES, toMicro, type FeatureName, type Mode, type CostConfig } from './config.js';
import { defaultCostStore, type BookItem, type CostStore } from './store.js';

export type IdentityKind = 'user' | 'install' | 'anon';
export interface Who { kind: IdentityKind; /** user id or install id; empty for anon */ id: string }

export type DenyReason = 'kill_switch' | 'identity_daily' | 'address_hourly' | 'address_daily' | 'feature_budget' | 'global_budget' | 'store_unavailable';
const ORDER: DenyReason[] = ['identity_daily', 'address_hourly', 'address_daily', 'feature_budget', 'global_budget'];

export interface Booking { day: string; items: Pick<BookItem, 'scope' | 'key' | 'amount'>[] }

export interface Allow {
  ok: true;
  mode: Mode;
  /** report mode (or enforce with the store down on a free feature): what the guard would have said. */
  wouldDeny?: DenyReason;
  /** The store could not be used; the caller should apply its own fallback limit. */
  degraded?: boolean;
  booking?: Booking;
  /** Hashed key of the caller's own counter, for usage totals (never the raw id or address). */
  bucket: string;
}
export interface Deny {
  ok: false;
  status: 402 | 429 | 503;
  reason: DenyReason;
  code: 'QUOTA_EXCEEDED' | 'RATE_LIMITED' | 'TTS_UNAVAILABLE';
  message: string;
  retryAfterSeconds: number;
}

export interface GuardOptions {
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  store?: () => CostStore;
  log?: (line: Record<string, unknown>) => void;
}

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export class CostGuard {
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => number;
  private readonly getStore: () => CostStore;
  private readonly log: (line: Record<string, unknown>) => void;
  private lastPrune = 0;

  constructor(opts: GuardOptions = {}) {
    this.env = opts.env ?? process.env;
    this.now = opts.now ?? Date.now;
    this.getStore = opts.store ?? defaultCostStore;
    this.log = opts.log ?? ((line) => console.log(JSON.stringify(line)));
  }

  cfg(): CostConfig { return readCostConfig(this.env); }

  private hash(kind: string, value: string): string {
    return createHash('sha256').update(`${this.env.COST_HASH_SALT ?? this.env.TTS_QUOTA_HASH_SALT ?? ''}|${kind}|${value}`).digest('hex').slice(0, 16);
  }

  private deny(feature: FeatureName, reason: DenyReason, retryAfterSeconds: number): Deny {
    const status = reason === 'identity_daily' ? 402 : reason === 'address_hourly' || reason === 'address_daily' ? 429 : 503;
    const code = status === 402 ? 'QUOTA_EXCEEDED' : status === 429 ? 'RATE_LIMITED' : 'TTS_UNAVAILABLE';
    const message = reason === 'identity_daily' ? 'Daily limit reached'
      : status === 429 ? 'Too many requests from this network; please slow down'
      : reason === 'kill_switch' ? 'This feature is temporarily switched off'
      : 'This feature is temporarily unavailable';
    return { ok: false, status, reason, code, message, retryAfterSeconds: Math.max(1, Math.min(3600, Math.ceil(retryAfterSeconds))) };
  }

  /** Seconds until the next hour / the next UTC midnight (the caller caps at the 1 h the Android client honours). */
  private untilNextHour(t: number): number { return ((Math.floor(t / HOUR_MS) + 1) * HOUR_MS - t) / 1000; }
  private untilMidnight(t: number): number { return ((Math.floor(t / DAY_MS) + 1) * DAY_MS - t) / 1000; }

  private count(line: Record<string, unknown>): void {
    try { this.log({ event: 'cost_guard', ...line }); } catch { /* logging never breaks a request */ }
  }

  private noteInBackground(day: string, scope: string, key: string): void {
    // A durable count of what was refused or would have been, readable from the admin endpoint. Best effort.
    void this.getStore().book(day, [{ scope, key, amount: 1, cap: Number.MAX_SAFE_INTEGER }], false).catch(() => undefined);
  }

  /** Decide, and book when allowed (one call: one count for the caller and the address, `priceUsd` or the configured price in dollars). */
  async admit(input: { feature: FeatureName; who: Who; ip: string; /** worst-case dollars of THIS call when it depends on e.g. the model; the configured price is the floor */ priceUsd?: number }): Promise<Allow | Deny> {
    const { feature, who, ip } = input;
    const cfg = this.cfg();
    const mode = cfg.mode(feature);
    const t = this.now();
    const day = utcDay(t);
    const def = FEATURES[feature];
    const ipKey = this.hash('ip', ip || 'unknown');
    const idKey = who.kind === 'anon' ? `a:${ipKey}` : `${who.kind[0]}:${this.hash(who.kind, who.id)}`;

    if (cfg.killed(feature)) {
      this.count({ feature, mode, decision: 'denied', reason: 'kill_switch', kind: who.kind });
      return this.deny(feature, 'kill_switch', this.untilMidnight(t));
    }
    if (mode === 'off') return { ok: true, mode, bucket: idKey };

    const lim = cfg.limits(feature);
    const idCap = who.kind === 'user' ? lim.userDaily : who.kind === 'install' ? lim.installDaily : lim.anonDaily;
    const price = Math.max(cfg.priceMicro(feature), input.priceUsd && input.priceUsd > 0 ? toMicro(input.priceUsd) : 0);
    const hour = Math.floor(t / HOUR_MS);
    const items: BookItem[] = [
      { scope: `id:${feature}`, key: idKey, amount: 1, cap: idCap },
      { scope: `ah:${feature}`, key: `${ipKey}:${hour}`, amount: 1, cap: lim.addrHourly },
      { scope: `ad:${feature}`, key: ipKey, amount: 1, cap: lim.addrDaily },
      { scope: 'fb', key: feature, amount: price, cap: cfg.featureBudgetMicro(feature) },
      { scope: 'gb', key: 'all', amount: price, cap: cfg.globalBudgetMicro },
    ];
    // A free call with no price books no dollars (install issuing): leave the two budget rows out.
    const booked = price === 0 ? items.slice(0, 3) : items;
    const store = this.getStore();
    this.maybePrune(store, t);

    let res;
    try {
      res = await store.book(day, booked, mode === 'enforce');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (mode === 'enforce' && def.paid) {
        this.count({ feature, mode, decision: 'denied', reason: 'store_unavailable', kind: who.kind, err: msg });
        return this.deny(feature, 'store_unavailable', 60);
      }
      this.count({ feature, mode, decision: 'allowed_degraded', reason: 'store_unavailable', kind: who.kind, paid: def.paid, err: msg });
      return { ok: true, mode, degraded: true, bucket: idKey, ...(mode === 'report' ? { wouldDeny: 'store_unavailable' as const } : {}) };
    }

    if (!res.ok) {
      const reason = ORDER[res.failed] ?? 'global_budget';
      const retry = reason === 'address_hourly' ? this.untilNextHour(t) : this.untilMidnight(t);
      this.count({ feature, mode, decision: 'denied', reason, kind: who.kind, used: res.used });
      this.noteInBackground(day, 'dn', `${feature}:${reason}`);
      return this.deny(feature, reason, retry);
    }

    // Booked. In report mode work out which cap the counters now exceed (nothing is refused).
    let wouldDeny: DenyReason | undefined;
    if (mode === 'report') {
      const idx = booked.findIndex((it, i) => (res as { used: number[] }).used[i]! > it.cap);
      if (idx >= 0) {
        wouldDeny = ORDER[idx];
        this.count({ feature, mode, decision: 'would_deny', reason: wouldDeny, kind: who.kind });
        this.noteInBackground(day, 'wd', `${feature}:${wouldDeny}`);
      }
    }
    return { ok: true, mode, bucket: idKey, ...(wouldDeny ? { wouldDeny } : {}), booking: { day, items: booked.map(({ scope, key, amount }) => ({ scope, key, amount })) } };
  }

  /** Give a booking back (the upstream call never started or failed before costing anything). Never throws. */
  async release(a: Allow): Promise<void> {
    if (!a.booking) return;
    try { await this.getStore().release(a.booking.day, a.booking.items); } catch (err) {
      this.count({ decision: 'release_failed', err: err instanceof Error ? err.message : String(err) });
    }
  }

  private maybePrune(store: CostStore, t: number): void {
    if (t - this.lastPrune < HOUR_MS) return;
    this.lastPrune = t;
    void store.prune(35).catch(() => undefined);
  }
}

export const costGuard = new CostGuard();
