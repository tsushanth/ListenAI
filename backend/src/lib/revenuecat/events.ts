// Pure interpretation of a RevenueCat webhook event into a change to the paid record (migration 043). No I/O.
// Fields: https://www.revenuecat.com/docs/integrations/webhooks/event-types-and-fields
// Delivery is at-least-once and unordered: the store keeps an event-id ledger and applies state only from the newest event.

export interface RcEvent {
  id?: unknown; type?: unknown; app_user_id?: unknown; original_app_user_id?: unknown; aliases?: unknown;
  event_timestamp_ms?: unknown; purchased_at_ms?: unknown; expiration_at_ms?: unknown;
  product_id?: unknown; new_product_id?: unknown; entitlement_ids?: unknown; entitlement_id?: unknown;
  period_type?: unknown; environment?: unknown; store?: unknown; cancel_reason?: unknown; expiration_reason?: unknown;
  price?: unknown;
}

/** The state keys the event sets. A key that is absent keeps its stored value. */
export interface StatePatch {
  status?: 'active' | 'expired';
  product_id?: string | null;
  entitlement_ids?: string[];
  store?: string | null;
  environment?: string | null;
  period_type?: string | null;
  expires_at?: string | null;
  will_renew?: boolean | null;
  canceled_at?: string | null;
  cancel_reason?: string | null;
  billing_issue_at?: string | null;
  refunded_at?: string | null;
}

export interface ApplyRecord {
  event_id: string;
  event_type: string;
  event_ts_ms: number;
  app_user_id: string | null;
  user_id: string | null;
  aliases: string[];
  /** true: only the event ledger is written (TEST, sandbox, types that change nothing). */
  log_only: boolean;
  /** true: this event proves a real paid period (not a free trial). */
  paid: boolean;
  state: StatePatch;
}

export type Decision =
  | { kind: 'reject'; reason: string } // malformed: answered 400, RevenueCat retries are pointless but harmless
  | { kind: 'record'; record: ApplyRecord; note?: string };

export interface InterpretConfig { acceptSandbox: boolean }

export function configFromEnv(env: Record<string, string | undefined> = process.env): InterpretConfig {
  return { acceptSandbox: env.REVENUECAT_ACCEPT_SANDBOX === '1' };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUserUuid = (s: unknown): s is string => typeof s === 'string' && UUID_RE.test(s);

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());
const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []);

/**
 * The Supabase account an event belongs to. app_user_id is the last seen id and can still be the anonymous one the
 * purchase was made under; original_app_user_id and aliases are searched too, and count only when they name exactly
 * one account.
 */
export function accountOf(ev: RcEvent): string | null {
  if (isUserUuid(ev.app_user_id)) return ev.app_user_id.toLowerCase();
  const all = [ev.original_app_user_id, ...strArr(ev.aliases)].filter(isUserUuid).map((u) => u.toLowerCase());
  const distinct = [...new Set(all)];
  return distinct.length === 1 ? distinct[0]! : null;
}

/** Event types that carry a purchase or renewal. */
const PURCHASE_TYPES = new Set(['INITIAL_PURCHASE', 'RENEWAL', 'PRODUCT_CHANGE', 'UNCANCELLATION', 'NON_RENEWING_PURCHASE']);

/**
 * Whether the event proves money changed hands. A free trial start (period_type TRIAL) does not; a RENEWAL after a trial
 * is the conversion and does. A price of exactly 0 (a 100% promo) does not count.
 */
export function isPaidEvent(ev: RcEvent): boolean {
  const type = str(ev.type);
  if (!type || !PURCHASE_TYPES.has(type)) return false;
  const period = str(ev.period_type);
  if (period === 'TRIAL' || period === 'PROMOTIONAL') return false;
  const price = num(ev.price);
  if (price !== null && price <= 0) return false;
  return true;
}

