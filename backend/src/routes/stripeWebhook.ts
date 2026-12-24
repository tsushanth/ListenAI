import { Router, Request, Response } from 'express';
import { signalWebhookFailure } from '../lib/failureSignals.js';
import Stripe from 'stripe';
import { logger } from '../lib/logger.js';
import { supabase } from '../lib/supabaseClient.js';
import { safeEvent, recordEvent } from '../lib/eventLog.js';
import { activateBillingFromCheckout, deactivateBillingForSubscription, syncBillingFromSubscription } from '../lib/realtimeTtsBilling.js';
import { handleStripeEvent, webProEntitlementEnabled, type EntitlementStore } from '../lib/webEntitlement.js';
import { supabaseEntitlementStore } from '../lib/webEntitlementStore.js';
import { isReadAloudCheckout, isReadAloudSubscription, invoiceIsReadAloud, logOtherApp } from '../lib/stripeOwnApp.js';

// realtime-tts checkouts/subscriptions are tagged with this metadata so they
// can be routed away from ReadAloud's own "pro" subscription handlers below
// — both fire the same Stripe event types, but a realtime-tts subscription
// happens to use a different (freshly-created) Stripe Customer than a user's
// main ReadAloud subscription, so the existing handlers would silently no-op
// on it rather than corrupt anything. Branching explicitly is safer than
// relying on that non-collision by accident.
function isRealtimeTtsEvent(metadata: Stripe.Metadata | null | undefined): boolean {
  return metadata?.product === 'realtime-tts-api';
}

const router = Router();

// ReadAloud web Pro entitlement (DEPLOY-ON-MERGE, inert until WEB_PRO_ENTITLEMENT_ENABLED=true). When on, the non-realtime-tts
// branches below hand the verified event to lib/webEntitlement.ts instead of the legacy handlers (which write `subscriptions`
// directly, see below). When off, behaviour is unchanged.
let entitlementStore: EntitlementStore = supabaseEntitlementStore;
/** Test seam: swap the store the web-Pro path writes to. */
export function __setEntitlementStoreForTests(store: EntitlementStore | null): void {
  entitlementStore = store ?? supabaseEntitlementStore;
}

async function applyWebProEvent(event: Stripe.Event): Promise<void> {
  const result = await handleStripeEvent(event, { store: entitlementStore });
  if (result.outcome === 'unresolved') {
    // A customer paid for ReadAloud Pro on the web and no account could be matched: the owner has to act.
    logger.error({ eventId: event.id, reason: result.reason }, 'Web Pro checkout could not be matched to an account');
    signalWebhookFailure('USER_UNRESOLVED', { event: String(event.type).slice(0, 60) });
  } else {
    logger.info({ eventId: event.id, type: event.type, outcome: result.outcome }, 'Web Pro event processed');
  }
}

// Initialize Stripe
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || '', {
  apiVersion: '2023-10-16',
});

/** Line items of a checkout session (one page is plenty: ReadAloud sells one item per session). Throws on Stripe trouble -> 5xx -> retried. */
async function checkoutLineItems(sessionId: string) {
  const list = await stripe.checkout.sessions.listLineItems(sessionId, { limit: 20 });
  return list?.data ?? [];
}

/** Statuses that can only take access away. Another app's subscription may still end a row that already holds it. */
const REVOKING_STATUSES = new Set(['canceled', 'unpaid', 'incomplete_expired', 'paused']);
const revokes = (type: string, sub: Stripe.Subscription) => type === 'customer.subscription.deleted' || REVOKING_STATUSES.has(sub.status);

