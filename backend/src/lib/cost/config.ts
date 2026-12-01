// Settings of the cost guard (lib/cost/guard.ts). Everything is read from the environment on each call, so a Fly secret change
// needs only a restart and tests can set env freely.
//
//   COST_GUARD_MODE       off | report | enforce   default REPORT: counts in the database and logs what it WOULD refuse, refuses nothing.
//                         Per feature override: COST_GUARD_MODE_<FEATURE> (e.g. COST_GUARD_MODE_EXTRACT_LLM=enforce).
//                         0/false/no mean off; an unrecognised value means enforce (a typo never switches protection off).
//                         Opt-in features (FeatureDef.optIn, today tts_lullaby) ignore a global enforce: only their own
//                         COST_GUARD_MODE_<FEATURE>=enforce enforces; a global off still turns them off.
//   COST_KILL_SWITCH      unset/0/false/off/no = running. ANY other value = every killable feature answers 503. It is an operator
//                         action, so it applies in every mode (report and off included).
//   COST_KILL_FEATURES    optional comma list; with COST_KILL_SWITCH on, only these features are stopped (default: all killable).
//   COST_DAILY_BUDGET_USD global daily ceiling in dollars; can only LOWER the ceiling that is written in code (HARD_CEILING_USD).
//   COST_BUDGET_<FEATURE>_USD   per-feature daily budget; can only lower the one in code.
//   COST_PRICE_<FEATURE>_USD    booked price per call; can only RAISE the floor in code.
//   COST_<FEATURE>_<LIMIT>      caps, see FEATURES below and limitsFor().
export type Mode = 'off' | 'report' | 'enforce';

export const USD_MICRO = 1_000_000;
export const toMicro = (usd: number): number => Math.round(usd * USD_MICRO);

/** The most the whole product books per UTC day, whatever the environment says. */
export const HARD_CEILING_USD = 25;

export interface FeatureDef {
  /** true: a paid or LLM call. Fails CLOSED when the budget store is unavailable (enforce mode). false: free feature, fails open. */
  paid: boolean;
  /** Booked per call, in dollars (worst case). The environment can only raise it. */
  priceUsd: number;
  /** Daily budget of the feature, in dollars; the environment can only lower it. */
  budgetUsd: number;
  /** Caps in calls. */
  limits: { userDaily: number; installDaily: number; anonDaily: number; addrDaily: number; addrHourly: number };
  /** Can the kill switch stop it. */
  killable: boolean;
  /**
   * Opt-in enforcement: COST_GUARD_MODE=enforce does NOT switch this feature to enforce. Only COST_GUARD_MODE_<FEATURE>=enforce does
   * (COST_GUARD_MODE=off still turns it off). For a feature that protects one app's traffic, so flipping the product-wide mode for
   * the speech or extract features cannot start refusing that app by surprise.
   */
  optIn?: boolean;
}

export const FEATURES = {
  // POST /api/realtime-tts/authorize: starts one speech session on the CPU voice. Free to the user, a small real cost to us.
  authorize: { paid: false, priceUsd: 0.001, budgetUsd: 5, limits: { userDaily: 200, installDaily: 40, anonDaily: 25, addrDaily: 400, addrHourly: 120 }, killable: true },
  // POST /api/extract, the model call that cleans the article text.
  extract_llm: { paid: true, priceUsd: 0.05, budgetUsd: 8, limits: { userDaily: 30, installDaily: 8, anonDaily: 3, addrDaily: 60, addrHourly: 20 }, killable: true },
  // POST /api/extract, the page fetch and readability parse (no model call).
  extract_fetch: { paid: false, priceUsd: 0.0002, budgetUsd: 1, limits: { userDaily: 100, installDaily: 30, anonDaily: 10, addrDaily: 200, addrHourly: 60 }, killable: true },
  // POST /api/install/register and the token handed out by authorize: how many new install identities one address may mint.
  // POST /api/tts (and the other synthesis routes under /api/tts) for callers that send `X-App-Id: lullaby-haven` (see APP_FEATURES).
  // Lullaby Haven narrates six bundled stories per voice through the shared ReadAloud gateway; its own client limit is 10 per local day
  // per install (NarrationQuota). Numbers (docs/cost-guard.md, "Lullaby Haven"): an install token (once the app sends one) gets 30 a day
  // (3x the client limit: a cache clear or reinstall re-narrates the six stories, plus retries); with no proof the ADDRESS gets 40 a day
  // (about 4 phones at 10) and 30 an hour; all callers behind one address 120 a day. The dollar budget is a runaway guard, not a forecast:
  // $0.01 a narration (a guess, not measured) and $5 a day is 500 narrations; the environment can only lower it.
  tts_lullaby: { paid: false, priceUsd: 0.01, budgetUsd: 5, limits: { userDaily: 60, installDaily: 30, anonDaily: 40, addrDaily: 120, addrHourly: 30 }, killable: true, optIn: true },
  install_issue: { paid: false, priceUsd: 0, budgetUsd: 1, limits: { userDaily: 1000, installDaily: 1000, anonDaily: 1000, addrDaily: 300, addrHourly: 60 }, killable: false },
} as const satisfies Record<string, FeatureDef>;
export type FeatureName = keyof typeof FEATURES;

