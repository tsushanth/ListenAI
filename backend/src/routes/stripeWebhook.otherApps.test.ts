// Run: npm test. One Stripe account serves every app, so this webhook receives VibeBuild's, Meeting Mind's ... events too.
// Only ReadAloud's own product (lib/stripeOwnApp.ts), or a checkout ReadAloud's own checkout marked, may change a row, on
// both the legacy path (WEB_PRO_ENTITLEMENT_ENABLED unset, what production runs) and the web Pro ledger path.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { installKit, type Kit } from '../../test/billingKit.js';
import { memStore } from '../../test/entitlementKit.js';

declare const require: (id: string) => any;

process.env.SUPABASE_URL ??= 'http://localhost:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test';
process.env.SUPABASE_JWT_SECRET ??= 'test';
process.env.TTS_GATEWAY_ADMIN_SECRET = 'admin-secret';
process.env.TTS_GATEWAY_URL = 'http://gateway.test';
process.env.STRIPE_SECRET_KEY = 'sk_test_x';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';
process.env.NODE_ENV = 'test';

const Stripe = require('stripe');
const U1 = '11111111-1111-4111-8111-111111111111';
const T0 = 1_793_000_000;
const RA = 'prod_Tr2h1eQzi1raTV';
const OTHER = 'prod_Tp1rJYoyBNPUsv'; // Meeting Mind Pro

