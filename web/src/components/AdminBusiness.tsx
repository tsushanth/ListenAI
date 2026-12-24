'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  fmtAgo, fmtChars, fmtCounts, fmtMinutes, fmtNumber, fmtStatusCounts, funnelPercent, httpTone, isDashboardData, sortCustomers, statusTone,
  type Customer, type DashboardData, type Section,
} from '@/lib/adminBusiness'
import AdminCharts from './AdminCharts'

const box: React.CSSProperties = { border: '1px solid #8884', borderRadius: 8, padding: 10 }
const th: React.CSSProperties = { textAlign: 'left', padding: '6px 8px', opacity: 0.6, fontWeight: 500, cursor: 'pointer', whiteSpace: 'nowrap' }
const td: React.CSSProperties = { padding: '6px 8px', borderTop: '1px solid #8883', verticalAlign: 'top' }
const h2: React.CSSProperties = { fontSize: 13, textTransform: 'uppercase', letterSpacing: '.05em', opacity: 0.6, margin: '24px 0 8px' }
const TONE: Record<'good' | 'warn' | 'muted', string> = { good: '#2e9e4f', warn: '#d98a00', muted: '#8886' }

function Failed({ what, s }: { what: string; s: Extract<Section<unknown>, { ok: false }> }) {
  return <p style={{ ...box, opacity: 0.8 }}>Could not load {what}: {s.error}</p>
}

function Card({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div style={{ ...box, minWidth: 150, flex: '1 1 150px' }}>
      <div style={{ opacity: 0.6, fontSize: 12 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 600 }}>{value}</div>
      {hint && <div style={{ opacity: 0.6, fontSize: 12 }}>{hint}</div>}
    </div>
  )
}

