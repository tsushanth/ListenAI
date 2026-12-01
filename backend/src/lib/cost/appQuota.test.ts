// Per-app daily caps on /api/tts for X-App-Id: lullaby-haven (middleware/appQuota.ts). HTTP only: a real express server, the real
// middleware and cost guard, an in-memory counter store, a stub in place of the TTS router. No network, no model, no database.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';

process.env.SUPABASE_URL ??= 'http://localhost:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test';
process.env.SUPABASE_JWT_SECRET ??= 'test';
process.env.NODE_ENV = 'test';
// clientIp() reads Fly-Client-IP only when FLY_APP_NAME is set; the tests vary the address that way.
process.env.FLY_APP_NAME = 'test-app';
// resolveWho() verifies install tokens against the process environment.
process.env.INSTALL_TOKEN_SECRET = 's'.repeat(40);

import { CostGuard } from './guard.js';
import { MemoryCostStore } from './store.js';
import { FEATURES, readCostConfig } from './config.js';
import { issueInstallToken } from './installToken.js';
import { createAppQuota, appFeatureOf, deadlineMsOf } from '../../middleware/appQuota.js';

const SECRET = 's'.repeat(40);
const T = Date.parse('2026-11-30T10:30:00Z');
const LL = { 'x-app-id': 'lullaby-haven' };
const tok = () => issueInstallToken({ INSTALL_TOKEN_SECRET: SECRET } as NodeJS.ProcessEnv)!.token;

