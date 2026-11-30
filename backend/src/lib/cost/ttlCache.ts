// A small in-memory cache with a time limit and a size limit. It only ever SAVES money (a hit skips a fetch and a model call); nothing
// that limits spend depends on it, so losing it on a restart or having one per machine is harmless.
export class TtlCache<V> {
  private m = new Map<string, { v: V; exp: number; size: number }>();
  private bytes = 0;
  constructor(private readonly opts: { maxEntries: number; maxBytes: number; now?: () => number }) {}
  private now(): number { return (this.opts.now ?? Date.now)(); }
  get(key: string): V | undefined {
    const e = this.m.get(key);
    if (!e) return undefined;
    if (e.exp <= this.now()) { this.drop(key); return undefined; }
    this.m.delete(key); this.m.set(key, e); // most recently used goes last
    return e.v;
  }
  set(key: string, v: V, ttlMs: number, size: number): void {
    if (size > this.opts.maxBytes) return;
    this.drop(key);
    this.m.set(key, { v, exp: this.now() + ttlMs, size });
    this.bytes += size;
    while (this.m.size > this.opts.maxEntries || this.bytes > this.opts.maxBytes) {
      const oldest = this.m.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.drop(oldest);
    }
  }
  private drop(key: string): void {
    const e = this.m.get(key);
    if (e) { this.bytes -= e.size; this.m.delete(key); }
  }
  get size(): number { return this.m.size; }
}