export default function AdminBusiness({ token, hours }: { token: string; hours: number }) {
  const range = hours <= 24 ? '24h' : hours <= 168 ? '7d' : '30d'
  const [d, setD] = useState<DashboardData | null>(null)
  const [err, setErr] = useState('')
  const [sort, setSort] = useState<{ key: keyof Customer; dir: 'asc' | 'desc' }>({ key: 'lastRequest', dir: 'desc' })

  useEffect(() => {
    let cancelled = false
    setD(null)
    setErr('')
    ;(async () => {
      try {
        const r = await fetch(`/api/admin/dashboard?range=${range}`, { cache: 'no-store', headers: { Authorization: `Bearer ${token}` } })
        if (!r.ok) throw new Error(r.status === 404 ? 'Not found (this account is not an admin)' : `HTTP ${r.status}`) // never read or render the body of a non-200
        const j: unknown = await r.json()
        if (!isDashboardData(j)) throw new Error('Unexpected response')
        if (!cancelled) setD(j)
      } catch (e: any) { if (!cancelled) setErr(e.message || 'failed to load') }
    })()
    return () => { cancelled = true }
  }, [range, token])

  const customers = useMemo(() => (d?.customers.ok ? sortCustomers(d.customers.data, sort.key, sort.dir) : []), [d, sort])
  const th_ = (key: keyof Customer, label: string) => (
    <th style={th} onClick={() => setSort((s) => ({ key, dir: s.key === key && s.dir === 'desc' ? 'asc' : 'desc' }))}>{label}{sort.key === key ? (sort.dir === 'desc' ? ' ↓' : ' ↑') : ''}</th>
  )

  if (err) return <p style={{ ...box, marginTop: 16 }}>Business view: {err}</p>
  if (!d) return <p style={{ marginTop: 16, opacity: 0.6 }}>Loading business view…</p>
  const rangeLabel = d.range === '24h' ? 'today (UTC)' : d.range
  const t = d.totals.ok ? d.totals.data : null

  return (
    <div style={{ marginTop: 8 }}>
      <h2 style={h2}>Needs attention</h2>
      {!d.attention.ok ? <Failed what="attention" s={d.attention} /> : d.attention.data.length === 0
        ? <p style={{ opacity: 0.6 }}>Nothing needs attention.</p>
        : <ul style={{ margin: 0, paddingLeft: 18 }}>{d.attention.data.map((a, i) => <li key={i} style={{ color: TONE.warn }}>{a.text}</li>)}</ul>}

      <h2 style={h2}>Health</h2>
      {!d.health.ok ? <Failed what="health" s={d.health} /> : (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {d.health.data.map((h) => (
            <div key={h.name} style={{ ...box, minWidth: 140 }}>
              <span style={{ color: TONE[statusTone(h.status)] }}>●</span> <b>{h.name}</b>
              <div style={{ opacity: 0.7, fontSize: 12 }}>{h.status}{h.latencyMs != null ? ` · ${h.latencyMs} ms` : ''}</div>
              {h.detail && <div style={{ opacity: 0.5, fontSize: 11 }}>{h.detail}</div>}
            </div>
          ))}
        </div>
      )}

      <h2 style={h2}>Customers and usage ({rangeLabel}, your accounts excluded; usage history starts {d.usageSince ?? 'when recording began'} UTC)</h2>
      {!d.totals.ok || !t ? (d.totals.ok ? null : <Failed what="totals" s={d.totals} />) : (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Card label="API accounts" value={fmtNumber(t.accounts)} hint={`${fmtNumber(t.newAccounts)} new · ${fmtNumber(t.activeKeys)} active keys`} />
          <Card label="Paid ReadAloud Studio characters" value={fmtChars(t.kokoroChars)} />
          <Card label="Paid ReadAloud Live characters" value={fmtChars(t.piperChars)} />
          <Card label="Free-tier characters" value={fmtChars(t.freeCharsUsed)} />
          <Card label="STT audio (batch + API)" value={fmtMinutes(t.sttMinutes)} />
          <Card label="Free credits used" value={`${fmtNumber(t.creditsUsed)} / ${fmtNumber(t.creditsGranted)}`} hint={`${fmtChars(t.freeCharsUsed)} chars this range`} />
          <Card label="Paid customers" value={fmtNumber(t.paidCustomers)} hint={`${fmtChars(t.billedUnits)} billed units`} />
        </div>
      )}

      <h2 style={h2}>Funnel</h2>
      {!d.funnel.ok ? <Failed what="funnel" s={d.funnel} /> : (
        <div style={box}>
          {funnelPercent(d.funnel.data).map((s) => (
            <div key={s.stage} style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '4px 0' }}>
              <div style={{ width: 190 }}>{s.stage}</div>
              <div style={{ flex: 1, background: '#8882', borderRadius: 4, height: 10 }}><div style={{ width: `${s.pct}%`, background: '#4a7cff', height: 10, borderRadius: 4 }} /></div>
              <div style={{ width: 90, textAlign: 'right' }}>{fmtNumber(s.count)} · {s.pct}%</div>
            </div>
          ))}
        </div>
      )}

      <h2 style={h2}>Daily trend</h2>
      {!d.series.ok ? <Failed what="series" s={d.series} /> : <AdminCharts series={d.series.data} usageSince={d.usageSince} />}

      <h2 style={h2}>Customers</h2>
      <p style={{ opacity: 0.6, fontSize: 12, margin: '0 0 8px' }}>Request dates come from the usage ledger, which starts at the date shown above; earlier activity shows as —</p>
      {!d.customers.ok ? <Failed what="customers" s={d.customers} /> : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead><tr>{th_('email', 'Email')}{th_('signedUp', 'Signed up')}{th_('activeKeys', 'Keys')}{th_('firstRequest', 'First request (ledger)')}{th_('lastRequest', 'Last request (ledger)')}{th_('chars7d', 'Chars 7d')}{th_('sttMinutes7d', 'STT 7d')}{th_('creditsLeft', 'Credits left')}{th_('status', 'Status')}</tr></thead>
            <tbody>
              {customers.length === 0 && <tr><td style={td} colSpan={9}>No API customers yet.</td></tr>}
              {customers.map((c) => (
                <tr key={c.userId}>
                  <td style={td}>{c.email ?? c.userId}</td>
                  <td style={td}>{c.signedUp.slice(0, 10)}</td>
                  <td style={td}>{c.activeKeys}</td>
                  <td style={td}>{c.firstRequest ?? '—'}</td>
                  <td style={td}>{c.lastRequest ? fmtAgo(c.lastRequest) : '—'}</td>
                  <td style={td}>{fmtChars(c.chars7d)}</td>
                  <td style={td}>{fmtMinutes(c.sttMinutes7d)}</td>
                  <td style={td}>{fmtNumber(c.creditsLeft)}</td>
                  <td style={{ ...td, color: TONE[statusTone(c.status)] }}>{c.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 style={h2}>API requests per key (gateway log{d.requests?.ok ? `, last ${d.requests.data.retentionDays} days` : ''})</h2>
      <p style={{ opacity: 0.6, fontSize: 12, margin: '0 0 8px' }}>Every request made with a key: status, route, latency. No request text is kept. Started 2026-12-23; earlier requests are not in it.</p>
      {!d.requests ? <p style={{ opacity: 0.6 }}>Not available from this backend version.</p> : !d.requests.ok ? <Failed what="the request log" s={d.requests} /> : (
        <div style={{ overflowX: 'auto' }}>
          {!d.requests.data.recording && <p style={{ color: TONE.warn }}>Recording is switched off on the gateway (REQUEST_LOG=0).</p>}
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead><tr>
              <th style={th}>Email</th><th style={th}>Key</th><th style={th}>Requests</th><th style={th}>Errors</th><th style={th}>By status</th>
              <th style={th}>Last status</th><th style={th}>Last error</th><th style={th}>Last route</th><th style={th}>Last request</th><th style={th}>Median ms</th>
            </tr></thead>
            <tbody>
              {d.requests.data.keys.length === 0 && <tr><td style={td} colSpan={10}>No requests with a customer key yet.</td></tr>}
              {d.requests.data.keys.map((k) => (
                <tr key={k.keyId}>
                  <td style={td}>{k.email ?? k.userId}</td>
                  <td style={td}><code>{k.keyId.slice(0, 8)}</code>{k.revoked ? ' (revoked)' : ''}</td>
                  <td style={td}>{fmtNumber(k.requests)}</td>
                  <td style={{ ...td, color: k.errors > 0 ? TONE.warn : undefined }}>{fmtNumber(k.errors)}</td>
                  <td style={td}>{fmtStatusCounts(k.byStatus)}</td>
                  <td style={{ ...td, color: TONE[httpTone(k.lastStatus)] }}>{k.lastStatus ?? '—'}</td>
                  <td style={td}>{k.lastError ?? '—'}</td>
                  <td style={td}><code>{k.lastRoute ?? '—'}</code></td>
                  <td style={td}>{fmtAgo(k.lastAt)}</td>
                  <td style={td}>{k.p50Ms ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p style={{ opacity: 0.6, fontSize: 12 }}>
            Wrong key (matched no key): {d.requests.data.unattributed ? `${fmtNumber(d.requests.data.unattributed.requests)} requests, ${fmtStatusCounts(d.requests.data.unattributed.byStatus)}, last ${fmtAgo(d.requests.data.unattributed.lastAt)}` : 'none'}
            {' · '}Other keys (internal, excluded accounts): {fmtNumber(d.requests.data.otherKeys.keys)} keys, {fmtNumber(d.requests.data.otherKeys.requests)} requests
          </p>
        </div>
      )}

      <h2 style={h2}>Request outcomes per key ({rangeLabel}, daily counters)</h2>
      <p style={{ opacity: 0.6, fontSize: 12, margin: '0 0 8px' }}>Counted by the gateway per key and UTC day, copied to the database every 10 minutes: requests, 2xx/4xx/5xx, 401 and 402 by reason, routes, engines, latency. Counts only, no request text. Started 2026-12-24.</p>
      {!d.keyOutcomes ? <p style={{ opacity: 0.6 }}>Not available from this backend version.</p> : !d.keyOutcomes.ok ? <Failed what="the outcome counters" s={d.keyOutcomes} /> : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead><tr>
              <th style={th}>Email</th><th style={th}>Key</th><th style={th}>Requests</th><th style={th}>2xx</th><th style={th}>4xx</th><th style={th}>5xx</th>
              <th style={th}>401 by reason</th><th style={th}>402 by reason</th><th style={th}>Routes</th><th style={th}>Engines</th><th style={th}>p50 / p95 ms</th><th style={th}>Last</th>
            </tr></thead>
            <tbody>
              {d.keyOutcomes.data.keys.length === 0 && <tr><td style={td} colSpan={12}>No requests with a customer key in this range.</td></tr>}
              {d.keyOutcomes.data.keys.map((k) => (
                <tr key={k.keyId}>
                  <td style={td}>{k.email ?? k.userId}</td>
                  <td style={td}><code>{k.keyId.slice(0, 8)}</code>{k.revoked ? ' (revoked)' : ''}</td>
                  <td style={td}>{fmtNumber(k.requests)}</td>
                  <td style={td}>{fmtNumber(k.status2xx)}</td>
                  <td style={{ ...td, color: k.status4xx > 0 ? TONE.warn : undefined }}>{fmtNumber(k.status4xx)}</td>
                  <td style={{ ...td, color: k.status5xx > 0 ? TONE.warn : undefined }}>{fmtNumber(k.status5xx)}</td>
                  <td style={td}>{fmtCounts(k.unauthorized)}</td>
                  <td style={td}>{fmtCounts(k.paymentRequired)}</td>
                  <td style={td}><code>{fmtCounts(k.routes, 2)}</code></td>
                  <td style={td}>{fmtCounts(k.engines, 3)}</td>
                  <td style={td}>{k.p50Ms ?? '—'} / {k.p95Ms ?? '—'}</td>
                  <td style={td}>{fmtAgo(k.lastAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p style={{ opacity: 0.6, fontSize: 12 }}>
            Wrong key (matched no key): {d.keyOutcomes.data.unattributed ? `${fmtNumber(d.keyOutcomes.data.unattributed.requests)} requests, 401: ${fmtCounts(d.keyOutcomes.data.unattributed.unauthorized)}, last ${fmtAgo(d.keyOutcomes.data.unattributed.lastAt)}` : 'none'}
            {' · '}Other keys (internal, excluded accounts): {fmtNumber(d.keyOutcomes.data.otherKeys.keys)} keys, {fmtNumber(d.keyOutcomes.data.otherKeys.requests)} requests
          </p>
        </div>
      )}
    </div>
  )
}
