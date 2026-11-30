import test from 'node:test';
import assert from 'node:assert/strict';
import { issueInstallToken, verifyInstallToken, installTokensEnabled } from './installToken.js';

const SECRET = 's'.repeat(40);
const ENV = { INSTALL_TOKEN_SECRET: SECRET } as NodeJS.ProcessEnv;
const T0 = Date.parse('2026-11-30T12:00:00Z');

test('no secret: nothing is issued and nothing verifies (feature off)', () => {
  assert.equal(installTokensEnabled({} as NodeJS.ProcessEnv), false);
  assert.equal(issueInstallToken({} as NodeJS.ProcessEnv, T0), null);
  assert.equal(verifyInstallToken('v1.' + 'a'.repeat(32) + '.abc.' + 'A'.repeat(43), {} as NodeJS.ProcessEnv, T0), null);
});

test('a short secret is treated as no secret', () => {
  assert.equal(issueInstallToken({ INSTALL_TOKEN_SECRET: 'short' } as NodeJS.ProcessEnv, T0), null);
});

test('issue then verify returns the same install id', () => {
  const t = issueInstallToken(ENV, T0)!;
  assert.match(t.token, /^v1\.[0-9a-f]{32}\.[0-9a-z]+\.[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(verifyInstallToken(t.token, ENV, T0 + 1000), { installId: t.installId });
});

test('a token with a changed id, a changed time, or a wrong signature is rejected', () => {
  const t = issueInstallToken(ENV, T0)!;
  const [v, id, iat, sig] = t.token.split('.') as [string, string, string, string];
  const otherId = 'f'.repeat(32) === id ? '0'.repeat(32) : 'f'.repeat(32);
  assert.equal(verifyInstallToken([v, otherId, iat, sig].join('.'), ENV, T0), null);
  assert.equal(verifyInstallToken([v, id, (Number.parseInt(iat, 36) + 1).toString(36), sig].join('.'), ENV, T0), null);
  assert.equal(verifyInstallToken([v, id, iat, sig.slice(0, -1) + (sig.endsWith('A') ? 'B' : 'A')].join('.'), ENV, T0), null);
});

test('a token signed with another secret is rejected; the previous secret still verifies (rotation)', () => {
  const t = issueInstallToken(ENV, T0)!;
  assert.equal(verifyInstallToken(t.token, { INSTALL_TOKEN_SECRET: 'x'.repeat(40) } as NodeJS.ProcessEnv, T0), null);
  assert.deepEqual(verifyInstallToken(t.token, { INSTALL_TOKEN_SECRET: 'x'.repeat(40), INSTALL_TOKEN_SECRET_PREV: SECRET } as NodeJS.ProcessEnv, T0), { installId: t.installId });
});

test('too old and from-the-future tokens are rejected; garbage and non-strings are rejected', () => {
  const t = issueInstallToken(ENV, T0)!;
  assert.equal(verifyInstallToken(t.token, ENV, T0 + 401 * 86_400_000), null);
  assert.notEqual(verifyInstallToken(t.token, ENV, T0 + 399 * 86_400_000), null);
  assert.equal(verifyInstallToken(t.token, ENV, T0 - 10 * 60_000), null);
  for (const g of ['', 'v1', 'v2.a.b.c', undefined, 42, ['x'], null, 'v1.' + 'g'.repeat(32) + '.1.' + 'A'.repeat(43)]) {
    assert.equal(verifyInstallToken(g, ENV, T0), null, String(g));
  }
});

test('two issued tokens carry different ids', () => {
  assert.notEqual(issueInstallToken(ENV, T0)!.installId, issueInstallToken(ENV, T0)!.installId);
});
