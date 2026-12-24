// Developer API survey page (/developers/survey?t=<token>) and referral capture (/developers?ref=<code>).
// The questions come from the backend (routes/devSurvey.ts), so the page and the stored answers never drift apart.

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'https://listenai-backend.fly.dev'

export interface SurveyOption { value: string; label: string }
export interface SurveyQuestion { id: 'q1' | 'q2' | 'q3' | 'q4' | 'recommend'; text: string; multi: boolean; options: SurveyOption[] }

export type SurveyState =
  | { state: 'open'; survey: 'A' | 'B'; grant_units: number; questions: SurveyQuestion[] }
  | { state: 'done'; already: boolean; credited_units: number; key_prefix: string | null; message: string; referral_link: string | null; referral_rewards_open?: boolean }
  | { state: 'not_found' | 'expired' | 'error'; error: string }

export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/
export const REFERRAL_TEXT_BASE = 'Know someone who needs text-to-speech? Share your link.'
export const REFERRAL_REWARD_LINE = 'When they make a key and send their first successful request, you both get 50,000 more characters.'
export const REFERRAL_TEXT = `${REFERRAL_TEXT_BASE} ${REFERRAL_REWARD_LINE}`
/** The reward line only while the campaign cap (20 rewarded referrals) is not reached; the backend decides. */
export const referralText = (rewardsOpen: boolean | undefined): string => (rewardsOpen === true ? REFERRAL_TEXT : REFERRAL_TEXT_BASE)
export const QUICKSTART_HREF = '/developers#openai-compatible'
export const RUN_IT_NOW_HREF = '/developers#get-started'

type Fetch = typeof fetch

async function call(path: string, init: RequestInit | undefined, fetchImpl: Fetch): Promise<SurveyState> {
  try {
    const res = await fetchImpl(`${API_BASE_URL}${path}`, { ...init, cache: 'no-store' })
    const body = await res.json().catch(() => null)
    if (body && typeof body.state === 'string') return body as SurveyState
    return { state: 'error', error: `The survey could not be loaded (HTTP ${res.status}). Please try again in a minute.` }
  } catch {
    return { state: 'error', error: 'The survey could not be reached. Check your connection and try again.' }
  }
}

export function loadSurvey(token: string, fetchImpl: Fetch = fetch): Promise<SurveyState> {
  if (!TOKEN_RE.test(token)) return Promise.resolve({ state: 'not_found', error: 'This survey link is not valid. Check that the whole link was copied.' })
  return call(`/api/dev-survey/${token}`, undefined, fetchImpl)
}

export function submitSurvey(token: string, answers: Record<string, string | string[]>, fetchImpl: Fetch = fetch): Promise<SurveyState> {
  return call(`/api/dev-survey/${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(answers) }, fetchImpl)
}

/** Every multiple-choice question answered (the comment is optional). */
export function missingQuestions(questions: SurveyQuestion[], answers: Record<string, string | string[] | undefined>): SurveyQuestion[] {
  return questions.filter((q) => {
    const v = answers[q.id]
    return q.multi ? !Array.isArray(v) || v.length === 0 : typeof v !== 'string' || !v
  })
}

export function toggle(list: string[] | undefined, value: string): string[] {
  const cur = list ?? []
  return cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value]
}

// --- Referral capture: /developers?ref=<code> is remembered for 30 days and claimed once the visitor is signed in. ---
export const REF_STORAGE_KEY = 'ra_dev_ref'
const REF_RE = /^[a-z0-9]{8,16}$/
const REF_TTL_MS = 30 * 86_400_000

export function parseRefParam(search: string): string | null {
  const v = new URLSearchParams(search).get('ref')
  const c = (v ?? '').trim().toLowerCase()
  return REF_RE.test(c) ? c : null
}

export function encodeStoredRef(code: string, now: number): string {
  return JSON.stringify({ code, at: now })
}

export function decodeStoredRef(raw: string | null, now: number): string | null {
  if (!raw) return null
  try {
    const o = JSON.parse(raw) as { code?: unknown; at?: unknown }
    if (typeof o.code !== 'string' || !REF_RE.test(o.code) || typeof o.at !== 'number') return null
    return now - o.at <= REF_TTL_MS ? o.code : null
  } catch {
    return null
  }
}

export async function claimReferral(code: string, accessToken: string, fetchImpl: Fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchImpl(`${API_BASE_URL}/api/dev-referrals/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ code }),
    })
    return res.ok
  } catch {
    return false
  }
}
