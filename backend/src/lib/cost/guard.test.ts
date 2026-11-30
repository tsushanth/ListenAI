import test from 'node:test';
import assert from 'node:assert/strict';
import { CostGuard, type Who, type Allow, type Deny } from './guard.js';
import { MemoryCostStore, SupabaseCostStore } from './store.js';
import { readCostConfig, FEATURES, HARD_CEILING_USD, __setWarnLogForTests } from './config.js';

const T = Date.parse('2026-11-30T10:30:00Z');
const user = (id: string): Who => ({ kind: 'user', id });
const install = (id: string): Who => ({ kind: 'install', id });
const anon: Who = { kind: 'anon', id: '' };

function mk(env: Record<string, string> = {}, store = new MemoryCostStore(), clock = { t: T }) {
  const logs: Record<string, unknown>[] = [];
  const guard = new CostGuard({ env: env as NodeJS.ProcessEnv, now: () => clock.t, store: () => store, log: (l) => logs.push(l) });
  return { guard, store, logs, clock };
}
const ok = (r: Allow | Deny): Allow => { assert.equal(r.ok, true, JSON.stringify(r)); return r as Allow; };
const no = (r: Allow | Deny): Deny => { assert.equal(r.ok, false, JSON.stringify(r)); return r as Deny; };

test('default mode is report: it counts and never refuses, even far past a cap', async () => {
  const { guard } = mk();
  for (let i = 0; i < 40; i++) ok(await guard.admit({ feature: 'authorize', who: anon, ip: '203.0.113.1' }));
});

test('report mode names what it would refuse and counts it durably', async () => {
  const { guard, logs, store } = mk();
  let last!: Allow;
  for (let i = 0; i < 26; i++) last = ok(await guard.admit({ feature: 'authorize', who: anon, ip: '203.0.113.1' }));
  assert.equal(last.wouldDeny, 'identity_daily'); // anonymous allowance is 25 a day
  assert.ok(logs.some((l) => l.decision === 'would_deny' && l.reason === 'identity_daily'));
  await new Promise((r) => setImmediate(r));
  const snap = await store.snapshot('2026-11-30', 10);
  assert.ok(snap.some((r) => r.scope === 'wd' && r.key === 'authorize:identity_daily' && r.n >= 1));
});

test('enforce: the 26th anonymous call from one address is refused with 402 and a Retry-After', async () => {
  const { guard } = mk({ COST_GUARD_MODE: 'enforce' });
  for (let i = 0; i < 25; i++) ok(await guard.admit({ feature: 'authorize', who: anon, ip: '203.0.113.1' }));
  const d = no(await guard.admit({ feature: 'authorize', who: anon, ip: '203.0.113.1' }));
  assert.equal(d.status, 402);
  assert.equal(d.reason, 'identity_daily');
  assert.equal(d.code, 'QUOTA_EXCEEDED');
  assert.ok(d.retryAfterSeconds >= 1 && d.retryAfterSeconds <= 3600);
});

test('enforce: two installs behind one address are not collapsed into one allowance (carrier NAT)', async () => {
  const { guard } = mk({ COST_GUARD_MODE: 'enforce' });
  for (let i = 0; i < 40; i++) ok(await guard.admit({ feature: 'authorize', who: install('a'.repeat(32)), ip: '203.0.113.1' }));
  no(await guard.admit({ feature: 'authorize', who: install('a'.repeat(32)), ip: '203.0.113.1' }));
  // a second install on the same address still has its own full allowance
  ok(await guard.admit({ feature: 'authorize', who: install('b'.repeat(32)), ip: '203.0.113.1' }));
});

test('enforce: a signed-in user gets a larger allowance than an install, an install larger than anonymous', async () => {
  const c = readCostConfig({} as NodeJS.ProcessEnv).limits('authorize');
  assert.ok(c.userDaily > c.installDaily && c.installDaily > c.anonDaily);
});

