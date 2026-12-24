// Run: npm test. Per key daily outcomes: drain from the gateway into Supabase, fold for the admin dashboard, migration guard.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.SUPABASE_URL ??= 'http://localhost:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test';
process.env.SUPABASE_JWT_SECRET ??= 'test';
process.env.NODE_ENV = 'test';
process.env.TTS_GATEWAY_ADMIN_SECRET ??= 'admin-secret';

const mP = import('./keyOutcomes.js');
const dashP = import('./adminDashboard.js');

const hist = (over: Record<number, number>) => { const h = new Array(24).fill(0); for (const [i, v] of Object.entries(over)) h[Number(i)] = v; return h; };
const row = (o: Record<string, unknown> = {}) => ({
  day: '2026-12-24', key_id: 'k1', route: 'POST /v1/audio/speech', engine: 'studio', requests: 10, status_2xx: 8, status_4xx: 2, status_5xx: 0,
  unauthorized: { invalid_api_key: 1 }, payment_required: { quota_exceeded: 1 }, p50_ms: 100, p95_ms: 300, latency_hist: hist({ 4: 9, 7: 1 }), last_at: '2026-12-24T10:00:00.000Z', ...o,
});

test('cleanOutcomeRows keeps only the stored fields, checks types, drops junk', async () => {
  const m = await mP; const dash = await dashP; void dash;
  const out = m.cleanOutcomeRows([row({ text: 'secret words', ip: '1.2.3.4', voice: 'mira' }), { day: 'bad', key_id: 'x', route: 'r' }, null, 5, row({ requests: -3, unauthorized: { a: 'x', b: 2 } })]);
  assert.equal(out.length, 2);
  assert.deepEqual(Object.keys(out[0]!).sort(), ['day', 'engine', 'key_id', 'last_at', 'latency_hist', 'p50_ms', 'p95_ms', 'payment_required', 'requests', 'route', 'status_2xx', 'status_4xx', 'status_5xx', 'unauthorized'].sort());
  assert.ok(!JSON.stringify(out).includes('secret') && !JSON.stringify(out).includes('1.2.3.4') && !JSON.stringify(out).includes('mira'));
  assert.equal(out[1]!.requests, 0);
  assert.deepEqual(out[1]!.unauthorized, { b: 2 });
  assert.deepEqual(m.cleanOutcomeRows(undefined), []);
});

test('fetchGatewayOutcomes calls GET /admin/outcomes with the admin bearer and since; 404 and errors throw', async () => {
  const m = await mP; const dash = await dashP; void dash;
  let seen: { url: string; auth: string } | null = null;
  const ok = (async (url: string, init: RequestInit) => { seen = { url, auth: (init.headers as Record<string, string>).Authorization! }; return new Response(JSON.stringify({ rows: [row()] }), { status: 200 }); }) as unknown as typeof fetch;
  const rows = await m.fetchGatewayOutcomes('2026-12-23', ok);
  assert.equal(rows.length, 1);
  assert.match(seen!.url, /\/admin\/outcomes\?since=2026-12-23$/);
  assert.equal(seen!.auth, 'Bearer admin-secret');
  await assert.rejects(m.fetchGatewayOutcomes('2026-12-23', (async () => new Response('', { status: 404 })) as unknown as typeof fetch), /older gateway/);
  await assert.rejects(m.fetchGatewayOutcomes('2026-12-23', (async () => new Response('', { status: 500 })) as unknown as typeof fetch), /HTTP 500/);
});

test('drainKeyOutcomes pulls yesterday+today and upserts absolute counts; failures return -1 and never throw', async () => {
  const m = await mP; const dash = await dashP; void dash;
  const now = new Date('2026-12-24T12:00:00Z');
  let since = '', written: unknown[] = [];
  const n = await m.drainKeyOutcomes({ now: () => now, fetchRows: async (s) => { since = s; return [row()] as any; }, upsert: async (r) => { written = r; } });
  assert.equal(n, 1);
  assert.equal(since, '2026-12-23');
  assert.equal((written[0] as any).updated_at, now.toISOString());
  assert.equal((written[0] as any).requests, 10);
  assert.equal(await m.drainKeyOutcomes({ now: () => now, fetchRows: async () => [], upsert: async () => { throw new Error('not called'); } }), 0);
  assert.equal(await m.drainKeyOutcomes({ now: () => now, fetchRows: async () => { throw new Error('gateway down'); }, upsert: async () => {} }), -1);
  assert.equal(await m.drainKeyOutcomes({ now: () => now, fetchRows: async () => [row()] as any, upsert: async () => { throw new Error('no table'); } }), -1);
});

