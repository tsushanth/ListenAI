// POST /api/extract with the cost guard. HTTP only, a stubbed page fetcher and a stubbed model call (no network, no model).
import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';

process.env.SUPABASE_URL ??= 'http://localhost:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test';
process.env.SUPABASE_JWT_SECRET ??= 'test';
process.env.NODE_ENV = 'test';

import { CostGuard } from './guard.js';
import { MemoryCostStore } from './store.js';
import { TtlCache } from './ttlCache.js';
import { issueInstallToken } from './installToken.js';
import { FetchBlocked } from './safeFetch.js';
import express from 'express';

// extract.ts imports lib/config.js, which validates the environment at import time: import it after the variables above are set.
const modP = import('../../routes/extract.js');

const SECRET = 's'.repeat(40);
const T = Date.parse('2026-11-30T10:30:00Z');
const ARTICLE = `<html><head><title>A story</title></head><body><article><h1>A story</h1>${'<p>This is a long paragraph of article text that goes on for a while so the reader keeps it. </p>'.repeat(30)}</article></body></html>`;

interface Calls { fetch: string[]; clean: number; models: string[] }
async function boot(o: { env?: Record<string, string>; store?: InstanceType<typeof MemoryCostStore>; fetchImpl?: (url: string) => Promise<any>; cleanImpl?: () => Promise<string | null>; user?: string } = {}) {
  const { createExtractRouter } = await modP;
  const store = o.store ?? new MemoryCostStore();
  const env = { ...(o.env ?? {}) } as NodeJS.ProcessEnv;
  const guard = new CostGuard({ env, now: () => T, store: () => store, log: () => undefined });
  const calls: Calls = { fetch: [], clean: 0, models: [] };
  const router = createExtractRouter({
    guard, env,
    cache: new TtlCache({ maxEntries: 50, maxBytes: 5_000_000 }),
    fetchPage: async (url: string) => { calls.fetch.push(url); return o.fetchImpl ? o.fetchImpl(url) : { status: 200, html: ARTICLE, finalUrl: url, bytes: ARTICLE.length, contentType: 'text/html' }; },
    clean: async (_c: string, _t: string | null, model: string) => { calls.clean++; calls.models.push(model); return o.cleanImpl ? o.cleanImpl() : 'CLEANED '.repeat(40); },
  });
  const app = express();
  app.use(express.json());
  // stand-in for requireAuth: the shared default user, as an app without a token gets today
  app.use((req, _res, next) => { (req as any).user = { id: o.user ?? '00000000-0000-0000-0000-000000000001' }; next(); });
  app.use('/api/extract', router);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/extract`;
  return { base, calls, store, close: () => server.close() };
}
const post = (base: string, url: string, headers: Record<string, string> = {}, extra: object = {}) =>
  fetch(base, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ url, ...extra }) });
const tok = () => issueInstallToken({ INSTALL_TOKEN_SECRET: SECRET } as NodeJS.ProcessEnv)!.token;
async function withSecret<T>(fn: () => Promise<T>): Promise<T> { process.env.INSTALL_TOKEN_SECRET = SECRET; try { return await fn(); } finally { delete process.env.INSTALL_TOKEN_SECRET; } }
const ENFORCE = { COST_GUARD_MODE: 'enforce' };

test('default (report): the answer is the same as before, the model pass runs, and the booking is counted', async () => {
  const { base, calls, store, close } = await boot();
  try {
    const r = await post(base, 'https://example.com/a');
    assert.equal(r.status, 200);
    const body = await r.json() as any;
    assert.match(body.content, /CLEANED/);
    assert.equal(body.degraded, undefined);
    assert.equal(calls.clean, 1);
    const snap = await store.snapshot('2026-11-30', 10);
    assert.equal(snap.find((x) => x.scope === 'fb' && x.key === 'extract_llm')!.n, 150_000); // Sonnet-class worst case: $0.15
  } finally { close(); }
});

test('the model that is booked follows EXTRACT_LLM_MODEL: a small model books a third of the price and is the one called', async () => {
  const { base, calls, store, close } = await boot({ env: { EXTRACT_LLM_MODEL: 'claude-haiku-4-5' } });
  try {
    assert.equal((await post(base, 'https://example.com/a')).status, 200);
    assert.deepEqual(calls.models, ['claude-haiku-4-5']);
    assert.equal((await store.snapshot('2026-11-30', 10)).find((x) => x.scope === 'fb' && x.key === 'extract_llm')!.n, 50_000);
  } finally { close(); }
});

test('a repeat of the same URL is answered from the cache: no second fetch, no second model call, nothing booked twice', async () => {
  const { base, calls, store, close } = await boot();
  try {
    const a = await post(base, 'https://example.com/a');
    const b = await post(base, 'https://example.com/a');
    assert.equal(a.status, 200); assert.equal(b.status, 200);
    assert.equal(b.headers.get('x-extract-cache'), 'hit');
    assert.deepEqual(await a.json(), await b.json());
    assert.equal(calls.fetch.length, 1);
    assert.equal(calls.clean, 1);
    assert.equal((await store.snapshot('2026-11-30', 10)).find((x) => x.scope === 'fb' && x.key === 'extract_llm')!.n, 150_000);
    // a different URL, or clean:false, is a different entry
    await post(base, 'https://example.com/b');
    await post(base, 'https://example.com/a', {}, { clean: false });
    assert.equal(calls.fetch.length, 3);
  } finally { close(); }
});

test('enforce: when the model budget is spent the route still answers, with the readability text and degraded:"budget" (the free path)', async () => {
  const { base, calls, close } = await boot({ env: { ...ENFORCE, COST_BUDGET_EXTRACT_LLM_USD: '0.15', COST_EXTRACT_LLM_ADDR_HOURLY: '100', COST_EXTRACT_LLM_ADDR_DAILY: '100', COST_EXTRACT_FETCH_ADDR_HOURLY: '100', COST_EXTRACT_FETCH_ADDR_DAILY: '100', COST_EXTRACT_LLM_ANON_DAILY: '100', COST_EXTRACT_FETCH_ANON_DAILY: '100' } });
  try {
    const first = await (await post(base, 'https://example.com/1')).json() as any;
    assert.match(first.content, /CLEANED/);
    const second = await post(base, 'https://example.com/2');
    assert.equal(second.status, 200);
    const body = await second.json() as any;
    assert.equal(body.degraded, 'budget');
    assert.doesNotMatch(body.content, /CLEANED/);
    assert.match(body.content, /long paragraph of article text/);
    assert.equal(calls.clean, 1);
  } finally { close(); }
});

test('enforce, store down: the model pass (paid) fails closed to the free path, the fetch (free) still works', async () => {
  const store = new MemoryCostStore(); store.failing = true;
  const { base, calls, close } = await boot({ env: ENFORCE, store });
  try {
    const r = await post(base, 'https://example.com/a');
    assert.equal(r.status, 200);
    const body = await r.json() as any;
    assert.equal(body.degraded, 'unavailable');
    assert.equal(calls.clean, 0);
    assert.equal(calls.fetch.length, 1);
  } finally { close(); }
});

test('report, store down: nothing changes for the caller, the model pass runs', async () => {
  const store = new MemoryCostStore(); store.failing = true;
  const { base, calls, close } = await boot({ store });
  try {
    const body = await (await post(base, 'https://example.com/a')).json() as any;
    assert.equal(body.degraded, undefined);
    assert.equal(calls.clean, 1);
  } finally { close(); }
});

test('enforce: anonymous callers get the small anonymous model allowance (3 a day), then the free path; a signed install gets its own', () => withSecret(async () => {
  const { base, calls, close } = await boot({ env: { ...ENFORCE, COST_EXTRACT_FETCH_ADDR_HOURLY: '100', COST_EXTRACT_FETCH_ADDR_DAILY: '100', COST_EXTRACT_FETCH_ANON_DAILY: '100', COST_EXTRACT_LLM_ADDR_HOURLY: '100', COST_EXTRACT_LLM_ADDR_DAILY: '100' } });
  try {
    const degraded: boolean[] = [];
    for (let i = 0; i < 5; i++) degraded.push(((await (await post(base, `https://example.com/anon${i}`)).json()) as any).degraded === 'budget');
    assert.deepEqual(degraded, [false, false, false, true, true]);
    assert.equal(calls.clean, 3);
    const t = tok();
    const r = await (await post(base, 'https://example.com/signed', { 'x-install-token': t })).json() as any;
    assert.equal(r.degraded, undefined); // the install has its own allowance behind the same address
  } finally { close(); }
}));

