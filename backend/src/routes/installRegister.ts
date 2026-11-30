// POST /api/install/register: hands a fresh app install a signed install token (lib/cost/installToken.ts). The app keeps it and sends
// it as X-Install-Token on the calls that cost us money; the server then counts that install on its own instead of lumping it in
// with everyone behind the same address. Anonymous by design (there is no account yet at first run), so issuing is capped per
// address per hour and per day (feature install_issue) and per day for the whole product.
//
// 404 `not_enabled` until INSTALL_TOKEN_SECRET is set: shipping this changes nothing for any app.
import { Router } from 'express';
import { issueInstallToken, installTokensEnabled } from '../lib/cost/installToken.js';
import { costGuard as defaultGuard, type CostGuard } from '../lib/cost/guard.js';
import { clientIp } from '../lib/cost/clientIp.js';

export function createInstallRouter(guard: CostGuard = defaultGuard, env: NodeJS.ProcessEnv = process.env): Router {
  const router = Router();
  router.post('/register', async (req, res) => {
    if (!installTokensEnabled(env)) {
      res.status(404).json({ error: 'not_enabled' });
      return;
    }
    // Issuing is itself metered; the issuing caps only refuse in enforce mode (report mode counts and logs).
    const g = await guard.admit({ feature: 'install_issue', who: { kind: 'anon', id: '' }, ip: clientIp(req, env) });
    if (!g.ok) {
      res.set('Retry-After', String(g.retryAfterSeconds));
      res.status(g.status).json({ error: g.code, message: g.message, retryAfterSeconds: g.retryAfterSeconds });
      return;
    }
    const t = issueInstallToken(env);
    if (!t) {
      res.status(404).json({ error: 'not_enabled' });
      return;
    }
    res.status(201).json({ installToken: t.token });
  });
  return router;
}

export const installRouter = createInstallRouter();
