// npm test (node:test via tsx), matching voiceStudioRouter.test.ts / voiceStudioApiKey.test.ts's
// pattern: boot a real express server with app.listen(0) and hit it over the network with fetch,
// rather than vitest+supertest (not dependencies of this package).
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createRealtimeTtsRouter } from './realtimeTts.js';
import { TtsQuota, type QuotaOptions } from '../lib/ttsQuota.js';
import { FreeLimit } from '../lib/freeLimit.js';

const REAL_FETCH = global.fetch;

function stubFetch(impl: typeof fetch) {
  (global as unknown as { fetch: typeof fetch }).fetch = impl;
}

function restoreFetch() {
  (global as unknown as { fetch: typeof fetch }).fetch = REAL_FETCH;
}

// Each boot gets a fresh quota so tests do not share counters.
// The free limit is off unless a test passes one, so the quota tests below keep measuring the quota alone.
async function boot(opts: QuotaOptions = {}, freeLimit: FreeLimit = new FreeLimit({ FREE_DAILY_SESSIONS: '0' })) {
  const app = express();
  app.use(express.json());
  app.use('/api/realtime-tts', createRealtimeTtsRouter(new TtsQuota({ log: () => {}, ...opts }), { freeLimit }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/realtime-tts`;
  return { base, close: () => server.close() };
}

test('POST /authorize forwards to the gateway and returns the token/url, never the raw key', async () => {
  process.env.REALTIME_TTS_API_KEY = 'test-dedicated-key';
  const calls: { url: string; options: RequestInit }[] = [];
  stubFetch((async (url: string, options: RequestInit) => {
    calls.push({ url: String(url), options });
    return {
      ok: true,
      status: 200,
      json: async () => ({ token: 'session-token-abc', url: 'wss://piper-tts-sjc.fly.dev/tts' }),
      text: async () => '',
    } as Response;
  }) as typeof fetch);

  const { base, close } = await boot();
  try {
    // Use the saved real fetch for the test's own client request — global.fetch is stubbed above for the
    // route's own outbound call to the gateway, and both share the same global identifier.
    const res = await REAL_FETCH(`${base}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ engine: 'piper' }),
    });
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.deepEqual(body, { token: 'session-token-abc', url: 'wss://piper-tts-sjc.fly.dev/tts' });
    // The response the client actually receives must never contain the raw platform key.
    assert.ok(!JSON.stringify(body).includes('test-dedicated-key'));

    assert.equal(calls.length, 1);
    const sentBody = JSON.parse(calls[0].options.body as string);
    assert.equal(sentBody.key, 'test-dedicated-key');
    assert.equal(sentBody.engine, 'piper');
  } finally {
    close();
    restoreFetch();
    delete process.env.REALTIME_TTS_API_KEY;
  }
});

test('POST /authorize returns 502 (and never leaks the key) when the gateway call fails', async () => {
  process.env.REALTIME_TTS_API_KEY = 'test-dedicated-key';
  stubFetch((async () => ({
    ok: false,
    status: 401,
    text: async () => '{"error":"invalid or missing API key"}',
    json: async () => ({}),
  } as Response)) as typeof fetch);

  const { base, close } = await boot();
  try {
    const res = await REAL_FETCH(`${base}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ engine: 'piper' }),
    });
    const body = await res.text();

    assert.equal(res.status, 502);
    assert.ok(!body.includes('test-dedicated-key'));
  } finally {
    close();
    restoreFetch();
    delete process.env.REALTIME_TTS_API_KEY;
  }
});

test('POST /authorize returns 500 and never calls the gateway when the key is not configured', async () => {
  delete process.env.REALTIME_TTS_API_KEY;
  let fetchCalled = false;
  stubFetch((async () => {
    fetchCalled = true;
    throw new Error('should not be called');
  }) as typeof fetch);

  const { base, close } = await boot();
  try {
    const res = await REAL_FETCH(`${base}/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ engine: 'piper' }),
    });
    const body = await res.text();

    assert.equal(res.status, 500);
    assert.equal(fetchCalled, false);
    assert.ok(!body.includes('test-dedicated-key'));
  } finally {
    close();
    restoreFetch();
  }
});


