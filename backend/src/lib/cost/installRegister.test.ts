import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createInstallRouter } from '../../routes/installRegister.js';
import { CostGuard } from './guard.js';
import { MemoryCostStore } from './store.js';
import { verifyInstallToken } from './installToken.js';

const SECRET = 's'.repeat(40);
function boot(env: Record<string, string>) {
  const store = new MemoryCostStore();
  const e = env as NodeJS.ProcessEnv;
  const guard = new CostGuard({ env: e, store: () => store, log: () => undefined });
  const app = express();
  app.use('/api/install', createInstallRouter(guard, e));
  const server = app.listen(0);
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/install`, close: () => server.close(), store };
}
const reg = (base: string, headers: Record<string, string> = {}) => fetch(`${base}/register`, { method: 'POST', headers });

test('without INSTALL_TOKEN_SECRET the route answers 404 not_enabled and books nothing', async () => {
  const { base, close, store } = boot({});
  try {
    const r = await reg(base);
    assert.equal(r.status, 404);
    assert.deepEqual(await r.json(), { error: 'not_enabled' });
    assert.equal(store.calls, 0);
  } finally { close(); }
});

test('with a secret it issues a token that verifies and differs per call', async () => {
  const env = { INSTALL_TOKEN_SECRET: SECRET };
  const { base, close } = boot(env);
  try {
    const a = (await (await reg(base)).json()) as { installToken: string };
    const b = (await (await reg(base)).json()) as { installToken: string };
    assert.ok(verifyInstallToken(a.installToken, env as NodeJS.ProcessEnv));
    assert.notEqual(a.installToken, b.installToken);
  } finally { close(); }
});

test('enforce: one address can mint only so many identities per hour (429 with Retry-After); another address is unaffected', async () => {
  const { base, close } = boot({ INSTALL_TOKEN_SECRET: SECRET, COST_GUARD_MODE: 'enforce', COST_INSTALL_ISSUE_ADDR_HOURLY: '3', FLY_APP_NAME: 'x' });
  try {
    for (let i = 0; i < 3; i++) assert.equal((await reg(base, { 'fly-client-ip': '203.0.113.1' })).status, 201);
    const r = await reg(base, { 'fly-client-ip': '203.0.113.1' });
    assert.equal(r.status, 429);
    assert.ok(Number(r.headers.get('retry-after')) >= 1);
    assert.equal((await reg(base, { 'fly-client-ip': '203.0.113.2' })).status, 201);
  } finally { close(); }
});

test('report (default): the issuing caps count but never refuse', async () => {
  const { base, close } = boot({ INSTALL_TOKEN_SECRET: SECRET, COST_INSTALL_ISSUE_ADDR_HOURLY: '1' });
  try { for (let i = 0; i < 5; i++) assert.equal((await reg(base)).status, 201); } finally { close(); }
});