/** `X-App-Id` header value (lower case) -> the feature whose caps apply to that app's synthesis requests. Any other value, or none, is not in scope. */
export const APP_FEATURES: Record<string, FeatureName> = { 'lullaby-haven': 'tts_lullaby' };
export const FEATURE_NAMES = Object.keys(FEATURES) as FeatureName[];

const MODES: Mode[] = ['off', 'report', 'enforce'];
const OFF_WORDS = new Set(['0', 'false', 'no']);
const KILL_OFF_WORDS = new Set(['', '0', 'false', 'off', 'no']);

const warned = new Set<string>();
let warnLog: (m: string) => void = (m) => console.warn(m);
export function __setWarnLogForTests(fn: (m: string) => void): void { warnLog = fn; warned.clear(); }
function warnOnce(key: string, msg: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  try { warnLog(msg); } catch { /* never throws */ }
}

export function modeOf(raw: string | undefined, dflt: Mode, name: string): Mode {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v) return dflt;
  if ((MODES as string[]).includes(v)) return v as Mode;
  if (OFF_WORDS.has(v)) { warnOnce(`${name}:${v}`, `[cost-guard] ${name}=${v} is read as off`); return 'off'; }
  warnOnce(`${name}:${v}`, `[cost-guard] unrecognised ${name} value, using enforce (use off, report or enforce)`);
  return 'enforce'; // a typo must never switch protection off
}

export function killSwitchOn(raw: string | undefined): boolean {
  const on = !KILL_OFF_WORDS.has(String(raw ?? '').trim().toLowerCase());
  if (on && !/^(1|on|true|yes)$/i.test(String(raw).trim())) {
    warnOnce(`kill:${raw}`, '[cost-guard] COST_KILL_SWITCH has an unrecognised value and is treated as ON (stopped); use off to run');
  }
  return on;
}

function numEnv(raw: string | undefined, dflt: number, min: number, max: number): number {
  if (raw === undefined || raw === null || String(raw).trim() === '') return dflt;
  const n = Number(raw);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, n));
}

export interface CostConfig {
  mode: (f: FeatureName) => Mode;
  killed: (f: FeatureName) => boolean;
  priceMicro: (f: FeatureName) => number;
  featureBudgetMicro: (f: FeatureName) => number;
  globalBudgetMicro: number;
  limits: (f: FeatureName) => FeatureDef['limits'];
}

export function readCostConfig(env: NodeJS.ProcessEnv = process.env): CostConfig {
  const base = modeOf(env.COST_GUARD_MODE, 'report', 'COST_GUARD_MODE');
  const killOn = killSwitchOn(env.COST_KILL_SWITCH);
  const killList = String(env.COST_KILL_FEATURES ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const up = (f: string) => f.toUpperCase();
  return {
    mode: (f) => modeOf(env[`COST_GUARD_MODE_${up(f)}`], (FEATURES[f] as FeatureDef).optIn ? (base === 'off' ? 'off' : 'report') : base, `COST_GUARD_MODE_${up(f)}`),
    killed: (f) => FEATURES[f].killable && killOn && (killList.length === 0 || killList.includes(f)),
    priceMicro: (f) => toMicro(Math.max(FEATURES[f].priceUsd, numEnv(env[`COST_PRICE_${up(f)}_USD`], FEATURES[f].priceUsd, 0, 5))),
    featureBudgetMicro: (f) => toMicro(numEnv(env[`COST_BUDGET_${up(f)}_USD`], FEATURES[f].budgetUsd, 0, FEATURES[f].budgetUsd)),
    globalBudgetMicro: toMicro(numEnv(env.COST_DAILY_BUDGET_USD, HARD_CEILING_USD, 0, HARD_CEILING_USD)),
    limits: (f) => {
      const d = FEATURES[f].limits;
      const k = (n: string, v: number) => Math.floor(numEnv(env[`COST_${up(f)}_${n}`], v, 0, 100_000));
      return { userDaily: k('USER_DAILY', d.userDaily), installDaily: k('INSTALL_DAILY', d.installDaily), anonDaily: k('ANON_DAILY', d.anonDaily), addrDaily: k('ADDR_DAILY', d.addrDaily), addrHourly: k('ADDR_HOURLY', d.addrHourly) };
    },
  };
}