test('enforce: one address cannot run the fetch more than its hourly cap: 429 with Retry-After', async () => {
  const { base, close } = await boot({ env: { ...ENFORCE, COST_EXTRACT_FETCH_ADDR_HOURLY: '3', COST_EXTRACT_FETCH_ANON_DAILY: '100' } });
  try {
    for (let i = 0; i < 3; i++) assert.equal((await post(base, `https://example.com/p${i}`)).status, 200);
    const r = await post(base, 'https://example.com/p9');
    assert.equal(r.status, 429);
    assert.ok(Number(r.headers.get('retry-after')) >= 1);
  } finally { close(); }
});

test('kill switch for the model pass only (COST_KILL_FEATURES=extract_llm): pages still come back, without the model pass', async () => {
  const { base, calls, close } = await boot({ env: { COST_KILL_SWITCH: '1', COST_KILL_FEATURES: 'extract_llm' } });
  try {
    const body = await (await post(base, 'https://example.com/a')).json() as any;
    assert.equal(body.degraded, 'budget');
    assert.equal(calls.clean, 0);
  } finally { close(); }
});

test('kill switch for everything: 503 with Retry-After and nothing is fetched', async () => {
  const { base, calls, close } = await boot({ env: { COST_KILL_SWITCH: '1' } });
  try {
    const r = await post(base, 'https://example.com/a');
    assert.equal(r.status, 503);
    assert.ok(Number(r.headers.get('retry-after')) >= 1);
    assert.equal(calls.fetch.length, 0);
  } finally { close(); }
});

