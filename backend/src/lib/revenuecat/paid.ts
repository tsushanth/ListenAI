// "Has this person paid?" from the RevenueCat paid record (migration 043, fed by the RevenueCat webhook).
// Used to leave paying users out of win-back offers. Sandbox rows never count.
import type { PaidRow, RevenueCatStore } from './store.js';

export interface PaidStatus {
  /** A real paid period (not a free trial) was seen at least once. */
  everPaid: boolean;
  /** Entitled right now: active and not past expiry (includes a trial and a cancelled-but-not-yet-expired period). */
  activeNow: boolean;
}

export function paidStatusOf(rows: PaidRow[], nowMs: number): PaidStatus {
  let everPaid = false, activeNow = false;
  for (const r of rows) {
    if (r.environment === 'SANDBOX') continue;
    if (r.ever_paid) everPaid = true;
    if (r.status === 'active' && (r.expires_at === null || Date.parse(r.expires_at) > nowMs)) activeNow = true;
  }
  return { everPaid, activeNow };
}

/** Win-back offers go only to people with no paid record and no current subscription or trial. */
export function winbackEligibleFrom(s: PaidStatus): boolean {
  return !s.everPaid && !s.activeNow;
}

export interface WinbackAnswer { eligible: boolean; reason: 'paid' | 'subscribed' | 'no_paid_record' | 'lookup_failed' }

/** Fails safe: when the record cannot be read, the person is NOT offered win-back (a payer must never get one). */
export async function winbackEligibility(
  store: Pick<RevenueCatStore, 'findPaidRows'>, q: { userId?: string | null; appUserIds?: string[] }, nowMs = Date.now(),
): Promise<WinbackAnswer> {
  let rows: PaidRow[];
  try { rows = await store.findPaidRows(q); } catch { return { eligible: false, reason: 'lookup_failed' }; }
  const s = paidStatusOf(rows, nowMs);
  if (s.everPaid) return { eligible: false, reason: 'paid' };
  if (s.activeNow) return { eligible: false, reason: 'subscribed' };
  return { eligible: true, reason: 'no_paid_record' };
}
