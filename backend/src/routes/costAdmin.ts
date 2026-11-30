// GET /api/admin/cost[?day=YYYY-MM-DD]: spend visibility for the cost guard (lib/cost). x-admin-key, same key as /api/admin.
// Per feature: today's booked dollars against the feature budget, calls, would-deny and denied counts, the busiest callers and
// addresses by HASHED key (never an address or an id). Also the mode and kill-switch state, so one read answers "is it on".
// The same numbers can be read with SQL: select * from cost_guard_snapshot(current_date, 20);
import { Router, type Request, type Response } from 'express';
import { secretMatches } from '../lib/sharedSecret.js';
import { readCostConfig, FEATURE_NAMES, FEATURES, USD_MICRO } from '../lib/cost/config.js';
import { defaultCostStore, type CostStore } from '../lib/cost/store.js';
import { utcDay } from '../lib/cost/guard.js';

const LEGACY_DEFAULT_ADMIN_KEY = 'listenai-admin-key-change-me';
const usd = (micro: number): number => Math.round((micro / USD_MICRO) * 10_000) / 10_000;

export function createCostAdminRouter(opts: { store?: () => CostStore; env?: NodeJS.ProcessEnv; now?: () => number } = {}): Router {
  const router = Router();
  const env = opts.env ?? process.env;
  const store = opts.store ?? defaultCostStore;
  const now = opts.now ?? Date.now;

  router.use((req: Request, res: Response, next) => {
    const expected = env.ADMIN_API_KEY;
    if (expected === LEGACY_DEFAULT_ADMIN_KEY || !secretMatches(req.headers['x-admin-key'], expected)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    next();
  });

  router.get('/', async (req: Request, res: Response) => {
    const q = typeof req.query.day === 'string' ? req.query.day : '';
    const day = /^\d{4}-\d{2}-\d{2}$/.test(q) && !Number.isNaN(Date.parse(q)) ? q : utcDay(now());
    const cfg = readCostConfig(env);
    let rows;
    try {
      rows = await store().snapshot(day, 10);
    } catch (err) {
      res.status(503).json({ error: 'counters unavailable', message: err instanceof Error ? err.message : String(err), day });
      return;
    }
    const n = (scope: string, key: string): number => rows.find((r) => r.scope === scope && r.key === key)?.n ?? 0;
    const top = (scope: string) => rows.filter((r) => r.scope === scope).map((r) => ({ key: r.key, n: r.n }));
    const features = FEATURE_NAMES.map((f) => ({
      feature: f,
      paid: FEATURES[f].paid,
      mode: cfg.mode(f),
      killed: cfg.killed(f),
      bookedUsd: usd(n('fb', f)),
      budgetUsd: usd(cfg.featureBudgetMicro(f)),
      limits: cfg.limits(f),
      wouldDeny: Object.fromEntries(rows.filter((r) => r.scope === 'wd' && r.key.startsWith(`${f}:`)).map((r) => [r.key.slice(f.length + 1), r.n])),
      denied: Object.fromEntries(rows.filter((r) => r.scope === 'dn' && r.key.startsWith(`${f}:`)).map((r) => [r.key.slice(f.length + 1), r.n])),
      topCallers: top(`id:${f}`),
      topAddressesToday: top(`ad:${f}`),
    }));
    res.json({ day, global: { bookedUsd: usd(n('gb', 'all')), budgetUsd: usd(cfg.globalBudgetMicro) }, features });
  });

  return router;
}

export const costAdminRouter = createCostAdminRouter();
