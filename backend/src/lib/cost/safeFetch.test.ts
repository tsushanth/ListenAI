import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { isBlockedAddress, checkUrl, guardedLookup, fetchPage, FetchBlocked, robotsAllows, TIGHT_LIMITS, LOOSE_LIMITS } from './safeFetch.js';

test('addresses that are never a public web server are blocked', () => {
  for (const ip of [
    '127.0.0.1', '127.1.2.3', '0.0.0.0', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '100.127.0.1',
    '224.0.0.1', '240.0.0.1', '255.255.255.255', '192.0.2.1', '198.18.0.1', '198.51.100.9', '203.0.113.9',
    '::', '::1', 'fe80::1', 'fc00::1', 'fdaa:0:1234::3', 'ff02::1', '2001:db8::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:169.254.169.254', '::ffff:10.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::1', '2002:a9fe:a9fe::1', 'not-an-ip',
  ]) assert.equal(isBlockedAddress(ip), true, ip);
});

test('public addresses are allowed', () => {
  for (const ip of ['8.8.8.8', '93.184.216.34', '172.15.0.1', '172.32.0.1', '100.63.255.255', '100.128.0.1', '1.1.1.1', '2606:4700:4700::1111', '2a00:1450:4001:81b::200e', '::ffff:8.8.8.8', '64:ff9b::808:808']) {
    assert.equal(isBlockedAddress(ip), false, ip);
  }
});

test('checkUrl: only http(s) to a public host on the usual ports, no credentials, no internal names, no private literals', () => {
  assert.equal(checkUrl('https://example.com/a?b=1').ok, true);
  assert.equal(checkUrl('http://example.com:80/x').ok, true);
  const bad: Array<[string, string]> = [
    ['file:///etc/passwd', 'scheme'], ['ftp://example.com/x', 'scheme'], ['gopher://example.com', 'scheme'],
    ['http://user:pw@example.com/', 'credentials'], ['http://example.com:22/', 'port'], ['http://example.com:6379/', 'port'],
    ['http://localhost/', 'internal_name'], ['http://db.internal/', 'internal_name'], ['http://printer.local/', 'internal_name'], ['http://foo.localhost/', 'internal_name'],
    ['http://127.0.0.1/', 'private_address'], ['http://169.254.169.254/latest/meta-data/', 'private_address'], ['http://[::1]/', 'private_address'],
    ['http://[fdaa:0:1::3]/', 'private_address'], ['http://2130706433/', 'private_address'], ['http://0x7f.0.0.1/', 'private_address'], ['http://017700000001/', 'private_address'],
    ['http://[::ffff:127.0.0.1]/', 'private_address'], ['not a url', 'invalid_url'],
  ];
  for (const [u, reason] of bad) { const v = checkUrl(u); assert.equal(v.ok, false, u); assert.equal((v as { reason: string }).reason, reason, u); }
});

test('guardedLookup refuses a name that resolves to a private address (the check runs at connect time, so DNS rebinding is covered)', async () => {
  await new Promise<void>((resolve, reject) => guardedLookup('localhost', {}, (err) => {
    try { assert.equal((err as NodeJS.ErrnoException)?.code, 'EBLOCKEDADDR'); resolve(); } catch (e) { reject(e); }
  }));
  await new Promise<void>((resolve, reject) => guardedLookup('localhost', { all: true }, (err) => {
    try { assert.equal((err as NodeJS.ErrnoException)?.code, 'EBLOCKEDADDR'); resolve(); } catch (e) { reject(e); }
  }));
});

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;
async function local(handler: Handler) {
  const server = http.createServer(handler).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => { server.closeAllConnections?.(); server.close(); } };
}
const UA = 'test';

test('BEFORE: the old fetch (not enforcing) reads a loopback service; AFTER: enforcing refuses it and never connects', async () => {
  let hits = 0;
  const s = await local((_q, r) => { hits++; r.setHeader('content-type', 'text/html'); r.end('<p>secret internal page</p>'); });
  try {
    const old = await fetchPage(s.url, { enforce: false, limits: LOOSE_LIMITS, userAgent: UA });
    assert.match(old.html, /secret internal page/);
    assert.equal(hits, 1);
    await assert.rejects(fetchPage(s.url, { enforce: true, limits: TIGHT_LIMITS, userAgent: UA }), (e: unknown) => e instanceof FetchBlocked && e.reason === 'private_address');
    assert.equal(hits, 1);
  } finally { s.close(); }
});