// Stripe webhook handler
// Note: This route needs raw body, not JSON parsed
router.post('/stripe', async (req: Request, res: Response): Promise<void> => {
  // Read per request and fail closed: with no secret configured nothing can be verified, so refuse
  // everything (Stripe retries) instead of verifying against an empty key.
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    logger.error('STRIPE_WEBHOOK_SECRET is not set: refusing webhook');
    signalWebhookFailure('SECRET_MISSING');
    res.status(503).json({ error: 'Webhook not configured' });
    return;
  }

  const signature = req.headers['stripe-signature'] as string;

  if (!signature) {
    logger.warn('Missing stripe-signature header');
    res.status(400).json({ error: 'Missing signature' });
    return;
  }

  let event: Stripe.Event;

  try {
    // req.body should be raw buffer for Stripe signature verification
    event = stripe.webhooks.constructEvent(req.body, signature, webhookSecret);
  } catch (err) {
    logger.error({ err }, 'Webhook signature verification failed');
    signalWebhookFailure('SIGNATURE_INVALID');
    res.status(400).json({ error: 'Invalid signature' });
    return;
  }

  logger.info({ type: event.type, id: event.id }, 'Stripe webhook received');

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session;
        if (isRealtimeTtsEvent(session.metadata)) {
          await activateBillingFromCheckout(session);
        } else if (!(await isReadAloudCheckout(session, checkoutLineItems))) {
          logOtherApp(event.type, session.id);
        } else if (webProEntitlementEnabled()) {
          await applyWebProEvent(event);
        } else {
          await handleCheckoutCompleted(session);
        }
        break;
      }

      case 'customer.subscription.created':
      case 'customer.subscription.updated': {
        const subscription = event.data.object as Stripe.Subscription;
        if (!isRealtimeTtsEvent(subscription.metadata)) {
          if (!isReadAloudSubscription(subscription)) {
            // Not a ReadAloud price. Only ending access on a row that already holds this subscription is still applied.
            if (!revokes(event.type, subscription)) logOtherApp(event.type, subscription.id);
            else if (webProEntitlementEnabled()) await applyWebProEvent(event);
            else await revokeHeldSubscription(event.type, subscription);
          } else if (webProEntitlementEnabled()) await applyWebProEvent(event);
          else await handleSubscriptionUpdate(subscription);
        } else if (event.type === 'customer.subscription.updated') {
          // canceled/unpaid/incomplete_expired deactivate; active again (with a payment method) re-activates;
          // past_due is a grace period and is left as-is. Comped rows are never touched.
          await syncBillingFromSubscription(subscription);
        }
        break;
      }

      case 'customer.subscription.deleted': {
        const subscription = event.data.object as Stripe.Subscription;
        if (isRealtimeTtsEvent(subscription.metadata)) {
          await deactivateBillingForSubscription(subscription.id);
        } else if (webProEntitlementEnabled()) {
          // The web Pro ledger finds the row by subscription id, so another app's cancellation can only end a row it holds.
          await applyWebProEvent(event);
        } else if (!isReadAloudSubscription(subscription)) {
          await revokeHeldSubscription(event.type, subscription);
        } else {
          await handleSubscriptionCancelled(subscription);
        }
        break;
      }

      case 'invoice.payment_succeeded': {
        const invoice = event.data.object as Stripe.Invoice;
        logger.info({ invoiceId: invoice.id }, 'Payment succeeded');
        break;
      }

      case 'invoice.payment_failed': {
        const invoice = event.data.object as Stripe.Invoice;
        // The web Pro ledger only acts on an invoice for a subscription it already holds.
        if (webProEntitlementEnabled()) await applyWebProEvent(event);
        else if (!invoiceIsReadAloud(invoice)) logOtherApp(event.type, invoice.id);
        else await handlePaymentFailed(invoice);
        break;
      }

      default:
        logger.info({ type: event.type }, 'Unhandled webhook event type');
    }

    res.json({ received: true });
  } catch (error) {
    logger.error({ error, eventType: event.type }, 'Webhook handler error');
    void safeEvent(recordEvent, { kind: 'webhook_failed', detail: `${event.type}: ${error instanceof Error ? error.message : String(error)}` });
    signalWebhookFailure('HANDLER_FAILED', { event: String(event.type).slice(0, 60) });
    res.status(500).json({ error: 'Webhook handler failed' });
  }
});

// ---- Legacy path (WEB_PRO_ENTITLEMENT_ENABLED unset, what production runs) ----
// These handlers used to read and write a `users` table that does not exist in the database (no migration defines it),
// so every lookup failed with "Could not find the table 'public.users'": a cancellation of another app's subscription
// answered 500 and Stripe retried it (5 failures on 2026-12-22/23, one ScribeAI subscription), and a ReadAloud checkout
// on this path would have granted nothing. They now use the real tables: `subscriptions` (one row per user, the table
// getUserTier() reads, holding the Stripe ids) and `app_users` (email lookup). A comped row (plan `unlimited`) is never
// lowered or replaced here.
interface SubRow { user_id: string; plan_id: string; status: string; stripe_customer_id: string | null; stripe_subscription_id: string | null }
const SUB_COLUMNS = 'user_id, plan_id, status, stripe_customer_id, stripe_subscription_id';
const COMPED_PLAN = 'unlimited';

/** First subscriptions row matching one column; throws on a database error so the event is retried. */
async function subscriptionBy(column: 'stripe_subscription_id' | 'stripe_customer_id', value: string | null | undefined): Promise<SubRow | null> {
  if (!value) return null;
  const { data, error } = await supabase.from('subscriptions').select(SUB_COLUMNS).eq(column, value);
  if (error) throw new Error(`subscriptions lookup failed: ${error.message}`);
  return ((data ?? []) as SubRow[])[0] ?? null;
}

async function updateSubscriptionRow(userId: string, patch: Record<string, unknown>): Promise<void> {
  const { error } = await supabase.from('subscriptions').update({ ...patch, updated_at: new Date().toISOString() }).eq('user_id', userId);
  if (error) throw new Error(`subscriptions update failed: ${error.message}`);
}

/** Stripe subscription status -> subscriptions.status (enum active, trialing, past_due, canceled, expired). */
function rowStatus(stripeStatus: string): 'active' | 'trialing' | 'past_due' | 'canceled' {
  return stripeStatus === 'active' || stripeStatus === 'trialing' || stripeStatus === 'past_due' ? stripeStatus : 'canceled';
}

