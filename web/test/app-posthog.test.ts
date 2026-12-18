import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ph = await import('../src/lib/analytics/appPosthog.ts')
const { shouldTrack, isPrivateSurface } = await import('../src/lib/pageview.ts')

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (p: string) => readFileSync(path.join(root, p), 'utf8')
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const f = path.join(dir, n)
    return statSync(f).isDirectory() ? walk(f) : /\.(ts|tsx)$/.test(n) ? [f] : []
  })
}

test('PostHog starts only with a key AND on a signed-in app page', () => {
  assert.equal(ph.shouldInitPosthog({ key: undefined, pathname: '/app' }), false)
  assert.equal(ph.shouldInitPosthog({ key: '   ', pathname: '/app/reader' }), false)
  assert.equal(ph.shouldInitPosthog({ key: 'phc_testProjectKey0123456789abcdef', pathname: '/app' }), true)
  assert.equal(ph.shouldInitPosthog({ key: 'phc_testProjectKey0123456789abcdef', pathname: '/app/my-voices' }), true)
  for (const p of ['/', '/developers', '/pricing', '/privacy', '/application', '/apple', '/admin', '/oauth/consent', '/success', '/reader', '']) {
    assert.equal(ph.shouldInitPosthog({ key: 'phc_testProjectKey0123456789abcdef', pathname: p }), false, p)
  }
  assert.equal(ph.shouldInitPosthog({ key: 'phc_testProjectKey0123456789abcdef', pathname: null }), false)
})

test('config: no autocapture, no automatic page views, no recording, identified-only profiles, no cookie, exceptions on', () => {
  const c = ph.posthogConfig(undefined)
  assert.equal(c.autocapture, false)
  assert.equal(c.capture_pageview, false)
  assert.equal(c.capture_pageleave, false)
  assert.equal(c.disable_session_recording, true)
  assert.equal(c.person_profiles, 'identified_only')
  assert.equal(c.capture_exceptions, true)
  assert.equal(c.persistence, 'localStorage')
  assert.equal(c.respect_dnt, true)
  assert.equal(c.api_host, 'https://us.i.posthog.com')
  assert.equal(ph.posthogConfig(' https://eu.i.posthog.com ').api_host, 'https://eu.i.posthog.com')
  assert.equal(c.before_send, ph.beforeSend)
})

test('super properties: app, surface and a boolean internal', () => {
  assert.deepEqual(ph.superProps(false), { app: 'readaloud', surface: 'app', internal: false })
  assert.deepEqual(ph.superProps(true), { app: 'readaloud', surface: 'app', internal: true })
})

test('internal flag is read from storage and set or cleared by the ra_internal parameter', () => {
  const m = new Map<string, string>()
  const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }
  assert.equal(ph.readInternalFlag(store), false)
  assert.equal(ph.applyInternalParam('?x=1', store), null)
  assert.equal(ph.applyInternalParam('?ra_internal=1', store), 'set')
  assert.equal(ph.readInternalFlag(store), true)
  assert.equal(ph.applyInternalParam('?ra_internal=0', store), 'cleared')
  assert.equal(ph.readInternalFlag(store), false)
  assert.equal(ph.readInternalFlag(null), false)
  assert.equal(ph.readInternalFlag({ getItem: () => { throw new Error('blocked') } }), false)
})

test('scrubber removes sign-in codes, tokens and checkout session ids from every string of an event', () => {
  assert.equal(ph.scrubSecrets('https://readaloudai.org/app#access_token=abc.def&refresh_token=zzz&type=bearer'), 'https://readaloudai.org/app#access_token=<private>&refresh_token=<private>&type=bearer')
  assert.equal(ph.scrubSecrets('https://readaloudai.org/app?code=AbC123&tab=voices'), 'https://readaloudai.org/app?code=<private>&tab=voices')
  assert.equal(ph.scrubSecrets('/success?session_id=cs_live_abc'), '/success?session_id=<private>')
  assert.equal(ph.scrubSecrets('https://readaloudai.org/app/reader'), 'https://readaloudai.org/app/reader')
  const ev = {
    properties: { $current_url: 'https://x/app?code=1', $referrer: 'https://x/app#access_token=t', nested: { list: ['?token=a'] }, n: 5 },
    $set: { $initial_current_url: 'https://x/app?code=2' },
    $set_once: undefined,
  }
  const out = ph.beforeSend(ev)
  assert.equal(out.properties.$current_url, 'https://x/app?code=<private>')
  assert.equal(out.properties.$referrer, 'https://x/app#access_token=<private>')
  assert.deepEqual(out.properties.nested, { list: ['?token=<private>'] })
  assert.equal(out.properties.n, 5)
  assert.equal(out.$set.$initial_current_url, 'https://x/app?code=<private>')
  assert.equal(ph.beforeSend(null), null)
  assert.equal(ph.pageviewProps('https://x/app?code=9').$current_url, 'https://x/app?code=<private>')
})

