// Durable counters for the cost guard. One row per (UTC day, scope, key); all bookings of one request are applied in ONE database
// call, all or nothing (migration 038, function cost_guard_book), so parallel requests and several machines cannot pass a cap
// together and a deploy does not reset anything. Nothing here keeps counts in process memory in production.
//
// MemoryCostStore is a test double with the same semantics. It is NEVER selected outside the test runner: a production process
// whose database cannot be reached gets a store that throws, and the guard decides (paid features fail closed, free ones open).
export interface BookItem {
  scope: string;
  key: string;
  amount: number;
  /** Cap for this counter's day total (only checked when enforcing). */
  cap: number;
}

export type BookResult =
  | { ok: true; used: number[] }
  | { ok: false; failed: number; used: number };

export interface SnapshotRow { scope: string; key: string; n: number }

export interface CostStore {
  /** Adds every item's amount to its counter. enforce=true: if any counter would pass its cap, nothing is added and the first failing index is returned. */
  book(day: string, items: BookItem[], enforce: boolean): Promise<BookResult>;
  /** Gives amounts back (never below zero). */
  release(day: string, items: Pick<BookItem, 'scope' | 'key' | 'amount'>[]): Promise<void>;
  /** Counters of one day, largest first inside each scope, at most `limit` per scope. */
  snapshot(day: string, limit: number): Promise<SnapshotRow[]>;
  prune(keepDays: number): Promise<void>;
}

export class MemoryCostStore implements CostStore {
  days = new Map<string, Map<string, number>>();
  failing = false;
  calls = 0;
  private row(day: string): Map<string, number> {
    let r = this.days.get(day);
    if (!r) this.days.set(day, (r = new Map()));
    return r;
  }
  private id(i: { scope: string; key: string }): string { return `${i.scope}\u0000${i.key}`; }
  async book(day: string, items: BookItem[], enforce: boolean): Promise<BookResult> {
    this.calls++;
    if (this.failing) throw new Error('store unavailable');
    const r = this.row(day);
    if (enforce) {
      for (let i = 0; i < items.length; i++) {
        const it = items[i]!;
        const cur = r.get(this.id(it)) ?? 0;
        if (it.amount > it.cap || cur + it.amount > it.cap) return { ok: false, failed: i, used: cur };
      }
    }
    const used = items.map((it) => {
      const n = (r.get(this.id(it)) ?? 0) + it.amount;
      r.set(this.id(it), n);
      return n;
    });
    return { ok: true, used };
  }
  async release(day: string, items: Pick<BookItem, 'scope' | 'key' | 'amount'>[]): Promise<void> {
    if (this.failing) throw new Error('store unavailable');
    const r = this.row(day);
    for (const it of items) r.set(this.id(it), Math.max(0, (r.get(this.id(it)) ?? 0) - it.amount));
  }
  async snapshot(day: string, limit: number): Promise<SnapshotRow[]> {
    if (this.failing) throw new Error('store unavailable');
    const out: SnapshotRow[] = [];
    for (const [k, n] of this.row(day)) { const [scope, key] = k.split('\u0000'); out.push({ scope: scope!, key: key!, n }); }
    const by = new Map<string, SnapshotRow[]>();
    for (const r of out) by.set(r.scope, [...(by.get(r.scope) ?? []), r]);
    return [...by.values()].flatMap((rows) => rows.sort((a, b) => b.n - a.n).slice(0, limit));
  }
  async prune(): Promise<void> { /* nothing to do in memory */ }
}

type RpcClient = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> };

/** Supabase (Postgres) store. The client is resolved lazily so importing this file needs no Supabase settings. */
export class SupabaseCostStore implements CostStore {
  constructor(private readonly client?: RpcClient) {}
  private async rpc(fn: string, args: Record<string, unknown>): Promise<unknown> {
    if (!this.client && !process.env.SUPABASE_URL) throw new Error('database not configured');
    const c = this.client ?? ((await import('../supabaseClient.js')).supabase as unknown as RpcClient);
    const { data, error } = await c.rpc(fn, args);
    if (error) throw new Error(`${fn}: ${error.message}`);
    return data;
  }
  async book(day: string, items: BookItem[], enforce: boolean): Promise<BookResult> {
    const data = (await this.rpc('cost_guard_book', { p_day: day, p_items: items, p_enforce: enforce })) as
      | { ok: true; used: Record<string, number> }
      | { ok: false; failed: number; used: number }
      | null;
    if (!data || typeof data !== 'object' || typeof (data as { ok?: unknown }).ok !== 'boolean') throw new Error('cost_guard_book: unexpected answer');
    if (data.ok) return { ok: true, used: items.map((_, i) => Number((data.used as Record<string, number>)[String(i)] ?? 0)) };
    return { ok: false, failed: Number(data.failed), used: Number(data.used) };
  }
  async release(day: string, items: Pick<BookItem, 'scope' | 'key' | 'amount'>[]): Promise<void> {
    await this.rpc('cost_guard_release', { p_day: day, p_items: items });
  }
  async snapshot(day: string, limit: number): Promise<SnapshotRow[]> {
    const data = (await this.rpc('cost_guard_snapshot', { p_day: day, p_limit: limit })) as SnapshotRow[] | null;
    return (data ?? []).map((r) => ({ scope: String(r.scope), key: String(r.key), n: Number(r.n) }));
  }
  async prune(keepDays: number): Promise<void> {
    await this.rpc('cost_guard_prune', { p_keep_days: keepDays });
  }
}

/** The store for this process: the database one, except in the test runner when a test installs its own. */
let override: CostStore | null = null;
let shared: CostStore | null = null;
export function __setCostStoreForTests(s: CostStore | null): void { override = s; }
export function defaultCostStore(): CostStore {
  return override ?? (shared ??= new SupabaseCostStore());
}
