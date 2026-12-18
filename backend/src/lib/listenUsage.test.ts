// npm test (node:test via tsx). Daily Android listening totals: counting, storing, posting.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { TtsQuota, installBucket } from './ttsQuota.js';
import { ListenUsage, countListening, listenUserId, listenOutcome, pushListenTotals, refusalReason, type ListenDeps, type ListenRow } from './listenUsage.js';

const DAY = Date.UTC(2026, 10, 26, 12);
const quiet = () => {};
const settle = () => new Promise((r) => setTimeout(r, 50));

test('outcomes: granted, refused (quota, rate limit, breaker), failed', () => {
  assert.equal(listenOutcome(200), 'ok');
  for (const s of [400, 402, 429, 503]) assert.equal(listenOutcome(s), 'refused');
  for (const s of [500, 502]) assert.equal(listenOutcome(s), 'failed');
});

test('counts are grouped per day and hashed install; a request without an id shares one row', async () => {
  const u = new ListenUsage(() => DAY);
  u.record('ok', 'id:aaaa'); u.record('ok', 'id:aaaa'); u.record('ok', 'id:bbbb');
  u.record('ok', 'ip:cccc'); u.record('ok', null);
  u.record('refused', 'id:aaaa'); u.record('failed', null);
  const stored: ListenRow[] = [];
  assert.equal(await u.flush({ add: async (r) => { stored.push(...r); } }), true);
  const by = Object.fromEntries(stored.map((r) => [`${r.bucket}|${r.reason}`, [r.ok, r.refused, r.failed]]));
  assert.deepEqual(by, { 'id:aaaa|': [2, 0, 0], 'id:bbbb|': [1, 0, 0], 'anon|': [2, 0, 0], 'id:aaaa|-': [0, 1, 0], 'anon|-': [0, 0, 1] });
  assert.ok(!JSON.stringify(stored).includes('ip:'), 'no address bucket is stored');
  assert.equal(u.size(), 0);
});

test('a failed write keeps the counts and adds them to the next one', async () => {
  const u = new ListenUsage(() => DAY);
  u.record('ok', 'id:aaaa');
  assert.equal(await u.flush({ add: async () => { throw new Error('down'); } }, quiet), false);
  u.record('ok', 'id:aaaa');
  await settle(); // 'finish' can fire just after the client has its answer
  let got: ListenRow[] = [];
  await u.flush({ add: async (r) => { got = r; } });
  assert.deepEqual(got, [{ day: '2026-11-26', bucket: 'id:aaaa', reason: '', user_id: '', ok: 2, refused: 0, failed: 0 }]);
});

test('push stores first, then posts yesterday and today, zeros included; one bad day does not stop the other', async () => {
  const calls: string[] = [];
  const posts: Array<[string, Array<{ metric: string; value: number }>]> = [];
  const deps: ListenDeps = {
    now: () => new Date(DAY),
    add: async () => { calls.push('add'); },
    totals: async (day) => {
      calls.push(`totals ${day}`);
      if (day === '2026-11-25') throw new Error('nope');
      return { ok: 3, installs: 2, no_install_id: 1, refused: 4, failed: 0 };
    },
    post: async (day, items) => { posts.push([day, items]); },
  };
  const u = new ListenUsage(() => DAY);
  u.record('ok', 'id:aaaa');
  assert.deepEqual(await pushListenTotals(deps, u, quiet), ['2026-11-26']);
  assert.deepEqual(calls, ['add', 'totals 2026-11-25', 'totals 2026-11-26']);
  assert.deepEqual(posts[0][1].map((i) => [i.metric, i.value]), [
    ['listen.authorize_ok', 3], ['listen.installs', 2], ['listen.authorize_no_install_id', 1], ['listen.authorize_refused', 4], ['listen.authorize_failed', 0],
  ]);
  // the reporter accepts only these characters in a metric name, and treats an api. prefix as API usage
  for (const i of posts[0][1]) assert.match(i.metric, /^listen\.[a-z_]+$/);
});

