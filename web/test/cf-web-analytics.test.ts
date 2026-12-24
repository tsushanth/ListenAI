import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/components/CloudflareWebAnalytics.tsx', import.meta.url), 'utf8')
const layout = readFileSync(new URL('../src/app/layout.tsx', import.meta.url), 'utf8')
const re = new RegExp(src.match(/const EXCLUDED = \/(.*)\/\n/)![1])

test('beacon loads on public pages', () => {
  for (const p of ['/', '/developers', '/privacy', '/voices/x', '/application', '/apps', '/reader']) assert.equal(re.test(p), false, p)
})
test('beacon skipped on /app, /admin, /oauth', () => {
  for (const p of ['/app', '/app/settings', '/admin', '/oauth', '/oauth/consent']) assert.equal(re.test(p), true, p)
})
test('token and source are the agreed ones, rendered from the root layout', () => {
  assert.match(src, /d236c29e97ab4d35a42af8f384c52062/)
  assert.match(src, /https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js/)
  assert.match(layout, /<CloudflareWebAnalytics \/>/)
})
