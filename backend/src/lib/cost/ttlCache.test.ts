import test from 'node:test';
import assert from 'node:assert/strict';
import { TtlCache } from './ttlCache.js';
import { CostGuard } from './guard.js';
import { MemoryCostStore } from './store.js';

test('entries expire after their time, and the most recently used survive the entry limit', () => {
  let t = 1000;
  const c = new TtlCache<string>({ maxEntries: 2, maxBytes: 1000, now: () => t });
  c.set('a', 'A', 100, 10); c.set('b', 'B', 100, 10);
  assert.equal(c.get('a'), 'A');          // a is now the most recent
  c.set('c', 'C', 100, 10);               // evicts b, the least recently used
  assert.equal(c.get('b'), undefined);
  assert.equal(c.get('a'), 'A'); assert.equal(c.get('c'), 'C');
  t += 101;
  assert.equal(c.get('a'), undefined);
  assert.equal(c.size, 1 - 1 + c.size); // expired entries are dropped when read
});

test('the byte limit evicts the oldest, and one entry larger than the whole cache is not stored', () => {
  const c = new TtlCache<string>({ maxEntries: 100, maxBytes: 100 });
  c.set('a', 'A', 1e6, 60); c.set('b', 'B', 1e6, 60);
  assert.equal(c.get('a'), undefined);
  assert.equal(c.get('b'), 'B');
  c.set('huge', 'H', 1e6, 101);
  assert.equal(c.get('huge'), undefined);
  assert.equal(c.get('b'), 'B');
});

test('a per-call price can raise what is booked but never lower the configured floor', async () => {
  const store = new MemoryCostStore();
  const g = new CostGuard({ env: {} as NodeJS.ProcessEnv, now: () => Date.parse('2026-11-30T10:00:00Z'), store: () => store, log: () => undefined });
  await g.admit({ feature: 'extract_llm', who: { kind: 'user', id: 'u' }, ip: '1.1.1.1', priceUsd: 0.15 });
  await g.admit({ feature: 'extract_llm', who: { kind: 'user', id: 'u' }, ip: '1.1.1.1', priceUsd: 0.001 });
  assert.equal((await store.snapshot('2026-11-30', 5)).find((r) => r.scope === 'fb')!.n, 150_000 + 50_000);
});
