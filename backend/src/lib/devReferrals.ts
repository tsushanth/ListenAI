// Developer referrals. A person who answered the survey positively gets /developers?ref=<code>. When someone signs in
// on /developers with that code, a referral is recorded (or blocked as a self-referral). Both accounts get
// REFERRAL_GRANT_UNITS only after the referred account's first SUCCESSFUL API request, at most REFERRAL_CAP rewarded
// referrals per referrer and REFERRAL_CAMPAIGN_CAP in the whole campaign, each referred account once
// (dev_referrals.referred_user_id is unique). Past a cap the referral is still recorded, as 'capped', with no credits.
import { normalizeIp } from './cost/clientIp.js';
import { REFERRAL_CAMPAIGN_CAP, REFERRAL_CAP, REFERRAL_GRANT_UNITS } from './devSurvey.js';

// Public webmail: sharing one of these domains says nothing about two accounts being the same person.
export const PUBLIC_EMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'ymail.com', 'rocketmail.com',
  'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'pm.me', 'gmx.com', 'gmx.net', 'gmx.de', 'web.de',
  'mail.com', 'zoho.com', 'yandex.com', 'yandex.ru', 'mail.ru', 'qq.com', '163.com', '126.com', 'sina.com', 'naver.com', 'hanmail.net',
  'fastmail.com', 'tutanota.com', 'hey.com', 'rediffmail.com', 'libero.it', 'orange.fr', 'free.fr', 'laposte.net', 'bol.com.br',
  'uol.com.br', 'terra.com.br', 'yahoo.co.uk', 'yahoo.co.jp', 'yahoo.fr', 'yahoo.de', 'yahoo.com.br', 'hotmail.co.uk', 'outlook.de',
]);

/** Lower case; drops a +tag; for Gmail also drops dots. "A.B+test@gmail.com" -> "ab@gmail.com". */
export function normalizeEmail(email: string | null | undefined): string {
  const e = String(email ?? '').trim().toLowerCase();
  const at = e.lastIndexOf('@');
  if (at < 1) return e;
  let local = e.slice(0, at).replace(/\+.*$/, '');
  let domain = e.slice(at + 1);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  return `${local}@${domain}`;
}

export const emailDomain = (email: string | null | undefined): string => {
  const e = String(email ?? '').trim().toLowerCase();
  const at = e.lastIndexOf('@');
  return at < 0 ? '' : e.slice(at + 1);
};

export type BlockReason = 'same_account' | 'same_email' | 'same_domain' | 'same_ip' | 'no_email';

export interface SelfReferralFacts {
  referrerId: string;
  referredId: string;
  referrerEmail: string | null;
  referredEmail: string | null;
  referrerIps: string[];
  referredIps: string[];
}

/** null = allowed; otherwise the first rule that blocks it. IPs compare after normalizeIp (IPv6 by /64). */
export function selfReferralBlock(f: SelfReferralFacts): BlockReason | null {
  if (f.referrerId === f.referredId) return 'same_account';
  if (!f.referrerEmail || !f.referredEmail) return 'no_email';
  if (normalizeEmail(f.referrerEmail) === normalizeEmail(f.referredEmail)) return 'same_email';
  const d1 = emailDomain(f.referrerEmail);
  const d2 = emailDomain(f.referredEmail);
  if (d1 && d1 === d2 && !PUBLIC_EMAIL_DOMAINS.has(d1)) return 'same_domain';
  const mine = new Set(f.referrerIps.map(normalizeIp).filter((ip) => ip !== 'unknown'));
  if (f.referredIps.map(normalizeIp).some((ip) => ip !== 'unknown' && mine.has(ip))) return 'same_ip';
  return null;
}

export const REFERRAL_CODE_RE = /^[a-z0-9]{8,16}$/;

export interface ReferralRow { id: string; referrer_user_id: string; referred_user_id: string; status: string; created_at: string }