test('enforce: an address that loops fresh identities is stopped by the per-address hourly cap (429, not 402)', async () => {
  const { guard } = mk({ COST_GUARD_MODE: 'enforce', COST_AUTHORIZE_ADDR_HOURLY: '10' });
  for (let i = 0; i < 10; i++) ok(await guard.admit({ feature: 'authorize', who: install(String(i).padStart(32, '0')), ip: '203.0.113.9' }));
  const d = no(await guard.admit({ feature: 'authorize', who: install('f'.repeat(32)), ip: '203.0.113.9' }));
  assert.equal(d.reason, 'address_hourly');
  assert.equal(d.status, 429);
  assert.equal(d.code, 'RATE_LIMITED');
  // another address is unaffected
  ok(await guard.admit({ feature: 'authorize', who: install('e'.repeat(32)), ip: '203.0.113.10' }));
});

test('the hourly address window rolls over; the daily one does not', async () => {
  const { guard, clock } = mk({ COST_GUARD_MODE: 'enforce', COST_AUTHORIZE_ADDR_HOURLY: '2', COST_AUTHORIZE_ADDR_DAILY: '3' });
  const w = (n: number) => install(String(n).padStart(32, '0'));
  ok(await guard.admit({ feature: 'authorize', who: w(1), ip: '1.1.1.1' }));
  ok(await guard.admit({ feature: 'authorize', who: w(2), ip: '1.1.1.1' }));
  assert.equal(no(await guard.admit({ feature: 'authorize', who: w(3), ip: '1.1.1.1' })).reason, 'address_hourly');
  clock.t += 3_600_000; // next hour
  ok(await guard.admit({ feature: 'authorize', who: w(3), ip: '1.1.1.1' }));
  assert.equal(no(await guard.admit({ feature: 'authorize', who: w(4), ip: '1.1.1.1' })).reason, 'address_daily');
});

test('counters are durable: a second guard on the same store (a restart, another machine) sees the first one\'s counts', async () => {
  const store = new MemoryCostStore();
  const a = mk({ COST_GUARD_MODE: 'enforce' }, store).guard;
  for (let i = 0; i < 25; i++) ok(await a.admit({ feature: 'authorize', who: anon, ip: '203.0.113.1' }));
  const b = mk({ COST_GUARD_MODE: 'enforce' }, store).guard; // new process, same database
  assert.equal(no(await b.admit({ feature: 'authorize', who: anon, ip: '203.0.113.1' })).reason, 'identity_daily');
});

test('counters start fresh on the next UTC day', async () => {
  const { guard, clock } = mk({ COST_GUARD_MODE: 'enforce' });
  for (let i = 0; i < 25; i++) ok(await guard.admit({ feature: 'authorize', who: anon, ip: '203.0.113.1' }));
  no(await guard.admit({ feature: 'authorize', who: anon, ip: '203.0.113.1' }));
  clock.t = Date.parse('2026-12-01T00:00:01Z');
  ok(await guard.admit({ feature: 'authorize', who: anon, ip: '203.0.113.1' }));
});

test('parallel callers cannot pass a cap together (60 at once against a cap of 20 admit exactly 20)', async () => {
  const { guard } = mk({ COST_GUARD_MODE: 'enforce', COST_EXTRACT_LLM_ADDR_HOURLY: '1000', COST_EXTRACT_LLM_ADDR_DAILY: '1000', COST_EXTRACT_LLM_USER_DAILY: '20' });
  const rs = await Promise.all(Array.from({ length: 60 }, () => guard.admit({ feature: 'extract_llm', who: user('u1'), ip: '203.0.113.1' })));
  assert.equal(rs.filter((r) => r.ok).length, 20);
});

test('enforce: the feature dollar budget stops the feature for everyone, and the refusal gives money back to nobody', async () => {
  // extract_llm books $0.05 a call; a $0.10 budget admits two calls.
  const { guard, store } = mk({ COST_GUARD_MODE: 'enforce', COST_BUDGET_EXTRACT_LLM_USD: '0.10' });
  ok(await guard.admit({ feature: 'extract_llm', who: user('u1'), ip: '1.1.1.1' }));
  ok(await guard.admit({ feature: 'extract_llm', who: user('u2'), ip: '1.1.1.2' }));
  const d = no(await guard.admit({ feature: 'extract_llm', who: user('u3'), ip: '1.1.1.3' }));
  assert.equal(d.reason, 'feature_budget');
  assert.equal(d.status, 503);
  const snap = await store.snapshot('2026-11-30', 10);
  assert.equal(snap.find((r) => r.scope === 'fb' && r.key === 'extract_llm')!.n, 100_000);
  // the refused call left no partial booking behind on the caller's own counter
  assert.equal(snap.filter((r) => r.scope === 'id:extract_llm').length, 2);
});