async function boot(o: { env?: Record<string, string>; store?: MemoryCostStore; guard?: CostGuard } = {}) {
  const store = o.store ?? new MemoryCostStore();
  const logs: Record<string, unknown>[] = [];
  const guard = o.guard ?? new CostGuard({ env: { INSTALL_TOKEN_SECRET: SECRET, ...(o.env ?? {}) } as NodeJS.ProcessEnv, now: () => T, store: () => store, log: (l) => logs.push(l) });
  const app = express();
  app.use(express.json());
  const reached = { n: 0 };
  // The mount the real app has: appQuota in front of the router. The stub answers with the status the test asks for.
  app.use('/api/tts', createAppQuota({ guard, verify: async () => { throw new Error('no token'); } }), (req, res) => {
    reached.n++;
    res.status(Number(req.headers['x-test-status'] ?? 200)).json({ ok: true });
  });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/tts`;
  return { base, store, logs, reached, guard, close: () => server.close() };
}
const post = (base: string, headers: Record<string, string> = {}, path = '') =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ text: 'x', voice_id: 'af_bella' }) });
const addr = (n: number) => ({ 'fly-client-ip': `203.0.113.${n}` });
const ENFORCE = { COST_GUARD_MODE_TTS_LULLABY: 'enforce' };
async function counters(store: MemoryCostStore) { return store.snapshot('2026-11-30', 1000); }

test('default (report): 100 requests from one address are all answered, counted, and the would-refuse is logged', async () => {
  const { base, logs, reached, store, close } = await boot();
  try {
    for (let i = 0; i < 100; i++) assert.equal((await post(base, { ...LL, ...addr(1) })).status, 200);
    assert.equal(reached.n, 100);
    assert.ok(logs.some((l) => l.feature === 'tts_lullaby' && l.decision === 'would_deny' && l.reason === 'identity_daily'));
    const rows = await counters(store);
    assert.equal(rows.find((r) => r.scope === 'id:tts_lullaby')?.n, 100);
    await new Promise((r) => setImmediate(r));
    assert.ok((await counters(store)).some((r) => r.scope === 'wd' && r.key.startsWith('tts_lullaby:')));
  } finally { close(); }
});

test('the default mode of the feature is report, and a global COST_GUARD_MODE=enforce does not enforce it', () => {
  assert.equal(readCostConfig({} as NodeJS.ProcessEnv).mode('tts_lullaby'), 'report');
  assert.equal(readCostConfig({ COST_GUARD_MODE: 'enforce' } as NodeJS.ProcessEnv).mode('tts_lullaby'), 'report');
  assert.equal(readCostConfig({ COST_GUARD_MODE: 'enforce' } as NodeJS.ProcessEnv).mode('authorize'), 'enforce'); // other features unchanged
  assert.equal(readCostConfig({ COST_GUARD_MODE: 'off' } as NodeJS.ProcessEnv).mode('tts_lullaby'), 'off');
  assert.equal(readCostConfig({ COST_GUARD_MODE: 'enforce', COST_GUARD_MODE_TTS_LULLABY: 'report' } as NodeJS.ProcessEnv).mode('tts_lullaby'), 'report');
  assert.equal(readCostConfig(ENFORCE as NodeJS.ProcessEnv).mode('tts_lullaby'), 'enforce');
  assert.equal(readCostConfig({ COST_GUARD_MODE_TTS_LULLABY: 'enfroce' } as NodeJS.ProcessEnv).mode('tts_lullaby'), 'enforce'); // a typo never switches protection off
});

test('global enforce alone: Lullaby requests are still never refused', async () => {
  const { base, close } = await boot({ env: { COST_GUARD_MODE: 'enforce' } });
  try {
    for (let i = 0; i < 60; i++) assert.equal((await post(base, { ...LL, ...addr(2) })).status, 200);
  } finally { close(); }
});

test('enforce: with no proof the address gets 40 a day, then 429 QUOTA_EXCEEDED with Retry-After; another address is unaffected', async () => {
  const { base, reached, close } = await boot({ env: ENFORCE });
  try {
    for (let i = 0; i < 30; i++) assert.equal((await post(base, { ...LL, ...addr(3) })).status, 200);
    // the 31st inside the same hour trips the hourly address cap (30) before the daily one
    const hourly = await post(base, { ...LL, ...addr(3) });
    assert.equal(hourly.status, 429);
    assert.ok(Number(hourly.headers.get('retry-after')) >= 1);
    assert.equal(reached.n, 30); // refused requests never reached the router
    const b = await hourly.json() as any;
    assert.equal(b.error, 'QUOTA_EXCEEDED');
    assert.equal(b.scope, 'address');
    assert.equal((await post(base, { ...LL, ...addr(4) })).status, 200);
  } finally { close(); }
});

test('enforce: the anonymous daily cap (40) trips when the hourly cap is raised out of the way', async () => {
  const { base, close } = await boot({ env: { ...ENFORCE, COST_TTS_LULLABY_ADDR_HOURLY: '1000' } });
  try {
    for (let i = 0; i < 40; i++) assert.equal((await post(base, { ...LL, ...addr(5) })).status, 200);
    const r = await post(base, { ...LL, ...addr(5) });
    assert.equal(r.status, 429);
    const b = await r.json() as any;
    assert.equal(b.error, 'QUOTA_EXCEEDED');
    assert.equal(b.scope, 'address');
    assert.ok(Number(r.headers.get('retry-after')) <= 3600);
  } finally { close(); }
});

test('enforce: a signed install token gets its own 30 a day; two installs behind one address do not share it', async () => {
  const a = tok();
  const b = tok();
  const { base, close } = await boot({ env: { ...ENFORCE, COST_TTS_LULLABY_ADDR_HOURLY: '1000' } });
  try {
    const ha = { ...LL, ...addr(6), 'x-install-token': a };
    const hb = { ...LL, ...addr(6), 'x-install-token': b };
    for (let i = 0; i < 30; i++) assert.equal((await post(base, ha)).status, 200);
    const r = await post(base, ha);
    assert.equal(r.status, 429);
    assert.equal(((await r.json()) as any).scope, 'device_day');
    assert.equal((await post(base, hb)).status, 200); // another install, same address
    assert.equal((await post(base, { ...LL, ...addr(6) })).status, 200); // and the no-proof allowance of that address is untouched
  } finally { close(); }
});

test('enforce: all callers behind one address share 120 a day', async () => {
  const { base, close } = await boot({ env: { ...ENFORCE, COST_TTS_LULLABY_ADDR_HOURLY: '1000', COST_TTS_LULLABY_INSTALL_DAILY: '1000' } });
  try {
    for (let i = 0; i < 120; i++) assert.equal((await post(base, { ...LL, ...addr(7), 'x-install-token': tok() })).status, 200);
    const r = await post(base, { ...LL, ...addr(7), 'x-install-token': tok() });
    assert.equal(r.status, 429);
  } finally { close(); }
});

test('a request without X-App-Id, with another app id, or on a non-synthesis path is never counted or refused', async () => {
  const { base, store, close } = await boot({ env: { ...ENFORCE, COST_TTS_LULLABY_ANON_DAILY: '0' } });
  try {
    assert.equal((await post(base, addr(8))).status, 200);
    assert.equal((await post(base, { ...addr(8), 'x-app-id': 'some-other-app' })).status, 200);
    assert.equal((await post(base, { ...addr(8), 'x-app-id': '__proto__' })).status, 200);
    assert.equal((await post(base, { ...LL, ...addr(8) }, '/estimate')).status, 200);
    assert.equal((await post(base, { ...LL, ...addr(8) }, '/preview')).status, 200);
    assert.equal((await fetch(`${base}/job/abc`, { headers: { ...LL, ...addr(8) } })).status, 200);
    assert.equal(store.calls, 0);
    // and with the cap at 0 the app's own synthesis path IS refused, so the test above is not vacuous
    assert.equal((await post(base, { ...LL, ...addr(8) })).status, 429);
    for (const p of ['/', '/stream', '/job', '/cloned', '/job-cloned']) assert.equal(appFeatureOf({ method: 'POST', path: p, headers: LL }), 'tts_lullaby');
    assert.equal(appFeatureOf({ method: 'POST', path: '/', headers: { 'x-app-id': ' Lullaby-Haven ' } }), 'tts_lullaby');
    assert.equal(appFeatureOf({ method: 'GET', path: '/', headers: LL }), undefined);
  } finally { close(); }
});

test('a request that ends in an error is given back: failed retries do not use up the day', async () => {
  const { base, close } = await boot({ env: { ...ENFORCE, COST_TTS_LULLABY_ADDR_HOURLY: '1000' } });
  try {
    for (let i = 0; i < 100; i++) {
      assert.equal((await post(base, { ...LL, ...addr(9), 'x-test-status': i % 2 ? '502' : '400' })).status, i % 2 ? 502 : 400);
    }
    await new Promise((r) => setTimeout(r, 50)); // releases are fire-and-forget after the response
    for (let i = 0; i < 40; i++) assert.equal((await post(base, { ...LL, ...addr(9) })).status, 200);
    assert.equal((await post(base, { ...LL, ...addr(9) })).status, 429);
  } finally { close(); }
});

test('enforce, counters unreachable: a free feature fails open (the request goes through, degraded)', async () => {
  const store = new MemoryCostStore();
  store.failing = true;
  const { base, logs, reached, close } = await boot({ env: ENFORCE, store });
  try {
    for (let i = 0; i < 5; i++) assert.equal((await post(base, { ...LL, ...addr(10) })).status, 200);
    assert.equal(reached.n, 5);
    assert.ok(logs.some((l) => l.decision === 'allowed_degraded' && l.feature === 'tts_lullaby'));
    assert.equal(FEATURES.tts_lullaby.paid, false);
  } finally { close(); }
});

test('report, counters unreachable: nothing refused, no error', async () => {
  const store = new MemoryCostStore();
  store.failing = true;
  const { base, close } = await boot({ store });
  try { assert.equal((await post(base, { ...LL, ...addr(11) })).status, 200); } finally { close(); }
});

test('the guard throwing for any reason lets the request through', async () => {
  const guard = { admit: async () => { throw new Error('boom'); }, release: async () => undefined } as unknown as CostGuard;
  const { base, reached, close } = await boot({ guard });
  try {
    assert.equal((await post(base, { ...LL, ...addr(12) })).status, 200);
    assert.equal(reached.n, 1); // once, not twice
  } finally { close(); }
});

test('off: nothing is booked and nothing refused', async () => {
  const { base, store, close } = await boot({ env: { COST_GUARD_MODE_TTS_LULLABY: 'off' } });
  try {
    for (let i = 0; i < 50; i++) assert.equal((await post(base, { ...LL, ...addr(13) })).status, 200);
    assert.equal(store.calls, 0);
  } finally { close(); }
});

test('kill switch for this app only: 503 TTS_PAUSED with Retry-After, in report mode too; other apps and features keep running', async () => {
  const { base, guard, close } = await boot({ env: { COST_KILL_SWITCH: '1', COST_KILL_FEATURES: 'tts_lullaby' } });
  try {
    const r = await post(base, { ...LL, ...addr(14) });
    assert.equal(r.status, 503);
    assert.equal(((await r.json()) as any).error, 'TTS_PAUSED');
    assert.ok(Number(r.headers.get('retry-after')) >= 1);
    assert.equal((await post(base, addr(14))).status, 200);
    const other = await guard.admit({ feature: 'authorize', who: { kind: 'anon', id: '' }, ip: '203.0.113.14' });
    assert.equal(other.ok, true);
  } finally { close(); }
});

test('the app dollar budget: enforce answers 503 TTS_UNAVAILABLE scope app_day for every address once it is spent', async () => {
  // $0.03 at $0.01 a narration: three narrations, the fourth is refused, whoever asks
  const { base, close } = await boot({ env: { ...ENFORCE, COST_BUDGET_TTS_LULLABY_USD: '0.03' } });
  try {
    for (let i = 0; i < 3; i++) assert.equal((await post(base, { ...LL, ...addr(20 + i) })).status, 200);
    const r = await post(base, { ...LL, ...addr(30) });
    assert.equal(r.status, 503);
    const b = await r.json() as any;
    assert.equal(b.error, 'TTS_UNAVAILABLE');
    assert.equal(b.scope, 'app_day');
    assert.ok(Number(r.headers.get('retry-after')) >= 1);
  } finally { close(); }
});

test('counter scopes fit the database check and keys are hashes, never an address or an install id', async () => {
  const { base, store, close } = await boot({ env: ENFORCE });
  try {
    await post(base, { ...LL, ...addr(40), 'x-install-token': tok() });
    await post(base, { ...LL, ...addr(41) });
    const rows = await counters(store);
    assert.ok(rows.length >= 6);
    for (const r of rows) {
      assert.match(r.scope, /^[a-z_]{1,8}(:[a-z_]{1,24})?$/);
      assert.ok(r.key.length >= 1 && r.key.length <= 64);
      assert.doesNotMatch(r.key, /203\.0\.113/);
    }
  } finally { close(); }
});

test('the caps in config are the ones the PR describes and sit above the client limit of 10', () => {
  const l = readCostConfig({} as NodeJS.ProcessEnv).limits('tts_lullaby');
  assert.deepEqual(l, { userDaily: 60, installDaily: 30, anonDaily: 40, addrDaily: 120, addrHourly: 30 });
  assert.ok(l.installDaily >= 3 * 10 && l.anonDaily >= 4 * 10);
  assert.equal(FEATURES.tts_lullaby.killable, true);
});

// Fail open on a slow or hung store: the Supabase client retries a dead network about 16 s, a hung connection has no limit of its own.
async function bootWith(guard: CostGuard, o: { deadlineMs?: number; logs?: Record<string, unknown>[] } = {}) {
  const app = express();
  app.use(express.json());
  const reached = { n: 0 };
  app.use('/api/tts', createAppQuota({ guard, verify: async () => { throw new Error('no token'); }, deadlineMs: o.deadlineMs ?? 100, log: (l) => o.logs?.push(l) }), (_req, res) => {
    reached.n++;
    res.status(200).json({ ok: true });
  });
  const server = app.listen(0);
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/tts`, reached, close: () => server.close() };
}