test('a failed model call gives its booking back and returns the plain text', async () => {
  const { base, store, close } = await boot({ cleanImpl: async () => null });
  try {
    const body = await (await post(base, 'https://example.com/a')).json() as any;
    assert.equal(body.degraded, undefined);
    assert.match(body.content, /long paragraph/);
    assert.equal((await store.snapshot('2026-11-30', 10)).find((x) => x.scope === 'fb' && x.key === 'extract_llm')!.n, 0);
  } finally { close(); }
});

test('clean:false books no model call at all', async () => {
  const { base, calls, store, close } = await boot();
  try {
    assert.equal((await post(base, 'https://example.com/a', {}, { clean: false })).status, 200);
    assert.equal(calls.clean, 0);
    assert.equal((await store.snapshot('2026-11-30', 10)).find((x) => x.scope === 'fb' && x.key === 'extract_llm'), undefined);
  } finally { close(); }
});

test('URL rules: report mode still fetches a private address (as before) and logs it; enforce refuses it with 400 and never fetches', async () => {
  const rep = await boot();
  try {
    assert.equal((await post(rep.base, 'http://169.254.169.254/latest/meta-data/')).status, 200);
    assert.equal(rep.calls.fetch.length, 1);
  } finally { rep.close(); }
  const enf = await boot({ env: { EXTRACT_FETCH_MODE: 'enforce' } });
  try {
    for (const u of ['http://169.254.169.254/latest/meta-data/', 'http://localhost:8080/', 'http://10.0.0.5/', 'http://[fdaa:0:1::3]/', 'file:///etc/passwd', 'http://user:pw@example.com/']) {
      const r = await post(enf.base, u);
      assert.equal(r.status, 400, u);
      assert.equal(((await r.json()) as any).error, 'URL not allowed', u);
    }
    assert.equal(enf.calls.fetch.length, 0);
    assert.equal((await post(enf.base, 'https://example.com/ok')).status, 200);
  } finally { enf.close(); }
});

test('a blocked or timed-out fetch answers the matching status and gives the fetch booking back', async () => {
  const { base, store, close } = await boot({ env: ENFORCE, fetchImpl: async () => { throw new FetchBlocked('deadline', 408); } });
  try {
    assert.equal((await post(base, 'https://example.com/slow')).status, 408);
    const snap = await store.snapshot('2026-11-30', 10);
    assert.equal(snap.find((x) => x.scope === 'fb' && x.key === 'extract_fetch')!.n, 0);
  } finally { close(); }
});

test('upstream errors keep their old mapping (404 page, 403 paywall)', async () => {
  const nf = await boot({ fetchImpl: async (u: string) => ({ status: 404, html: '', finalUrl: u, bytes: 0, contentType: 'text/html' }) });
  try { const r = await post(nf.base, 'https://example.com/x'); assert.equal(r.status, 404); assert.equal(((await r.json()) as any).message, 'Page not found'); } finally { nf.close(); }
  const pw = await boot({ fetchImpl: async (u: string) => ({ status: 403, html: '', finalUrl: u, bytes: 0, contentType: 'text/html' }) });
  try { assert.equal(((await (await post(pw.base, 'https://example.com/x')).json()) as any).message, 'Access denied (possibly paywalled)'); } finally { pw.close(); }
});

test('in enforce mode too many extractions at once answer 503 busy instead of piling up pages in memory', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const { base, close } = await boot({ env: { EXTRACT_FETCH_MODE: 'enforce', EXTRACT_MAX_CONCURRENCY: '1', COST_GUARD_MODE: 'off' }, fetchImpl: async (u: string) => { await gate; return { status: 200, html: ARTICLE, finalUrl: u, bytes: 10, contentType: 'text/html' }; } });
  try {
    const first = post(base, 'https://example.com/1');
    await new Promise((r) => setTimeout(r, 100));
    const second = await post(base, 'https://example.com/2');
    assert.equal(second.status, 503);
    assert.equal(second.headers.get('retry-after'), '5');
    release();
    assert.equal((await first).status, 200);
  } finally { release(); close(); }
});

test('the request URL is not logged (it can carry a private token), only the host', async () => {
  const { logger } = await import('../logger.js');
  const lines: string[] = [];
  const orig = logger.info.bind(logger);
  (logger as any).info = (...a: unknown[]) => { lines.push(JSON.stringify(a)); };
  const { base, close } = await boot();
  try {
    await post(base, 'https://example.com/article?token=SUPERSECRET123');
    assert.ok(lines.length > 0);
    assert.ok(!lines.join('\n').includes('SUPERSECRET123'));
    assert.ok(lines.join('\n').includes('example.com'));
  } finally { (logger as any).info = orig; close(); }
});