test('enforce: the global dollar budget caps all features together and can only be lowered from the code ceiling', async () => {
  assert.equal(readCostConfig({ COST_DAILY_BUDGET_USD: '9999' } as NodeJS.ProcessEnv).globalBudgetMicro, HARD_CEILING_USD * 1_000_000);
  assert.equal(readCostConfig({ COST_DAILY_BUDGET_USD: '0.07' } as NodeJS.ProcessEnv).globalBudgetMicro, 70_000);
  const { guard } = mk({ COST_GUARD_MODE: 'enforce', COST_DAILY_BUDGET_USD: '0.06' });
  ok(await guard.admit({ feature: 'extract_llm', who: user('u1'), ip: '1.1.1.1' })); // $0.05
  assert.equal(no(await guard.admit({ feature: 'extract_llm', who: user('u2'), ip: '1.1.1.2' })).reason, 'global_budget');
  // the feature budget cannot be raised above the code value either
  assert.equal(readCostConfig({ COST_BUDGET_EXTRACT_LLM_USD: '500' } as NodeJS.ProcessEnv).featureBudgetMicro('extract_llm'), FEATURES.extract_llm.budgetUsd * 1_000_000);
  // and a booked price can only be raised
  assert.equal(readCostConfig({ COST_PRICE_EXTRACT_LLM_USD: '0.001' } as NodeJS.ProcessEnv).priceMicro('extract_llm'), 50_000);
  assert.equal(readCostConfig({ COST_PRICE_EXTRACT_LLM_USD: '0.2' } as NodeJS.ProcessEnv).priceMicro('extract_llm'), 200_000);
});

test('kill switch: stops killable features at once with a 503, in every mode, with no database call; install issuing is not killable', async () => {
  for (const mode of ['report', 'enforce', 'off']) {
    const { guard, store } = mk({ COST_KILL_SWITCH: '1', COST_GUARD_MODE: mode });
    const d = no(await guard.admit({ feature: 'extract_llm', who: user('u1'), ip: '1.1.1.1' }));
    assert.equal(d.reason, 'kill_switch');
    assert.equal(d.status, 503);
    assert.equal(store.calls, 0);
  }
  const { guard } = mk({ COST_KILL_SWITCH: '1', COST_GUARD_MODE: 'enforce' });
  ok(await guard.admit({ feature: 'install_issue', who: anon, ip: '1.1.1.1' }));
});

test('kill switch: off words run; any other value stops (a typo stops, never silently runs); a feature list narrows it', async () => {
  const msgs: string[] = []; __setWarnLogForTests((m) => msgs.push(m));
  for (const v of ['', '0', 'false', 'off', 'no']) assert.equal(readCostConfig({ COST_KILL_SWITCH: v } as NodeJS.ProcessEnv).killed('extract_llm'), false, v);
  for (const v of ['1', 'true', 'on', 'yes', 'banana']) assert.equal(readCostConfig({ COST_KILL_SWITCH: v } as NodeJS.ProcessEnv).killed('extract_llm'), true, v);
  const only = readCostConfig({ COST_KILL_SWITCH: '1', COST_KILL_FEATURES: 'extract_llm' } as NodeJS.ProcessEnv);
  assert.equal(only.killed('extract_llm'), true);
  assert.equal(only.killed('authorize'), false);
  assert.ok(msgs.some((m) => m.includes('unrecognised')));
});

test('modes: off does nothing (no database call); a typo means enforce; 0/false/no mean off; per-feature override wins', async () => {
  const off = mk({ COST_GUARD_MODE: 'off' });
  ok(await off.guard.admit({ feature: 'authorize', who: anon, ip: '1.1.1.1' }));
  assert.equal(off.store.calls, 0);
  __setWarnLogForTests(() => undefined);
  assert.equal(readCostConfig({ COST_GUARD_MODE: 'enforcee' } as NodeJS.ProcessEnv).mode('authorize'), 'enforce');
  assert.equal(readCostConfig({ COST_GUARD_MODE: 'false' } as NodeJS.ProcessEnv).mode('authorize'), 'off');
  assert.equal(readCostConfig({} as NodeJS.ProcessEnv).mode('authorize'), 'report');
  const c = readCostConfig({ COST_GUARD_MODE: 'report', COST_GUARD_MODE_EXTRACT_LLM: 'enforce' } as NodeJS.ProcessEnv);
  assert.equal(c.mode('extract_llm'), 'enforce');
  assert.equal(c.mode('authorize'), 'report');
});

