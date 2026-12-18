import test from 'node:test';
import assert from 'node:assert/strict';
import { FreeLimit, freeDailySessions, freeLimitCapable, isProClaim } from './freeLimit.js';
import { getPaywallTuning, parsePaywallMode } from './paywallConfig.js';

const DAY = 86_400_000;

test('freeDailySessions: default 20, 0 turns it off, garbage falls back', () => {
  assert.equal(freeDailySessions({}), 20);
  assert.equal(freeDailySessions({ FREE_DAILY_SESSIONS: '0' }), 0);
  assert.equal(freeDailySessions({ FREE_DAILY_SESSIONS: '35' }), 35);
  assert.equal(freeDailySessions({ FREE_DAILY_SESSIONS: '-3' }), 20);
  assert.equal(freeDailySessions({ FREE_DAILY_SESSIONS: 'lots' }), 20);
});

test('FreeLimit counts per bucket, refuses past the limit until the next UTC day, and refunds', () => {
  let now = 10 * DAY + 1000;
  const fl = new FreeLimit({ FREE_DAILY_SESSIONS: '2' }, () => now);
  assert.equal(fl.admit('a', false).ok, true);
  assert.equal(fl.admit('a', false).ok, true);
  const d = fl.admit('a', false);
  assert.equal(d.ok, false);
  if (!d.ok) {
    assert.equal(d.body.error, 'FREE_LIMIT_REACHED');
    assert.equal(d.retryAfterSeconds, Math.ceil((DAY - 1000) / 1000));
  }
  assert.equal(fl.admit('b', false).ok, true, 'other callers are not affected');
  assert.deepEqual(fl.admit('a', true), { ok: true, counted: false }, 'Pro skips the limit');
  fl.refund('a');
  assert.equal(fl.admit('a', false).ok, true, 'a refunded session can be used again');
  now = 11 * DAY;
  assert.equal(fl.admit('a', false).ok, true, 'a new UTC day starts fresh');
});

test('FreeLimit off (0) never counts or refuses', () => {
  const fl = new FreeLimit({ FREE_DAILY_SESSIONS: '0' });
  for (let i = 0; i < 100; i++) assert.deepEqual(fl.admit('a', false), { ok: true, counted: false });
});

test('isProClaim accepts only "1"', () => {
  assert.equal(isProClaim('1'), true);
  assert.equal(isProClaim(' 1 '), true);
  assert.equal(isProClaim('true'), false);
  assert.equal(isProClaim(undefined), false);
  assert.equal(isProClaim(['1', '1']), false);
});

test('paywall mode: limits/off push installed-app tuning to the maximum it accepts; unknown is soft', () => {
  assert.equal(parsePaywallMode('limits'), 'limits');
  assert.equal(parsePaywallMode(' OFF '), 'off');
  assert.equal(parsePaywallMode('aggressive'), 'aggressive');
  assert.equal(parsePaywallMode('nonsense'), 'soft');
  assert.equal(parsePaywallMode(undefined), 'soft');
  assert.deepEqual(getPaywallTuning('limits'), { minOpensAfterFirstListen: 20, openLimitWithoutListen: 50, cooldownHours: 720 });
  assert.deepEqual(getPaywallTuning('off'), { minOpensAfterFirstListen: 20, openLimitWithoutListen: 50, cooldownHours: 720 });
  assert.deepEqual(getPaywallTuning('soft'), { minOpensAfterFirstListen: 2, openLimitWithoutListen: 3, cooldownHours: 24 });
});

test('freeLimitCapable accepts only "1"', () => {
  assert.equal(freeLimitCapable('1'), true);
  assert.equal(freeLimitCapable(undefined), false);
  assert.equal(freeLimitCapable('yes'), false);
});
