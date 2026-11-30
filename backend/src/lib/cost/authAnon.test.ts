// requireAuth and the shared anonymous user. Tests that fail on the code before this change are marked BEFORE.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import * as jose from 'jose';

process.env.SUPABASE_URL ??= 'http://localhost:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test';
process.env.SUPABASE_JWT_SECRET ??= 'test-jwt-secret-for-unit-tests-0123456789';
process.env.NODE_ENV = 'production'; // the real setting; dev bypass tests change it per test

const modP = import('../../middleware/auth.js');

async function token(sub = 'user-1234'): Promise<string> {
  return new jose.SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(sub).setIssuer(`${process.env.SUPABASE_URL}/auth/v1`)
    .setAudience('authenticated').setExpirationTime('1h').sign(new TextEncoder().encode(process.env.SUPABASE_JWT_SECRET!));
}

async function boot() {
  const { requireAuth } = await modP;
  const app = express();
  const who = (req: any, res: any) => res.json({ user: req.user.id });
  app.use('/api/tts', requireAuth, who);
  app.use('/api/extract', requireAuth, who);
  app.use('/api/tts-api-keys', requireAuth, who);
  app.use('/api/realtime-tts', requireAuth, who);
  app.get('/api/tts/job/:id', requireAuth, who);
  const server = app.listen(0);
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}
const DEFAULT = '00000000-0000-0000-0000-000000000001';

async function withEnv<T>(env: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) { saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return await fn(); } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}

test('default (report): no token, an empty Bearer and a garbage token still get the shared user, as before', async () => {
  const { base, close } = await boot();
  try {
    for (const h of [{}, { authorization: 'Bearer ' }, { authorization: 'Bearer garbage' }, { authorization: 'Basic abc' }]) {
      const r = await fetch(`${base}/api/tts`, { headers: h });
      assert.equal(r.status, 200);
      assert.equal(((await r.json()) as any).user, DEFAULT);
    }
  } finally { close(); }
});

test('a valid token is the user, in every mode', async () => {
  const { base, close } = await boot();
  try {
    const t = await token('user-abc');
    for (const mode of [undefined, 'enforce']) {
      await withEnv({ AUTH_ANON_MODE: mode }, async () => {
        const r = await fetch(`${base}/api/tts`, { headers: { authorization: `Bearer ${t}` } });
        assert.equal(((await r.json()) as any).user, 'user-abc');
      });
    }
  } finally { close(); }
});

test('report mode counts every fallback by route and reason, readable through getAnonAuthStats', async () => {
  const mod = await modP;
  mod.__resetAnonAuthStatsForTests();
  const { base, close } = await boot();
  try {
    await fetch(`${base}/api/tts`); await fetch(`${base}/api/tts`);
    await fetch(`${base}/api/extract`, { headers: { authorization: 'Bearer nope' } });
    await fetch(`${base}/api/tts/job/abc`);
    const stats = mod.getAnonAuthStats();
    assert.deepEqual(stats.find((s) => s.route === '/api/tts' && s.reason === 'no_token')?.count, 3);
    assert.deepEqual(stats.find((s) => s.route === '/api/extract' && s.reason === 'invalid_token')?.count, 1);
    assert.equal(stats.find((s) => s.route === '/api/extract')?.allowedInEnforce, false);
    assert.equal(stats.find((s) => s.route === '/api/realtime-tts'), undefined);
  } finally { close(); }
});

test('BEFORE: enforce answers 401 on a billable route for a caller with no or a bad token (the old code gave them the unlimited shared user)', () => withEnv({ AUTH_ANON_MODE: 'enforce' }, async () => {
  const { base, close } = await boot();
  try {
    const none = await fetch(`${base}/api/tts`);
    assert.equal(none.status, 401);
    assert.equal(((await none.json()) as any).error, 'AUTH_REQUIRED');
    const bad = await fetch(`${base}/api/extract`, { headers: { authorization: 'Bearer garbage' } });
    assert.equal(bad.status, 401);
    assert.equal(((await bad.json()) as any).error, 'INVALID_TOKEN');
    assert.equal((await fetch(`${base}/api/tts/job/abc`)).status, 401); // the job routes mounted with app.get too
    assert.equal((await fetch(`${base}/api/tts`, { headers: { authorization: 'Bearer ' } })).status, 401);
  } finally { close(); }
}));

