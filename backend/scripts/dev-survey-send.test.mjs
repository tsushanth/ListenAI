// node --test scripts/dev-survey-send.test.mjs : the approved wording renders exactly, ASCII only, with footer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { render, maskEmail, FOOTER } from './dev-survey-send.mjs';

const L = 'https://readaloudai.org/developers/survey?t=abc';

test('template A is the approved text with 5 questions', () => {
  const m = render('A', 'November 5', L);
  assert.equal(m.subject, '1-minute survey, 50,000 free ReadAloud characters');
  assert.equal(m.text, `Hi,\n\nYou made a ReadAloud API key on November 5 but haven't sent a request yet. We'd like to know what got in the way so we can fix it.\n\nAnswer 5 quick multiple-choice questions and we'll add 50,000 free characters to your key straight away, 5 times the free tier:\n${L}\n\nThanks,\nSushanth\nReadAloud\n\n${FOOTER}`);
  assert.match(m.html, /<a href="https:\/\/readaloudai.org\/developers\/survey\?t=abc">/);
  assert.match(m.text, /5900 Balcones Drive, Ste 100, Austin, TX 78731/);
  assert.match(m.text, /reply "unsubscribe"/);
});

test('template B and C', () => {
  const b = render('B', 'November 30', L);
  assert.equal(b.subject, '1-minute survey, 50,000 free ReadAloud characters');
  assert.ok(b.text.startsWith(`Hi,\n\nYou tried the ReadAloud API on November 30. We'd like to know what would make it worth coming back.\n\nAnswer 5 quick multiple-choice questions and we'll add 50,000 free characters to your key straight away:\n${L}\n\nThanks,\nSushanth\nReadAloud\n\n--\n`));
  const c = render('C', 'December 1', L);
  assert.equal(c.subject, 'How is ReadAloud working for you?');
  assert.ok(c.text.startsWith(`Hi,\n\nWe set up 200,000 characters for you on 12-01 and saw you haven't used them yet. If something got in the way, this 1-minute survey tells us what to fix:\n${L}\n\nThanks,`));
});

test('maskEmail', () => {
  assert.equal(maskEmail('person@gmail.com'), 'p***@gmail.com');
  assert.equal(maskEmail(null), '(none)');
});
