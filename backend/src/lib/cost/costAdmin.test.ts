import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createCostAdminRouter } from '../../routes/costAdmin.js';
import { CostGuard } from './guard.js';
import { MemoryCostStore } from './store.js';

const KEY = 'k'.repeat(24);
async function serve(env: Record<string, string>, store: MemoryCostStore) {
  const app = express();
  app.use('/api/admin/cost', createCostAdminRouter({ env: env as NodeJS.ProcessEnv, store: () => store, now: () => Date.parse('2026-11-30T10:00:00Z') }));
  const srv = app.listen(0);
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/admin/cost`;
  return { base, close: () => srv.close() };
}

test('requires the admin key; the legacy default key and a missing key both answer 401', async () => {
  const s = await serve({ ADMIN_API_KEY: KEY }, new MemoryCostStore());
  try {
    assert.equal((await fetch(s.base)).status, 401);
    assert.equal((await fetch(s.base, { headers: { 'x-admin-key': 'nope' } })).status, 401);
    assert.equal((await fetch(s.base, { headers: { 'x-admin-key': KEY } })).status, 200);
  } finally { s.close(); }
  const s2 = await serve({ ADMIN_API_KEY: 'listenai-admin-key-change-me' }, new MemoryCostStore());
  try { assert.equal((await fetch(s2.base, { headers: { 'x-admin-key': 'listenai-admin-key-change-me' } })).status, 401); } finally { s2.close(); }
  const s3 = await serve({}, new MemoryCostStore());
  try { assert.equal((await fetch(s3.base, { headers: { 'x-admin-key': 'anything-at-all-here-0000' } })).status, 401); } finally { s3.close(); }
});

test('reports per-feature spend, caps, modes, would-deny counts and hashed top callers', async () => {
  const store = new MemoryCostStore();
  const guard = new CostGuard({ env: { COST_GUARD_MODE_EXTRACT_LLM: 'report' } as NodeJS.ProcessEnv, now: () => Date.parse('2026-11-30T10:00:00Z'), store: () => store, log: () => undefined });
  for (let i = 0; i < 4; i++) await guard.admit({ feature: 'extract_llm', who: { kind: 'anon', id: '' }, ip: '203.0.113.5' }); // anonymous allowance is 3: one would-deny
  await new Promise((r) => setImmediate(r));
  const s = await serve({ ADMIN_API_KEY: KEY }, store);
  try {
    const body = await (await fetch(s.base, { headers: { 'x-admin-key': KEY } })).json() as any;
    assert.equal(body.day, '2026-11-30');
    const f = body.features.find((x: any) => x.feature === 'extract_llm');
    assert.equal(f.bookedUsd, 0.2);
    assert.equal(f.mode, 'report');
    assert.equal(f.wouldDeny.identity_daily, 1);
    assert.equal(f.topCallers.length, 1);
    assert.equal(f.topCallers[0].n, 4);
    assert.equal(body.global.bookedUsd, 0.2);
    assert.ok(!JSON.stringify(body).includes('203.0.113.5'));
  } finally { s.close(); }
});

test('answers 503 (not an empty report) when the counters cannot be read', async () => {
  const store = new MemoryCostStore(); store.failing = true;
  const s = await serve({ ADMIN_API_KEY: KEY }, store);
  try { assert.equal((await fetch(s.base, { headers: { 'x-admin-key': KEY } })).status, 503); } finally { s.close(); }
});
