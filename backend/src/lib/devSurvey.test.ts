import test from 'node:test';
import assert from 'node:assert/strict';
import {
  surveyQuestions, validateAnswers, isPositive, newSurveyToken, hashSurveyToken, TOKEN_RE, surveyLink, keyPrefix, creditedMessage,
} from './devSurvey.js';
import { planRecipients, emailDate, type KeyHolder } from './devSurveyRecipients.js';

const good = { q1: 'ai_agent', q2: ['got_busy', 'docs_unclear'], q3: ['python'], q4: 'nothing_yet', recommend: 'likely', comment: '  hi  ' };

test('survey A and B share q1, q3, q4 and the recommend question; q2 differs', () => {
  const a = surveyQuestions('A').map((q) => q.id);
  assert.deepEqual(a, ['q1', 'q2', 'q3', 'q4', 'recommend']);
  assert.equal(surveyQuestions('A')[1]!.text, 'What stopped you from sending a first request? (pick all that apply)');
  assert.equal(surveyQuestions('B')[1]!.text, 'What would bring you back? (pick all that apply)');
  assert.equal(surveyQuestions('B')[1]!.options.length, 9);
  assert.deepEqual(surveyQuestions('A')[4]!.options.map((o) => o.label), ['Very likely', 'Likely', 'Not sure', 'Unlikely']);
});

test('validateAnswers accepts a full answer, trims the comment, dedupes picks', () => {
  const r = validateAnswers('A', { ...good, q2: ['got_busy', 'got_busy'] });
  assert.ok(r.ok);
  if (r.ok) { assert.deepEqual(r.value.q2, ['got_busy']); assert.equal(r.value.comment, 'hi'); }
  assert.ok(validateAnswers('A', { ...good, comment: undefined }).ok, 'comment is optional');
});

test('validateAnswers refuses missing, unknown and wrong-survey answers', () => {
  assert.equal(validateAnswers('A', { ...good, q1: '' }).ok, false);
  assert.equal(validateAnswers('A', { ...good, q2: [] }).ok, false);
  assert.equal(validateAnswers('A', { ...good, q2: 'got_busy' }).ok, false);
  assert.equal(validateAnswers('A', { ...good, q4: 'polly2' }).ok, false);
  assert.equal(validateAnswers('A', { ...good, recommend: undefined }).ok, false);
  assert.equal(validateAnswers('A', { ...good, q2: ['more_voices'] }).ok, false, 'a survey B answer is not valid on A');
  assert.equal(validateAnswers('B', { ...good, q2: ['more_voices'] }).ok, true);
  assert.equal(validateAnswers('A', { ...good, comment: 'x'.repeat(2001) }).ok, false);
  assert.equal(validateAnswers('A', null).ok, false);
});

test('positive is Very likely or Likely only', () => {
  assert.equal(isPositive('very_likely'), true);
  assert.equal(isPositive('likely'), true);
  assert.equal(isPositive('not_sure'), false);
  assert.equal(isPositive('unlikely'), false);
});

test('tokens are 43 url-safe characters, hashed deterministically, linked to the survey page', () => {
  const t = newSurveyToken();
  assert.match(t, TOKEN_RE);
  assert.notEqual(t, newSurveyToken());
  assert.equal(hashSurveyToken(t), hashSurveyToken(t));
  assert.match(hashSurveyToken(t), /^[0-9a-f]{64}$/);
  assert.equal(surveyLink(t), `https://readaloudai.org/developers/survey?t=${t}`);
});

test('done message shows at most 8 characters of the key', () => {
  assert.equal(keyPrefix('rtts_ab12cd…'), 'rtts_ab1');
  assert.equal(keyPrefix(null), null);
  assert.equal(creditedMessage(50000, 'rtts_ab1'), 'Done: 50,000 characters added to your key rtts_ab1…');
  assert.match(creditedMessage(50000, null), /added to your account/);
});

const holder = (o: Partial<KeyHolder> & { user_id: string; email: string | null }): KeyHolder => ({ first_key_at: '2026-11-05T10:00:00Z', key_preview: 'rtts_x', first_use_day: null, use_days: 0, ...o });
const rules = { ownEmails: ['owner@gmail.com'], newSinceIso: '2026-12-23T00:00:00Z', checkInUserIds: ['ptbr'] };

test('planRecipients: A for never used, B for one day of use, C for the check-in account; exclusions', () => {
  const { recipients, excluded } = planRecipients([
    holder({ user_id: 'a', email: 'A@gmail.com' }),
    holder({ user_id: 'b', email: 'b@gmail.com', first_use_day: '2026-11-30', use_days: 1 }),
    holder({ user_id: 'back', email: 'back@gmail.com', first_use_day: '2026-11-30', use_days: 2 }),
    holder({ user_id: 'ptbr', email: 'p@gmail.com', first_key_at: '2026-12-01T11:47:00Z' }),
    holder({ user_id: 'own', email: 'owner@gmail.com' }),
    holder({ user_id: 't1', email: 'puzzleverseai+w43test@gmail.com', first_use_day: '2026-10-17', use_days: 1 }),
    holder({ user_id: 'pv', email: 'puzzleverseai@gmail.com' }),
    holder({ user_id: 'z', email: 'integration-testing@zapier.com' }),
    holder({ user_id: 'fm', email: 'ops-x7@fastmesh.dev' }),
    holder({ user_id: 'new', email: 'new@gmail.com', first_key_at: '2026-12-23T12:40:00Z' }),
    holder({ user_id: 'del', email: null }),
  ], rules);
  assert.deepEqual(recipients.map((r) => [r.user_id, r.template, r.survey, r.grant_units, r.date]), [
    ['a', 'A', 'A', 50000, 'November 5'],
    ['b', 'B', 'B', 50000, 'November 30'],
    ['ptbr', 'C', 'B', 0, 'December 1'],
  ]);
  assert.equal(recipients[0]!.email, 'a@gmail.com');
  assert.deepEqual(excluded.map((e) => e.user_id).sort(), ['back', 'del', 'fm', 'new', 'own', 'pv', 't1', 'z'].sort());
});

test('planRecipients: the check-in account is dropped once it has used its allowance', () => {
  const { recipients, excluded } = planRecipients([holder({ user_id: 'ptbr', email: 'p@gmail.com', first_use_day: '2027-01-02', use_days: 1 })], rules);
  assert.equal(recipients.length, 0);
  assert.match(excluded[0]!.reason, /check-in/);
});

test('emailDate', () => {
  assert.equal(emailDate('2026-11-01T16:49:31Z'), 'November 1');
  assert.equal(emailDate('2026-12-18'), 'December 18');
});
