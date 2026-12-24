import test from 'node:test';
import assert from 'node:assert/strict';
import { selfReferralBlock, normalizeEmail, claimReferral, rewardPendingReferrals, type ReferralDeps, type ReferralRow } from './devReferrals.js';
import { REFERRAL_CAMPAIGN_CAP, REFERRAL_CAP, REFERRAL_GRANT_UNITS } from './devSurvey.js';

const base = { referrerId: 'r', referredId: 'n', referrerEmail: 'alice@gmail.com', referredEmail: 'bob@gmail.com', referrerIps: ['1.1.1.1'], referredIps: ['2.2.2.2'] };

test('normalizeEmail: case, +tag, gmail dots', () => {
  assert.equal(normalizeEmail('Puzzle.Verse.AI+w43test@GMAIL.com'), 'puzzleverseai@gmail.com');
  assert.equal(normalizeEmail('a.b+x@googlemail.com'), 'ab@gmail.com');
  assert.equal(normalizeEmail('a.b+x@company.io'), 'a.b@company.io');
});

test('self-referral rules', () => {
  assert.equal(selfReferralBlock(base), null);
  assert.equal(selfReferralBlock({ ...base, referredId: 'r' }), 'same_account');
  // our two test accounts: different accounts, same mailbox
  assert.equal(selfReferralBlock({ ...base, referrerEmail: 'puzzleverseai+w43test@gmail.com', referredEmail: 'puzzleverseai+w54test@gmail.com' }), 'same_email');
  assert.equal(selfReferralBlock({ ...base, referrerEmail: 'a@acme.io', referredEmail: 'b@acme.io' }), 'same_domain');
  assert.equal(selfReferralBlock({ ...base, referrerEmail: 'a@gmail.com', referredEmail: 'b@gmail.com' }), null, 'public webmail domain is not a match');
  assert.equal(selfReferralBlock({ ...base, referrerEmail: 'a@qq.com', referredEmail: 'b@qq.com' }), null);
  assert.equal(selfReferralBlock({ ...base, referredIps: ['9.9.9.9', '1.1.1.1'] }), 'same_ip');
  assert.equal(selfReferralBlock({ ...base, referrerIps: ['2001:db8:1:2::5'], referredIps: ['2001:db8:1:2:aaaa::1'] }), 'same_ip', 'IPv6 compared by /64');
  assert.equal(selfReferralBlock({ ...base, referredEmail: null }), 'no_email');
});

function fakeDeps(over: Partial<ReferralDeps> = {}) {
  const inserted: Array<Record<string, unknown>> = [];
  const rewarded: string[] = [];
  const state = { rewardedCount: 0, byReferrer: new Map<string, number>(), referrerOf: new Map<string, string>() };
  const deps: ReferralDeps = {
    codeOwner: async (c) => (c === 'abcdef1234' ? 'r' : null),
    existingReferral: async () => null,
    email: async (id) => ({ r: 'alice@gmail.com', n: 'bob@gmail.com', t2: 'puzzleverseai+w54test@gmail.com' } as Record<string, string>)[id] ?? null,
    ips: async (id) => (id === 'r' ? ['1.1.1.1'] : ['2.2.2.2']),
    hasSuccessfulUse: async () => false,
    insertReferral: async (row) => { inserted.push(row); return 'ok'; },
    pendingReferrals: async () => [],
    // Mirrors dev_referral_reward (migration 045): campaign cap first, then the per-referrer cap.
    reward: async (id, _u, cap, campaignCap) => {
      const who = state.referrerOf.get(id) ?? 'r';
      if (state.rewardedCount >= campaignCap) return 'capped';
      if ((state.byReferrer.get(who) ?? 0) >= cap) return 'capped';
      state.rewardedCount++; state.byReferrer.set(who, (state.byReferrer.get(who) ?? 0) + 1); rewarded.push(id); return 'rewarded';
    },
    ...over,
  };
  return { deps, inserted, rewarded, state };
}

test('claim: a fresh account is recorded as pending with its claim address', async () => {
  const f = fakeDeps();
  assert.deepEqual(await claimReferral(f.deps, 'ABCDEF1234', 'n', '3.3.3.3'), { status: 'pending' });
  assert.equal(f.inserted[0]!.status, 'pending');
  assert.equal(f.inserted[0]!.claim_ip, '3.3.3.3');
});

test('claim: blocked rules are stored with a reason; same account stores nothing', async () => {
  const t = fakeDeps({ email: async (id) => (id === 'r' ? 'puzzleverseai+w43test@gmail.com' : 'puzzleverseai+w54test@gmail.com') });
  assert.deepEqual(await claimReferral(t.deps, 'abcdef1234', 't2', null), { status: 'blocked', reason: 'same_email' });
  assert.equal(t.inserted[0]!.block_reason, 'same_email');
  const ip = fakeDeps();
  assert.deepEqual(await claimReferral(ip.deps, 'abcdef1234', 'n', '1.1.1.1'), { status: 'blocked', reason: 'same_ip' }, 'the claim address counts as the referred account\'s');
  const self = fakeDeps();
  assert.deepEqual(await claimReferral(self.deps, 'abcdef1234', 'r', null), { status: 'blocked', reason: 'same_account' });
  assert.equal(self.inserted.length, 0);
  const active = fakeDeps({ hasSuccessfulUse: async () => true });
  assert.deepEqual(await claimReferral(active.deps, 'abcdef1234', 'n', null), { status: 'blocked', reason: 'already_active' });
});

