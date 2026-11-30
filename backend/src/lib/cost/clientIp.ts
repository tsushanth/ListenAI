// The address of the person making a request, for per-address limits.
//
// On Fly the proxy sets `Fly-Client-IP` (the connecting client; Fly overwrites any value the caller sent). Express's
// `req.ip` with `trust proxy 1` is not a safe source there: it reads the last X-Forwarded-For entry, whose meaning depends on
// how the proxy appends, and the left-most entries are whatever the caller wrote. So when FLY_APP_NAME is set (we are on Fly)
// the Fly header is used; anywhere else (tests, local, another host) req.ip is. IPv6 callers are bucketed by /64 (one
// household or one rented prefix is one caller); an IPv4-mapped IPv6 address is plain IPv4.
import { createHash } from 'node:crypto';

const V4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** "2001:db8:1:2:3:4:5:6" -> "2001:db8:1:2::/64"; IPv4 and unknown values come back as they are (lower case, trimmed). */
export function normalizeIp(raw: unknown): string {
  let ip = String(raw ?? '').trim().toLowerCase();
  if (!ip) return 'unknown';
  if (ip.startsWith('::ffff:') && V4.test(ip.slice(7))) return ip.slice(7);
  if (V4.test(ip)) return ip;
  if (!ip.includes(':')) return ip.slice(0, 64);
  ip = ip.replace(/%.*$/, '');
  let head = ip;
  let tail = '';
  if (ip.includes('::')) {
    const [h, t] = ip.split('::');
    head = h ?? '';
    tail = t ?? '';
  }
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return ip.slice(0, 64);
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

interface IpRequest {
  headers?: Record<string, string | string[] | undefined>;
  ip?: string;
}

/** The address to limit on. `env` is injectable for tests. */
export function clientIp(req: IpRequest, env: NodeJS.ProcessEnv = process.env): string {
  if (env.FLY_APP_NAME) {
    const fly = req?.headers?.['fly-client-ip'];
    if (typeof fly === 'string' && fly.trim()) return normalizeIp(fly);
  }
  return normalizeIp(req?.ip);
}

/** Short stable label for logs (never the address itself). */
export const ipLabel = (ip: string): string => createHash('sha256').update(`ra-ip:${ip}`).digest('hex').slice(0, 8);

/**
 * The address the OLD limiters (express-rate-limit keys, the in-memory authorize quota) use. Default `req.ip`, exactly as before.
 * CLIENT_ADDRESS_MODE=fly switches them to the same address as the cost guard (Fly-Client-IP) and also stops all anonymous callers
 * sharing one rate-limit bucket (see middleware/rateLimit.ts). One flag, one flip, reversible.
 */
export function addressFixOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.CLIENT_ADDRESS_MODE ?? '').trim().toLowerCase() === 'fly';
}
export function legacyIp(req: IpRequest, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return addressFixOn(env) ? clientIp(req, env) : req?.ip;
}