test('enforce: routes in AUTH_ANON_ALLOW (default /api/realtime-tts) still take anonymous callers, and only those', () => withEnv({ AUTH_ANON_MODE: 'enforce' }, async () => {
  const { base, close } = await boot();
  try {
    const r = await fetch(`${base}/api/realtime-tts`, { headers: { authorization: 'Bearer ' } });
    assert.equal(r.status, 200);
    assert.equal(((await r.json()) as any).user, DEFAULT);
    await withEnv({ AUTH_ANON_ALLOW: '/api/extract, /api/realtime-tts' }, async () => {
      assert.equal((await fetch(`${base}/api/extract`)).status, 200);
      assert.equal((await fetch(`${base}/api/tts`)).status, 401);
    });
    await withEnv({ AUTH_ANON_ALLOW: '' }, async () => { assert.equal((await fetch(`${base}/api/realtime-tts`)).status, 401); });
  } finally { close(); }
}));

test('a typo in AUTH_ANON_MODE means enforce, never report', async () => {
  const { anonMode } = await modP;
  assert.equal(anonMode({} as NodeJS.ProcessEnv), 'report');
  assert.equal(anonMode({ AUTH_ANON_MODE: 'report' } as NodeJS.ProcessEnv), 'report');
  assert.equal(anonMode({ AUTH_ANON_MODE: 'enforce' } as NodeJS.ProcessEnv), 'enforce');
  assert.equal(anonMode({ AUTH_ANON_MODE: 'enforcee' } as NodeJS.ProcessEnv), 'enforce');
  assert.equal(anonMode({ AUTH_ANON_MODE: 'off' } as NodeJS.ProcessEnv), 'enforce');
});

test('BEFORE: an unset NODE_ENV no longer switches authentication off (any token used to become a dev user)', () => withEnv({ NODE_ENV: undefined, SKIP_AUTH: undefined }, async () => {
  const { base, close } = await boot();
  try {
    const r = await fetch(`${base}/api/tts`, { headers: { authorization: 'Bearer anything-at-all' } });
    assert.equal(((await r.json()) as any).user, DEFAULT); // treated as an invalid token, not as the dev user
  } finally { close(); }
}));

test('the development bypass still works when NODE_ENV is explicitly development or test; SKIP_AUTH is ignored in production', async () => {
  const { base, close } = await boot();
  try {
    for (const env of ['development', 'test']) {
      await withEnv({ NODE_ENV: env }, async () => {
        const r = await fetch(`${base}/api/tts`, { headers: { authorization: 'Bearer anything' } });
        assert.equal(((await r.json()) as any).user, '00000000-0000-0000-0000-000000000002');
      });
    }
    await withEnv({ NODE_ENV: 'production', SKIP_AUTH: 'true' }, async () => {
      const r = await fetch(`${base}/api/tts`, { headers: { authorization: 'Bearer anything' } });
      assert.equal(((await r.json()) as any).user, DEFAULT);
    });
  } finally { close(); }
});

test('the fallback log line carries the route and reason, never the token', async () => {
  const { authLogger } = await import('../logger.js');
  const lines: string[] = [];
  const orig = authLogger.warn.bind(authLogger);
  (authLogger as any).warn = (...a: unknown[]) => { lines.push(JSON.stringify(a)); };
  const { base, close } = await boot();
  try {
    await fetch(`${base}/api/extract`, { headers: { authorization: 'Bearer SECRETTOKENVALUE' } });
    const l = lines.join('\n');
    assert.match(l, /auth_anon_fallback/);
    assert.match(l, /\/api\/extract/);
    assert.ok(!l.includes('SECRETTOKENVALUE'));
  } finally { (authLogger as any).warn = orig; close(); }
});

test('an allow entry matches a whole path segment: allowing /api/tts does not allow /api/tts-api-keys', () => withEnv({ AUTH_ANON_MODE: 'enforce', AUTH_ANON_ALLOW: '/api/tts' }, async () => {
  const { base, close } = await boot();
  try {
    assert.equal((await fetch(`${base}/api/tts`)).status, 200);
    assert.equal((await fetch(`${base}/api/tts/job/abc`)).status, 200);
    assert.equal((await fetch(`${base}/api/tts-api-keys`)).status, 401);
  } finally { close(); }
}));