test('the server-side site counter no longer counts the app, admin or OAuth pages, and still counts public ones', () => {
  const base = { method: 'GET', accept: 'text/html', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0 Safari/537.36' }
  for (const p of ['/app', '/app/reader', '/app/my-voices', '/admin', '/oauth/consent', '/oauth/authorize']) {
    assert.equal(isPrivateSurface(p), true, p)
    assert.equal(shouldTrack({ ...base, pathname: p }), false, p)
  }
  for (const p of ['/', '/developers', '/pricing', '/privacy', '/application', '/administration', '/voices', '/success', '/reader', '/compare/elevenlabs']) {
    assert.equal(isPrivateSurface(p), false, p)
    assert.equal(shouldTrack({ ...base, pathname: p }), true, p)
  }
})

test('smoke: posthog-js is imported only by the signed-in app component and mounted only by the /app layout', () => {
  const importers = walk(path.join(root, 'src')).filter((f) => /from 'posthog-js'|import\('posthog-js'\)/.test(readFileSync(f, 'utf8'))).map((f) => path.relative(root, f))
  assert.deepEqual(importers, ['src/components/app/AppAnalytics.tsx'])
  const mounts = walk(path.join(root, 'src')).filter((f) => /<AppAnalytics\b/.test(readFileSync(f, 'utf8'))).map((f) => path.relative(root, f))
  assert.deepEqual(mounts, ['src/app/app/layout.tsx'])
  assert.doesNotMatch(read('src/app/layout.tsx'), /posthog|AppAnalytics/i)
  assert.doesNotMatch(read('src/middleware.ts'), /posthog/i)
})

test('the component is gated on the key, identifies by user id only and registers the super properties', () => {
  const c = read('src/components/app/AppAnalytics.tsx')
  assert.match(c, /NEXT_PUBLIC_POSTHOG_KEY/)
  assert.match(c, /shouldInitPosthog/)
  assert.match(c, /identify\(userId\)/)
  assert.match(c, /superProps\(internal\)/)
  assert.doesNotMatch(c.replace(/\/\/.*$/gm, ''), /email|phone/i) // code only, comments aside
  assert.doesNotMatch(c, /startSessionRecording|capture_pageview: true|autocapture: true/)
})

test('the Dockerfile takes the key as an empty-by-default build argument; fly.toml passes only the public project key', () => {
  const d = read('Dockerfile')
  assert.match(d, /ARG NEXT_PUBLIC_POSTHOG_KEY=""/)
  assert.doesNotMatch(d, /phc_/)
  // owner 2026-12-18: the public phc_ key lives in fly.toml [build.args], allowed for the secrets scan on that one line only
  const keyLines = read('fly.toml').split('\n').filter((l) => /phc_/.test(l))
  assert.equal(keyLines.length, 1)
  assert.match(keyLines[0], /^\s*NEXT_PUBLIC_POSTHOG_KEY = "phc_[A-Za-z0-9]{20,80}" # gitleaks:allow$/)
})

test('privacy wording: shown only when PostHog is built in, names PostHog, plain statements', () => {
  const text = [ph.APP_PRIVACY_TEXT.heading, ...ph.APP_PRIVACY_TEXT.paragraphs].join('\n')
  assert.match(text, /PostHog/)
  assert.match(text, /does not receive your email address/)
  assert.doesNotMatch(text, /[–—]/) // no en or em dashes
  assert.equal(ph.posthogEnabled(undefined), false)
  assert.equal(ph.posthogEnabled(''), false)
  assert.equal(ph.posthogEnabled('phc_testProjectKey0123456789abcdef'), true)
  const page = read('src/app/privacy/page.tsx')
  assert.match(page, /posthogEnabled\(\) && \(/)
  assert.match(page, /APP_PRIVACY_TEXT/)
})

test('only a public project key (phc_) turns PostHog on', () => {
  for (const bad of ['k', 'phc_short', 'phx_personalKey0123456789abcdef']) {
    assert.equal(ph.posthogEnabled(bad), false, bad)
    assert.equal(ph.shouldInitPosthog({ key: bad, pathname: '/app' }), false, bad)
  }
})

test('the page title is dropped and emails are replaced anywhere in an event, exception stacks included', () => {
  const ev = ph.beforeSend({ properties: { title: 'My book', $exception_list: [{ value: 'no user a.b@example.com', stacktrace: { frames: [{ filename: 'https://readaloudai.org/app?code=1' }] } }] } }) as any
  assert.equal('title' in ev.properties, false)
  assert.equal(ev.properties.$exception_list[0].value, 'no user <email>')
  assert.equal(ev.properties.$exception_list[0].stacktrace.frames[0].filename, 'https://readaloudai.org/app?code=<private>')
})
