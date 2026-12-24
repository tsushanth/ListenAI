'use client'

// Copy button for a code sample. Says "Copied" only after the browser confirmed the copy; when the browser refuses
// (permission denied, no clipboard API), it says so and selects the code block so the visitor can copy it by hand.
import { useEffect, useRef, useState, type RefObject } from 'react'
import { CODE_COPY_FAILED_MESSAGE, copyButtonLabel, copyTextSafely, type CopyState } from '@/lib/firstCall'

export default function CopyCodeButton({ text, codeRef }: { text: string; codeRef?: RefObject<HTMLElement | null> }) {
  const [state, setState] = useState<CopyState>('idle')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  useEffect(() => { setState('idle') }, [text]) // switching tabs clears the old result

  async function onCopy() {
    const ok = await copyTextSafely(text, typeof navigator !== 'undefined' ? navigator.clipboard : null)
    setState(ok ? 'copied' : 'failed')
    if (!ok && codeRef?.current && typeof window !== 'undefined') {
      try {
        const range = document.createRange()
        range.selectNodeContents(codeRef.current)
        const sel = window.getSelection()
        sel?.removeAllRanges()
        sel?.addRange(range)
      } catch { /* selection not available: the message still tells the visitor what to do */ }
    }
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setState('idle'), ok ? 1500 : 6000)
  }

  return (
    <>
      <button className="ra-copy" onClick={onCopy} aria-describedby={state === 'failed' ? 'ra-copy-failed' : undefined}>
        {copyButtonLabel(state)}
      </button>
      {state === 'failed' && (
        <span id="ra-copy-failed" role="status" className="ra-small" style={{ marginLeft: 8 }}>{CODE_COPY_FAILED_MESSAGE}</span>
      )}
    </>
  )
}
