// POST /api/realtime-tts/authorize with the cost guard. HTTP only (a real express server and fetch), same pattern as
// routes/realtimeTts.test.ts. Several tests are written so they FAIL on the code before this change (the anonymous per-address
// allowance shared by everyone behind one address, counters that a second instance does not see, a client-declared id that buys a
// fresh allowance) and pass after it.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createRealtimeTtsRouter } from '../../routes/realtimeTts.js';
import { FreeLimit } from '../freeLimit.js';
import { TtsQuota } from '../ttsQuota.js';
import { CostGuard } from './guard.js';
import { MemoryCostStore } from './store.js';
import { issueInstallToken } from './installToken.js';

const REAL_FETCH = global.fetch;
const SECRET = 's'.repeat(40);
const T = Date.parse('2026-11-30T10:30:00Z');
const stubFetch = (impl: typeof fetch) => { (global as unknown as { fetch: typeof fetch }).fetch = impl; };

type Opts = { env?: Record<string, string>; store?: MemoryCostStore; legacyEnv?: Record<string, string> };
async function boot(o: Opts = {}) {
  const store = o.store ?? new MemoryCostStore();
  const guard = new CostGuard({ env: { ...(o.env ?? {}) } as NodeJS.ProcessEnv, now: () => T, store: () => store, log: () => undefined });
  // A big per-minute allowance so these tests are about the daily and address rules.
  const quota = new TtsQuota({ env: { TTS_ANON_AUTHORIZE_PER_MIN: '1000', TTS_USER_AUTHORIZE_PER_MIN: '1000', ...(o.legacyEnv ?? {}) }, log: () => undefined });
  const app = express();
  app.use(express.json());
  app.use('/api/realtime-tts', createRealtimeTtsRouter(quota, { guard, freeLimit: new FreeLimit({ FREE_DAILY_SESSIONS: '0' }) }));
  const server = app.listen(0);
  return { store, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/realtime-tts`, close: () => server.close() };
}
const post = (base: string, headers: Record<string, string> = {}) =>
  REAL_FETCH(`${base}/authorize`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ engine: 'piper' }) });

function withEnv<T>(env: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) { saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  return fn().finally(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
}
const gateway = (calls?: { n: number }, ok = true) => stubFetch((async () => {
  if (calls) calls.n++;
  return ok
    ? ({ ok: true, status: 200, json: async () => ({ token: 't', url: 'u' }), text: async () => '' } as Response)
    : ({ ok: false, status: 500, json: async () => ({}), text: async () => 'down' } as Response);
}) as typeof fetch);
const run = (env: Record<string, string | undefined>, fn: () => Promise<void>) =>
  withEnv({ REALTIME_TTS_API_KEY: 'k', INSTALL_TOKEN_SECRET: SECRET, TTS_QUOTA_HASH_SALT: undefined, ...env }, async () => { gateway(); try { await fn(); } finally { (global as unknown as { fetch: typeof fetch }).fetch = REAL_FETCH; } });
const tok = () => issueInstallToken({ INSTALL_TOKEN_SECRET: SECRET } as NodeJS.ProcessEnv)!.token;
const ENFORCE = { COST_GUARD_MODE: 'enforce' };

test('default (report): behaves exactly as before and refuses nothing the old quota did not refuse', () => run({}, async () => {
  const { base, close } = await boot();
  try {
    for (let i = 0; i < 25; i++) assert.equal((await post(base)).status, 200, `call ${i + 1}`);
    assert.equal((await post(base)).status, 402); // the old anonymous allowance (25 a day) still decides
  } finally { close(); }
}));

test('report: a refusal the guard would have made is counted, not applied', () => run({}, async () => {
  const { base, close, store } = await boot({ env: { COST_AUTHORIZE_INSTALL_DAILY: '2' }, legacyEnv: { TTS_USER_DAILY_CHARS: '10000000' } });
  try {
    const t = tok();
    for (let i = 0; i < 4; i++) assert.equal((await post(base, { 'x-install-token': t })).status, 200);
    await new Promise((r) => setImmediate(r));
    const snap = await store.snapshot('2026-11-30', 10);
    assert.ok((snap.find((r) => r.scope === 'wd' && r.key === 'authorize:identity_daily')?.n ?? 0) >= 2);
  } finally { close(); }
}));

test('enforce: installs behind ONE address each get their own allowance (carrier NAT is not collapsed)', () => run({}, async () => {
  const { base, close } = await boot({ env: { ...ENFORCE, COST_AUTHORIZE_ADDR_HOURLY: '1000', COST_AUTHORIZE_ADDR_DAILY: '1000' } });
  try {
    const a = tok(); const b = tok();
    for (let i = 0; i < 40; i++) assert.equal((await post(base, { 'x-install-token': a })).status, 200, `a ${i + 1}`);
    assert.equal((await post(base, { 'x-install-token': a })).status, 402);
    // before this change a second person on the same address had nothing left: everyone shared one 25-a-day anonymous bucket
    for (let i = 0; i < 40; i++) assert.equal((await post(base, { 'x-install-token': b })).status, 200, `b ${i + 1}`);
  } finally { close(); }
}));

test('enforce: counters are shared by every instance and survive a restart (a second router on the same store sees the first one\'s use)', () => run({}, async () => {
  const store = new MemoryCostStore();
  const env = { ...ENFORCE, COST_AUTHORIZE_INSTALL_DAILY: '3', COST_AUTHORIZE_ADDR_HOURLY: '1000', COST_AUTHORIZE_ADDR_DAILY: '1000' };
  const m1 = await boot({ env, store });
  const t = tok();
  try { for (let i = 0; i < 3; i++) assert.equal((await post(m1.base, { 'x-install-token': t })).status, 200); } finally { m1.close(); }
  const m2 = await boot({ env, store }); // a new process: its own empty in-memory TtsQuota
  try { assert.equal((await post(m2.base, { 'x-install-token': t })).status, 402); } finally { m2.close(); }
}));

test('enforce: a client-declared X-Install-Id buys nothing: 100 fresh ids from one address share the anonymous allowance', () => run({}, async () => {
  const { base, close } = await boot({ env: { ...ENFORCE, COST_AUTHORIZE_ADDR_HOURLY: '1000', COST_AUTHORIZE_ADDR_DAILY: '1000' }, legacyEnv: { TTS_NEW_IDS_PER_IP_PER_HOUR: '1000' } });
  try {
    let ok = 0;
    for (let i = 0; i < 100; i++) {
      const id = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
      if ((await post(base, { 'x-install-id': id })).status === 200) ok++;
    }
    assert.equal(ok, 25);
  } finally { close(); }
}));

test('enforce: a forged or tampered install token is anonymous, not an identity', () => run({}, async () => {
  const { base, close } = await boot({ env: { ...ENFORCE, COST_AUTHORIZE_ADDR_HOURLY: '1000', COST_AUTHORIZE_ADDR_DAILY: '1000' } });
  try {
    const t = tok();
    let ok = 0;
    for (let i = 0; i < 60; i++) {
      const forged = t.slice(0, 5) + String(i % 10) + 'a'.repeat(31) + t.slice(38); // a different id, same signature
      if ((await post(base, { 'x-install-token': forged })).status === 200) ok++;
    }
    assert.equal(ok, 25);
  } finally { close(); }
}));

test('enforce: one address looping fresh signed installs hits the per-address hourly cap: 429 with Retry-After (not a 402 that silences the app for 10 minutes)', () => run({}, async () => {
  const { base, close } = await boot({ env: { ...ENFORCE, COST_AUTHORIZE_ADDR_HOURLY: '5' } });
  try {
    for (let i = 0; i < 5; i++) assert.equal((await post(base, { 'x-install-token': tok() })).status, 200);
    const r = await post(base, { 'x-install-token': tok() });
    assert.equal(r.status, 429);
    const ra = Number(r.headers.get('retry-after'));
    assert.ok(ra >= 1 && ra <= 3600, `Retry-After ${ra}`);
    assert.equal((await r.json()).error, 'RATE_LIMITED');
  } finally { close(); }
}));

test('enforce: an address\'s Fly-Client-IP, not the connection address, decides the address bucket (when on Fly)', () => run({ FLY_APP_NAME: 'listenai-backend' }, async () => {
  const { base, close } = await boot({ env: { ...ENFORCE, COST_AUTHORIZE_ADDR_HOURLY: '2' } });
  try {
    const fly = (ip: string) => ({ 'fly-client-ip': ip, 'x-forwarded-for': '9.9.9.9' });
    assert.equal((await post(base, { ...fly('203.0.113.1'), 'x-install-token': tok() })).status, 200);
    assert.equal((await post(base, { ...fly('203.0.113.1'), 'x-install-token': tok() })).status, 200);
    assert.equal((await post(base, { ...fly('203.0.113.1'), 'x-install-token': tok() })).status, 429);
    assert.equal((await post(base, { ...fly('203.0.113.2'), 'x-install-token': tok() })).status, 200); // another caller, same connection address
  } finally { close(); }
}));

test('enforce, store down: a free feature does not open up completely; the old in-memory allowance still applies', () => run({}, async () => {
  const store = new MemoryCostStore(); store.failing = true;
  const { base, close } = await boot({ env: ENFORCE, store });
  try {
    for (let i = 0; i < 25; i++) assert.equal((await post(base)).status, 200);
    assert.equal((await post(base)).status, 402);
  } finally { close(); }
}));

test('kill switch: 503 with Retry-After and the gateway is never called, in any mode', () => run({}, async () => {
  const calls = { n: 0 };
  const { base, close } = await boot({ env: { COST_KILL_SWITCH: '1' } });
  gateway(calls);
  try {
    const r = await post(base);
    assert.equal(r.status, 503);
    assert.ok(Number(r.headers.get('retry-after')) >= 1);
    assert.equal(calls.n, 0);
  } finally { close(); }
}));

test('enforce: a failed gateway call gives the allowance back', () => run({}, async () => {
  const { base, close } = await boot({ env: { ...ENFORCE, COST_AUTHORIZE_INSTALL_DAILY: '2', COST_AUTHORIZE_ADDR_HOURLY: '1000', COST_AUTHORIZE_ADDR_DAILY: '1000' } });
  const t = tok();
  try {
    gateway(undefined, false);
    for (let i = 0; i < 5; i++) assert.equal((await post(base, { 'x-install-token': t })).status, 502);
    gateway();
    assert.equal((await post(base, { 'x-install-token': t })).status, 200);
    assert.equal((await post(base, { 'x-install-token': t })).status, 200);
    assert.equal((await post(base, { 'x-install-token': t })).status, 402);
  } finally { close(); }
}));

test('enforce: the old operator kill (TTS_GLOBAL_DAILY_CHARS=0) still stops authorize while the guard decides', () => run({}, async () => {
  const { base, close } = await boot({ env: ENFORCE, legacyEnv: { TTS_GLOBAL_DAILY_CHARS: '0' } });
  try {
    // The router reads the old setting from the process environment, as lib/ttsQuota does by default.
    await withEnv({ TTS_GLOBAL_DAILY_CHARS: '0' }, async () => { assert.equal((await post(base, { 'x-install-token': tok() })).status, 503); });
  } finally { close(); }
}));

test('the test bypass key skips the guard completely (nothing booked)', () => run({ TTS_TEST_BYPASS_KEY: 'b'.repeat(24) }, async () => {
  const { base, close, store } = await boot({ env: ENFORCE });
  try {
    for (let i = 0; i < 40; i++) assert.equal((await post(base, { 'x-tts-test-key': 'b'.repeat(24) })).status, 200);
    assert.equal(store.calls, 0);
  } finally { close(); }
}));

test('report: a call the old quota refuses is not counted as spend (the guard gives its booking back)', () => run({}, async () => {
  const { base, close, store } = await boot();
  try {
    for (let i = 0; i < 25; i++) assert.equal((await post(base)).status, 200);
    for (let i = 0; i < 3; i++) assert.equal((await post(base)).status, 402);
    const snap = await store.snapshot('2026-11-30', 10);
    assert.equal(snap.find((r) => r.scope === 'fb' && r.key === 'authorize')!.n, 25 * 1000); // 25 sessions at $0.001
  } finally { close(); }
}));

test('enforce: a daily-limit refusal answers 402 QUOTA_EXCEEDED with a Retry-After the app can honour', () => run({}, async () => {
  const { base, close } = await boot({ env: { ...ENFORCE, COST_AUTHORIZE_INSTALL_DAILY: '1', COST_AUTHORIZE_ADDR_HOURLY: '1000', COST_AUTHORIZE_ADDR_DAILY: '1000' } });
  try {
    const t = tok();
    assert.equal((await post(base, { 'x-install-token': t })).status, 200);
    const r = await post(base, { 'x-install-token': t });
    assert.equal(r.status, 402);
    assert.equal((await r.json()).error, 'QUOTA_EXCEEDED');
    const ra = Number(r.headers.get('retry-after'));
    assert.ok(ra >= 1 && ra <= 3600);
  } finally { close(); }
}));