/** The account a checkout belongs to: the id our own checkout put on it, else a unique app_users email match. */
async function checkoutUserId(session: Stripe.Checkout.Session): Promise<string | null> {
  const marked = session.client_reference_id || session.metadata?.user_id;
  if (marked) return marked;
  const email = (session.customer_email || session.customer_details?.email || '').trim().toLowerCase();
  if (!email) return null;
  const { data, error } = await supabase.from('app_users').select('id').eq('email', email);
  if (error) throw new Error(`app_users lookup failed: ${error.message}`);
  const rows = (data ?? []) as Array<{ id: string }>;
  return rows.length === 1 ? rows[0]!.id : null;
}

// Handle checkout session completed
async function handleCheckoutCompleted(session: Stripe.Checkout.Session) {
  const customerId = session.customer as string;
  const subscriptionId = session.subscription as string;
  logger.info({ sessionId: session.id, customerId, subscriptionId }, 'Checkout completed');

  const userId = await checkoutUserId(session);
  if (!userId) {
    logger.warn({ sessionId: session.id }, 'No account found for checkout');
    signalWebhookFailure('USER_UNRESOLVED', { event: 'checkout.session.completed' });
    return;
  }
  const { data, error: findError } = await supabase.from('subscriptions').select(SUB_COLUMNS).eq('user_id', userId);
  if (findError) throw new Error(`subscriptions lookup failed: ${findError.message}`);
  const existing = ((data ?? []) as SubRow[])[0];
  if (existing?.plan_id === COMPED_PLAN) {
    logger.info({ userId }, 'Checkout for a comped account: plan left as is');
    return;
  }
  const { error } = await supabase.from('subscriptions').upsert(
    { user_id: userId, plan_id: 'pro', status: 'active', stripe_customer_id: customerId, stripe_subscription_id: subscriptionId, canceled_at: null, updated_at: new Date().toISOString() },
    { onConflict: 'user_id' },
  );
  if (error) throw new Error(`subscriptions upsert failed: ${error.message}`);
  logger.info({ userId }, 'User subscription activated');
}

// Another app's subscription ended: downgrade only a row that holds exactly this subscription (never match by customer,
// which several apps share). Anything else is another app's business.
async function revokeHeldSubscription(type: string, subscription: Stripe.Subscription) {
  const row = await subscriptionBy('stripe_subscription_id', subscription.id);
  if (!row) {
    logOtherApp(type, subscription.id);
    return;
  }
  if (row.plan_id === COMPED_PLAN) return;
  await updateSubscriptionRow(row.user_id, { plan_id: 'free', status: 'canceled', canceled_at: new Date().toISOString() });
  logger.info({ userId: row.user_id, subscriptionId: subscription.id }, 'Held subscription ended (not a ReadAloud price)');
}

// Handle subscription updates
async function handleSubscriptionUpdate(subscription: Stripe.Subscription) {
  const customerId = subscription.customer as string;
  const status = subscription.status;
  logger.info({ subscriptionId: subscription.id, customerId, status }, 'Subscription updated');

  const row = (await subscriptionBy('stripe_subscription_id', subscription.id)) ?? (await subscriptionBy('stripe_customer_id', customerId));
  if (!row) {
    logger.warn({ customerId, subscriptionId: subscription.id }, 'No subscription row for subscription update');
    return;
  }
  if (row.plan_id === COMPED_PLAN) return;
  const tier = ['active', 'trialing'].includes(status) ? 'pro' : 'free';
  await updateSubscriptionRow(row.user_id, { stripe_subscription_id: subscription.id, plan_id: tier, status: rowStatus(status) });
}

// Handle subscription cancellation (a ReadAloud price): ends only the row holding this exact subscription.
async function handleSubscriptionCancelled(subscription: Stripe.Subscription) {
  logger.info({ subscriptionId: subscription.id, customerId: subscription.customer }, 'Subscription cancelled');
  const row = await subscriptionBy('stripe_subscription_id', subscription.id);
  if (!row) {
    logger.warn({ subscriptionId: subscription.id }, 'No subscription row for subscription cancellation');
    return;
  }
  if (row.plan_id === COMPED_PLAN) return;
  await updateSubscriptionRow(row.user_id, { plan_id: 'free', status: 'canceled', canceled_at: new Date().toISOString() });
  logger.info({ userId: row.user_id }, 'User downgraded to free tier');
}

// Handle failed payments
async function handlePaymentFailed(invoice: Stripe.Invoice) {
  const customerId = invoice.customer as string;
  logger.warn({ invoiceId: invoice.id, customerId, attemptCount: invoice.attempt_count }, 'Payment failed');
  const row = await subscriptionBy('stripe_customer_id', customerId);
  if (!row) {
    logger.warn({ customerId }, 'No subscription row for payment failure');
    return;
  }
  // TODO: Send payment failure notification email
  logger.info({ userId: row.user_id }, 'Should notify user about payment failure');
}

export { router as stripeWebhookRouter };