for (const mode of ['report', 'enforce'] as const) {
  test(`${mode}: a counter store that never answers does not hold narration: the request goes through after the deadline`, async () => {
    const store = new MemoryCostStore();
    store.book = () => new Promise(() => undefined);
    const hung = new CostGuard({ env: { INSTALL_TOKEN_SECRET: SECRET, COST_GUARD_MODE_TTS_LULLABY: mode } as NodeJS.ProcessEnv, now: () => T, store: () => store, log: () => undefined });
    const logs: Record<string, unknown>[] = [];
    const { base, reached, close } = await bootWith(hung, { logs });
    try {
      const t0 = Date.now();
      assert.equal((await post(base, { ...LL, ...addr(60) })).status, 200);
      assert.ok(Date.now() - t0 < 2000, 'answered long before any network timeout');
      assert.equal(reached.n, 1);
      assert.ok(logs.some((l) => l.decision === 'allowed_degraded' && l.reason === 'quota_timeout' && l.feature === 'tts_lullaby'));
    } finally { close(); }
  });
}

test('enforce: a store that is slow but would have refused is not waited for (fails open, not 429)', async () => {
  const store = new MemoryCostStore();
  const real = store.book.bind(store);
  store.book = (day, items, enforce) => new Promise((r) => setTimeout(() => r(real(day, items, enforce)), 400));
  const guard = new CostGuard({ env: { INSTALL_TOKEN_SECRET: SECRET, ...ENFORCE, COST_TTS_LULLABY_ANON_DAILY: '1', COST_TTS_LULLABY_ADDR_DAILY: '1' } as NodeJS.ProcessEnv, now: () => T, store: () => store, log: () => undefined });
  const { base, reached, close } = await bootWith(guard);
  try {
    for (let i = 0; i < 3; i++) assert.equal((await post(base, { ...LL, ...addr(61) })).status, 200);
    assert.equal(reached.n, 3);
  } finally { close(); }
});