export interface ReferralDeps {
  codeOwner(code: string): Promise<string | null>;
  existingReferral(referredId: string): Promise<{ status: string } | null>;
  email(userId: string): Promise<string | null>;
  ips(userId: string): Promise<string[]>;
  /** Any successful API use by this account so far (metered usage or a 200 "Run it now"), optionally since a time. */
  hasSuccessfulUse(userId: string, since?: string): Promise<boolean>;
  insertReferral(row: { code: string; referrer_user_id: string; referred_user_id: string; status: 'pending' | 'blocked'; block_reason: string | null; claim_ip: string | null }): Promise<'ok' | 'duplicate'>;
  pendingReferrals(limit: number): Promise<ReferralRow[]>;
  /** Per-referrer cap and campaign-wide cap; past either the referral is stored as 'capped' with no credits. */
  reward(referralId: string, units: number, cap: number, campaignCap: number): Promise<string>;
}

export type ClaimResult =
  | { status: 'pending' }
  | { status: 'blocked'; reason: BlockReason | 'already_active' }
  | { status: 'ignored'; reason: 'bad_code' | 'unknown_code' | 'already_referred' };

/** Records a referral for the signed-in account `referredId`. Never throws for bad input. */
export async function claimReferral(deps: ReferralDeps, code: unknown, referredId: string, claimIp: string | null): Promise<ClaimResult> {
  const c = typeof code === 'string' ? code.trim().toLowerCase() : '';
  if (!REFERRAL_CODE_RE.test(c)) return { status: 'ignored', reason: 'bad_code' };
  const referrerId = await deps.codeOwner(c);
  if (!referrerId) return { status: 'ignored', reason: 'unknown_code' };
  if (await deps.existingReferral(referredId)) return { status: 'ignored', reason: 'already_referred' };
  const [referrerEmail, referredEmail, referrerIps, referredIps] = await Promise.all([
    deps.email(referrerId), deps.email(referredId), deps.ips(referrerId), deps.ips(referredId),
  ]);
  let reason: BlockReason | 'already_active' | null = selfReferralBlock({
    referrerId, referredId, referrerEmail, referredEmail, referrerIps, referredIps: claimIp ? [...referredIps, claimIp] : referredIps,
  });
  // A referral is for someone new to the API: an account that already made a successful request is not counted.
  if (!reason && referrerId !== referredId && (await deps.hasSuccessfulUse(referredId))) reason = 'already_active';
  if (reason === 'same_account') return { status: 'blocked', reason }; // nothing to store: a row needs two accounts' worth of meaning
  const ins = await deps.insertReferral({
    code: c, referrer_user_id: referrerId, referred_user_id: referredId,
    status: reason ? 'blocked' : 'pending', block_reason: reason, claim_ip: claimIp,
  });
  if (ins === 'duplicate') return { status: 'ignored', reason: 'already_referred' };
  return reason ? { status: 'blocked', reason } : { status: 'pending' };
}

/**
 * Rewards pending referrals whose referred account has made a successful request since the claim. Returns the
 * referral ids that were rewarded (the caller then pushes the new grants to the gateway). Never throws.
 */
export async function rewardPendingReferrals(deps: ReferralDeps, opts: { limit?: number; log?: (msg: string, extra?: object) => void } = {}): Promise<string[]> {
  const done: string[] = [];
  let rows: ReferralRow[] = [];
  try { rows = await deps.pendingReferrals(opts.limit ?? 200); } catch (err) { opts.log?.('referral sweep: could not list pending', { err: String(err) }); return done; }
  for (const r of rows) {
    try {
      if (!(await deps.hasSuccessfulUse(r.referred_user_id, r.created_at))) continue;
      const status = await deps.reward(r.id, REFERRAL_GRANT_UNITS, REFERRAL_CAP, REFERRAL_CAMPAIGN_CAP);
      if (status === 'rewarded') done.push(r.id);
      opts.log?.('referral sweep: decided', { referral: r.id, status });
    } catch (err) {
      opts.log?.('referral sweep: failed one', { referral: r.id, err: String(err) });
    }
  }
  return done;
}
