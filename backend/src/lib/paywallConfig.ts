/**
 * Paywall mode configuration (env PAYWALL_MODE, or POST /admin/paywall-mode until the next restart).
 * "soft"       - historic default. The Android app does not read the mode; it reads only the `paywall` tuning below.
 * "aggressive" - historic (iOS-era) setting; same Android tuning as soft.
 * "limits"     - owner 2026-12-16: no paywall up front, only when a free limit is hit (lib/freeLimit.ts). Installed Android
 *                versions (<= 114) cannot be told "never", so the tuning defaults move to the most the app accepts
 *                (it clamps: 20 opens after a first listen, 50 opens without one, 720 h = 30 days between showings).
 *                Android 115+ has no open-count paywall at all and shows it only on 402 FREE_LIMIT_REACHED.
 * "off"        - same tuning as "limits"; kept as an explicit name for "no up-front paywall".
 * Anything unknown falls back to "soft".
 */

export type PaywallMode = 'soft' | 'aggressive' | 'limits' | 'off';
export const PAYWALL_MODES: readonly PaywallMode[] = ['soft', 'aggressive', 'limits', 'off'];

export function parsePaywallMode(raw: string | undefined): PaywallMode {
  const v = (raw ?? '').trim().toLowerCase();
  return (PAYWALL_MODES as readonly string[]).includes(v) ? (v as PaywallMode) : 'soft';
}

let currentMode: PaywallMode = parsePaywallMode(process.env.PAYWALL_MODE);

export function getPaywallMode(): PaywallMode {
  return currentMode;
}

export function setPaywallMode(mode: PaywallMode): void {
  currentMode = mode;
}

/**
 * Tuning for the Android paywall policy (see PaywallPolicy in the Android app). The app reads
 * this from GET /api/config in the background and applies it from its next start. Each value
 * falls back to the app's built-in default when unset here.
 */
export interface PaywallTuning {
  minOpensAfterFirstListen: number
  openLimitWithoutListen: number
  cooldownHours: number
}

function intFromEnv(name: string, fallback: number): number {
  const n = Number.parseInt(process.env[name] ?? '', 10)
  return Number.isFinite(n) ? n : fallback
}

/** The most the installed Android app accepts (PaywallRemoteConfig.refresh clamps to these). */
export const LIMITS_ONLY_TUNING: PaywallTuning = { minOpensAfterFirstListen: 20, openLimitWithoutListen: 50, cooldownHours: 720 }
const SOFT_TUNING: PaywallTuning = { minOpensAfterFirstListen: 2, openLimitWithoutListen: 3, cooldownHours: 24 }

export function getPaywallTuning(mode: PaywallMode = currentMode): PaywallTuning {
  const d = mode === 'limits' || mode === 'off' ? LIMITS_ONLY_TUNING : SOFT_TUNING
  return {
    minOpensAfterFirstListen: intFromEnv('PAYWALL_MIN_OPENS_AFTER_FIRST_LISTEN', d.minOpensAfterFirstListen),
    openLimitWithoutListen: intFromEnv('PAYWALL_OPEN_LIMIT_WITHOUT_LISTEN', d.openLimitWithoutListen),
    cooldownHours: intFromEnv('PAYWALL_COOLDOWN_HOURS', d.cooldownHours),
  }
}
