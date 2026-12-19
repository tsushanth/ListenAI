// Run: npm test. POST /api/webhooks/revenuecat: auth, body handling, repeat deliveries, store failure -> retry.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import type { AddressInfo } from 'node:net';

process.env.SUPABASE_URL ??= 'http://localhost:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test';
process.env.SUPABASE_JWT_SECRET ??= 'test';
process.env.NODE_ENV = 'test';

import type { ApplyRecord } from '../lib/revenuecat/events.js';
import type { ApplyResult } from '../lib/revenuecat/store.js';

const SECRET = 'rc-test-secret-value';
const TS = Date.parse('2026-12-18T12:00:00Z');

/** An in-memory model of apply_revenuecat_event: event-id ledger + newest-event-wins state + monotonic ever_paid. */
function memStore(fail = false) {
  const ledger = new Set<string>();
  const rows = new Map<string, { status?: string; ever_paid: boolean; ts: number }>();
  const applied: ApplyRecord[] = [];
  return {
    rows, applied,
    async apply(r: ApplyRecord): Promise<ApplyResult> {
      if (fail) throw new Error('db down');
      if (ledger.has(r.event_id)) return 'duplicate';
      ledger.add(r.event_id);
      applied.push(r);
      if (r.log_only || !r.app_user_id) return 'logged';
      const cur = rows.get(r.app_user_id);
      if (!cur) { rows.set(r.app_user_id, { status: r.state.status ?? 'active', ever_paid: r.paid, ts: r.event_ts_ms }); return 'applied'; }
      cur.ever_paid ||= r.paid;
      if (r.event_ts_ms < cur.ts) return 'stale';
      if (r.state.status) cur.status = r.state.status;
      cur.ts = r.event_ts_ms;
      return 'applied';
    },
  };
}

async function post(store: ReturnType<typeof memStore>, body: unknown, auth?: string, secret: string | null = SECRET) {
  const { createRevenueCatWebhookRouter } = await import('./revenuecatWebhook.js');
  const app = express();
  app.use('/api/webhooks', express.raw({ type: 'application/json' }), createRevenueCatWebhookRouter({ store, secret: () => secret ?? undefined, config: () => ({ acceptSandbox: false }) }));
  const server = http.createServer(app).listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    const r = await fetch(`http://127.0.0.1:${port}/api/webhooks/revenuecat`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() as any };
  } finally { server.close(); }
}

const event = (o: Record<string, unknown> = {}) => ({ api_version: '1.0', event: {
  id: 'e1', type: 'INITIAL_PURCHASE', app_user_id: '$RCAnonymousID:abc', event_timestamp_ms: TS, expiration_at_ms: TS + 86400_000 * 30,
  product_id: 'readaloud_pro_monthly', period_type: 'NORMAL', environment: 'PRODUCTION', store: 'PLAY_STORE', price: 4.99, ...o,
} });

test('auth: 503 while the secret is unset, 401 on a wrong or missing header, Bearer prefix accepted', async () => {
  const s = memStore();
  assert.equal((await post(s, event(), SECRET, null)).status, 503);
  assert.equal((await post(s, event())).status, 401);
  assert.equal((await post(s, event(), 'wrong')).status, 401);
  assert.equal((await post(s, event(), `Bearer ${SECRET}`)).status, 200);
});

test('TEST event lands in the ledger only', async () => {
  const s = memStore();
  const r = await post(s, event({ id: 'test-1', type: 'TEST' }), SECRET);
  assert.equal(r.status, 200);
  assert.equal(r.body.result, 'logged');
  assert.equal(s.applied.length, 1);
  assert.equal(s.rows.size, 0);
});

test('repeat delivery is harmless; an older event arriving late does not overwrite newer state, but paid sticks', async () => {
  const s = memStore();
  assert.equal((await post(s, event({ id: 'buy', period_type: 'TRIAL', price: 0 }), SECRET)).body.result, 'applied');
  assert.equal((await post(s, event({ id: 'buy', period_type: 'TRIAL', price: 0 }), SECRET)).body.result, 'duplicate');
  assert.equal((await post(s, event({ id: 'exp', type: 'EXPIRATION', event_timestamp_ms: TS + 2000 }), SECRET)).body.result, 'applied');
  assert.equal((await post(s, event({ id: 'ren', type: 'RENEWAL', event_timestamp_ms: TS + 1000 }), SECRET)).body.result, 'stale');
  const row = s.rows.get('$RCAnonymousID:abc')!;
  assert.equal(row.status, 'expired');
  assert.equal(row.ever_paid, true);
});

test('bad bodies: 400; store failure: 500 so RevenueCat retries', async () => {
  assert.equal((await post(memStore(), '{not json', SECRET)).status, 400);
  assert.equal((await post(memStore(), { nope: 1 }, SECRET)).status, 400);
  assert.equal((await post(memStore(), event({ id: undefined }), SECRET)).status, 400);
  assert.equal((await post(memStore(true), event(), SECRET)).status, 500);
});