test('POST /authorize with alignment:true forwards it and returns alignment:true plus the worker url the gateway gave', async () => {
  process.env.REALTIME_TTS_API_KEY = 'test-dedicated-key';
  const calls: { options: RequestInit }[] = [];
  stubFetch((async (_url: string, options: RequestInit) => {
    calls.push({ options });
    return { ok: true, status: 200, json: async () => ({ token: 't', url: 'wss://piper-align-sjc.fly.dev/tts', alignment: true }), text: async () => '' } as Response;
  }) as typeof fetch);
  const { base, close } = await boot();
  try {
    const res = await REAL_FETCH(`${base}/authorize`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ engine: 'piper', alignment: true }) });
    assert.deepEqual(await res.json(), { token: 't', url: 'wss://piper-align-sjc.fly.dev/tts', alignment: true });
    assert.equal(JSON.parse(calls[0].options.body as string).alignment, true);
  } finally { close(); restoreFetch(); }
});

test('POST /authorize with alignment:true against a gateway that does not support it returns alignment:false', async () => {
  process.env.REALTIME_TTS_API_KEY = 'test-dedicated-key';
  stubFetch((async () => ({ ok: true, status: 200, json: async () => ({ token: 't', url: 'wss://piper-tts-sjc.fly.dev/tts' }), text: async () => '' } as Response)) as typeof fetch);
  const { base, close } = await boot();
  try {
    const res = await REAL_FETCH(`${base}/authorize`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ alignment: true }) });
    assert.deepEqual(await res.json(), { token: 't', url: 'wss://piper-tts-sjc.fly.dev/tts', alignment: false });
  } finally { close(); restoreFetch(); }
});

test('POST /authorize: alignment is only forwarded for a literal true and is absent from the answer otherwise', async () => {
  process.env.REALTIME_TTS_API_KEY = 'test-dedicated-key';
  const bodies: string[] = [];
  stubFetch((async (_u: string, o: RequestInit) => { bodies.push(o.body as string); return { ok: true, status: 200, json: async () => ({ token: 't', url: 'u' }), text: async () => '' } as Response; }) as typeof fetch);
  const { base, close } = await boot();
  try {
    for (const v of ['true', 1, 'yes', undefined]) {
      const res = await REAL_FETCH(`${base}/authorize`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ alignment: v }) });
      assert.deepEqual(await res.json(), { token: 't', url: 'u' });
    }
    assert.ok(bodies.every((b) => !('alignment' in JSON.parse(b))));
  } finally { close(); restoreFetch(); }
});

// ---------------------------------------------------------------------------------------------------------------
// Per-install quota, per-minute limit, global breaker (lib/ttsQuota.ts). Same stubbed-gateway pattern as above.
// ---------------------------------------------------------------------------------------------------------------
const ID_A = '0b6f2c7e-4a51-4d0e-9a3b-6f1d2c3e4a5b';
const ID_B = '9c1d7a22-1f0e-4b7c-8d55-aa10b2c3d4e5';

function okGateway(calls?: { n: number }) {
  stubFetch((async () => {
    if (calls) calls.n++;
    return { ok: true, status: 200, json: async () => ({ token: 't', url: 'u' }), text: async () => '' } as Response;
  }) as typeof fetch);
}