async function signed(event: unknown): Promise<number> {
  const { stripeWebhookRouter: router } = await import('./stripeWebhook.js');
  const app = express();
  app.use(express.raw({ type: 'application/json' }));
  app.use('/webhooks', router);
  const server = http.createServer(app).listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    const payload = JSON.stringify(event);
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_test' });
    return (await fetch(`http://127.0.0.1:${port}/webhooks/stripe`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': header }, body: payload })).status;
  } finally {
    server.close();
  }
}

const items = (product: string, price = 'price_x') => ({ object: 'list', data: [{ id: 'si_1', price: { id: price, product } }] });
const evt = (type: string, object: Record<string, unknown>, id = `evt_${Math.random().toString(36).slice(2)}`) => ({ id, object: 'event', type, created: T0, data: { object } });
const checkout = (o: Record<string, unknown> = {}) => ({ id: 'cs_x', object: 'checkout.session', mode: 'subscription', payment_status: 'paid', customer: 'cus_shared', subscription: 'sub_other', customer_email: 'a@example.com', metadata: {}, ...o });
const sub = (product: string, o: Record<string, unknown> = {}) => ({ id: 'sub_other', object: 'subscription', customer: 'cus_shared', status: 'active', metadata: {}, items: items(product), ...o });
// The legacy path's real tables: subscriptions (plan per user, with the Stripe ids) and app_users (email lookup).
const user = (o: Record<string, unknown> = {}) => ({ id: 'row_s1', user_id: U1, stripe_customer_id: 'cus_shared', stripe_subscription_id: 'sub_ra', plan_id: 'free', status: 'active', ...o });
const seed = (kit: Kit, o: Record<string, unknown> = {}) => { kit.tables.app_users = [{ id: U1, email: 'a@example.com' }]; kit.tables.subscriptions = [user(o)]; };

async function withEnv(flag: string | undefined, fn: (kit: Kit, m: ReturnType<typeof memStore>) => Promise<void>) {
  const prev = process.env.WEB_PRO_ENTITLEMENT_ENABLED;
  if (flag === undefined) delete process.env.WEB_PRO_ENTITLEMENT_ENABLED; else process.env.WEB_PRO_ENTITLEMENT_ENABLED = flag;
  const { __setEntitlementStoreForTests } = await import('./stripeWebhook.js');
  const m = memStore();
  __setEntitlementStoreForTests(m.store);
  const kit = await installKit();
  try { await fn(kit, m); } finally {
    kit.restore();
    __setEntitlementStoreForTests(null);
    if (prev === undefined) delete process.env.WEB_PRO_ENTITLEMENT_ENABLED; else process.env.WEB_PRO_ENTITLEMENT_ENABLED = prev;
  }
}
const usersWrites = (kit: Kit) => kit.writes.filter((w) => w.table === 'subscriptions').length;

// ---- legacy path (production: flag unset) ----

test("legacy: another app's checkout (no marker, other product) answers 200 and grants nothing to the email's owner", () => withEnv(undefined, async (kit) => {
  seed(kit);
  kit.stripeReturns['checkout.sessions.listLineItems'] = { data: [{ price: { id: 'price_mm', product: OTHER } }] };
  assert.equal(await signed(evt('checkout.session.completed', checkout())), 200);
  assert.equal(kit.tables.subscriptions[0]!.plan_id, 'free');
  assert.equal(usersWrites(kit), 0);
}));

test("legacy: another app's subscription (same shared customer) is ignored, active or cancelled", () => withEnv(undefined, async (kit) => {
  seed(kit);
  for (const type of ['customer.subscription.created', 'customer.subscription.updated']) {
    assert.equal(await signed(evt(type, sub(OTHER))), 200);
  }
  assert.equal(kit.tables.subscriptions[0]!.plan_id, 'free');
  kit.tables.subscriptions[0]!.plan_id = 'pro';
  assert.equal(await signed(evt('customer.subscription.deleted', sub(OTHER, { status: 'canceled' }))), 200);
  assert.equal(await signed(evt('customer.subscription.updated', sub(OTHER, { status: 'canceled' }))), 200);
  assert.equal(kit.tables.subscriptions[0]!.plan_id, 'pro', 'a cancellation of another app does not end ReadAloud Pro');
  assert.equal(usersWrites(kit), 0);
}));

test("legacy: another app's payment failure is not looked up", () => withEnv(undefined, async (kit) => {
  seed(kit);
  assert.equal(await signed(evt('invoice.payment_failed', { id: 'in_1', object: 'invoice', customer: 'cus_shared', lines: { data: [{ price: { id: 'p', product: OTHER } }] } })), 200);
  assert.equal(usersWrites(kit), 0);
}));

test('legacy: ReadAloud checkout (marker, or ReadAloud line items) and subscription are still applied', () => withEnv(undefined, async (kit) => {
  seed(kit, { stripe_customer_id: null, stripe_subscription_id: null });
  assert.equal(await signed(evt('checkout.session.completed', checkout({ subscription: 'sub_ra', metadata: { source: 'readaloud_web_pricing' } }))), 200);
  assert.equal(kit.tables.subscriptions[0]!.plan_id, 'pro');
  kit.tables.subscriptions[0]!.plan_id = 'free';
  kit.stripeReturns['checkout.sessions.listLineItems'] = { data: [{ price: { id: 'price_ra', product: RA } }] };
  assert.equal(await signed(evt('checkout.session.completed', checkout({ subscription: 'sub_ra' }))), 200);
  assert.equal(kit.tables.subscriptions[0]!.plan_id, 'pro');
  assert.equal(await signed(evt('customer.subscription.updated', sub(RA, { id: 'sub_ra', status: 'canceled' }))), 200);
  assert.equal(kit.tables.subscriptions[0]!.plan_id, 'free');
  assert.equal(await signed(evt('customer.subscription.updated', sub(RA, { id: 'sub_ra', status: 'active' }))), 200);
  assert.equal(kit.tables.subscriptions[0]!.plan_id, 'pro');
  assert.equal(await signed(evt('customer.subscription.deleted', sub(RA, { id: 'sub_ra', status: 'canceled' }))), 200);
  assert.equal(kit.tables.subscriptions[0]!.plan_id, 'free');
}));

test('legacy: an unknown price changes nothing; a cancellation still ends a row that holds that exact subscription', () => withEnv(undefined, async (kit) => {
  seed(kit);
  assert.equal(await signed(evt('customer.subscription.updated', sub('prod_unknown', { id: 'sub_ra', status: 'active' }))), 200);
  assert.equal(kit.tables.subscriptions[0]!.plan_id, 'free');
  kit.tables.subscriptions[0]!.plan_id = 'pro';
  assert.equal(await signed(evt('customer.subscription.deleted', sub('prod_unknown', { id: 'sub_ra', status: 'canceled' }))), 200);
  assert.equal(kit.tables.subscriptions[0]!.plan_id, 'free');
}));

test('legacy: Stripe trouble while reading an unmarked checkout answers 500 so Stripe retries', () => withEnv(undefined, async (kit) => {
  seed(kit);
  kit.stripeThrows['checkout.sessions.listLineItems'] = new Error('stripe down');
  assert.equal(await signed(evt('checkout.session.completed', checkout())), 500);
  assert.equal(kit.tables.subscriptions[0]!.plan_id, 'free');
}));

// ---- web Pro ledger path (flag on) ----

test("ledger: another app's checkout and subscription never reach the store, even carrying our user's id", () => withEnv('true', async (kit, m) => {
  kit.stripeReturns['checkout.sessions.listLineItems'] = { data: [{ price: { id: 'price_mm', product: OTHER } }] };
  assert.equal(await signed(evt('checkout.session.completed', checkout({ client_reference_id: U1, metadata: { user_id: U1 } }))), 200);
  assert.equal(await signed(evt('customer.subscription.updated', sub(OTHER, { metadata: { user_id: U1 } }))), 200);
  assert.equal(m.calls.claim + m.calls.upsertSource + m.calls.writeEffective, 0);
}));

test('ledger: own checkout still grants Pro; an unknown-price subscription update changes nothing', () => withEnv('true', async (_kit, m) => {
  assert.equal(await signed(evt('checkout.session.completed', checkout({ client_reference_id: U1, subscription: 'sub_ra', metadata: { source: 'readaloud_web_pricing', user_id: U1 } }))), 200);
  assert.equal(m.subs.get(U1)?.plan_id, 'pro');
  const writes = m.calls.writeEffective;
  assert.equal(await signed(evt('customer.subscription.updated', sub('prod_unknown', { id: 'sub_ra', status: 'active', metadata: { source: 'readaloud_web_pricing', user_id: U1 } }))), 200);
  assert.equal(m.calls.writeEffective, writes);
}));

// ---- regression: 2026-12-22/23, five 500s on one ScribeAI cancellation ("Could not find the table 'public.users'") ----

test('legacy: another app\'s cancellation with no ReadAloud row answers 200 and reads only the real tables', () => withEnv(undefined, async (kit) => {
  kit.tables.subscriptions = [];
  const { supabase } = await import('../lib/supabaseClient.js');
  const sb = supabase as any;
  const wrapped = sb.from;
  const touched: string[] = [];
  sb.from = (t: string) => { touched.push(t); if (t === 'users') throw new Error("Could not find the table 'public.users' in the schema cache"); return wrapped(t); };
  try {
    const scribe = sub('prod_ThJm1nwmVn3Jym', { id: 'sub_scribe', status: 'canceled', metadata: { platform: 'web', userId: 'someone-else' } });
    assert.equal(await signed(evt('customer.subscription.deleted', scribe)), 200);
  } finally { sb.from = wrapped; }
  assert.ok(!touched.includes('users'), 'the nonexistent users table is never queried');
  assert.ok(touched.includes('subscriptions'));
  assert.equal(usersWrites(kit), 0);
}));

test('legacy: a comped (unlimited) row is never lowered or replaced', () => withEnv(undefined, async (kit) => {
  seed(kit, { plan_id: 'unlimited' });
  assert.equal(await signed(evt('customer.subscription.deleted', sub(RA, { id: 'sub_ra', status: 'canceled' }))), 200);
  assert.equal(await signed(evt('customer.subscription.deleted', sub(OTHER, { id: 'sub_ra', status: 'canceled' }))), 200);
  assert.equal(await signed(evt('checkout.session.completed', checkout({ subscription: 'sub_new', metadata: { source: 'readaloud_web_pricing' } }))), 200);
  assert.equal(kit.tables.subscriptions[0]!.plan_id, 'unlimited');
  assert.equal(usersWrites(kit), 0);
}));
