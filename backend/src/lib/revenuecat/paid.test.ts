// Run: npm test. Paid status and win-back eligibility from the RevenueCat paid record.
import test from 'node:test';
import assert from 'node:assert/strict';
import { paidStatusOf, winbackEligibility } from './paid.js';
import type { PaidRow } from './store.js';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const row = (o: Partial<PaidRow> = {}): PaidRow => ({
  app_user_id: '$RCAnonymousID:a', user_id: null, status: 'active', expires_at: new Date(NOW + 86400_000).toISOString(),
  ever_paid: true, environment: 'PRODUCTION', ...o,
});
const store = (rows: PaidRow[] | Error) => ({ findPaidRows: async () => { if (rows instanceof Error) throw rows; return rows; } });

test('paidStatusOf: ever paid, active now, sandbox ignored', () => {
  assert.deepEqual(paidStatusOf([], NOW), { everPaid: false, activeNow: false });
  assert.deepEqual(paidStatusOf([row()], NOW), { everPaid: true, activeNow: true });
  assert.deepEqual(paidStatusOf([row({ status: 'expired' })], NOW), { everPaid: true, activeNow: false });
  assert.deepEqual(paidStatusOf([row({ expires_at: new Date(NOW - 1).toISOString() })], NOW), { everPaid: true, activeNow: false });
  assert.deepEqual(paidStatusOf([row({ ever_paid: false })], NOW), { everPaid: false, activeNow: true }); // trial
  assert.deepEqual(paidStatusOf([row({ environment: 'SANDBOX' })], NOW), { everPaid: false, activeNow: false });
});

test('win-back: paid or subscribed people are excluded; unknown people are eligible; lookup failure is not eligible', async () => {
  assert.deepEqual(await winbackEligibility(store([row({ status: 'expired' })]), { userId: 'u' }, NOW), { eligible: false, reason: 'paid' });
  assert.deepEqual(await winbackEligibility(store([row({ ever_paid: false })]), { userId: 'u' }, NOW), { eligible: false, reason: 'subscribed' });
  assert.deepEqual(await winbackEligibility(store([]), { userId: 'u' }, NOW), { eligible: true, reason: 'no_paid_record' });
  assert.deepEqual(await winbackEligibility(store(new Error('db down')), { userId: 'u' }, NOW), { eligible: false, reason: 'lookup_failed' });
});
