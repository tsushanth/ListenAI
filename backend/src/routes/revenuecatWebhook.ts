// POST /api/webhooks/revenuecat: RevenueCat -> the paid record (migration 043). Auth: the Authorization header set in the
// RevenueCat dashboard must equal Fly secret REVENUECAT_WEBHOOK_AUTH (503 while unset: fail closed). RevenueCat treats 200 as
// delivered and retries anything else, so store failures answer 500 and repeat deliveries answer 200 'duplicate'.
import { Router, type Request, type Response } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { logger } from '../lib/logger.js';
import { configFromEnv, interpretEvent, type InterpretConfig, type RcEvent } from '../lib/revenuecat/events.js';
import { supabaseRevenueCatStore, type RevenueCatStore } from '../lib/revenuecat/store.js';

const log = logger.child({ module: 'revenuecatWebhook' });
export const MAX_BODY_BYTES = 64 * 1024;

export function authOk(header: string | undefined, secret: string): boolean {
  if (!header) return false;
  const a = createHash('sha256').update(header).digest();
  const b = createHash('sha256').update(secret).digest();
  // RevenueCat sends the configured value as-is; also accept it with a "Bearer " prefix.
  const c = createHash('sha256').update(`Bearer ${secret}`).digest();
  return timingSafeEqual(a, b) || timingSafeEqual(a, c);
}

export interface RevenueCatWebhookDeps {
  store: Pick<RevenueCatStore, 'apply'>;
  secret: () => string | undefined;
  config: () => InterpretConfig;
}

export function createRevenueCatWebhookRouter(deps: RevenueCatWebhookDeps): Router {
  const router = Router();
  router.post('/revenuecat', async (req: Request, res: Response): Promise<void> => {
    const secret = deps.secret();
    if (!secret) { log.error('REVENUECAT_WEBHOOK_AUTH not set; rejecting'); res.status(503).json({ error: 'Webhook not configured' }); return; }
    if (!authOk(req.headers.authorization, secret)) { res.status(401).json({ error: 'Unauthorized' }); return; }

    let parsed: unknown = req.body;
    if (Buffer.isBuffer(parsed)) {
      if (parsed.length === 0 || parsed.length > MAX_BODY_BYTES) { res.status(400).json({ error: 'Invalid body size' }); return; }
      try { parsed = JSON.parse(parsed.toString('utf8')); } catch { res.status(400).json({ error: 'Invalid JSON' }); return; }
    }
    const event = (parsed as { event?: unknown } | null)?.event;
    if (!event || typeof event !== 'object' || Array.isArray(event)) { res.status(400).json({ error: 'Missing event' }); return; }

    const ev = event as RcEvent;
    const decision = interpretEvent(ev, deps.config());
    if (decision.kind === 'reject') {
      log.warn({ type: ev.type, eventId: ev.id, reason: decision.reason }, 'revenuecat event rejected');
      res.status(400).json({ error: decision.reason });
      return;
    }
    const r = decision.record;
    try {
      const result = await deps.store.apply(r);
      log.info({ type: r.event_type, eventId: r.event_id, linked: r.user_id !== null, paid: r.paid, result, note: decision.note }, 'revenuecat event');
      res.status(200).json({ ok: true, result });
    } catch (err) {
      log.error({ err, eventId: r.event_id }, 'revenuecat event store failure');
      res.status(500).json({ error: 'Processing failed' });
    }
  });
  return router;
}

export const revenueCatWebhookRouter = createRevenueCatWebhookRouter({
  store: supabaseRevenueCatStore,
  secret: () => process.env.REVENUECAT_WEBHOOK_AUTH,
  config: () => configFromEnv(),
});
