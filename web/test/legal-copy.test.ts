import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Privacy policy and terms must not make claims the Android app contradicts. Evidence:
//  - no consent gate before reading text goes to api.readaloudai.org: android TtsChainProvider / TtsFlagLogic.inAppOrder (API first, no consent check)
//  - crash reports are always on: android FailureReporter, initialised in ListenAIApplication for the reader flavor
//  - no ElevenLabs or OpenAI key on the backend, LLM calls go to Anthropic: backend/src/lib/config.ts
//  - no account-deletion flow in the app, backend or website; deletion is by email
const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8')
const privacy = read('../src/app/privacy/page.tsx')
const terms = read('../src/app/terms/page.tsx')

test('policy does not claim a consent prompt before data is sent', () => {
  for (const [name, src] of [['privacy', privacy], ['terms', terms]] as const) {
    assert.doesNotMatch(src, /asks for your explicit consent/i, `${name}: consent claim`)
    assert.doesNotMatch(src, /revoke (this |your )?consent/i, `${name}: revocable consent claim`)
  }
})

test('policy names the speech service, crash reports, RevenueCat and Google sign-in', () => {
  assert.match(privacy, /api\.readaloudai\.org/)
  assert.match(privacy, /app-failure-reporter/)
  assert.match(privacy, /RevenueCat/)
  assert.match(privacy, /Google sign-in/)
})

test('policy does not name providers the product no longer uses', () => {
  for (const [name, src] of [['privacy', privacy], ['terms', terms]] as const) {
    assert.doesNotMatch(src, /ElevenLabs|OpenAI|RunPod/i, `${name}: stale provider`)
  }
})

test('policy does not promise non-retention it cannot verify', () => {
  assert.doesNotMatch(privacy, /speech (servers?|service)[^.]{0,80}(do not|does not|never) (log|retain|store|keep)/i)
  assert.match(privacy, /have not (completed a review|verified)/i)
})

test('account deletion is an email process with a real address, not a self-serve flow', () => {
  assert.match(privacy, /Deleting Your Account and Data/)
  assert.match(privacy, /mailto:puzzleverseai@gmail\.com/)
  assert.match(privacy, /no delete-account button/i)
  assert.doesNotMatch(privacy, /Delete your account and associated data/)
})

test('terms do not promise a trial or money-back guarantee that checkout does not honour', () => {
  assert.doesNotMatch(terms, /money-back guarantee\)|7-day trial/i)
})

test('error reports: the account identifier is named, and nothing says the opposite', () => {
  assert.match(privacy, /Error reports include a random account identifier, so that we can find and help you if something keeps failing\. They never include your name or email\./)
  assert.doesNotMatch(privacy, /no account ID|reports, which are not linked to your account/i)
})

test('last-updated dates are current', () => {
  assert.match(privacy, /Last updated: December 23, 2026/)
  assert.match(terms, /Last updated: November 10, 2026/)
})

test('speech session request: says it carries the install id and, when signed in, the account id, and never the text', () => {
  assert.match(privacy, /That request never contains your text\./)
  assert.match(privacy, /a random ID that the app makes on your phone when it is installed/)
  assert.match(privacy, /if you are signed in, your account ID\. We use them to apply the daily free limit and to count how much the app is used/)
  assert.doesNotMatch(privacy, /does not contain your text, your account or your name|We do not attach your account to these requests/)
})

test('policy describes the id-free review counts and their off switch (Android 2.15.9)', () => {
  assert.match(privacy, /no install ID, account, version, device details or text/)
  assert.match(privacy, /they stop if you decline usage statistics or turn them off in Settings\./)
})

test('exit, return and cancel answers are collected whether or not usage statistics are on (Android 2.15.10)', () => {
  assert.match(privacy, /the answers you choose to send to the return, exit and cancellation questions/)
  assert.match(privacy, /are collected whether or not usage statistics are on/)
  assert.doesNotMatch(privacy, /may ask optional feedback questions \(for example after reading aloud/)
})

test('nothing is sent before the usage-statistics choice, notice regions included (Android 2.15.11)', () => {
  assert.match(privacy, /From Android 2\.15\.11, nothing is sent before you have made\s+that choice\./)
  assert.match(privacy, /these counts are sent only after you allow usage statistics/)
})
