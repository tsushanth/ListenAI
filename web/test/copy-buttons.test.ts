// The /developers code-sample copy buttons must report a refused copy (2026-11-29: "Write permission denied", the page said
// "Copied", and the visitor never made a request).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const fc = await import('../src/lib/firstCall.ts')
const dir = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'src', 'components', 'ra')

test('copyTextSafely: true only when the browser confirmed the copy', async () => {
  assert.equal(await fc.copyTextSafely('x', { writeText: async () => {} }), true)
  assert.equal(await fc.copyTextSafely('x', { writeText: async () => { throw new DOMException('Write permission denied.', 'NotAllowedError') } }), false)
  assert.equal(await fc.copyTextSafely('x', undefined), false)
  assert.equal(await fc.copyTextSafely('x', {} as any), false)
})

test('copy button labels: Copied only after success, a real failure state otherwise', () => {
  assert.equal(fc.copyButtonLabel('idle'), 'Copy')
  assert.equal(fc.copyButtonLabel('copied'), 'Copied')
  assert.equal(fc.copyButtonLabel('failed'), 'Copy failed')
  assert.match(fc.CODE_COPY_FAILED_MESSAGE, /select the text/)
})

for (const f of ['CodeTabs.tsx', 'McpInstallTabs.tsx', 'VoiceCloningDocs.tsx']) {
  test(`${f} copies through CopyCodeButton (copyTextSafely), never an unchecked clipboard call`, () => {
    const src = fs.readFileSync(path.join(dir, f), 'utf8')
    assert.ok(!src.includes('navigator.clipboard'), 'no direct clipboard call')
    assert.ok(!src.includes("'Copied'"), 'no unconditional Copied label')
    assert.match(src, /<CopyCodeButton text=\{[\w.]+\} codeRef=\{codeRef\} \/>/)
  })
}

test('CopyCodeButton awaits copyTextSafely before choosing the label', () => {
  const src = fs.readFileSync(path.join(dir, 'CopyCodeButton.tsx'), 'utf8')
  assert.match(src, /const ok = await copyTextSafely\(/)
  assert.match(src, /setState\(ok \? 'copied' : 'failed'\)/)
})
