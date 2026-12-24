'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { copyTextSafely } from '@/lib/firstCall'
import {
  loadSurvey, submitSurvey, missingQuestions, toggle, referralText, QUICKSTART_HREF, RUN_IT_NOW_HREF,
  type SurveyState, type SurveyQuestion,
} from '@/lib/devSurvey'

const COPY_LINK_FAILED = 'Copy failed. Select the link above and copy it by hand.'

type Answers = Record<string, string | string[]>

export default function DevSurveyForm() {
  const [token, setToken] = useState<string | null>(null)
  const [state, setState] = useState<SurveyState | null>(null)
  const [answers, setAnswers] = useState<Answers>({})
  const [comment, setComment] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')

  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('t') ?? ''
    setToken(t)
    loadSurvey(t).then(setState)
  }, [])

  if (!state) return <p className="ra-lede">Loading the survey...</p>

  if (state.state === 'not_found' || state.state === 'expired' || state.state === 'error') {
    return (
      <div role="alert">
        <p className="ra-lede">{state.error}</p>
        <p style={{ marginTop: 12 }}>Questions? Write to <a href="mailto:support@readaloudai.org" style={{ textDecoration: 'underline' }}>support@readaloudai.org</a>.</p>
      </div>
    )
  }

  if (state.state === 'done') {
    const link = state.referral_link
    return (
      <div data-testid="survey-done">
        <h2 style={{ marginBottom: 12 }}>Thank you</h2>
        <p className="ra-lede" data-testid="survey-done-message">{state.message}</p>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 20 }}>
          <Link className="ra-btn solid" href={RUN_IT_NOW_HREF}>Run it now</Link>
          <Link className="ra-btn ghost" href={QUICKSTART_HREF}>Quickstart</Link>
        </div>
        {link ? (
          <div data-testid="referral" style={{ marginTop: 32, paddingTop: 24, borderTop: '1px solid var(--line)' }}>
            <p style={{ marginBottom: 12 }} data-testid="referral-text">{referralText(state.referral_rewards_open)}</p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                readOnly
                value={link}
                aria-label="Your referral link"
                onFocus={(e) => e.currentTarget.select()}
                style={{ flex: '1 1 260px', minWidth: 0, padding: '12px 14px', border: '1.5px solid var(--line)', borderRadius: 10, font: 'inherit' }}
              />
              <button
                type="button"
                className="ra-btn ghost"
                onClick={async () => setCopy((await copyTextSafely(link, typeof navigator !== 'undefined' ? navigator.clipboard : null)) ? 'copied' : 'failed')}
              >
                {copy === 'copied' ? 'Copied' : 'Copy link'}
              </button>
            </div>
            {copy === 'failed' ? <p role="alert" className="ra-small" style={{ marginTop: 8, color: '#B3261E' }}>{COPY_LINK_FAILED}</p> : null}
          </div>
        ) : null}
      </div>
    )
  }

  const open = state as Extract<SurveyState, { state: 'open' }>
  const questions = open.questions
  const send = async () => {
    const missing = missingQuestions(questions, answers)
    if (missing.length) {
      setError(`Please answer: ${missing[0]!.text}`)
      document.getElementById(`q-${missing[0]!.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      return
    }
    setError(null)
    setSending(true)
    const r = await submitSurvey(token ?? '', { ...answers, comment })
    setSending(false)
    if (r.state === 'open') { setError((r as unknown as { error?: string }).error ?? 'Please check your answers.'); return }
    setState(r)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); void send() }} noValidate>
      {open.grant_units > 0 ? (
        <p className="ra-lede" style={{ marginBottom: 24 }}>
          Five multiple-choice questions, about a minute. When you submit, {open.grant_units.toLocaleString('en-US')} free characters are added to your API key.
        </p>
      ) : (
        <p className="ra-lede" style={{ marginBottom: 24 }}>Five multiple-choice questions, about a minute. Your answers tell us what to fix.</p>
      )}
      {questions.map((q, i) => <Question key={q.id} q={q} n={i + 1} value={answers[q.id]} onChange={(v) => setAnswers((a) => ({ ...a, [q.id]: v }))} />)}
      <div style={{ marginTop: 28 }}>
        <label htmlFor="comment" style={{ display: 'block', fontWeight: 600, marginBottom: 8 }}>Anything else? (optional)</label>
        <textarea
          id="comment"
          value={comment}
          maxLength={2000}
          rows={3}
          onChange={(e) => setComment(e.target.value)}
          style={{ width: '100%', padding: '12px 14px', border: '1.5px solid var(--line)', borderRadius: 10, font: 'inherit', resize: 'vertical' }}
        />
      </div>
      {error ? <p role="alert" style={{ color: '#B3261E', marginTop: 16 }}>{error}</p> : null}
      <button type="submit" className="ra-btn solid" disabled={sending} style={{ marginTop: 24, width: '100%', maxWidth: 360 }}>
        {sending ? 'Sending...' : 'Submit'}
      </button>
      <p className="ra-small" style={{ marginTop: 16 }}>
        Your answers are stored with your ReadAloud account so we can add the characters and learn what to fix. See the <Link href="/privacy" style={{ textDecoration: 'underline' }}>privacy policy</Link>.
      </p>
    </form>
  )
}

function Question({ q, n, value, onChange }: { q: SurveyQuestion; n: number; value: string | string[] | undefined; onChange: (v: string | string[]) => void }) {
  return (
    <fieldset id={`q-${q.id}`} style={{ border: 0, padding: 0, margin: '0 0 24px' }}>
      <legend style={{ fontWeight: 600, marginBottom: 10, fontSize: '1.02rem' }}>{n}. {q.text}</legend>
      <div style={{ display: 'grid', gap: 8 }}>
        {q.options.map((o) => {
          const checked = q.multi ? Array.isArray(value) && value.includes(o.value) : value === o.value
          return (
            <label
              key={o.value}
              style={{
                display: 'flex', alignItems: 'center', gap: 12, minHeight: 48, padding: '10px 14px', cursor: 'pointer',
                border: `1.5px solid ${checked ? 'var(--ink)' : 'var(--line)'}`, borderRadius: 10, background: checked ? 'var(--panel)' : 'transparent',
              }}
            >
              <input
                type={q.multi ? 'checkbox' : 'radio'}
                name={q.id}
                value={o.value}
                checked={checked}
                onChange={() => onChange(q.multi ? toggle(Array.isArray(value) ? value : [], o.value) : o.value)}
                style={{ width: 20, height: 20, flex: '0 0 auto' }}
              />
              <span>{o.label}</span>
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}
