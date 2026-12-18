// PostHog for the SIGNED-IN web app only (the /app/* pages). Public pages are counted by the server-side Gaugemint sender
// (middleware.ts, lib/gaugemint.ts) and never load PostHog. Rules (web analytics standard, 2026-12-08):
//   - nothing loads unless NEXT_PUBLIC_POSTHOG_KEY was set at build time;
//   - no autocapture, no automatic page views (one manual page view per route), no session recording, person profiles only after identify;
//   - the person id is the internal user id (Supabase auth user id), never an email or phone number;
//   - every event carries the super properties app='readaloud' and surface='app', plus internal (boolean);
//   - addresses are scrubbed of sign-in codes and tokens before an event leaves the browser.
// Pure functions only: no DOM, safe for tests and for the browser bundle.

export const APP_NAME = 'readaloud'
export const APP_SURFACE = 'app'
export const DEFAULT_POSTHOG_HOST = 'https://us.i.posthog.com'
export const INTERNAL_FLAG_KEY = 'ra_internal'

/** True for the signed-in app pages: /app and everything under it. Nothing else may load PostHog. */
export function isAppSurfacePath(pathname: string | null | undefined): boolean {
  const p = (pathname || '').split('?')[0].split('#')[0]
  return p === '/app' || p.startsWith('/app/')
}

/** PostHog starts only when a key is set and the page is a signed-in app page. */
export function shouldInitPosthog(a: { key: string | undefined | null; pathname: string | null | undefined }): boolean {
  return isProjectKey(a.key) && isAppSurfacePath(a.pathname)
}

/** Only a PostHog PROJECT key (public, write-only, "phc_...") may ship in the browser bundle; a personal "phx_" key or any other value keeps PostHog off. */
export function isProjectKey(key: string | undefined | null): boolean {
  return typeof key === 'string' && /^phc_[A-Za-z0-9]{20,80}$/.test(key.trim())
}

/** Super properties registered once at init and carried by every event. */
export function superProps(internal: boolean): { app: string; surface: string; internal: boolean } {
  return { app: APP_NAME, surface: APP_SURFACE, internal: internal === true }
}

/** The internal flag lives in localStorage (key ra_internal = "true"); `?ra_internal=1` sets it, `?ra_internal=0` clears it. */
export function readInternalFlag(store: Pick<Storage, 'getItem'> | null | undefined): boolean {
  try { return store?.getItem(INTERNAL_FLAG_KEY) === 'true' } catch { return false }
}

export function applyInternalParam(search: string, store: Pick<Storage, 'setItem' | 'removeItem'> | null | undefined): 'set' | 'cleared' | null {
  try {
    const v = new URLSearchParams(search).get(INTERNAL_FLAG_KEY)
    if (v === null || !store) return null
    if (/^(1|true|on|yes)$/i.test(v.trim())) { store.setItem(INTERNAL_FLAG_KEY, 'true'); return 'set' }
    if (/^(0|false|off|no)$/i.test(v.trim())) { store.removeItem(INTERNAL_FLAG_KEY); return 'cleared' }
    return null
  } catch { return null }
}

// Sign-in returns a code in the query (?code=) or tokens in the fragment (#access_token=...); a checkout return carries a session id.
const SECRET_PARAM = /([?#&])(access_token|refresh_token|provider_token|provider_refresh_token|id_token|token|code|state|session_id|error_description|email)=[^&#\s"']*/gi
// An email address anywhere in a string (an exception message, say) is replaced too.
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g

/** "https://readaloudai.org/app#access_token=abc&x=1" -> "https://readaloudai.org/app#access_token=<private>&x=1". */
export function scrubSecrets(s: string): string {
  return s.replace(SECRET_PARAM, '$1$2=<private>').replace(EMAIL, '<email>')
}

function scrubValue(v: unknown, depth: number): unknown {
  if (typeof v === 'string') return scrubSecrets(v)
  if (depth > 8 || v === null || typeof v !== 'object') return v
  if (Array.isArray(v)) return v.map((x) => scrubValue(x, depth + 1))
  const o: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) o[k] = scrubValue(x, depth + 1)
  return o
}

/** Scrubs every string in an event's property bag (a few levels deep: $set and $set_once carry the first-seen URL). */
export function scrubProps<T extends Record<string, unknown> | undefined | null>(props: T): T {
  return (props ? scrubValue(props, 0) : props) as T
}

interface BeforeSendEvent { properties?: Record<string, unknown>; $set?: Record<string, unknown>; $set_once?: Record<string, unknown> }

/** posthog-js before_send hook: scrub the event in place, return it. */
export function beforeSend<E extends BeforeSendEvent | null>(event: E): E {
  if (!event) return event
  // posthog-js puts document.title on $pageview; never send it.
  if (event.properties && 'title' in event.properties) delete event.properties.title
  event.properties = scrubProps(event.properties)
  event.$set = scrubProps(event.$set)
  event.$set_once = scrubProps(event.$set_once)
  return event
}

/** Everything switched off that the standard says must be off; the PostHog project's own remote settings must not turn it back on. */
export function posthogConfig(host: string | undefined) {
  return {
    api_host: (host || '').trim() || DEFAULT_POSTHOG_HOST,
    autocapture: false,
    capture_pageview: false,
    capture_pageleave: false,
    capture_exceptions: true,
    person_profiles: 'identified_only' as const,
    disable_session_recording: true,
    disable_surveys: true,
    capture_heatmaps: false,
    capture_dead_clicks: false,
    capture_performance: false,
    persistence: 'localStorage' as const, // no cookie
    respect_dnt: true,
    before_send: beforeSend,
  }
}

/** The properties of a manual page view: the scrubbed address only. */
export function pageviewProps(href: string): { $current_url: string } {
  return { $current_url: scrubSecrets(href) }
}

/** True when this build includes PostHog (a key was set at build time). The privacy page shows APP_PRIVACY_TEXT only then. */
export function posthogEnabled(key: string | undefined | null = process.env.NEXT_PUBLIC_POSTHOG_KEY): boolean {
  return isProjectKey(key)
}

/** Privacy page wording for the signed-in app pages. Shown only when posthogEnabled(); needs owner approval before the key is set. */
export const APP_PRIVACY_TEXT = {
  heading: 'Signed-in app pages',
  paragraphs: [
    'The one exception to the statements above is the signed-in part of the web app (the pages whose address starts with /app). Those pages use a second tool, PostHog, which runs a script in your browser. It does not run on any other page of this site.',
    'On those pages PostHog receives the page address (with sign-in codes and tokens removed), your browser, operating system and device type, your approximate location worked out from your IP address, and your internal account ID once you are signed in. It does not receive your email address, your phone number, the text you convert, your audio or anything you type. It does not record your screen and does not capture clicks. When a page fails it also receives the error message and where the error happened.',
    'PostHog keeps an anonymous ID in your browser\'s local storage, not in a cookie. If your browser sends Do Not Track, PostHog does not send anything. We use this to see whether signed-in users come back and what fails for their accounts.',
  ],
} as const
