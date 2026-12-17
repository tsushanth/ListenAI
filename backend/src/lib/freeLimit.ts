// ReadAloud free limit on cloud-voice sessions (POST /api/realtime-tts/authorize).
//
// The product rule (owner, 2026-12-16): generous free use; the paywall appears only when a user hits a free limit. The app
// shows the paywall when authorize answers 402 FREE_LIMIT_REACHED, and keeps reading with the phone's own voice.
//
//   FREE_DAILY_SESSIONS   sessions per caller per UTC day before the limit answers (default 20; 0 turns the limit off).
//                         One session is charged as about 4 minutes of speech (TTS_AUTHORIZE_CHARS_ESTIMATE), so 20 is about
//                         80 minutes of the cloud voice a day. Sized from the last 30 days: one caller-day in 31 passed 20.
//
// Who is limited: only requests with `X-ReadAloud-Free-Limit: 1` (Android 115+). Who is a caller: the same hashed bucket the quota or cost guard admitted (install id / signed install / user when present, else
// the client address). Pro: the app sends `X-ReadAloud-Pro: 1` when RevenueCat says premium is active; the server does not verify
// it (it has no RevenueCat key), so it is a claim. The cost caps (ttsQuota, cost guard) still bound what a spoofed claim can use.
//
// Counters are IN MEMORY, PER INSTANCE, reset at 00:00 UTC and on deploy, like lib/ttsQuota.ts. Fine for a soft product limit.

export interface FreeLimitDeny {
  ok: false;
  limit: number;
  retryAfterSeconds: number;
  body: { error: 'FREE_LIMIT_REACHED'; code: 'free_limit_daily'; message: string; limit: number; retryAfterSeconds: number };
}
export type FreeLimitDecision = { ok: true; counted: boolean } | FreeLimitDeny;

const DAY_MS = 86_400_000;
const MAX_TRACKED = 200_000;

export function freeDailySessions(env: NodeJS.ProcessEnv = process.env): number {
  const raw = (env.FREE_DAILY_SESSIONS ?? '').trim();
  if (!/^\d+$/.test(raw)) return 20;
  const n = Number.parseInt(raw, 10);
  return Number.isSafeInteger(n) ? n : 20;
}

/** Android 115+ sends `X-ReadAloud-Free-Limit: 1`: it can show the paywall and a clear message on 402 FREE_LIMIT_REACHED. Older
 * clients do not; the limit is not applied to them (they would only fall back to a phone voice that may not exist). */
export function freeLimitCapable(header: string | string[] | undefined): boolean {
  return typeof header === 'string' && header.trim() === '1';
}

export function isProClaim(header: string | string[] | undefined): boolean {
  return typeof header === 'string' && header.trim() === '1';
}

export class FreeLimit {
  private day = -1;
  private counts = new Map<string, number>();

  constructor(private readonly env: NodeJS.ProcessEnv = process.env, private readonly now: () => number = Date.now) {}

  private roll(): number {
    const t = this.now();
    const day = Math.floor(t / DAY_MS);
    if (day !== this.day) {
      this.day = day;
      this.counts.clear();
    }
    return t;
  }

  /** Counts one session for `bucket` unless the caller is Pro or the limit is off; refuses once the day's limit is used. */
  admit(bucket: string, pro: boolean): FreeLimitDecision {
    const limit = freeDailySessions(this.env);
    if (pro || limit === 0) return { ok: true, counted: false };
    const t = this.roll();
    const used = this.counts.get(bucket) ?? 0;
    if (used >= limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil(((this.day + 1) * DAY_MS - t) / 1000));
      return {
        ok: false,
        limit,
        retryAfterSeconds,
        body: {
          error: 'FREE_LIMIT_REACHED',
          code: 'free_limit_daily',
          message: "You've reached today's free limit. Upgrade or come back tomorrow.",
          limit,
          retryAfterSeconds,
        },
      };
    }
    if (used === 0 && this.counts.size >= MAX_TRACKED) return { ok: true, counted: false }; // memory bound: let it through
    this.counts.set(bucket, used + 1);
    return { ok: true, counted: true };
  }

  /** Gives a session back (the upstream authorize failed). */
  refund(bucket: string): void {
    const used = this.counts.get(bucket) ?? 0;
    if (used > 1) this.counts.set(bucket, used - 1);
    else this.counts.delete(bucket);
  }
}

export const defaultFreeLimit = new FreeLimit();
