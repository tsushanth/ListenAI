'use client'

// /developers?ref=<code>: remembers the code (30 days, this browser only) and, once the visitor is signed in, sends it
// to the backend once. The backend decides whether it counts (self-referral rules) and rewards both sides only after
// the referred account's first successful API request. Renders nothing.
import { useEffect } from 'react'
import { supabase } from '@/lib/supabaseClient'
import { REF_STORAGE_KEY, parseRefParam, encodeStoredRef, decodeStoredRef, claimReferral } from '@/lib/devSurvey'

export default function ReferralCapture() {
  useEffect(() => {
    let done = false
    try {
      const fromUrl = parseRefParam(window.location.search)
      if (fromUrl) localStorage.setItem(REF_STORAGE_KEY, encodeStoredRef(fromUrl, Date.now()))
    } catch { /* storage blocked: nothing to remember */ }

    const tryClaim = async (accessToken: string | undefined) => {
      if (done || !accessToken) return
      let code: string | null = null
      try { code = decodeStoredRef(localStorage.getItem(REF_STORAGE_KEY), Date.now()) } catch { code = null }
      if (!code) return
      done = true
      if (await claimReferral(code, accessToken)) {
        try { localStorage.removeItem(REF_STORAGE_KEY) } catch { /* ignore */ }
      } else {
        done = false // network or server error: try again on the next sign-in event
      }
    }

    supabase.auth.getSession().then(({ data }) => tryClaim(data.session?.access_token))
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => { void tryClaim(s?.access_token) })
    return () => sub.subscription.unsubscribe()
  }, [])
  return null
}
