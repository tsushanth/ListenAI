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
// branches below hand the verified event to lib/webEntitlement.ts instead of the legacy handlers (which write a `users`
// table that no migration defines and never touch the table getUserTier() reads). When off, behaviour is unchanged.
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

// Handle checkout session completed
async function handleCheckoutCompleted(session: Stripe.Checkout.Session) {
  const customerId = session.customer as string;
  const subscriptionId = session.subscription as string;
  const customerEmail = session.customer_email || session.customer_details?.email;

  logger.info({
    sessionId: session.id,
    customerId,
    subscriptionId,
    email: customerEmail,
  }, 'Checkout completed');

  if (!customerEmail) {
    logger.warn({ sessionId: session.id }, 'No customer email in checkout session');
    return;
  }

  // Find user by email and update their subscription info
  const { data: user, error: findError } = await supabase
    .from('users')
    .select('id')
    .eq('email', customerEmail)
    .single();

  if (findError || !user) {
    logger.warn({ email: customerEmail, error: findError }, 'User not found for checkout');
    return;
  }

  // Update user with Stripe customer and subscription IDs
  const { error: updateError } = await supabase
    .from('users')
    .update({
      stripe_customer_id: customerId,
      stripe_subscription_id: subscriptionId,
      subscription_tier: 'pro',
      updated_at: new Date().toISOString(),
    })
    .eq('id', user.id);

  if (updateError) {
    logger.error({ userId: user.id, error: updateError }, 'Failed to update user subscription');
  } else {
    logger.info({ userId: user.id }, 'User subscription activated');
  }
}

// Another app's subscription ended: downgrade only a row that holds exactly this subscription (never match by customer,
// which several apps share). Anything else is another app's business.
async function revokeHeldSubscription(type: string, subscription: Stripe.Subscription) {
  const { data: user, error: findError } = await supabase
    .from('users')
    .select('id')
    .eq('stripe_subscription_id', subscription.id)
    .maybeSingle();
  if (findError) throw new Error(`users lookup failed: ${findError.message}`);
  if (!user) {
    logOtherApp(type, subscription.id);
    return;
  }
  const { error: updateError } = await supabase
    .from('users')
    .update({ subscription_tier: 'free', updated_at: new Date().toISOString() })
    .eq('id', user.id);
  if (updateError) logger.error({ userId: user.id, error: updateError }, 'Failed to end a held subscription');
  else logger.info({ userId: user.id, subscriptionId: subscription.id }, 'Held subscription ended (not a ReadAloud price)');
}

// Handle subscription updates
async function handleSubscriptionUpdate(subscription: Stripe.Subscription) {
  const customerId = subscription.customer as string;
  const status = subscription.status;

  logger.info({
    subscriptionId: subscription.id,
    customerId,
    status,
  }, 'Subscription updated');

  // Find user by Stripe customer ID
  const { data: user, error: findError } = await supabase
    .from('users')
    .select('id')
    .eq('stripe_customer_id', customerId)
    .single();

  if (findError || !user) {
    logger.warn({ customerId, error: findError }, 'User not found for subscription update');
    return;
  }

  // Determine tier based on subscription status
  const tier = ['active', 'trialing'].includes(status) ? 'pro' : 'free';

  const { error: updateError } = await supabase
    .from('users')
    .update({
      stripe_subscription_id: subscription.id,
      subscription_tier: tier,
      updated_at: new Date().toISOString(),
    })
    .eq('id', user.id);

  if (updateError) {
    logger.error({ userId: user.id, error: updateError }, 'Failed to update subscription status');
  }
}

// Handle subscription cancellation
async function handleSubscriptionCancelled(subscription: Stripe.Subscription) {
  const customerId = subscription.customer as string;

  logger.info({
    subscriptionId: subscription.id,
    customerId,
  }, 'Subscription cancelled');

  // Find user by Stripe customer ID
  const { data: user, error: findError } = await supabase
    .from('users')
    .select('id')
    .eq('stripe_customer_id', customerId)
    .single();

  if (findError || !user) {
    logger.warn({ customerId, error: findError }, 'User not found for subscription cancellation');
    return;
  }

  // Downgrade to free tier
  const { error: updateError } = await supabase
    .from('users')
    .update({
      subscription_tier: 'free',
      updated_at: new Date().toISOString(),
    })
    .eq('id', user.id);

  if (updateError) {
    logger.error({ userId: user.id, error: updateError }, 'Failed to downgrade subscription');
  } else {
    logger.info({ userId: user.id }, 'User downgraded to free tier');
  }
}

// Handle failed payments
async function handlePaymentFailed(invoice: Stripe.Invoice) {
  const customerId = invoice.customer as string;

  logger.warn({
    invoiceId: invoice.id,
    customerId,
    attemptCount: invoice.attempt_count,
  }, 'Payment failed');

  // Find user by Stripe customer ID
  const { data: user, error: findError } = await supabase
    .from('users')
    .select('id, email')
    .eq('stripe_customer_id', customerId)
    .single();

  if (findError || !user) {
    logger.warn({ customerId, error: findError }, 'User not found for payment failure');
    return;
  }

  // TODO: Send payment failure notification email
  logger.info({ userId: user.id, email: user.email }, 'Should notify user about payment failure');
}

export { router as stripeWebhookRouter };