function authorize(base: string, headers: Record<string, string> = {}) {
  return REAL_FETCH(`${base}/authorize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ engine: 'piper' }),
  });
}

test('quota: request with no X-Install-Id still works (anonymous IP bucket)', async () => {
  process.env.REALTIME_TTS_API_KEY = 'k';
  okGateway();
  const { base, close } = await boot({ env: {} });
  try {
    const res = await authorize(base);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { token: 't', url: 'u' });
  } finally { close(); restoreFetch(); delete process.env.REALTIME_TTS_API_KEY; }
});

test('quota: a malformed X-Install-Id is treated as anonymous, not rejected', async () => {
  process.env.REALTIME_TTS_API_KEY = 'k';
  okGateway();
  // anonymous per-minute = 1, so a second request proves the bad header landed in the anonymous bucket
  const { base, close } = await boot({ env: { TTS_ANON_AUTHORIZE_PER_MIN: '1' } });
  try {
    assert.equal((await authorize(base, { 'x-install-id': 'not-a-uuid' })).status, 200);
    // a valid id from the same IP is a separate (identified) bucket
    assert.equal((await authorize(base, { 'x-install-id': ID_A })).status, 200);
    assert.equal((await authorize(base, { 'x-install-id': '12345' })).status, 429);
  } finally { close(); restoreFetch(); delete process.env.REALTIME_TTS_API_KEY; }
});

test('quota: per-minute limit returns 429 with Retry-After, per install id', async () => {
  process.env.REALTIME_TTS_API_KEY = 'k';
  okGateway();
  const { base, close } = await boot({ env: { TTS_USER_AUTHORIZE_PER_MIN: '2' } });
  try {
    assert.equal((await authorize(base, { 'x-install-id': ID_A })).status, 200);
    assert.equal((await authorize(base, { 'x-install-id': ID_A })).status, 200);
    const limited = await authorize(base, { 'x-install-id': ID_A });
    assert.equal(limited.status, 429);
    const ra = Number(limited.headers.get('retry-after'));
    assert.ok(ra >= 1 && ra <= 60, `Retry-After ${ra}`);
    assert.equal((await limited.json()).error, 'RATE_LIMITED');
    // another install is unaffected
    assert.equal((await authorize(base, { 'x-install-id': ID_B })).status, 200);
  } finally { close(); restoreFetch(); delete process.env.REALTIME_TTS_API_KEY; }
});

test('quota: exhausted daily budget returns 402 with a short JSON error and no gateway call', async () => {
  process.env.REALTIME_TTS_API_KEY = 'k';
  const calls = { n: 0 };
  okGateway(calls);
  const { base, close } = await boot({ env: { TTS_USER_DAILY_CHARS: '8000', TTS_AUTHORIZE_CHARS_ESTIMATE: '4000' } });
  try {
    assert.equal((await authorize(base, { 'x-install-id': ID_A })).status, 200);
    assert.equal((await authorize(base, { 'x-install-id': ID_A })).status, 200);
    const res = await authorize(base, { 'x-install-id': ID_A });
    assert.equal(res.status, 402);
    assert.equal(res.headers.get('retry-after'), null);
    assert.equal((await res.json()).error, 'QUOTA_EXCEEDED');
    assert.equal(calls.n, 2);
  } finally { close(); restoreFetch(); delete process.env.REALTIME_TTS_API_KEY; }
});

test('quota: global breaker answers 503 with Retry-After once exceeded, and 0 is a kill switch', async () => {
  process.env.REALTIME_TTS_API_KEY = 'k';
  const calls = { n: 0 };
  okGateway(calls);
  const small = await boot({ env: { TTS_GLOBAL_DAILY_CHARS: '4000', TTS_AUTHORIZE_CHARS_ESTIMATE: '4000' } });
  const kill = await boot({ env: { TTS_GLOBAL_DAILY_CHARS: '0' } });
  try {
    assert.equal((await authorize(small.base, { 'x-install-id': ID_A })).status, 200);
    const tripped = await authorize(small.base, { 'x-install-id': ID_B }); // a different install: it is the GLOBAL limit
    assert.equal(tripped.status, 503);
    assert.ok(Number(tripped.headers.get('retry-after')) >= 1);
    assert.equal((await tripped.json()).error, 'TTS_UNAVAILABLE');

    const k = await authorize(kill.base, { 'x-install-id': ID_A });
    assert.equal(k.status, 503);
    assert.equal(calls.n, 1);
  } finally { small.close(); kill.close(); restoreFetch(); delete process.env.REALTIME_TTS_API_KEY; }
});

test('quota: a failed gateway authorize refunds the reservation', async () => {
  process.env.REALTIME_TTS_API_KEY = 'k';
  let fail = true;
  stubFetch((async () => (fail
    ? ({ ok: false, status: 500, text: async () => 'x', json: async () => ({}) } as Response)
    : ({ ok: true, status: 200, json: async () => ({ token: 't', url: 'u' }), text: async () => '' } as Response))) as typeof fetch);
  const { base, close } = await boot({ env: { TTS_USER_DAILY_CHARS: '4000', TTS_AUTHORIZE_CHARS_ESTIMATE: '4000' } });
  try {
    assert.equal((await authorize(base, { 'x-install-id': ID_A })).status, 502);
    fail = false;
    assert.equal((await authorize(base, { 'x-install-id': ID_A })).status, 200); // budget was given back
  } finally { close(); restoreFetch(); delete process.env.REALTIME_TTS_API_KEY; }
});

// ---- Tester bypass (lib/ttsTestBypass.ts) ----
const BYPASS_SECRET = 'route-test-secret-0123456789abcdef';

function withBypass<T>(secret: string | undefined, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.TTS_TEST_BYPASS_KEY;
  if (secret === undefined) delete process.env.TTS_TEST_BYPASS_KEY; else process.env.TTS_TEST_BYPASS_KEY = secret;
  return fn().finally(() => { if (prev === undefined) delete process.env.TTS_TEST_BYPASS_KEY; else process.env.TTS_TEST_BYPASS_KEY = prev; });
}

test('test bypass: a valid X-Tts-Test-Key skips the per-minute limit, the daily budget and the breaker', () => withBypass(BYPASS_SECRET, async () => {
  process.env.REALTIME_TTS_API_KEY = 'k';
  okGateway();
  // anonymous: 1 per minute, budget of a single authorize, breaker kill switch on -> a normal call would be 503
  const { base, close } = await boot({ env: { TTS_ANON_AUTHORIZE_PER_MIN: '1', TTS_ANON_DAILY_CHARS: '1', TTS_GLOBAL_DAILY_CHARS: '0' } });
  try {
    assert.equal((await authorize(base)).status, 503);
    for (let i = 0; i < 35; i++) {
      assert.equal((await authorize(base, { 'x-tts-test-key': BYPASS_SECRET })).status, 200, `call ${i}`);
    }
  } finally { close(); restoreFetch(); delete process.env.REALTIME_TTS_API_KEY; }
}));

test('test bypass: a bypassed call reserves nothing, so normal callers keep their own full budget', () => withBypass(BYPASS_SECRET, async () => {
  process.env.REALTIME_TTS_API_KEY = 'k';
  okGateway();
  const { base, close } = await boot({ env: { TTS_ANON_AUTHORIZE_PER_MIN: '1' } });
  try {
    for (let i = 0; i < 5; i++) assert.equal((await authorize(base, { 'x-tts-test-key': BYPASS_SECRET })).status, 200);
    assert.equal((await authorize(base)).status, 200);
    assert.equal((await authorize(base)).status, 429);
  } finally { close(); restoreFetch(); delete process.env.REALTIME_TTS_API_KEY; }
}));

test('test bypass: wrong or missing key gets the normal limits', () => withBypass(BYPASS_SECRET, async () => {
  process.env.REALTIME_TTS_API_KEY = 'k';
  okGateway();
  const { base, close } = await boot({ env: { TTS_ANON_AUTHORIZE_PER_MIN: '1' } });
  try {
    assert.equal((await authorize(base, { 'x-tts-test-key': 'wrong-key-wrong-key-wrong' })).status, 200);
    assert.equal((await authorize(base, { 'x-tts-test-key': 'wrong-key-wrong-key-wrong' })).status, 429);
    assert.equal((await authorize(base)).status, 429);
  } finally { close(); restoreFetch(); delete process.env.REALTIME_TTS_API_KEY; }
}));

test('test bypass: feature is off when TTS_TEST_BYPASS_KEY is unset, even if the header is sent', () => withBypass(undefined, async () => {
  process.env.REALTIME_TTS_API_KEY = 'k';
  okGateway();
  const { base, close } = await boot({ env: { TTS_ANON_AUTHORIZE_PER_MIN: '1' } });
  try {
    assert.equal((await authorize(base)).status, 200);
    assert.equal((await authorize(base, { 'x-tts-test-key': BYPASS_SECRET })).status, 429);
  } finally { close(); restoreFetch(); delete process.env.REALTIME_TTS_API_KEY; }
}));

test('test bypass: logs only "test-bypass used", never the key', () => withBypass(BYPASS_SECRET, async () => {
  process.env.REALTIME_TTS_API_KEY = 'k';
  okGateway();
  const logged: string[] = [];
  const realLog = console.log;
  console.log = (...a: unknown[]) => { logged.push(a.map(String).join(' ')); };
  const { base, close } = await boot();
  try {
    assert.equal((await authorize(base, { 'x-tts-test-key': BYPASS_SECRET })).status, 200);
  } finally { console.log = realLog; close(); restoreFetch(); delete process.env.REALTIME_TTS_API_KEY; }
  assert.ok(logged.some((l) => l.includes('test-bypass used')));
  assert.ok(!logged.join('\n').includes(BYPASS_SECRET));
}));

// ---- Studio route: {"engine":"studio","voice":"mira"} ----
function bodyGateway(answer: Record<string, unknown>, bodies: Record<string, unknown>[]) {
  stubFetch((async (_u: string, o: RequestInit) => {
    bodies.push(JSON.parse(o.body as string));
    return { ok: true, status: 200, json: async () => answer, text: async () => '' } as Response;
  }) as typeof fetch);
}
process.env.STUDIO_ROUTE = 'on'; // the studio-route tests below run with the route enabled; the off-by-default test resets it
const post = (base: string, body: unknown, headers: Record<string, string> = {}) =>
  REAL_FETCH(`${base}/authorize`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('studio route: voice goes to the gateway without an engine, answer carries url and the warm hint', async () => {
  process.env.REALTIME_TTS_API_KEY = 'k';
  const bodies: Record<string, unknown>[] = [];
  bodyGateway({ token: 't', url: 'wss://global.example.test/tts', tier: 'studio', warm: true }, bodies);
  const { base, close } = await boot();
  try {
    const res = await post(base, { engine: 'studio', voice: 'mira' });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { token: 't', url: 'wss://global.example.test/tts', warm: true });
    assert.deepEqual(bodies[0], { key: 'k', voice: 'mira' });
  } finally { close(); restoreFetch(); delete process.env.REALTIME_TTS_API_KEY; }
});

test('studio route: alignment is never asked of the studio worker and is answered false', async () => {
  process.env.REALTIME_TTS_API_KEY = 'k';
  const bodies: Record<string, unknown>[] = [];
  bodyGateway({ token: 't', url: 'u', tier: 'studio', warm: false }, bodies);
  const { base, close } = await boot();
  try {
    const res = await post(base, { engine: 'studio', voice: 'remy', alignment: true });
    assert.deepEqual(await res.json(), { token: 't', url: 'u', alignment: false, warm: false });
    assert.ok(!('alignment' in bodies[0]!));
  } finally { close(); restoreFetch(); delete process.env.REALTIME_TTS_API_KEY; }
});

test('studio route: a voice outside the studio list or a malformed id is 400 UNKNOWN_VOICE (or ignored when malformed), and never reaches the gateway', async () => {
  process.env.REALTIME_TTS_API_KEY = 'k';
  const bodies: Record<string, unknown>[] = [];
  bodyGateway({ token: 't', url: 'u', tier: 'studio' }, bodies);
  const { base, close } = await boot();
  try {
    const res = await post(base, { engine: 'studio', voice: 'aria' });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'UNKNOWN_VOICE' });
    assert.equal(bodies.length, 0);
    // malformed voice is ignored: plain legacy studio request
    const bad = await post(base, { engine: 'studio', voice: 'Mira Remy!' });
    assert.equal(bad.status, 200);
    assert.deepEqual(bodies[0], { key: 'k', engine: 'kokoro' });
  } finally { close(); restoreFetch(); delete process.env.REALTIME_TTS_API_KEY; }
});

test('studio route: a gateway that answers another tier (older gateway, unknown voice) is 400 UNKNOWN_VOICE, never a wrong-voice socket; quota is refunded', async () => {
  process.env.REALTIME_TTS_API_KEY = 'k';
  bodyGateway({ token: 't', url: 'wss://live.example.test/tts' }, []); // no `tier` field
  const { base, close } = await boot({ env: { TTS_ANON_AUTHORIZE_PER_MIN: '100', TTS_ANON_DAILY_CHARS: '4000' } });
  try {
    for (let i = 0; i < 3; i++) {
      const res = await post(base, { engine: 'studio', voice: 'mira' });
      assert.equal(res.status, 400, `call ${i}`);
      assert.deepEqual(await res.json(), { error: 'UNKNOWN_VOICE' });
    }
    // daily budget is one authorize (4000 chars): refunds mean it was never used up
    assert.equal((await post(base, { engine: 'piper' })).status, 200);
  } finally { close(); restoreFetch(); delete process.env.REALTIME_TTS_API_KEY; }
});

test('studio route: live and legacy requests are byte-for-byte what they were (no voice, no tier check, no warm field)', async () => {
  process.env.REALTIME_TTS_API_KEY = 'k';
  const bodies: Record<string, unknown>[] = [];
  bodyGateway({ token: 't', url: 'wss://live.example.test/tts', tier: 'live' }, bodies);
  const { base, close } = await boot();
  try {
    const live = await post(base, { engine: 'piper', voice: 'mira' }); // voice on a non-studio request is not forwarded
    assert.deepEqual(await live.json(), { token: 't', url: 'wss://live.example.test/tts' });
    assert.deepEqual(bodies[0], { key: 'k', engine: 'piper' });
    const legacyStudio = await post(base, { engine: 'studio' });
    assert.equal(legacyStudio.status, 200);
    assert.deepEqual(bodies[1], { key: 'k', engine: 'kokoro' });
  } finally { close(); restoreFetch(); delete process.env.REALTIME_TTS_API_KEY; }
});

test('studio route: STUDIO_APP_VOICES overrides the list', async () => {
  process.env.REALTIME_TTS_API_KEY = 'k';
  process.env.STUDIO_APP_VOICES = 'mira';
  bodyGateway({ token: 't', url: 'u', tier: 'studio' }, []);
  const { base, close } = await boot();
  try {
    assert.equal((await post(base, { engine: 'studio', voice: 'remy' })).status, 400);
    assert.equal((await post(base, { engine: 'studio', voice: 'mira' })).status, 200);
  } finally { close(); restoreFetch(); delete process.env.REALTIME_TTS_API_KEY; delete process.env.STUDIO_APP_VOICES; }
});

test('studio route is OFF by default: {engine: studio, voice} is 400 UNKNOWN_VOICE and never reaches the gateway (so it cannot wake the GPU)', async () => {
  process.env.REALTIME_TTS_API_KEY = 'k';
  const prev = process.env.STUDIO_ROUTE;
  delete process.env.STUDIO_ROUTE;
  const bodies: Record<string, unknown>[] = [];
  bodyGateway({ token: 't', url: 'u', tier: 'studio', warm: true }, bodies);
  const { base, close } = await boot({ env: { TTS_ANON_AUTHORIZE_PER_MIN: '100' } });
  try {
    for (const v of ['mira', 'remy']) {
      const res = await post(base, { engine: 'studio', voice: v });
      assert.equal(res.status, 400);
      assert.deepEqual(await res.json(), { error: 'UNKNOWN_VOICE' });
    }
    process.env.STUDIO_ROUTE = 'off';
    assert.equal((await post(base, { engine: 'studio', voice: 'mira' })).status, 400);
    assert.equal(bodies.length, 0);
    // plain legacy requests are unaffected
    assert.equal((await post(base, { engine: 'piper' })).status, 200);
    assert.equal((await post(base, { engine: 'studio' })).status, 200);
  } finally { close(); restoreFetch(); delete process.env.REALTIME_TTS_API_KEY; if (prev === undefined) delete process.env.STUDIO_ROUTE; else process.env.STUDIO_ROUTE = prev; }
});

test('POST /authorize: a free caller past FREE_DAILY_SESSIONS gets 402 FREE_LIMIT_REACHED; X-ReadAloud-Pro: 1 skips the limit', async () => {
  process.env.REALTIME_TTS_API_KEY = 'test-dedicated-key';
  let upstreamCalls = 0;
  stubFetch((async () => {
    upstreamCalls++;
    return { ok: true, status: 200, json: async () => ({ token: 't', url: 'wss://x/tts' }), text: async () => '' } as Response;
  }) as typeof fetch);
  const { base, close } = await boot({ env: { TTS_ANON_AUTHORIZE_PER_MIN: '50' } }, new FreeLimit({ FREE_DAILY_SESSIONS: '2' }));
  const call = (headers: Record<string, string> = {}) => REAL_FETCH(`${base}/authorize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-readaloud-free-limit': '1', ...headers },
    body: JSON.stringify({ engine: 'piper' }),
  });
  try {
    assert.equal((await call()).status, 200);
    assert.equal((await call()).status, 200);
    const refused = await call();
    assert.equal(refused.status, 402);
    const body = await refused.json();
    assert.equal(body.error, 'FREE_LIMIT_REACHED');
    assert.equal(body.code, 'free_limit_daily');
    assert.equal(body.limit, 2);
    assert.ok(Number(refused.headers.get('retry-after')) > 0);
    assert.equal(upstreamCalls, 2, 'a refused session never reaches the gateway');
    assert.equal((await call({ 'x-readaloud-pro': '1' })).status, 200);
    // A client without the capability header (installed versions <= 114) is never refused by the free limit.
    const old = await REAL_FETCH(`${base}/authorize`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ engine: 'piper' }) });
    assert.equal(old.status, 200);
  } finally {
    close();
    restoreFetch();
    delete process.env.REALTIME_TTS_API_KEY;
  }
});

