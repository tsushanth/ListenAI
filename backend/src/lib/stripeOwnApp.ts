/**
 * One Stripe account serves every app (VibeBuild, ScribeAI, Meeting Mind, TidyMail, ...), and every app's webhook endpoint
 * receives every app's events. The same person can be one Stripe customer for several apps, so matching by email or by
 * customer id alone gives ReadAloud Pro for another app's payment, or ends ReadAloud Pro on another app's cancellation.
 *
 * An event is ReadAloud's only when its price belongs to ReadAloud's own product, or (checkout) when ReadAloud's own
 * checkout marked it. Everything else is answered 200, logged as other_app, and changes nothing. Realtime TTS events have
 * their own branch in routes/stripeWebhook.ts (metadata.product) and are not decided here.
 */
import type Stripe from 'stripe';
import { logger } from './logger.js';
import { WEB_CHECKOUT_SOURCE } from './webEntitlement.js';

/** "ReadAloudAI" in the live Stripe account: $7.99 weekly and $39.99 yearly (read 2026-12-15). */
export const READALOUD_PRODUCT = 'prod_Tr2h1eQzi1raTV';
/** metadata.app that ReadAloud's own web checkout puts on its sessions and subscriptions. */
export const READALOUD_APP = 'readaloud';

/** ReadAloud product ids: the one above plus any in STRIPE_READALOUD_PRODUCTS (comma separated), read per call. */
export function readAloudProducts(env: Record<string, string | undefined> = process.env): Set<string> {
  const extra = String(env.STRIPE_READALOUD_PRODUCTS ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  return new Set([READALOUD_PRODUCT, ...extra]);
}

type PriceLike = string | { id?: string | null; product?: string | { id?: string | null } | null } | null | undefined;
type ItemLike = { price?: PriceLike } | null | undefined;

const productOf = (price: PriceLike): string | null => {
  if (!price || typeof price === 'string') return null;
  const p = price.product;
  return typeof p === 'string' ? p : p?.id ?? null;
};

/** True when any item's price is on a ReadAloud product. Unknown price or no items: false. */
export function itemsAreReadAloud(items: ItemLike[] | null | undefined, env: Record<string, string | undefined> = process.env): boolean {
  const products = readAloudProducts(env);
  return (items ?? []).some((it) => {
    const product = productOf(it?.price);
    return product !== null && products.has(product);
  });
}

export function isReadAloudSubscription(sub: Stripe.Subscription | null | undefined, env: Record<string, string | undefined> = process.env): boolean {
  return itemsAreReadAloud((sub?.items?.data ?? []) as ItemLike[], env);
}

/** ReadAloud's own checkout marks its sessions: metadata.app = 'readaloud' (and, since before that, metadata.source). */
export function hasReadAloudMarker(metadata: Stripe.Metadata | null | undefined): boolean {
  return metadata?.app === READALOUD_APP || metadata?.source === WEB_CHECKOUT_SOURCE;
}

/**
 * Whether a completed checkout session is ReadAloud's: its marker, else the products actually bought. `lineItems` lists the
 * session's line items from Stripe; it throws on Stripe trouble, so the route answers 5xx and Stripe retries.
 */
export async function isReadAloudCheckout(
  session: Stripe.Checkout.Session,
  lineItems: (sessionId: string) => Promise<ItemLike[]>,
  env: Record<string, string | undefined> = process.env,
): Promise<boolean> {
  if (hasReadAloudMarker(session.metadata)) return true;
  const embedded = session.line_items?.data as ItemLike[] | undefined;
  if (embedded && itemsAreReadAloud(embedded, env)) return true;
  if (!session.id) return false;
  return itemsAreReadAloud(await lineItems(session.id), env);
}

/** Invoice lines carry the price too; used only to keep other apps' payment failures out of ReadAloud's logs. */
export function invoiceIsReadAloud(invoice: Stripe.Invoice, env: Record<string, string | undefined> = process.env): boolean {
  return itemsAreReadAloud((invoice.lines?.data ?? []) as ItemLike[], env);
}

/** Another app's event: routine, logged once at info, never an alert. */
export function logOtherApp(type: string, subject: string | null | undefined): void {
  logger.info({ type: String(type).slice(0, 60), subject: subject ?? null, outcome: 'other_app' }, 'Stripe event for another app ignored');
}