test('claim: bad or unknown codes and an already-referred account are ignored', async () => {
  const f = fakeDeps();
  assert.deepEqual(await claimReferral(f.deps, 'x', 'n', null), { status: 'ignored', reason: 'bad_code' });
  assert.deepEqual(await claimReferral(f.deps, 'zzzzzzzzzz', 'n', null), { status: 'ignored', reason: 'unknown_code' });
  const again = fakeDeps({ existingReferral: async () => ({ status: 'pending' }) });
  assert.deepEqual(await claimReferral(again.deps, 'abcdef1234', 'n', null), { status: 'ignored', reason: 'already_referred' });
  const race = fakeDeps({ insertReferral: async () => 'duplicate' });
  assert.deepEqual(await claimReferral(race.deps, 'abcdef1234', 'n', null), { status: 'ignored', reason: 'already_referred' });
  assert.equal(f.inserted.length, 0);
});

// The reward path with the self-referral rule out of the way (owner: test it in a unit test only, not live).
test('reward: only after a successful request since the claim, and at most REFERRAL_CAP per referrer', async () => {
  const rows: ReferralRow[] = Array.from({ length: REFERRAL_CAP + 2 }, (_, i) => ({ id: `ref${i}`, referrer_user_id: 'r', referred_user_id: `n${i}`, status: 'pending', created_at: '2027-01-05T10:00:00Z' }));
  const calls: Array<[string, string | undefined]> = [];
  const f = fakeDeps({
    pendingReferrals: async () => rows,
    hasSuccessfulUse: async (u, since) => { calls.push([u, since]); return u !== 'n0'; }, // n0 has not made a successful request yet
  });
  const done = await rewardPendingReferrals(f.deps);
  assert.equal(done.includes('ref0'), false, 'no reward before a successful request');
  assert.equal(done.length, REFERRAL_CAP, 'capped at 10');
  assert.deepEqual(calls[0], ['n0', '2027-01-05T10:00:00Z'], 'success is looked for since the claim');
  assert.equal(f.state.rewardedCount, REFERRAL_CAP);
});

test('reward: a failure on one referral does not stop the sweep', async () => {
  const rows: ReferralRow[] = [
    { id: 'a', referrer_user_id: 'r', referred_user_id: 'x', status: 'pending', created_at: '2027-01-05T10:00:00Z' },
    { id: 'b', referrer_user_id: 'r', referred_user_id: 'y', status: 'pending', created_at: '2027-01-05T10:00:00Z' },
  ];
  const f = fakeDeps({ pendingReferrals: async () => rows, hasSuccessfulUse: async (u) => { if (u === 'x') throw new Error('db'); return true; } });
  assert.deepEqual(await rewardPendingReferrals(f.deps), ['b']);
});

test('reward: at most REFERRAL_CAMPAIGN_CAP (20) rewarded in the whole campaign, per-referrer cap still 10', async () => {
  // 4 referrers with 8 successful referrals each = 32 candidates; only 20 may be rewarded.
  const rows: ReferralRow[] = [];
  for (const who of ['r1', 'r2', 'r3', 'r4']) for (let i = 0; i < 8; i++) rows.push({ id: `${who}-${i}`, referrer_user_id: who, referred_user_id: `${who}n${i}`, status: 'pending', created_at: '2027-01-05T10:00:00Z' });
  const f = fakeDeps({ pendingReferrals: async () => rows, hasSuccessfulUse: async () => true });
  for (const r of rows) f.state.referrerOf.set(r.id, r.referrer_user_id);
  const done = await rewardPendingReferrals(f.deps);
  assert.equal(REFERRAL_CAMPAIGN_CAP, 20);
  assert.equal(done.length, 20);
  assert.equal(f.state.rewardedCount * 2 * REFERRAL_GRANT_UNITS, 2_000_000, 'worst case 2,000,000 characters, both sides');
  // A second sweep (new pending rows after the cap) rewards nothing more.
  const late: ReferralRow[] = [{ id: 'late', referrer_user_id: 'r5', referred_user_id: 'z', status: 'pending', created_at: '2027-01-06T10:00:00Z' }];
  assert.deepEqual(await rewardPendingReferrals({ ...f.deps, pendingReferrals: async () => late }), []);
  // Per-referrer cap still applies under the campaign cap: one referrer with 12 gets 10.
  const one = fakeDeps({ pendingReferrals: async () => Array.from({ length: 12 }, (_, i) => ({ id: `o${i}`, referrer_user_id: 'r', referred_user_id: `x${i}`, status: 'pending', created_at: '2027-01-05T10:00:00Z' })), hasSuccessfulUse: async () => true });
  assert.equal((await rewardPendingReferrals(one.deps)).length, REFERRAL_CAP);
});