export function interpretEvent(ev: RcEvent, cfg: InterpretConfig): Decision {
  const id = str(ev.id), type = str(ev.type), ts = num(ev.event_timestamp_ms);
  if (!id || !type || ts === null) return { kind: 'reject', reason: 'missing id/type/event_timestamp_ms' };

  const appUserId = str(ev.app_user_id);
  const aliases = [...new Set([...strArr(ev.aliases), ...(str(ev.original_app_user_id) ? [ev.original_app_user_id as string] : [])])]
    .filter((a) => a !== appUserId);
  const base = { event_id: id, event_type: type, event_ts_ms: ts, app_user_id: appUserId, user_id: accountOf(ev), aliases };
  const logOnly = (note: string): Decision => ({ kind: 'record', record: { ...base, log_only: true, paid: false, state: {} }, note });

  if (type === 'TEST') return logOnly('test event');
  if (ev.environment === 'SANDBOX' && !cfg.acceptSandbox) return logOnly('sandbox event');
  if (!appUserId) return logOnly('no app_user_id');

  const exp = num(ev.expiration_at_ms);
  const productId = type === 'PRODUCT_CHANGE' ? (str(ev.new_product_id) ?? str(ev.product_id)) : str(ev.product_id);
  const ents = [...strArr(ev.entitlement_ids), ...(str(ev.entitlement_id) ? [ev.entitlement_id as string] : [])];
  const common: StatePatch = {
    product_id: productId,
    store: str(ev.store),
    environment: str(ev.environment),
    ...(ents.length ? { entitlement_ids: ents } : {}),
    ...(str(ev.period_type) ? { period_type: str(ev.period_type) } : {}),
  };
  const rec = (state: StatePatch, note?: string): Decision =>
    ({ kind: 'record', record: { ...base, log_only: false, paid: isPaidEvent(ev), state }, ...(note ? { note } : {}) });

  switch (type) {
    case 'INITIAL_PURCHASE':
    case 'RENEWAL':
    case 'UNCANCELLATION':
      return rec({ ...common, status: 'active', expires_at: iso(exp), will_renew: true, canceled_at: null, cancel_reason: null, billing_issue_at: null });
    case 'PRODUCT_CHANGE':
      // Play/App Store send it when the change is made; the new product may start later. Access continues meanwhile.
      return rec({ ...common, status: 'active', ...(exp !== null ? { expires_at: iso(exp) } : {}) });
    case 'NON_RENEWING_PURCHASE':
      // One-time purchase: paid, but grants no subscription state here.
      return rec({}, 'non-renewing purchase');
    case 'CANCELLATION': {
      // Auto-renew turned off (still entitled until expiration) OR a refund (cancel_reason CUSTOMER_SUPPORT): access ends now.
      const reason = str(ev.cancel_reason);
      if (reason === 'CUSTOMER_SUPPORT') {
        return rec({ ...common, status: 'expired', expires_at: iso(ts), will_renew: false, canceled_at: iso(ts), cancel_reason: reason, refunded_at: iso(ts) });
      }
      return rec({ ...common, will_renew: false, canceled_at: iso(ts), cancel_reason: reason, ...(exp !== null ? { expires_at: iso(exp) } : {}) });
    }
    case 'BILLING_ISSUE':
      // The subscription has not expired: access follows expiration_at_ms (Play grace period).
      return rec({ ...common, billing_issue_at: iso(ts), ...(exp !== null ? { expires_at: iso(exp) } : {}) });
    case 'EXPIRATION':
      return rec({ ...common, status: 'expired', will_renew: false, expires_at: iso(exp ?? ts), ...(str(ev.expiration_reason) ? { cancel_reason: str(ev.expiration_reason) } : {}) });
    case 'SUBSCRIPTION_EXTENDED':
      return rec({ ...common, status: 'active', ...(exp !== null ? { expires_at: iso(exp) } : {}) });
    default:
      // TRANSFER, SUBSCRIPTION_PAUSED, TEMPORARY_ENTITLEMENT_GRANT, REFUND_REVERSED, ... : kept in the ledger only.
      return logOnly(`event type ${type} does not change the paid record`);
  }
}
