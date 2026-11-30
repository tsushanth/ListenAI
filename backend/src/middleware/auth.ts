import { Request, Response, NextFunction } from 'express';
import { verifyAuthToken, extractBearerToken } from '../lib/auth.js';
import { authLogger } from '../lib/logger.js';
import type { AuthenticatedRequest } from '../types/index.js';
import { AuthenticationError } from '../types/index.js';

// ============================================================================
// Authentication Middleware
// ============================================================================

// ----------------------------------------------------------------------------
// The shared anonymous user
// ----------------------------------------------------------------------------
// An app without a valid token (the Android app sends an empty `Bearer ` to several routes) is given ONE shared user id, which the
// rest of the backend treats as tier "unlimited" (lib/supabaseClient.ts getUserTier / canSynthesize). Every such caller therefore
// shares one identity and gets no quota. That is made explicit here instead of being a silent catch block:
//
//   AUTH_ANON_MODE=report   (DEFAULT) exactly the old behaviour, but every fallback is logged as `auth_anon_fallback` with the route
//                           and the reason and counted (GET /api/admin/auth-anon), so the owner can see which routes and which
//                           app versions still rely on it before turning anything off.
//   AUTH_ANON_MODE=enforce  a missing or invalid token answers 401 on every route except those listed in AUTH_ANON_ALLOW
//                           (comma list of path prefixes, default /api/realtime-tts: it counts callers itself, see lib/cost).
//                           A typo in the mode means enforce.
//
// The development bypass (any token accepted as a dev user) now needs NODE_ENV to be explicitly `development` or `test`: an
// unset NODE_ENV used to count as "not production" and switched authentication off.
const DEFAULT_PRO_USER_UUID = '00000000-0000-0000-0000-000000000001';
const DEFAULT_DEV_USER_UUID = '00000000-0000-0000-0000-000000000002';

export type AnonMode = 'report' | 'enforce';

export function anonMode(env: NodeJS.ProcessEnv = process.env): AnonMode {
  const v = String(env.AUTH_ANON_MODE ?? '').trim().toLowerCase();
  if (!v || v === 'report') return 'report';
  return 'enforce'; // enforce, or anything unrecognised: a typo never leaves the door open
}

export function anonAllowList(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.AUTH_ANON_ALLOW === undefined ? '/api/realtime-tts' : env.AUTH_ANON_ALLOW;
  return raw.split(',').map((x) => x.trim()).filter(Boolean);
}

/** `/api/tts/job/abc?x=1` -> `/api/tts`; the mount a request came through. */
export function routeOf(req: Pick<Request, 'baseUrl' | 'originalUrl'>): string {
  const full = (req.baseUrl || req.originalUrl || '').split('?')[0] ?? '';
  return full.split('/').slice(0, 3).join('/') || '/';
}

const anonCounts = new Map<string, number>();
/** Fallbacks since this process started, by "route reason". Per instance, for the admin read only; nothing depends on it. */
export function getAnonAuthStats(): Array<{ route: string; reason: string; allowedInEnforce: boolean; count: number }> {
  const allow = anonAllowList();
  return [...anonCounts.entries()].map(([k, count]) => {
    const [route, reason] = k.split(' ') as [string, string];
    return { route, reason, allowedInEnforce: allow.some((p) => route === p || route.startsWith(p + '/')), count };
  }).sort((a, b) => b.count - a.count);
}
export function __resetAnonAuthStatsForTests(): void { anonCounts.clear(); }

const devBypass = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.NODE_ENV === 'development' || env.NODE_ENV === 'test' || (env.SKIP_AUTH === 'true' && env.NODE_ENV !== 'production');

/**
 * Middleware that validates Supabase JWT and attaches user to request.
 * See "The shared anonymous user" above for what happens to a caller without a valid token.
 *
 * @example
 * ```typescript
 * app.use('/api/tts', requireAuth, ttsRouter);
 * ```
 */
export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const anonymous = (reason: 'no_token' | 'invalid_token'): void => {
    const route = routeOf(req);
    const mode = anonMode();
    const allowed = anonAllowList().some((p) => route === p || route.startsWith(p + '/'));
    anonCounts.set(`${route} ${reason}`, (anonCounts.get(`${route} ${reason}`) ?? 0) + 1);
    // One structured line per fallback; never the token or the address.
    authLogger.warn({ event: 'auth_anon_fallback', route, reason, mode, allowedInEnforce: allowed }, 'request without a valid token');
    if (mode === 'enforce' && !allowed) {
      res.status(401).json({
        error: reason === 'no_token' ? 'AUTH_REQUIRED' : 'INVALID_TOKEN',
        message: 'Sign in to use this feature',
      });
      return;
    }
    (req as AuthenticatedRequest).user = { id: DEFAULT_PRO_USER_UUID };
    next();
  };

  const authHeader = req.headers.authorization;
  let token = '';
  try {
    token = extractBearerToken(authHeader);
  } catch {
    return anonymous('no_token'); // no Authorization header, or not a Bearer one
  }
  if (!token || token.trim() === '') return anonymous('no_token');

  // DEV MODE: skip auth for development (explicit NODE_ENV only; see above)
  if (devBypass()) {
    (req as AuthenticatedRequest).user = { id: DEFAULT_DEV_USER_UUID };
    authLogger.debug({ userId: DEFAULT_DEV_USER_UUID }, 'Dev mode: auth skipped');
    return next();
  }

  let userId: string;
  try {
    ({ userId } = await verifyAuthToken(token));
  } catch (error) {
    authLogger.debug({ error }, 'Token did not verify');
    return anonymous('invalid_token');
  }
  (req as AuthenticatedRequest).user = { id: userId };
  authLogger.debug({ userId }, 'Request authenticated');
  next();
}

/**
 * Optional authentication middleware.
 * Attaches user if valid token present, but doesn't fail if missing.
 * Useful for endpoints that behave differently for authenticated users.
 */
export async function optionalAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;

    if (authHeader) {
      const token = extractBearerToken(authHeader);
      const { userId } = await verifyAuthToken(token);
      (req as AuthenticatedRequest).user = { id: userId };
      authLogger.debug({ userId }, 'Optional auth succeeded');
    }

    next();
  } catch {
    // Token was provided but invalid - continue without auth
    authLogger.debug('Optional auth failed, continuing without user');
    next();
  }
}
