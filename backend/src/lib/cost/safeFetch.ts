// A fetcher for URLs that strangers hand to the server (POST /api/extract). Protects the network the server sits in and bounds the
// cost of one fetch:
//   - only http and https, no credentials in the URL, only the usual web ports;
//   - the address is checked where the connection is made (the agent's `lookup`), so a name that resolves to a private address, or
//     that changes its answer between a check and the connect (DNS rebinding), is refused; every redirect is checked again;
//   - addresses that are never a public web server are refused: loopback, private, link-local (cloud metadata), carrier-grade NAT,
//     multicast, reserved, IPv6 unique-local (this includes Fly's private network fdaa::/16), and v4 addresses carried inside v6;
//   - a deadline for the whole fetch, a byte limit on the body, an allowed list of content types.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import axios from 'axios';

// ---- addresses -------------------------------------------------------------------------------------------------------------------

function v4Bytes(ip: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const b = m.slice(1).map(Number);
  return b.every((n) => n >= 0 && n <= 255) ? b : null;
}

function v6Bytes(raw: string): number[] | null {
  let ip = raw.toLowerCase().replace(/%.*$/, '');
  // a trailing dotted v4 (::ffff:1.2.3.4) becomes two hex groups
  const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (tail) {
    const b = v4Bytes(tail[1]!);
    if (!b) return null;
    ip = ip.slice(0, -tail[1]!.length) + ((b[0]! << 8) | b[1]!).toString(16) + ':' + ((b[2]! << 8) | b[3]!).toString(16);
  }
  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array(fill).fill('0'), ...rest];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.flatMap((g) => [Number.parseInt(g, 16) >> 8, Number.parseInt(g, 16) & 255]);
}

function blockedV4(b: number[]): boolean {
  const [a, c, d] = b as [number, number, number, number];
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && c >= 64 && c <= 127) ||
    (a === 169 && c === 254) ||
    (a === 172 && c >= 16 && c <= 31) ||
    (a === 192 && c === 0 && (d === 0 || d === 2)) ||
    (a === 192 && c === 88 && d === 99) ||
    (a === 192 && c === 168) ||
    (a === 198 && (c === 18 || c === 19)) ||
    (a === 198 && c === 51 && d === 100) ||
    (a === 203 && c === 0 && d === 113)
  );
}

/** true when the address must never be fetched from here (anything that is not a public internet host). Unparseable = blocked. */
export function isBlockedAddress(ip: string): boolean {
  const bare = ip.replace(/^\[|\]$/g, '');
  if (net.isIPv4(bare)) return blockedV4(v4Bytes(bare)!);
  const b = v6Bytes(bare);
  if (!b) return true;
  const allZeroTo = (n: number) => b.slice(0, n).every((x) => x === 0);
  if (allZeroTo(15) && (b[15] === 0 || b[15] === 1)) return true;                  // :: and ::1
  if (allZeroTo(10) && b[10] === 0xff && b[11] === 0xff) return blockedV4(b.slice(12)); // ::ffff:a.b.c.d
  if (allZeroTo(12)) return blockedV4(b.slice(12));                                 // ::a.b.c.d (deprecated v4-compatible)
  if (b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && b.slice(4, 12).every((x) => x === 0)) return blockedV4(b.slice(12)); // 64:ff9b::/96
  if (b[0] === 0x20 && b[1] === 0x02) return blockedV4(b.slice(2, 6));             // 2002::/16 (6to4)
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0 && b[3] === 0) return true;     // 2001::/32 (Teredo)
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true; // documentation
  if ((b[0]! & 0xfe) === 0xfc) return true;                                         // fc00::/7 unique local, incl. Fly fdaa::/16
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0x80) return true;                        // fe80::/10 link local
  if (b[0] === 0xff) return true;                                                   // multicast
  if (b[0] === 0x01 && b.slice(1, 8).every((x) => x === 0)) return true;          // 100::/64 discard
  return false;
}

const BAD_HOST = /(^|\.)(localhost|local|internal|localdomain|home\.arpa|lan|intranet|corp)$/i;
const ALLOWED_PORTS = new Set(['', '80', '443']);

export type UrlVerdict = { ok: true; url: URL } | { ok: false; reason: string };

