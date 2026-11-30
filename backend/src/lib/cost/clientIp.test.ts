import test from 'node:test';
import assert from 'node:assert/strict';
import { clientIp, normalizeIp } from './clientIp.js';

const FLY = { FLY_APP_NAME: 'listenai-backend' } as NodeJS.ProcessEnv;

test('on Fly the Fly-Client-IP header is the caller, not req.ip and not X-Forwarded-For', () => {
  const req = { ip: '172.16.0.1', headers: { 'fly-client-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.9, 172.16.0.1' } };
  assert.equal(clientIp(req, FLY), '203.0.113.7');
});

test('a caller-written X-Forwarded-For cannot choose the bucket on Fly', () => {
  const a = clientIp({ ip: '172.16.0.1', headers: { 'fly-client-ip': '203.0.113.7', 'x-forwarded-for': '1.1.1.1' } }, FLY);
  const b = clientIp({ ip: '172.16.0.1', headers: { 'fly-client-ip': '203.0.113.7', 'x-forwarded-for': '2.2.2.2' } }, FLY);
  assert.equal(a, b);
});

test('off Fly (tests, local) req.ip is used and the Fly header is ignored', () => {
  assert.equal(clientIp({ ip: '192.0.2.5', headers: { 'fly-client-ip': '203.0.113.7' } }, {} as NodeJS.ProcessEnv), '192.0.2.5');
});

test('on Fly without the header it falls back to req.ip', () => {
  assert.equal(clientIp({ ip: '192.0.2.5', headers: {} }, FLY), '192.0.2.5');
});

test('IPv6 callers are one bucket per /64; IPv4-mapped is plain IPv4', () => {
  assert.equal(normalizeIp('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2::/64');
  assert.equal(normalizeIp('2001:0db8:0001:0002::5'), '2001:db8:1:2::/64');
  assert.equal(normalizeIp('2001:db8:1:2:1:1:1:1'), normalizeIp('2001:db8:1:2:9:9:9:9'));
  assert.equal(normalizeIp('::ffff:198.51.100.4'), '198.51.100.4');
  assert.equal(normalizeIp(''), 'unknown');
  assert.equal(normalizeIp(undefined), 'unknown');
});
