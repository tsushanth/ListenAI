import rateLimit from 'express-rate-limit';
import { config, TIER_LIMITS } from '../lib/config.js';
import { parseInstallId } from '../lib/ttsQuota.js';
import { addressFixOn, clientIp, legacyIp } from '../lib/cost/clientIp.js';
import { isTtsTestBypass } from '../lib/ttsTestBypass.js';
import type { Request, Response, NextFunction } from 'express';
import type { AuthenticatedRequest, SubscriptionTier } from '../types/index.js';

// ============================================================================
// Rate Limiter Configurations
// ============================================================================

/**
 * Key generator that uses user ID if authenticated, otherwise IP.
 */
// The shared user requireAuth gives every caller without a valid token (middleware/auth.ts). Keyed as a user it is ONE bucket for all
// of them: one anonymous caller could use up the allowance of every other. With CLIENT_ADDRESS_MODE=fly it is keyed by address instead.
const SHARED_DEFAULT_USERS = new Set(['00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002']);

function keyGenerator(req: Request): string {
  const authReq = req as AuthenticatedRequest;
  if (authReq.user?.id && !(addressFixOn() && SHARED_DEFAULT_USERS.has(authReq.user.id))) {
    return `user:${authReq.user.id}`;
  }
  return `ip:${(addressFixOn() ? clientIp(req) : req.ip) ?? 'unknown'}`;
}

/**
 * Get rate limit based on user's tier.
 */
function getTierRateLimit(tier: SubscriptionTier): number {
  return TIER_LIMITS[tier]?.requests_per_minute ?? TIER_LIMITS.free.requests_per_minute;
}

/**
 * Standard rate limiter for most endpoints.
 * 60 requests per minute.
 * Skips job polling routes (handled by jobPollingRateLimit).
 */
export const standardRateLimit = rateLimit({
  windowMs: config.RATE_LIMIT_WINDOW_MS,
  max: config.RATE_LIMIT_MAX_REQUESTS,
  keyGenerator,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => {
    // Tester bypass for POST /api/realtime-tts/authorize (lib/ttsTestBypass.ts); off unless TTS_TEST_BYPASS_KEY is set.
    if (isTtsTestBypass(req)) return true;
    // Skip rate limiting for job polling routes - they have their own limiter
    // This prevents polling from consuming the user's standard API quota
    return req.path.match(/^\/tts\/job\/[^/]+$/) !== null && req.method === 'GET';
  },
  message: {
    error: 'RATE_LIMITED',
    message: 'Too many requests, please try again later',
  },
});

/**
 * Tier-aware rate limiter for TTS endpoint.
 * Limits vary by subscription tier:
 * - Free: 5 req/min
 * - Basic: 15 req/min
 * - Pro: 30 req/min
 * - Unlimited: 60 req/min
 */
const ttsRateLimiters: Record<string, ReturnType<typeof rateLimit>> = {};

// Pre-create rate limiters for each tier
for (const tier of ['free', 'basic', 'pro', 'unlimited'] as const) {
  ttsRateLimiters[tier] = rateLimit({
    windowMs: 60 * 1000, // 1 minute
    max: TIER_LIMITS[tier].requests_per_minute,
    keyGenerator: (req) => `tts:${keyGenerator(req)}:${tier}`,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: 'RATE_LIMITED',
      message: `TTS rate limit exceeded (${TIER_LIMITS[tier].requests_per_minute} req/min for ${tier} tier). Upgrade for higher limits.`,
    },
  });
}

/**
 * Check if a request is for job polling/cancel (should skip TTS rate limits).
 */
function isJobPollingRequest(req: Request): boolean {
  // Match /job/:jobId for GET (polling) or /job/:jobId/cancel for POST
  return /^\/job\/[a-f0-9-]+(?:\/cancel)?$/.test(req.path);
}

/**
 * Dynamic TTS rate limiter that applies tier-specific limits.
 * Looks up user's tier from database and applies appropriate rate limit.
 * This middleware should be used AFTER authentication.
 *
 * IMPORTANT: Skips rate limiting for job polling routes (/job/:jobId)
 * since those are handled by jobPollingRateLimit.
 */
export async function ttsRateLimitByTier(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  // Skip rate limiting for job polling/cancel routes
  // These are handled by jobPollingRateLimit middleware
  if (isJobPollingRequest(req)) {
    return next();
  }

  const authReq = req as AuthenticatedRequest & { userTier?: SubscriptionTier };

  // Get tier from request if already attached, otherwise look up from DB
  let tier: SubscriptionTier = 'free';

  if (authReq.userTier) {
    tier = authReq.userTier;
  } else if (authReq.user?.id) {
    // Import here to avoid circular dependency
    const { getUserTier } = await import('../lib/supabaseClient.js');
    try {
      tier = await getUserTier(authReq.user.id);
      authReq.userTier = tier; // Cache for later use
    } catch {
      // Default to free tier on error
      tier = 'free';
    }
  }

  const limiter = ttsRateLimiters[tier] ?? ttsRateLimiters['free']!;
  limiter(req, res, next);
}

/**
 * Default TTS rate limiter (backward compatibility).
 * Uses strictest free tier limits.
 */
export const ttsRateLimit = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: TIER_LIMITS.free.requests_per_minute,  // 5 req/min for free
  keyGenerator,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'RATE_LIMITED',
    message: `TTS rate limit exceeded. Maximum ${TIER_LIMITS.free.requests_per_minute} requests per minute.`,
  },
});

/**
 * Very strict rate limiter for preview endpoint.
 * 10 requests per minute (previews are free, need to prevent abuse).
 */