test('the middleware counts what the authorize route and the limiters before it answered, and nothing else', async () => {
  const u = new ListenUsage(() => DAY);
  const app = express();
  app.use('/api/realtime-tts', countListening(u), (req, res) => {
    if (req.query.s === '429') { res.status(429).end(); return; }
    res.locals.listenBucket = 'id:zzzz';
    res.status(200).json({});
  });
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/realtime-tts`;
    await fetch(`${base}/authorize`, { method: 'POST' });
    await fetch(`${base}/authorize?s=429`, { method: 'POST' });
    await fetch(`${base}/authorize`, { method: 'GET' });
    await fetch(`${base}/other`, { method: 'POST' });
  } finally {
    server.close();
  }
  await settle(); // 'finish' can fire just after the client has its answer
  let got: ListenRow[] = [];
  await u.flush({ add: async (r) => { got = r; } });
  assert.deepEqual(got.map((r) => [r.bucket, r.reason, r.ok, r.refused]).sort(), [['anon', '429', 0, 1], ['id:zzzz', '', 1, 0]]);
});

test('refusal reason: status plus the cleaned error code, bounded for the bucket column', () => {
  assert.equal(refusalReason(402, 'FREE_LIMIT_REACHED'), '402_free_limit_reached');
  assert.equal(refusalReason(502, 'realtime-tts gateway unreachable'), '502_realtime_tts_gateway_unreachable');
  assert.equal(refusalReason(429, undefined), '429');
  assert.equal(refusalReason(400, { nested: true }), '400');
  const long = refusalReason(503, 'X'.repeat(80));
  assert.ok(long.length <= 36 && /^[a-z0-9_]+$/.test(long));
  assert.ok(('r:' + long).length <= 40);
});

test('refused and failed requests are stored per reason; without an install id they are anon', async () => {
  const u = new ListenUsage(() => DAY);
  const app = express();
  app.use('/api/realtime-tts', countListening(u), (req, res) => {
    const s = String(req.query.s ?? '200');
    if (s === '402') { res.status(402).json({ error: 'FREE_LIMIT_REACHED', message: 'x' }); return; }
    if (s === '429') { res.status(429).send({ error: 'RATE_LIMITED', message: 'slow down' }); return; }
    if (s === '502') { res.status(502).json({ error: 'realtime-tts authorize failed' }); return; }
    res.locals.listenBucket = 'id:zzzz';
    res.status(200).json({ token: 't', url: 'u' });
  });
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/realtime-tts/authorize`;
    for (const s of ['200', '402', '402', '429', '502']) await fetch(`${base}?s=${s}`, { method: 'POST' });
  } finally {
    server.close();
  }
  await settle(); // 'finish' can fire just after the client has its answer
  let got: ListenRow[] = [];
  await u.flush({ add: async (r) => { got = r; } });
  assert.deepEqual(got.map((r) => [r.bucket, r.reason, r.ok, r.refused, r.failed]).sort(), [
    ['anon', '402_free_limit_reached', 0, 2, 0],
    ['anon', '429_rate_limited', 0, 1, 0],
    ['anon', '502_realtime_tts_authorize_failed', 0, 0, 1],
    ['id:zzzz', '', 1, 0, 0],
  ]);
});

