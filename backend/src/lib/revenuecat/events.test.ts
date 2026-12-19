// Run: npm test. RevenueCat event -> paid-record change (pure).
import test from 'node:test';
import assert from 'node:assert/strict';
import { accountOf, interpretEvent, isPaidEvent, type RcEvent } from './events.js';

const U = '11111111-1111-4111-8111-111111111111';
const V = '22222222-2222-4222-8222-222222222222';
const ANON = '$RCAnonymousID:0123456789abcdef0123456789abcdef';
const TS = Date.parse('2026-12-18T12:00:00Z');
const EXP = TS + 30 * 86400_000;
const cfg = { acceptSandbox: false };
const ev = (o: Partial<RcEvent> = {}): RcEvent => ({
  id: 'evt-1', type: 'INITIAL_PURCHASE', app_user_id: ANON, original_app_user_id: ANON, aliases: [ANON],
  event_timestamp_ms: TS, expiration_at_ms: EXP, product_id: 'readaloud_pro_monthly:monthly', entitlement_ids: ['premium'],
  period_type: 'NORMAL', environment: 'PRODUCTION', store: 'PLAY_STORE', price: 4.99, ...o,
});
const rec = (e: RcEvent) => { const d = interpretEvent(e, cfg); assert.equal(d.kind, 'record'); return (d as Extract<typeof d, { kind: 'record' }>).record; };

test('anonymous buyer: keyed by app_user_id, no account link, paid, active until expiry', () => {
  const r = rec(ev());
  assert.equal(r.app_user_id, ANON);
  assert.equal(r.user_id, null);
  assert.equal(r.paid, true);
  assert.equal(r.log_only, false);
  assert.equal(r.state.status, 'active');
  assert.equal(r.state.expires_at, new Date(EXP).toISOString());
  assert.equal(r.state.will_renew, true);
  assert.deepEqual(r.aliases, []); // the app_user_id itself is not repeated as an alias
});

test('account link: from app_user_id, or from aliases when they name exactly one account', () => {
  assert.equal(accountOf(ev({ app_user_id: U.toUpperCase() })), U);
  assert.equal(accountOf(ev({ aliases: [ANON, U] })), U);
  assert.equal(accountOf(ev({ aliases: [U, V] })), null);
  assert.deepEqual(rec(ev({ app_user_id: U, aliases: [ANON, U] })).aliases.sort(), [ANON].sort());
});

test('free trial start is not paid; the renewal that converts it is', () => {
  assert.equal(isPaidEvent(ev({ period_type: 'TRIAL', price: 0 })), false);
  assert.equal(rec(ev({ period_type: 'TRIAL', price: 0 })).state.status, 'active');
  assert.equal(isPaidEvent(ev({ type: 'RENEWAL', period_type: 'NORMAL' })), true);
  assert.equal(isPaidEvent(ev({ price: 0 })), false);
  assert.equal(isPaidEvent(ev({ type: 'EXPIRATION' })), false);
});

test('every listed type maps to a change', () => {
  const t = (type: string, o: Partial<RcEvent> = {}) => rec(ev({ type, ...o }));
  assert.equal(t('RENEWAL').state.status, 'active');
  const cancel = t('CANCELLATION', { cancel_reason: 'UNSUBSCRIBE' });
  assert.equal(cancel.state.status, undefined, 'a plain cancellation keeps access until expiry');
  assert.equal(cancel.state.will_renew, false);
  assert.equal(cancel.state.cancel_reason, 'UNSUBSCRIBE');
  const refund = t('CANCELLATION', { cancel_reason: 'CUSTOMER_SUPPORT' });
  assert.equal(refund.state.status, 'expired');
  assert.ok(refund.state.refunded_at);
  const unc = t('UNCANCELLATION');
  assert.equal(unc.state.status, 'active');
  assert.equal(unc.state.canceled_at, null);
  assert.equal(unc.state.will_renew, true);
  const bill = t('BILLING_ISSUE');
  assert.equal(bill.state.billing_issue_at, new Date(TS).toISOString());
  assert.equal(bill.state.status, undefined, 'a billing issue does not end access (grace period)');
  assert.equal(bill.paid, false);
  const exp = t('EXPIRATION', { expiration_reason: 'UNSUBSCRIBE' });
  assert.equal(exp.state.status, 'expired');
  assert.equal(exp.state.will_renew, false);
  const pc = t('PRODUCT_CHANGE', { new_product_id: 'readaloud_pro_yearly:yearly' });
  assert.equal(pc.state.product_id, 'readaloud_pro_yearly:yearly');
  assert.equal(pc.state.status, 'active');
});

test('TEST, sandbox and other types are ledger-only (log_only), never state', () => {
  for (const e of [ev({ type: 'TEST' }), ev({ environment: 'SANDBOX' }), ev({ type: 'TRANSFER' }), ev({ type: 'SUBSCRIPTION_PAUSED' })]) {
    const r = rec(e);
    assert.equal(r.log_only, true);
    assert.equal(r.paid, false);
    assert.deepEqual(r.state, {});
  }
  assert.equal(interpretEvent(ev({ environment: 'SANDBOX' }), { acceptSandbox: true }).kind, 'record');
  assert.equal(rec({ ...ev({ environment: 'SANDBOX' }) }).log_only, true);
});

test('malformed: rejected', () => {
  assert.equal(interpretEvent(ev({ id: undefined }), cfg).kind, 'reject');
  assert.equal(interpretEvent(ev({ event_timestamp_ms: 'x' }), cfg).kind, 'reject');
});
