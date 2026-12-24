'use client'

// Developer API survey and referrals on /admin (API tab): counts per answer, invites, credits granted, referrals.
import { useEffect, useState } from 'react'

const box: React.CSSProperties = { border: '1px solid #8884', borderRadius: 8, padding: 10 }
const h2: React.CSSProperties = { fontSize: 13, textTransform: 'uppercase', letterSpacing: '.05em', opacity: 0.6, margin: '24px 0 8px' }
const td: React.CSSProperties = { padding: '4px 8px', borderTop: '1px solid #8883', verticalAlign: 'top' }

interface Count { value: string; label: string; count: number }
interface Q { id: string; text: string; multi: boolean; counts: Count[] }
interface Results {
  surveys: Array<{ survey: 'A' | 'B'; responses: number; questions: Q[]; comments: Array<{ at: string; text: string }> }>
  invites: Record<string, { invites: number; sent: number; answered: number }>
  credits: { survey_units: number; referral_units: number; not_on_gateway: number; gateway_errors: string[] }
  referrals: { campaign?: { rewarded: number; cap: number; remaining: number; chars_granted: number; chars_cap: number; rewards_open: boolean; alert_at: number[] }; counts: Record<string, number>; rows: Array<{ id: string; referrer?: string; referred?: string; status: string; block_reason: string | null; created_at: string; rewarded_at: string | null }> }
}

const n = (x: number) => x.toLocaleString('en-US')

export default function AdminDevSurvey({ token }: { token: string }) {
  const [d, setD] = useState<Results | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const r = await fetch('/api/admin/dev-survey', { cache: 'no-store', headers: { Authorization: `Bearer ${token}` } })
        if (!r.ok) throw new Error(r.status === 404 ? 'Not found (this account is not an admin)' : `HTTP ${r.status}`)
        const j = (await r.json()) as Results
        if (!Array.isArray(j?.surveys)) throw new Error('Unexpected response')
        if (!cancelled) setD(j)
      } catch (e: any) { if (!cancelled) setErr(e.message || 'failed to load') }
    })()
    return () => { cancelled = true }
  }, [token])

  if (err) return <p style={{ ...box, marginTop: 16 }}>Developer survey: {err}</p>
  if (!d) return <p style={{ marginTop: 16, opacity: 0.6 }}>Loading developer survey…</p>
  const inv = Object.entries(d.invites)
  return (
    <div data-testid="admin-dev-survey" style={{ marginTop: 8 }}>
      <h2 style={h2}>Developer survey</h2>
      <p style={{ margin: '0 0 8px', fontSize: 13 }}>
        {inv.length === 0 ? 'No invites yet. ' : inv.map(([t, v]) => `Email ${t}: ${v.sent} sent, ${v.answered} answered`).join(' · ') + '. '}
        Credits granted: {n(d.credits.survey_units)} (survey), {n(d.credits.referral_units)} (referrals){d.credits.not_on_gateway ? `, ${d.credits.not_on_gateway} not yet on the gateway` : ''}.
      </p>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        {d.surveys.map((s) => (
          <div key={s.survey} style={{ ...box, flex: '1 1 320px' }}>
            <b>Survey {s.survey} ({s.survey === 'A' ? 'never sent a request' : 'tried it'}): {s.responses} answers</b>
            {s.questions.map((q) => (
              <div key={q.id} style={{ marginTop: 8 }}>
                <div style={{ fontSize: 12, opacity: 0.7 }}>{q.text}</div>
                <table style={{ borderCollapse: 'collapse', fontSize: 13, width: '100%' }}><tbody>
                  {q.counts.map((c) => (
                    <tr key={c.value}><td style={td}>{c.label}</td><td style={{ ...td, textAlign: 'right', width: 40 }}>{c.count}</td></tr>
                  ))}
                </tbody></table>
              </div>
            ))}
            {s.comments.length > 0 && (
              <div style={{ marginTop: 8 }}>
                <div style={{ fontSize: 12, opacity: 0.7 }}>Anything else</div>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>{s.comments.map((c, i) => <li key={i}>{c.text}</li>)}</ul>
              </div>
            )}
          </div>
        ))}
      </div>
      <h2 style={h2}>Referrals</h2>
      {d.referrals.campaign ? (
        <p data-testid="referral-campaign" style={{ margin: '0 0 8px', fontSize: 14, fontWeight: 600 }}>
          Rewarded {d.referrals.campaign.rewarded} of {d.referrals.campaign.cap} (campaign cap) · {n(d.referrals.campaign.chars_granted)} of {n(d.referrals.campaign.chars_cap)} characters
          {d.referrals.campaign.rewards_open ? ` · ${d.referrals.campaign.remaining} left` : ' · cap reached: links still record sign-ups, no more credits'}
          {` · email to the owner at ${d.referrals.campaign.alert_at.join(' and ')}`}
        </p>
      ) : null}
      <p style={{ margin: '0 0 8px', fontSize: 13 }}>
        {['pending', 'rewarded', 'blocked', 'capped'].map((k) => `${k} ${d.referrals.counts[k] ?? 0}`).join(' · ')}
      </p>
      {d.referrals.rows.length > 0 && (
        <table style={{ borderCollapse: 'collapse', fontSize: 13 }}>
          <thead><tr>{['Referrer', 'Referred', 'Status', 'Reason', 'Claimed', 'Rewarded'].map((h) => <th key={h} style={{ ...td, opacity: 0.6, textAlign: 'left' }}>{h}</th>)}</tr></thead>
          <tbody>{d.referrals.rows.map((r) => (
            <tr key={r.id}><td style={td}>{r.referrer}</td><td style={td}>{r.referred}</td><td style={td}>{r.status}</td><td style={td}>{r.block_reason ?? ''}</td><td style={td}>{r.created_at.slice(0, 16).replace('T', ' ')}</td><td style={td}>{r.rewarded_at ? r.rewarded_at.slice(0, 16).replace('T', ' ') : ''}</td></tr>
          ))}</tbody>
        </table>
      )}
    </div>
  )
}
