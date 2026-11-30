// CLIENT_ADDRESS_MODE=fly: the old express-rate-limit buckets use the real address and stop sharing one bucket among all anonymous callers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { legacyIp, addressFixOn } from './clientIp.js';

process.env.SUPABASE_URL ??= 'http://localhost:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test';
process.env.SUPABASE_JWT_SECRET ??= 'test';
process.env.NODE_ENV = 'test';
const modP = import('../../middleware/rateLimit.js');

test('legacyIp: req.ip until CLIENT_ADDRESS_MODE=fly, then the Fly address', () => {
  const req = { ip: '10.0.0.1', headers: { 'fly-client-ip': '203.0.113.9' } };
  assert.equal(legacyIp(req, {} as NodeJS.ProcessEnv), '10.0.0.1');
  assert.equal(legacyIp(req, { CLIENT_ADDRESS_MODE: 'fly', FLY_APP_NAME: 'x' } as NodeJS.ProcessEnv), '203.0.113.9');
  assert.equal(addressFixOn({ CLIENT_ADDRESS_MODE: 'FLY' } as NodeJS.ProcessEnv), true);
  assert.equal(addressFixOn({ CLIENT_ADDRESS_MODE: 'legacy' } as NodeJS.ProcessEnv), false);
});

async function hits(env: Record<string, string>, ipOf: (i: number) => string) {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try {
    const [{ default: express }, mod] = await Promise.all([import('express'), modP]);
    const app = express();
    // Stand-in for requireAuth: every caller becomes the shared default user, as it does today without a valid token.
    app.use((req, _res, next) => { (req as unknown as { user: { id: string } }).user = { id: '00000000-0000-0000-0000-000000000001' }; next(); });
    app.use(mod.previewRateLimit, (_req, res) => { res.json({}); }); // 10 per minute per key
    const server = app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      const codes: number[] = [];
      for (let i = 0; i < 24; i++) codes.push((await fetch(base, { headers: { 'fly-client-ip': ipOf(i) } })).status);
      return codes;
    } finally { server.close(); }
  } finally {
    for (const k of Object.keys(env)) { if (k in saved) process.env[k] = saved[k]; else delete process.env[k]; }
  }
}

test('before the flag: 24 different anonymous callers share ONE bucket, so 14 of them are refused', async () => {
  const codes = await hits({}, (i) => `203.0.113.${i + 1}`);
  assert.equal(codes.filter((c) => c === 200).length, 10);
  assert.equal(codes.filter((c) => c === 429).length, 14);
});

test('with CLIENT_ADDRESS_MODE=fly: each address has its own bucket (none of the 24 is refused), and one address still hits its limit', async () => {
  const env = { CLIENT_ADDRESS_MODE: 'fly', FLY_APP_NAME: 'x' };
  assert.equal((await hits(env, (i) => `203.0.113.${i + 1}`)).filter((c) => c === 429).length, 0);
  assert.equal((await hits(env, () => '198.51.100.77')).filter((c) => c === 200).length, 10);
});