test('store down, enforce: a PAID feature fails CLOSED (503) and a FREE feature fails open and says degraded', async () => {
  const store = new MemoryCostStore(); store.failing = true;
  const { guard } = mk({ COST_GUARD_MODE: 'enforce' }, store);
  const paid = no(await guard.admit({ feature: 'extract_llm', who: user('u1'), ip: '1.1.1.1' }));
  assert.equal(paid.reason, 'store_unavailable');
  assert.equal(paid.status, 503);
  const free = ok(await guard.admit({ feature: 'authorize', who: anon, ip: '1.1.1.1' }));
  assert.equal(free.degraded, true);
});

test('store down, report: nothing is refused for either kind, and the answer says it would have been', async () => {
  const store = new MemoryCostStore(); store.failing = true;
  const { guard, logs } = mk({}, store);
  const r = ok(await guard.admit({ feature: 'extract_llm', who: user('u1'), ip: '1.1.1.1' }));
  assert.equal(r.degraded, true);
  assert.equal(r.wouldDeny, 'store_unavailable');
  assert.ok(logs.some((l) => l.reason === 'store_unavailable'));
});

test('release gives a booking back, including the dollars, and never goes below zero', async () => {
  const { guard, store } = mk({ COST_GUARD_MODE: 'enforce', COST_EXTRACT_LLM_ADDR_HOURLY: '100', COST_EXTRACT_LLM_ADDR_DAILY: '100' });
  const a = ok(await guard.admit({ feature: 'extract_llm', who: user('u1'), ip: '1.1.1.1' }));
  await guard.release(a);
  await guard.release(a); // twice: still not negative
  const snap = await store.snapshot('2026-11-30', 10);
  assert.ok(snap.every((r) => r.n >= 0));
  assert.equal(snap.find((r) => r.scope === 'fb')!.n, 0);
  // and the caller can use the allowance again
  for (let i = 0; i < 30; i++) ok(await guard.admit({ feature: 'extract_llm', who: user('u1'), ip: '1.1.1.1' }));
});

test('logs and keys never carry the raw address or id', async () => {
  const { guard, store, logs } = mk({ COST_GUARD_MODE: 'enforce', COST_AUTHORIZE_ADDR_HOURLY: '1' });
  ok(await guard.admit({ feature: 'authorize', who: install('c'.repeat(32)), ip: '203.0.113.77' }));
  no(await guard.admit({ feature: 'authorize', who: install('d'.repeat(32)), ip: '203.0.113.77' }));
  const text = JSON.stringify(logs) + JSON.stringify(await store.snapshot('2026-11-30', 50));
  assert.ok(!text.includes('203.0.113.77'));
  assert.ok(!text.includes('c'.repeat(32)));
});

test('SupabaseCostStore maps the RPC answers and throws on an RPC error', async () => {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const mkc = (answer: unknown, error: { message: string } | null = null) => ({ rpc: async (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return { data: answer, error }; } });
  const items = [{ scope: 'id:authorize', key: 'k', amount: 1, cap: 5 }, { scope: 'gb', key: 'all', amount: 10, cap: 50 }];
  assert.deepEqual(await new SupabaseCostStore(mkc({ ok: true, used: { '0': 3, '1': 40 } })).book('2026-11-30', items, true), { ok: true, used: [3, 40] });
  assert.deepEqual(calls[0], { fn: 'cost_guard_book', args: { p_day: '2026-11-30', p_items: items, p_enforce: true } });
  assert.deepEqual(await new SupabaseCostStore(mkc({ ok: false, failed: 1, used: 50 })).book('2026-11-30', items, true), { ok: false, failed: 1, used: 50 });
  await assert.rejects(new SupabaseCostStore(mkc(null, { message: 'function does not exist' })).book('2026-11-30', items, true), /does not exist/);
  await assert.rejects(new SupabaseCostStore(mkc('garbage')).book('2026-11-30', items, true), /unexpected/);
});
