// npm test (node:test via tsx). The language rule for model prompts: output follows the language of the input.
import test from 'node:test';
import assert from 'node:assert/strict';
import { detectLanguageName, languageRule } from './outputLanguage.js';

const SAMPLES: Record<string, string> = {
  Polish: 'Dzień dobry, w załączeniu przesyłam umowę do podpisu. Proszę o odpowiedź do czwartku, ponieważ klient czeka na naszą decyzję.',
  Russian: 'Здравствуйте, прошу вас прислать договор до четверга, так как клиент ждет нашего решения по этому вопросу.',
  Spanish: 'Hola, te envío el contrato para que lo firmes antes del jueves, porque el cliente está esperando nuestra decisión.',
  English: "Hi, I'm attaching the contract for your signature. Please reply by Thursday because the client is waiting for our decision.",
  Portuguese: 'Olá, estou enviando o contrato para você assinar até quinta-feira, porque o cliente está esperando a nossa decisão.',
  French: 'Bonjour, je vous envoie le contrat à signer avant jeudi, car le client attend notre décision sur ce dossier.',
  German: 'Hallo, ich sende Ihnen den Vertrag zur Unterschrift. Bitte antworten Sie bis Donnerstag, da der Kunde auf unsere Entscheidung wartet.',
  Italian: 'Buongiorno, le invio il contratto da firmare entro giovedì perché il cliente aspetta la nostra decisione.',
  Ukrainian: 'Добрий день, надсилаю вам договір на підпис до четверга, тому що клієнт чекає на наше рішення.',
  Japanese: 'お世話になっております。契約書を木曜日までにご確認ください。お客様が決定をお待ちです。',
  Korean: '안녕하세요, 계약서를 목요일까지 서명해 주시기 바랍니다. 고객이 우리의 결정을 기다리고 있습니다.',
  Indonesian: 'Halo, saya mengirimkan kontrak untuk ditandatangani sebelum hari Kamis karena klien sedang menunggu keputusan kami.',
  Turkish: 'Merhaba, sözleşmeyi perşembeye kadar imzalamanız için gönderiyorum çünkü müşteri kararımızı bekliyor.',
  Dutch: 'Hallo, ik stuur u het contract om te ondertekenen voor donderdag, omdat de klant op onze beslissing wacht.',
};

test('detectLanguageName names the language of a normal paragraph', () => {
  for (const [name, text] of Object.entries(SAMPLES)) assert.equal(detectLanguageName(text), name, name);
});

test('detectLanguageName returns null when it is not sure', () => {
  assert.equal(detectLanguageName('Marek Nowak'), null);
  assert.equal(detectLanguageName(''), null);
  assert.equal(detectLanguageName(null), null);
  assert.equal(detectLanguageName('const x = foo(bar); return baz.qux(1, 2, 3); function foo() {}'), null);
});

test('languageRule names a detected language, including for one-line fields', () => {
  const rule = languageRule(SAMPLES['Polish'], { fields: ['reason'] });
  assert.match(rule, /written in Polish/);
  assert.match(rule, /"reason"/);
  assert.match(rule, /in Polish\. Do not answer in English unless/);
  assert.match(rule, /Keep JSON keys, enum values/);
});

test('languageRule falls back to a generic line and can drop the JSON sentence', () => {
  const rule = languageRule('Marek Nowak', { structured: false, source: "the user's message" });
  assert.match(rule, /same language as the user's message/);
  assert.match(rule, /Do not default to English/);
  assert.doesNotMatch(rule, /JSON keys/);
});

test('English input is named English, so English stays English', () => {
  assert.match(languageRule(SAMPLES['English']), /written in English/);
});