/** Syntax-level checks that need no network. */
export function checkUrl(raw: string): UrlVerdict {
  let u: URL;
  try { u = new URL(raw); } catch { return { ok: false, reason: 'invalid_url' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: 'scheme' };
  if (u.username || u.password) return { ok: false, reason: 'credentials' };
  const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return { ok: false, reason: 'no_host' };
  if (BAD_HOST.test(host)) return { ok: false, reason: 'internal_name' };
  if ((net.isIP(host) !== 0 || host.includes(':')) && isBlockedAddress(host)) return { ok: false, reason: 'private_address' };
  if (!ALLOWED_PORTS.has(u.port)) return { ok: false, reason: 'port' };
  return { ok: true, url: u };
}

type LookupCb = (err: NodeJS.ErrnoException | null, address?: string | dns.LookupAddress[], family?: number) => void;

/** dns.lookup that refuses a name when ANY of its addresses is blocked. Used as the agent's lookup, so it runs at connect time. */
export function guardedLookup(hostname: string, options: dns.LookupOptions | number | undefined, cb: LookupCb): void {
  const opts: dns.LookupOptions = typeof options === 'number' ? { family: options } : { ...(options ?? {}) };
  dns.lookup(hostname, { ...opts, all: true, verbatim: true }, (err, addrs) => {
    if (err) return cb(err);
    const list = addrs as dns.LookupAddress[];
    if (list.length === 0 || list.some((a) => isBlockedAddress(a.address))) {
      const e = new Error('blocked address') as NodeJS.ErrnoException;
      e.code = 'EBLOCKEDADDR';
      return cb(e);
    }
    if (opts.all) return cb(null, list);
    cb(null, list[0]!.address, list[0]!.family);
  });
}

export interface FetchLimits { timeoutMs: number; maxBytes: number; maxRedirects: number }
export const TIGHT_LIMITS: FetchLimits = { timeoutMs: 10_000, maxBytes: 2_000_000, maxRedirects: 4 };
export const LOOSE_LIMITS: FetchLimits = { timeoutMs: 30_000, maxBytes: 20_000_000, maxRedirects: 5 };
const ALLOWED_TYPES = /^(text\/html|application\/xhtml\+xml|text\/plain)\b/i;

export interface FetchResult { status: number; html: string; finalUrl: string; bytes: number; contentType: string }
export class FetchBlocked extends Error {
  constructor(readonly reason: string, readonly status: number = 400) { super(`fetch blocked: ${reason}`); }
}

export interface FetchOptions {
  /** true: refuse private addresses, bad content types and oversize bodies. false: connect as the old code did (the caller reports what it would have refused). */
  enforce: boolean;
  limits: FetchLimits;
  userAgent: string;
  headers?: Record<string, string>;
  /** TEST SEAM ONLY: keep the size, deadline and content-type rules but do not refuse private addresses (a test server listens on loopback). Never set in routes. */
  skipAddressCheck?: boolean;
  /** TEST SEAM ONLY: replaces axios.get. */
  get?: typeof axios.get;
}

const guardedHttp = new http.Agent({ lookup: guardedLookup as never, keepAlive: false });
const guardedHttps = new https.Agent({ lookup: guardedLookup as never, keepAlive: false });

export async function fetchPage(rawUrl: string, o: FetchOptions): Promise<FetchResult> {
  const deadline = Date.now() + o.limits.timeoutMs;
  let current = rawUrl;
  for (let hop = 0; hop <= o.limits.maxRedirects; hop++) {
    if (o.enforce && !o.skipAddressCheck) {
      const v = checkUrl(current);
      if (!v.ok) throw new FetchBlocked(v.reason);
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new FetchBlocked('deadline', 408);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), remaining);
    try {
      const res = await (o.get ?? axios.get)<string>(current, {
        timeout: remaining,
        signal: ctl.signal,
        headers: { 'User-Agent': o.userAgent, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9', ...(o.headers ?? {}) },
        maxRedirects: 0,
        maxContentLength: o.limits.maxBytes,
        maxBodyLength: o.limits.maxBytes,
        responseType: 'text',
        transformResponse: (d) => d,
        validateStatus: () => true,
        ...(o.enforce && !o.skipAddressCheck ? { httpAgent: guardedHttp, httpsAgent: guardedHttps } : {}),
      });
      if (res.status >= 300 && res.status < 400 && res.headers['location']) {
        current = new URL(String(res.headers['location']), current).href;
        continue;
      }
      const contentType = String(res.headers['content-type'] ?? '');
      const html = typeof res.data === 'string' ? res.data : String(res.data ?? '');
      if (o.enforce && res.status < 400 && contentType && !ALLOWED_TYPES.test(contentType)) throw new FetchBlocked('content_type', 415);
      return { status: res.status, html, finalUrl: current, bytes: Buffer.byteLength(html), contentType };
    } catch (err) {
      if (err instanceof FetchBlocked) throw err;
      const e = err as NodeJS.ErrnoException & { code?: string };
      if (e.code === 'EBLOCKEDADDR' || /blocked address/.test(String(e.message))) throw new FetchBlocked('private_address');
      if (axios.isAxiosError(err) && /maxContentLength|maxBodyLength/.test(err.message)) throw new FetchBlocked('too_large', 413);
      if (axios.isCancel(err) || e.code === 'ERR_CANCELED') throw new FetchBlocked('deadline', 408);
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new FetchBlocked('too_many_redirects', 508);
}

// ---- robots.txt -----------------------------------------------------------------------------------------------------------------

/** Minimal robots.txt reading: the group for our agent token, else `*`; longest matching rule wins; Allow beats Disallow on a tie. */
export function robotsAllows(robotsTxt: string, path: string, agent = 'readaloud'): boolean {
  const groups: Array<{ agents: string[]; rules: Array<{ allow: boolean; path: string }> }> = [];
  let cur: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const line of robotsTxt.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z-]+)\s*:\s*(.*?)\s*(?:#.*)?$/.exec(line);
    if (!m) continue;
    const k = m[1]!.toLowerCase();
    const v = m[2]!;
    if (k === 'user-agent') {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(v.toLowerCase());
      lastWasAgent = true;
    } else if ((k === 'allow' || k === 'disallow') && cur) {
      lastWasAgent = false;
      if (v) cur.rules.push({ allow: k === 'allow', path: v });
    } else lastWasAgent = false;
  }
  const mine = groups.filter((g) => g.agents.some((a) => a !== '*' && agent.includes(a)));
  const use = mine.length ? mine : groups.filter((g) => g.agents.includes('*'));
  let best: { allow: boolean; len: number } | null = null;
  for (const g of use) for (const r of g.rules) {
    const pat = r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$');
    if (new RegExp('^' + pat).test(path) && (!best || r.path.length > best.len || (r.path.length === best.len && r.allow))) best = { allow: r.allow, len: r.path.length };
  }
  return best ? best.allow : true;
}