test('enforce: a redirect (even from a public host) to a private address is refused at that hop and never requested', async () => {
  const requested: string[] = [];
  const get = (async (url: string) => {
    requested.push(url);
    return { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' }, data: '' };
  }) as unknown as typeof import('axios').default.get;
  await assert.rejects(fetchPage('https://example.com/start', { enforce: true, limits: TIGHT_LIMITS, userAgent: UA, get }), (e: unknown) => e instanceof FetchBlocked && e.reason === 'private_address');
  assert.deepEqual(requested, ['https://example.com/start']);
  // a redirect loop ends
  const loop = (async () => ({ status: 302, headers: { location: 'https://example.com/again' }, data: '' })) as unknown as typeof import('axios').default.get;
  await assert.rejects(fetchPage('https://example.com/start', { enforce: true, limits: TIGHT_LIMITS, userAgent: UA, get: loop }), (e: unknown) => e instanceof FetchBlocked && e.reason === 'too_many_redirects');
  // the old (not enforcing) fetch would have followed the redirect
  const seen: string[] = [];
  const old = (async (url: string) => {
    seen.push(url);
    return seen.length === 1 ? { status: 302, headers: { location: 'http://169.254.169.254/x' }, data: '' } : { status: 200, headers: { 'content-type': 'text/html' }, data: '<p>metadata</p>' };
  }) as unknown as typeof import('axios').default.get;
  await fetchPage('https://example.com/start', { enforce: false, limits: LOOSE_LIMITS, userAgent: UA, get: old });
  assert.deepEqual(seen, ['https://example.com/start', 'http://169.254.169.254/x']);
});

test('a body over the byte limit is cut off (413), a slow server hits the deadline (408), a non-page type is refused (415) when enforcing', async () => {
  const s = await local((q, r) => {
    if (q.url === '/big') { r.setHeader('content-type', 'text/html'); r.write('x'.repeat(3000)); r.end('y'.repeat(3000)); return; }
    if (q.url === '/slow') { r.setHeader('content-type', 'text/html'); r.write('<p>'); return; /* never ends */ }
    if (q.url === '/pdf') { r.setHeader('content-type', 'application/pdf'); r.end('%PDF-1.4'); return; }
    r.setHeader('content-type', 'text/html'); r.end('<p>ok</p>');
  });
  const limits = { timeoutMs: 600, maxBytes: 2000, maxRedirects: 2 };
  try {
    const o = { enforce: true, skipAddressCheck: true, limits, userAgent: UA };
    await assert.rejects(fetchPage(`${s.url}/big`, o), (e: unknown) => e instanceof FetchBlocked && e.status === 413);
    await assert.rejects(fetchPage(`${s.url}/slow`, o), (e: unknown) => e instanceof FetchBlocked && e.status === 408);
    await assert.rejects(fetchPage(`${s.url}/pdf`, o), (e: unknown) => e instanceof FetchBlocked && e.status === 415);
    assert.equal((await fetchPage(`${s.url}/ok`, o)).html, '<p>ok</p>');
    assert.equal((await fetchPage(`${s.url}/pdf`, { ...o, enforce: false })).contentType, 'application/pdf'); // not enforcing: as before
  } finally { s.close(); }
});

test('robots.txt: our token or *, longest rule wins, Allow beats Disallow on a tie, an empty or missing file allows everything', () => {
  const txt = 'User-agent: *\nDisallow: /private\nAllow: /private/open\n\nUser-agent: readaloudbot\nDisallow: /nope\n';
  assert.equal(robotsAllows(txt, '/private/x', 'zzz'), false);
  assert.equal(robotsAllows(txt, '/private/open/a', 'zzz'), true);
  assert.equal(robotsAllows(txt, '/public', 'zzz'), true);
  assert.equal(robotsAllows(txt, '/nope/a', 'readaloudbot'), false);
  assert.equal(robotsAllows(txt, '/private/x', 'readaloudbot'), true); // the named group replaces *
  assert.equal(robotsAllows('User-agent: *\nDisallow: /x\nAllow: /x\n', '/x'), true); // same length: Allow wins
  assert.equal(robotsAllows('', '/a'), true);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /\n', '/a'), false);
  assert.equal(robotsAllows('User-agent: *\nDisallow:\n', '/a'), true);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /*.pdf$\n', '/x/y.pdf'), false);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /*.pdf$\n', '/x/y.pdfx'), true);
});

test('guardedLookup refuses a name when ANY of its addresses is private, even if the first one is public (mixed DNS answers)', async () => {
  const dns = (await import('node:dns')).default;
  const orig = dns.lookup;
  (dns as any).lookup = (_h: string, _o: unknown, cb: (e: null, a: Array<{ address: string; family: number }>) => void) =>
    cb(null, [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }]);
  try {
    const err = await new Promise<NodeJS.ErrnoException | null>((resolve) => guardedLookup('mixed.example', {}, (e) => resolve(e)));
    assert.equal(err?.code, 'EBLOCKEDADDR');
    (dns as any).lookup = (_h: string, _o: unknown, cb: (e: null, a: Array<{ address: string; family: number }>) => void) =>
      cb(null, [{ address: '93.184.216.34', family: 4 }, { address: '2606:4700:4700::1111', family: 6 }]);
    const ok = await new Promise<{ e: unknown; a: unknown; f: unknown }>((resolve) => guardedLookup('good.example', {}, (e, a, f) => resolve({ e, a, f })));
    assert.equal(ok.e, null);
    assert.equal(ok.a, '93.184.216.34');
  } finally { (dns as any).lookup = orig; }
});