test('foldOutcomes sums rows, merges reasons, routes, engines and the histogram (p50/p95)', async () => {
  const m = await mP; const dash = await dashP; void dash;
  const t = m.foldOutcomes([row(), row({ day: '2026-12-23', route: 'WS /tts', engine: 'live', requests: 10, status_2xx: 9, status_4xx: 0, status_5xx: 1, unauthorized: { invalid_api_key: 2, http_401: 1 }, payment_required: {}, latency_hist: hist({ 17: 10 }), last_at: '2026-12-23T09:00:00Z' })] as any);
  assert.deepEqual([t.requests, t.status2xx, t.status4xx, t.status5xx, t.days], [20, 17, 2, 1, 2]);
  assert.deepEqual(t.unauthorized, { invalid_api_key: 3, http_401: 1 });
  assert.deepEqual(t.paymentRequired, { quota_exceeded: 1 });
  assert.deepEqual(t.routes, { 'POST /v1/audio/speech': 10, 'WS /tts': 10 });
  assert.deepEqual(t.engines, { studio: 10, live: 10 });
  assert.equal(t.p50Ms, 300); // 9 at <=100 ms, 1 at <=300 ms, 10 at <=10 s: the 10th of 20 is in the 300 ms bucket
  assert.equal(t.p95Ms, 10000);
  assert.equal(t.lastAt, '2026-12-24T10:00:00.000Z');
  assert.equal(m.percentileOf([], 0.5), null);
});

test('admin dashboard: keyOutcomes lists counted accounts only, test aliases and excluded accounts fold into otherKeys', async () => {
  const m = await mP; const dash = await dashP; void dash;
  const now = new Date('2026-12-24T12:00:00Z');
  const users = [{ id: 'u1', email: 'dev@example.com', created_at: '2026-12-01T00:00:00Z' }, { id: 'me', email: 'me@example.com', created_at: '2026-12-01T00:00:00Z' }, { id: 't', email: 'puzzleverseai+w43test@gmail.com', created_at: '2026-12-01T00:00:00Z' }];
  const keys = [{ user_id: 'u1', gateway_key_id: 'k1', created_at: '2026-12-02T00:00:00Z', revoked_at: null }, { user_id: 'me', gateway_key_id: 'k2', created_at: '2026-12-02T00:00:00Z', revoked_at: null }, { user_id: 't', gateway_key_id: 'k3', created_at: '2026-12-02T00:00:00Z', revoked_at: null }];
  const rows = [row(), row({ key_id: 'k2' }), row({ key_id: 'k3' }), row({ key_id: 'unattributed', requests: 3, status_2xx: 0, status_4xx: 3 }), row({ day: '2026-11-01' }), row({ key_id: 'internal-key' })] as any;
  const deps = {
    now: () => now, listUsers: async () => users, listKeys: async () => keys, listUsage: async () => [], listFreeCredits: async () => [], listBilling: async () => [],
    listRecentStt: async () => [], firstUsageDay: async () => null, probes: async () => [], listKeyOutcomes: async () => rows,
  };
  const d = await dash.buildDashboard(deps as any, { range: '7d', excludeEmails: dash.parseExcludeEmails('me@example.com') });
  assert.ok(d.keyOutcomes.ok);
  if (!d.keyOutcomes.ok) return;
  assert.deepEqual(d.keyOutcomes.data.keys.map((k) => [k.keyId, k.email, k.requests]), [['k1', 'dev@example.com', 10]]); // 2026-11-01 is outside 7d
  assert.equal(d.keyOutcomes.data.unattributed!.status4xx, 3);
  assert.deepEqual(d.keyOutcomes.data.otherKeys, { keys: 3, requests: 30 });
  // No reader: the section says so, the rest of the page still builds.
  const e = await dash.buildDashboard({ ...deps, listKeyOutcomes: undefined } as any, { range: '7d', excludeEmails: new Set() });
  assert.equal(e.keyOutcomes.ok, false);
  assert.ok(e.totals.ok);
});

test('migration 046: RLS on, service_role-only policy, anon/authenticated revoked, no text/ip/body columns', async () => {
  const m = await mP; const dash = await dashP; void dash;
  const dir = join(dirname(fileURLToPath(import.meta.url)), '../../supabase/migrations');
  const sql = readFileSync(join(dir, '046_api_key_daily_outcomes.sql'), 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS api_key_daily_outcomes/);
  assert.match(sql, /PRIMARY KEY \(day, key_id, route, engine\)/);
  assert.match(sql, /ALTER TABLE api_key_daily_outcomes ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /CREATE POLICY[^;]*ON api_key_daily_outcomes[^;]*TO service_role/);
  assert.match(sql, /REVOKE ALL ON api_key_daily_outcomes FROM anon, authenticated/);
  assert.doesNotMatch(sql, /TO (anon|authenticated|public)/i);
  const cols = sql.slice(sql.indexOf('CREATE TABLE'), sql.indexOf('PRIMARY KEY'));
  assert.doesNotMatch(cols, /\b(text_|body|ip_|ip |voice|email|raw_key)\b/i);
});