export const previewRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  keyGenerator,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'RATE_LIMITED',
    message: 'Preview rate limit exceeded, please try again later',
  },
});

/**
 * Auth rate limiter (applies before authentication).
 * Uses IP-based limiting to prevent brute force.
 */
export const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100,
  keyGenerator: (req) => legacyIp(req) ?? 'unknown',
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'RATE_LIMITED',
    message: 'Too many authentication attempts',
  },
});

/**
 * Spam protection rate limiter.
 * Very strict: 3 requests per 10 seconds.
 * Applied in addition to tier limits to prevent burst abuse.
 *
 * IMPORTANT: Skips rate limiting for job polling routes (/job/:jobId).
 */
const burstRateLimiter = rateLimit({
  windowMs: 10 * 1000, // 10 seconds
  max: 3,
  keyGenerator,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'RATE_LIMITED',
    message: 'Too many requests in short time. Please slow down.',
  },
});

/**
 * POST /api/realtime-tts/authorize with a well-formed X-Install-Id skips the burst limiter (3 per 10 s). The Android reader starts a read with
 * 2 to 4 sessions within a few seconds (prewarm, the first chunk, the prefetched chunk, a plain-voice retry when word timings are slow), so the
 * 4th one was refused with 429 and the whole read fell back to the phone voice (tts_fallback RATE_LIMITED, listen_daily 429_rate_limited).
 * Those callers are still limited by realtimeTtsAuthorizeRateLimit (per address, 5 min), the per-install quota (lib/ttsQuota.ts, per minute
 * and per day) and the cost guard. Callers without an id (old builds, scripts) keep the burst limit.
 */
function isIdentifiedAuthorize(req: Request): boolean {
  return req.method === 'POST' && req.baseUrl === '/api/realtime-tts' && req.path === '/authorize' && parseInstallId(req.headers['x-install-id']) !== null;
}

export function burstRateLimit(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  // Tester bypass (lib/ttsTestBypass.ts): only ever true for POST /api/realtime-tts/authorize with the secret header.
  if (isTtsTestBypass(req)) return next();
  // Skip burst rate limiting for job polling/cancel routes
  if (/^\/job\/[a-f0-9-]+(?:\/cancel)?$/.test(req.path)) {
    return next();
  }
  if (isIdentifiedAuthorize(req)) return next();
  burstRateLimiter(req, res, next);
}

/**
 * Job status polling rate limiter.
 * More generous: 60 requests per minute (1 per second average).
 * Used for GET /tts/job/:jobId endpoint which is polled automatically
 * by the client and shouldn't count against the user's TTS quota.
 */
export const jobPollingRateLimit = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 60, // 60 requests per minute (generous for polling)
  keyGenerator: (req) => `poll:${keyGenerator(req)}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'RATE_LIMITED',
    message: 'Too many status polling requests. Please slow down.',
  },
});

/** Per-IP authorize ceiling per 5 minutes for requests that carry an install id. Env TTS_IDENTIFIED_IP_MAX_PER_5MIN, default 60. */
function identifiedIpMax(): number {
  const raw = (process.env.TTS_IDENTIFIED_IP_MAX_PER_5MIN ?? '').trim();
  const n = /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : NaN;
  return Number.isSafeInteger(n) && n >= 1 ? n : 60;
}

/**
 * Rate limiter specific to POST /api/realtime-tts/authorize.
 *
 * requireAuth (see middleware/auth.ts) defaults unauthenticated/invalid-token callers to a shared
 * "pro user" instead of rejecting them — an intentional generous-free-tier design elsewhere in the
 * app, but it means this route (mounted behind requireAuth) is effectively callable by anyone with
 * no real per-user identity, and every successful call mints a session billed against the shared
 * REALTIME_TTS_API_KEY. The general-purpose burstRateLimit (3 req/10s) runs before requireAuth on
 * this route too, but it's IP-keyed only because no user is attached yet at that point, and 3/10s
 * (~18/min) is still cheap enough for an anonymous caller to run up real GPU/CPU cost over time.
 *
 * This limiter is deliberately IP-keyed (never user-keyed) since, for this route, there is no real
 * per-user identity to key on, and stricter than burstRateLimit: unauthenticated legitimate app usage
 * authorizes a session only when the user actually starts playback, which is infrequent per IP.
 *
 * NOTE: this bounds cost, it does not fix the underlying lack of authentication. Must be revisited
 * (real per-user auth, or a proper API key/session-bound quota) before any public, non-invite-only
 * launch — see the comment on realtimeTtsRouter in routes/realtimeTts.ts.
 */
export const realtimeTtsAuthorizeRateLimit = rateLimit({
  windowMs: 5 * 60 * 1000, // 5 minutes
  // Anonymous callers (no/invalid X-Install-Id, e.g. old app versions): 10 per IP per 5 minutes, as before.
  // Callers with a well-formed X-Install-Id get a looser per-IP ceiling (many installs can share one NAT/carrier IP);
  // their real limits are per install (lib/ttsQuota.ts). The id is NOT authenticated, so this ceiling is the
  // backstop against a loop of fresh UUIDs from one address.
  max: (req) =>
    parseInstallId(req.headers['x-install-id']) ? identifiedIpMax() : 10,
  keyGenerator: (req) => `rt-tts-authorize:ip:${legacyIp(req) ?? 'unknown'}`,
  skip: (req) => isTtsTestBypass(req), // tester bypass, see lib/ttsTestBypass.ts
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'RATE_LIMITED',
    message: 'Too many realtime-tts authorize requests from this address. Please slow down.',
  },
});