test('a store that fails after the deadline is not an unhandled rejection and next() runs once', async () => {
  const late = { admit: () => new Promise((_, rej) => setTimeout(() => rej(new Error('late boom')), 250)), release: async () => undefined } as unknown as CostGuard;
  const seen: unknown[] = [];
  const onRej = (e: unknown) => seen.push(e);
  process.on('unhandledRejection', onRej);
  const { base, reached, close } = await bootWith(late);
  try {
    assert.equal((await post(base, { ...LL, ...addr(62) })).status, 200);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(reached.n, 1);
    assert.deepEqual(seen, []);
  } finally { process.off('unhandledRejection', onRej); close(); }
});

test('a real cap hit inside the deadline is still refused (429)', async () => {
  const { base, close } = await boot({ env: { ...ENFORCE, COST_TTS_LULLABY_ADDR_HOURLY: '1000', COST_TTS_LULLABY_ANON_DAILY: '2', COST_TTS_LULLABY_ADDR_DAILY: '2' } });
  try {
    assert.equal((await post(base, { ...LL, ...addr(63) })).status, 200);
    assert.equal((await post(base, { ...LL, ...addr(63) })).status, 200);
    assert.equal((await post(base, { ...LL, ...addr(63) })).status, 429);
  } finally { close(); }
});

test('the deadline: default 1500 ms, COST_APP_QUOTA_DEADLINE_MS or the argument overrides it inside 50..10000, anything else is ignored', () => {
  assert.equal(deadlineMsOf({} as NodeJS.ProcessEnv), 1500);
  assert.equal(deadlineMsOf({ COST_APP_QUOTA_DEADLINE_MS: '800' } as NodeJS.ProcessEnv), 800);
  assert.equal(deadlineMsOf({ COST_APP_QUOTA_DEADLINE_MS: '800' } as NodeJS.ProcessEnv, 200), 200);
  for (const bad of ['0', '-5', '49', '10001', 'abc', '']) assert.equal(deadlineMsOf({ COST_APP_QUOTA_DEADLINE_MS: bad } as NodeJS.ProcessEnv), 1500, bad);
});
