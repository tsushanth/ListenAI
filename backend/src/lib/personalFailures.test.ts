// Run: npx tsx --test src/lib/personalFailures.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { UserFailureReport } from './userFailures.js';

process.env.SUPABASE_URL ??= 'http://localhost:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test';
process.env.SUPABASE_JWT_SECRET ??= 'test';
process.env.NODE_ENV = 'test';
const A = '3c1d0000-1111-4222-8333-444444444444';
const SHARED = '00000000-0000-0000-0000-000000000001';

async function run(user: string | undefined, on: boolean) {
  const [{ default: express }, { createPersonalFailures }, { errorHandler }, types] = await Promise.all([import('express'), import('./personalFailures.js'), import('../middleware/errorHandler.js'), import('../types/index.js')]);
  if (on) process.env.REPORT_USER_REF = '1'; else delete process.env.REPORT_USER_REF;
  const sent: UserFailureReport[] = [];
  const people = createPersonalFailures((r) => sent.push(r));
  const app = express();
  app.use(people.express());
  app.use((req: any, _res, next) => { if (user) req.user = { id: user }; next(); });
  const r = express.Router();
  let n = 0;
  r.post('/:id/generate', (_req, res) => {
    n++;
    if (n === 1) throw new types.ValidationError('Text too long. Maximum 4,000 characters per job for free tier. Upgrade for higher limits.');
    if (n === 2) { res.status(502).json({ error: 'x y' }); return; }
    res.json({ ok: true });
  });
  app.use('/api/voices', r);
  app.use(errorHandler);
  const srv = app.listen(0);
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/voices/my-secret-voice/generate`;
  for (let i = 0; i < 3; i++) await (await fetch(url, { method: 'POST' })).text();
  people.jobFailed(user, 'clone', 'CLONE_INPUT_INVALID'); people.jobDone(user, 'clone');
  await new Promise((d) => setTimeout(d, 20));
  srv.close(); delete process.env.REPORT_USER_REF;
  return sent;
}

test('switched on: refusal, server error and success of one action, then a job, all with the account and no content', async () => {
  const sent = await run(A, true);
  assert.deepEqual(sent.map((s) => [s.kind, s.flow, s.userRef]), [
    ['refusal', 'POST /api/voices/:id/generate', A], ['refusal', 'POST /api/voices/:id/generate', A], ['recovered', 'POST /api/voices/:id/generate', A],
    ['refusal', 'clone_job', A], ['recovered', 'clone_job', A]]);
  assert.equal(sent[0]!.context.status, '400'); assert.equal(sent[1]!.message, 'HTTP 502');
  assert.ok(!/secret|4,000/.test(JSON.stringify(sent)));
});
test('switched off (today): refusals and failed jobs are counted without an account', async () => {
  const sent = await run(A, false);
  assert.deepEqual(sent.map((s) => s.kind), ['refusal', 'refusal']);
  assert.ok(!JSON.stringify(sent).includes(A));
});
test('people who are not signed in share one id: never reported as a person', async () => {
  assert.deepEqual(await run(SHARED, true), []); assert.deepEqual(await run(undefined, true), []);
});
