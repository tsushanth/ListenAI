// A signed install token: proof, checked by the SERVER, that a request comes from an app install that this backend registered.
//
//   v1.<install id: 32 hex>.<issued at, seconds, base36>.<hmac-sha256, base64url>
//
// The app asks for one at first run (POST /api/install/register, or the `installToken` field of the first authorize answer), keeps
// it, and sends it as X-Install-Token. The id inside is never taken from a header on its own: a client-declared id (the old
// X-Install-Id) proves nothing and is not used for caps. Minting is the weak point of any anonymous scheme, so issuing is capped per
// address per hour and per day (feature install_issue); an attacker with many addresses can still mint many ids, which is why the
// address caps and the daily dollar budgets sit above the per-install caps.
//
// Secret: INSTALL_TOKEN_SECRET (at least 32 characters). INSTALL_TOKEN_SECRET_PREV is also accepted when verifying, so the secret
// can be rotated without logging every install out. No secret = tokens are neither issued nor accepted (the feature is off).
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const MIN_SECRET = 32;
const TOKEN_RE = /^v1\.([0-9a-f]{32})\.([0-9a-z]{1,10})\.([A-Za-z0-9_-]{43})$/;

function secrets(env: NodeJS.ProcessEnv): string[] {
  return [env.INSTALL_TOKEN_SECRET, env.INSTALL_TOKEN_SECRET_PREV].filter((s): s is string => typeof s === 'string' && s.length >= MIN_SECRET);
}

const sign = (secret: string, body: string): string => createHmac('sha256', secret).update(body).digest('base64url');

export function installTokensEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return secrets(env).length > 0;
}

/** A fresh install id and its token, or null when no secret is configured. */
export function issueInstallToken(env: NodeJS.ProcessEnv = process.env, nowMs: number = Date.now()): { installId: string; token: string } | null {
  const [secret] = secrets(env);
  if (!secret) return null;
  const installId = randomBytes(16).toString('hex');
  const body = `v1.${installId}.${Math.floor(nowMs / 1000).toString(36)}`;
  return { installId, token: `${body}.${sign(secret, body)}` };
}

/** The install id when the token is well formed, signed by a configured secret and not too old; otherwise null. */
export function verifyInstallToken(raw: unknown, env: NodeJS.ProcessEnv = process.env, nowMs: number = Date.now()): { installId: string } | null {
  if (typeof raw !== 'string') return null;
  const m = TOKEN_RE.exec(raw.trim());
  if (!m) return null;
  const [, id, iatB36, sig] = m as unknown as [string, string, string, string];
  const iat = Number.parseInt(iatB36, 36) * 1000;
  const maxAgeMs = Math.max(1, Number(env.INSTALL_TOKEN_MAX_AGE_DAYS) || 400) * 86_400_000;
  if (!Number.isFinite(iat) || iat > nowMs + 5 * 60_000 || nowMs - iat > maxAgeMs) return null;
  const body = `v1.${id}.${iatB36}`;
  const given = Buffer.from(sig);
  for (const secret of secrets(env)) {
    const want = Buffer.from(sign(secret, body));
    if (want.length === given.length && timingSafeEqual(want, given)) return { installId: id };
  }
  return null;
}