test('every row names the install from X-Install-Id, granted, refused (free limit, rate limit) or failed alike', async () => {
  const u = new ListenUsage(() => DAY);
  const app = express();
  // The route below clears listenBucket on a refusal, as the free-limit branch of routes/realtimeTts.ts does; the header still counts.
  app.use('/api/realtime-tts', countListening(u), (req, res) => {
    const s = String(req.query.s ?? '200');
    if (s === '402') { res.locals.listenBucket = undefined; res.status(402).json({ error: 'FREE_LIMIT_REACHED' }); return; }
    if (s === '429') { res.status(429).json({ error: 'RATE_LIMITED' }); return; }
    if (s === '502') { res.status(502).json({ error: 'realtime-tts authorize failed' }); return; }
    res.locals.listenBucket = 'ip:should-not-win';
    res.status(200).json({ token: 't', url: 'u' });
  });
  const server = app.listen(0);
  const A = '0b6f3a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
  const B = '9f8e7d6c-5b4a-4321-8fed-cba987654321';
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/realtime-tts/authorize`;
    for (const [s, id] of [['200', A], ['200', A], ['402', A], ['429', A], ['502', A], ['200', B], ['200', 'not-a-uuid'], ['402', undefined]] as const) {
      await fetch(`${base}?s=${s}`, { method: 'POST', headers: id ? { 'X-Install-Id': id } : {} });
    }
  } finally {
    server.close();
  }
  await settle(); // 'finish' can fire just after the client has its answer
  let got: ListenRow[] = [];
  await u.flush({ add: async (r) => { got = r; } });
  const a = installBucket(A)!;
  const b = installBucket(B.toUpperCase())!; // the header is case-insensitive, like the quota
  assert.match(a, /^id:[0-9a-f]{16}$/);
  assert.ok(!JSON.stringify(got).includes(A) && !JSON.stringify(got).includes(B), 'the raw install id is never stored');
  assert.deepEqual(got.map((r) => [r.bucket, r.reason, r.ok, r.refused, r.failed]).sort(), [
    [a, '', 2, 0, 0],
    [a, '402_free_limit_reached', 0, 1, 0],
    [a, '429_rate_limited', 0, 1, 0],
    [a, '502_realtime_tts_authorize_failed', 0, 0, 1],
    [b, '', 1, 0, 0],
    ['anon', '', 1, 0, 0],
    ['anon', '402_free_limit_reached', 0, 1, 0],
  ].sort());
  for (const r of got) assert.ok(r.bucket.length <= 40 && r.reason.length <= 40);
});

test('the listening bucket is the quota bucket for the same install', () => {
  const q = new TtsQuota({ env: {}, log: () => {} });
  const id = '0b6f3a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
  const d = q.admit(id, '203.0.113.9');
  assert.ok(d.ok);
  assert.equal(installBucket(id, {}), d.bucket);
  assert.equal(installBucket(undefined), null);
  assert.equal(installBucket('00000000-0000-0000-0000-000000000000'), null);
});

test('a signed-in caller: rows carry the verified account id the route set; not signed in or malformed: ""', async () => {
  const U = '3f2a9c1e-7b4d-4e8a-9c0f-1a2b3c4d5e6f';
  const u = new ListenUsage(() => DAY);
  const app = express();
  app.use('/api/realtime-tts', countListening(u), (req, res) => {
    const who = String(req.query.who ?? '');
    if (who === 'user') res.locals.listenUserId = U.toUpperCase();
    if (who === 'junk') res.locals.listenUserId = 'not-a-uuid';
    if (req.query.s === '402') { res.status(402).json({ error: 'FREE_LIMIT_REACHED' }); return; }
    res.status(200).json({ token: 't', url: 'u' });
  });
  const server = app.listen(0);
  const A = '0b6f3a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/realtime-tts/authorize`;
    for (const q of ['who=user', 'who=user', 'who=user&s=402', '', 'who=junk']) {
      await fetch(`${base}?${q}`, { method: 'POST', headers: { 'X-Install-Id': A } });
    }
  } finally {
    server.close();
  }
  await settle(); // 'finish' can fire just after the client has its answer
  let got: ListenRow[] = [];
  await u.flush({ add: async (r) => { got = r; } });
  const a = installBucket(A)!;
  assert.deepEqual(got.map((r) => [r.bucket, r.reason, r.user_id, r.ok, r.refused]).sort(), [
    [a, '', '', 2, 0],
    [a, '', U, 2, 0],
    [a, '402_free_limit_reached', U, 0, 1],
  ].sort());
});

test('listenUserId keeps only a lowercase UUID', () => {
  assert.equal(listenUserId('3F2A9C1E-7B4D-4E8A-9C0F-1A2B3C4D5E6F'), '3f2a9c1e-7b4d-4e8a-9c0f-1a2b3c4d5e6f');
  for (const v of [undefined, null, '', 'abc', 42, {}, '3f2a9c1e-7b4d-4e8a-9c0f-1a2b3c4d5e6fX']) assert.equal(listenUserId(v), '');
});