test('POST /authorize: a failed upstream call gives the free-limit session back', async () => {
  process.env.REALTIME_TTS_API_KEY = 'test-dedicated-key';
  let ok = false;
  stubFetch((async () => (ok
    ? { ok: true, status: 200, json: async () => ({ token: 't', url: 'wss://x/tts' }), text: async () => '' }
    : { ok: false, status: 500, json: async () => ({}), text: async () => 'boom' }) as Response) as typeof fetch);
  const { base, close } = await boot({}, new FreeLimit({ FREE_DAILY_SESSIONS: '1' }));
  const call = () => REAL_FETCH(`${base}/authorize`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-readaloud-free-limit': '1' }, body: JSON.stringify({ engine: 'piper' }) });
  try {
    assert.equal((await call()).status, 502);
    ok = true;
    assert.equal((await call()).status, 200);
    assert.equal((await call()).status, 402);
  } finally {
    close();
    restoreFetch();
    delete process.env.REALTIME_TTS_API_KEY;
  }
});

test('POST /authorize: a verified bearer token sets the listening account id; no token or a bad one is never refused and sets none', async () => {
  process.env.REALTIME_TTS_API_KEY = 'test-dedicated-key';
  stubFetch((async () => ({ ok: true, status: 200, json: async () => ({ token: 't', url: 'wss://x/tts' }), text: async () => '' } as Response)) as typeof fetch);
  const U = '3f2a9c1e-7b4d-4e8a-9c0f-1a2b3c4d5e6f';
  const seen: Array<unknown> = [];
  const app = express();
  app.use(express.json());
  app.use('/api/realtime-tts', (req, res, next) => { res.on('finish', () => seen.push([res.statusCode, res.locals.listenUserId])); next(); },
    createRealtimeTtsRouter(new TtsQuota({ log: () => {} }), {
      freeLimit: new FreeLimit({ FREE_DAILY_SESSIONS: '0' }),
      verify: async (token) => { if (token === 'good') return { userId: U }; throw new Error('bad token'); },
    }));
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/realtime-tts/authorize`;
    for (const auth of ['Bearer good', 'Bearer expired', 'Bearer ', undefined]) {
      const res = await REAL_FETCH(base, { method: 'POST', headers: { 'content-type': 'application/json', ...(auth !== undefined ? { authorization: auth } : {}) }, body: '{}' });
      assert.equal(res.status, 200);
    }
  } finally {
    server.close();
    restoreFetch();
    delete process.env.REALTIME_TTS_API_KEY;
  }
  assert.deepEqual(seen, [[200, U], [200, undefined], [200, undefined], [200, undefined]]);
});
