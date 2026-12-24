import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  loadSurvey, submitSurvey, missingQuestions, toggle, parseRefParam, encodeStoredRef, decodeStoredRef, claimReferral, REFERRAL_TEXT, referralText,
  type SurveyQuestion,
} from '../src/lib/devSurvey.ts'

const T = 'a'.repeat(43)
const qs: SurveyQuestion[] = [
  { id: 'q1', text: 'one', multi: false, options: [{ value: 'x', label: 'X' }] },
  { id: 'q2', text: 'two', multi: true, options: [{ value: 'y', label: 'Y' }] },
]

test('a malformed token never calls the backend', async () => {
  let called = false
  const r = await loadSurvey('short', (async () => { called = true; return new Response('{}') }) as typeof fetch)
  assert.equal(r.state, 'not_found')
  assert.equal(called, false)
})

test('load and submit pass the backend state through, and turn failures into a readable error', async () => {
  const urls: string[] = []
  const ok = (async (u: string | URL | Request, init?: RequestInit) => { urls.push(`${init?.method ?? 'GET'} ${String(u)}`); return new Response(JSON.stringify({ state: 'open', survey: 'A', grant_units: 50000, questions: qs }), { status: 200 }) }) as typeof fetch
  assert.equal((await loadSurvey(T, ok)).state, 'open')
  assert.equal((await submitSurvey(T, { q1: 'x' }, ok)).state, 'open')
  assert.deepEqual(urls, [`GET https://listenai-backend.fly.dev/api/dev-survey/${T}`, `POST https://listenai-backend.fly.dev/api/dev-survey/${T}`])
  const down = (async () => new Response('<html>', { status: 502 })) as typeof fetch
  const r = await loadSurvey(T, down)
  assert.equal(r.state, 'error')
  const offline = (async () => { throw new Error('offline') }) as typeof fetch
  assert.equal((await submitSurvey(T, {}, offline)).state, 'error')
})

test('missingQuestions and toggle', () => {
  assert.deepEqual(missingQuestions(qs, {}).map((q) => q.id), ['q1', 'q2'])
  assert.deepEqual(missingQuestions(qs, { q1: 'x', q2: [] }).map((q) => q.id), ['q2'])
  assert.deepEqual(missingQuestions(qs, { q1: 'x', q2: ['y'] }), [])
  assert.deepEqual(toggle(['a'], 'b'), ['a', 'b'])
  assert.deepEqual(toggle(['a', 'b'], 'a'), ['b'])
})

test('referral code capture: valid codes only, 30-day memory', () => {
  assert.equal(parseRefParam('?ref=ABCDEF1234'), 'abcdef1234')
  assert.equal(parseRefParam('?ref=../x'), null)
  assert.equal(parseRefParam(''), null)
  const now = Date.parse('2027-01-05T00:00:00Z')
  const raw = encodeStoredRef('abcdef1234', now)
  assert.equal(decodeStoredRef(raw, now + 29 * 86_400_000), 'abcdef1234')
  assert.equal(decodeStoredRef(raw, now + 31 * 86_400_000), null)
  assert.equal(decodeStoredRef('not json', now), null)
  assert.equal(decodeStoredRef(JSON.stringify({ code: 'BAD!', at: now }), now), null)
})

test('claimReferral sends the bearer and the code', async () => {
  let seen: RequestInit | undefined
  const f = (async (_u: string | URL | Request, init?: RequestInit) => { seen = init; return new Response('{"status":"recorded"}') }) as typeof fetch
  assert.equal(await claimReferral('abcdef1234', 'tok', f), true)
  assert.equal((seen?.headers as Record<string, string>).Authorization, 'Bearer tok')
  assert.equal(seen?.body, JSON.stringify({ code: 'abcdef1234' }))
})

test('the referral wording is the approved text, and the form copies with the safe helper', () => {
  assert.equal(REFERRAL_TEXT, 'Know someone who needs text-to-speech? Share your link. When they make a key and send their first successful request, you both get 50,000 more characters.')
  const form = readFileSync(new URL('../src/components/ra/DevSurveyForm.tsx', import.meta.url), 'utf8')
  assert.match(form, /copyTextSafely\(link/)
  assert.doesNotMatch(form, /clipboard\.writeText/)
})

test('campaign cap: the reward line shows only while the backend says rewards are open', () => {
  assert.equal(referralText(true), REFERRAL_TEXT)
  assert.equal(referralText(false), 'Know someone who needs text-to-speech? Share your link.')
  assert.equal(referralText(undefined), 'Know someone who needs text-to-speech? Share your link.', 'an older or failed response promises nothing')
  const form = readFileSync(new URL('../src/components/ra/DevSurveyForm.tsx', import.meta.url), 'utf8')
  assert.match(form, /referralText\(state\.referral_rewards_open\)/)
})
