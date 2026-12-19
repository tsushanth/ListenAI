import { supabase } from '../supabaseClient.js';
import { isUserUuid, type ApplyRecord } from './events.js';

/** RevenueCat ids look like a uuid or "$RCAnonymousID:<hex>". Anything else is not looked up (it goes into a PostgREST filter). */
export const isSafeAppUserId = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9$:_.-]{1,128}$/.test(s);

export type ApplyResult = 'applied' | 'duplicate' | 'stale' | 'logged';

export interface PaidRow {
  app_user_id: string;
  user_id: string | null;
  status: 'active' | 'expired';
  expires_at: string | null;
  ever_paid: boolean;
  environment: string | null;
}

export interface RevenueCatStore {
  apply(rec: ApplyRecord): Promise<ApplyResult>;
  /** Rows of a signed-in account and/or of RevenueCat app user ids (matched on app_user_id or aliases). */
  findPaidRows(q: { userId?: string | null; appUserIds?: string[] }): Promise<PaidRow[]>;
}

const RESULTS: readonly string[] = ['applied', 'duplicate', 'stale', 'logged'];
const COLS = 'app_user_id, user_id, status, expires_at, ever_paid, environment';

export const supabaseRevenueCatStore: RevenueCatStore = {
  async apply(rec) {
    const { data, error } = await supabase.rpc('apply_revenuecat_event', { p: rec });
    if (error) throw error;
    if (typeof data !== 'string' || !RESULTS.includes(data)) throw new Error(`unexpected apply result ${String(data)}`);
    return data as ApplyResult;
  },
  async findPaidRows({ userId, appUserIds = [] }) {
    const out = new Map<string, PaidRow>();
    const add = (rows: unknown) => { for (const r of (rows ?? []) as PaidRow[]) out.set(r.app_user_id, r); };
    if (userId && isUserUuid(userId)) {
      const a = await supabase.from('revenuecat_entitlements').select(COLS).or(`user_id.eq.${userId},app_user_id.eq.${userId}`);
      if (a.error) throw a.error;
      add(a.data);
    }
    const ids = appUserIds.filter(isSafeAppUserId).slice(0, 5);
    if (ids.length) {
      const b = await supabase.from('revenuecat_entitlements').select(COLS).in('app_user_id', ids);
      if (b.error) throw b.error;
      add(b.data);
      const c = await supabase.from('revenuecat_entitlements').select(COLS).overlaps('aliases', ids);
      if (c.error) throw c.error;
      add(c.data);
    }
    return [...out.values()];
  },
};
