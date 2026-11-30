// Static guard on migration 038 (the SQL is applied by hand in the Supabase editor; its behaviour was checked on a throwaway Postgres 16).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '../../../supabase');
const sql = readFileSync(join(dir, 'migrations/038_cost_guard_counters.sql'), 'utf8');

test('table: RLS on, service_role-only policy, everything revoked from anon/authenticated', () => {
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.cost_guard_counters/);
  assert.match(sql, /ALTER TABLE public\.cost_guard_counters ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /CREATE POLICY[^;]*ON public\.cost_guard_counters FOR ALL TO service_role/);
  assert.match(sql, /REVOKE ALL ON public\.cost_guard_counters FROM PUBLIC, anon, authenticated/);
  assert.doesNotMatch(sql, /(GRANT[^;]*|POLICY[^;]*)\bTO\s+(anon|authenticated|public)\b/i);
});

test('book is atomic: it re-checks the cap on the locked row and rolls the whole call back on a failure', () => {
  assert.match(sql, /ON CONFLICT \(day, scope, key\) DO UPDATE SET n = c\.n \+ EXCLUDED\.n[\s\S]*WHERE \(NOT p_enforce\) OR c\.n \+ EXCLUDED\.n <= it\.cap/);
  assert.match(sql, /EXCEPTION WHEN SQLSTATE 'CG001'/);
  assert.match(sql, /ORDER BY 2, 3/); // rows are taken in a fixed order: no deadlock between parallel callers
  assert.match(sql, /it\.amount > it\.cap/); // a first insert larger than the cap cannot slip through
});

test('every function is service_role only', () => {
  for (const f of ['cost_guard_book\\(DATE, JSONB, BOOLEAN\\)', 'cost_guard_release\\(DATE, JSONB\\)', 'cost_guard_snapshot\\(DATE, INTEGER\\)', 'cost_guard_prune\\(INTEGER\\)']) {
    assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION public\\.${f} FROM PUBLIC, anon, authenticated`));
    assert.match(sql, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${f} TO service_role`));
  }
  assert.equal((sql.match(/SECURITY DEFINER SET search_path = public, pg_temp/g) ?? []).length, 4);
});

test('rollback drops the functions and the table', () => {
  const rb = readFileSync(join(dir, 'rollbacks/038_rollback.sql'), 'utf8');
  for (const f of ['cost_guard_book', 'cost_guard_release', 'cost_guard_snapshot', 'cost_guard_prune']) assert.match(rb, new RegExp(`DROP FUNCTION IF EXISTS public\\.${f}`));
  assert.match(rb, /DROP TABLE IF EXISTS public\.cost_guard_counters/);
});
