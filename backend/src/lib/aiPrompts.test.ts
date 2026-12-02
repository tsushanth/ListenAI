// npm test (node:test via tsx). /api/ai prompts: the answer follows the language of the article (or of the question).
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAiPrompts } from './aiPrompts.js';

const PL = 'Polska gospodarka rozwija się szybciej, niż oczekiwano. Według najnowszych danych, wzrost w trzecim kwartale wyniósł cztery procent, a inflacja spadła do najniższego poziomu od dwóch lat. Eksperci uważają, że to dobra wiadomość dla konsumentów.';
const RU = 'Экономика страны развивается быстрее, чем ожидалось. По последним данным, рост в третьем квартале составил четыре процента, а инфляция снизилась до самого низкого уровня за два года. Эксперты считают, что это хорошая новость для потребителей.';
const ES = 'La economía del país crece más rápido de lo esperado. Según los últimos datos, el crecimiento del tercer trimestre fue del cuatro por ciento y la inflación bajó al nivel más bajo en dos años. Los expertos creen que es una buena noticia para los consumidores.';
const EN = 'The economy is growing faster than expected. According to the latest data, growth in the third quarter was four percent, and inflation fell to its lowest level in two years. Experts say this is good news for consumers.';

for (const action of ['summarize', 'key_points', 'explain'] as const) {
  for (const [lang, text] of [['Polish', PL], ['Russian', RU], ['Spanish', ES], ['English', EN]] as const) {
    test(`${action}: ${lang} article names ${lang} in the system prompt`, () => {
      const { systemPrompt, userPrompt } = buildAiPrompts({ text, action });
      assert.match(systemPrompt, new RegExp(`written in ${lang}`));
      assert.match(systemPrompt, /Do not default to English|Do not answer in English unless/);
      assert.ok(userPrompt.includes(text));
    });
  }
}

test('custom: the answer follows the language of the question', () => {
  const { systemPrompt } = buildAiPrompts({ text: EN, action: 'custom', custom_prompt: 'Jaki jest główny wniosek z tego artykułu? Odpowiedz proszę dokładnie i krótko.' });
  assert.match(systemPrompt, /The question is written in Polish/);
});

test('custom without a question follows the article', () => {
  const { systemPrompt } = buildAiPrompts({ text: ES, action: 'custom' });
  assert.match(systemPrompt, /The article is written in Spanish/);
});

test('the original instructions are kept ahead of the language rule', () => {
  const { systemPrompt } = buildAiPrompts({ text: PL, action: 'summarize' });
  assert.match(systemPrompt, /^You are a helpful assistant that summarizes articles concisely\./);
});
