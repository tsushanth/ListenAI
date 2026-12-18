'use client'

// PostHog for the signed-in app pages only. Mounted by app/app/layout.tsx and nowhere else; with no NEXT_PUBLIC_POSTHOG_KEY it
// does nothing and posthog-js is never downloaded. Rules and what is sent: see lib/analytics/appPosthog.ts.

import { useEffect, useRef } from 'react'
import { usePathname } from 'next/navigation'
import type { PostHog } from 'posthog-js'
import { supabase } from '@/lib/supabaseClient'
import {
  applyInternalParam, pageviewProps, posthogConfig, readInternalFlag, shouldInitPosthog, superProps,
} from '@/lib/analytics/appPosthog'

const KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY
const HOST = process.env.NEXT_PUBLIC_POSTHOG_HOST

let instance: PostHog | null = null
let loading: Promise<PostHog | null> | null = null

function load(): Promise<PostHog | null> {
  if (instance) return Promise.resolve(instance)
  if (!loading) {
    loading = import('posthog-js')
      .then(({ default: posthog }) => {
        let internal = false
        try {
          applyInternalParam(window.location.search, window.localStorage)
          internal = readInternalFlag(window.localStorage)
        } catch { /* storage blocked: not internal */ }
        posthog.init(KEY!, posthogConfig(HOST))
        posthog.register(superProps(internal))
        instance = posthog
        return posthog
      })
      .catch(() => null)
  }
  return loading
}

export default function AppAnalytics() {
  const pathname = usePathname()
  const lastPath = useRef<string | null>(null)

  // One manual page view per route change.
  useEffect(() => {
    if (!shouldInitPosthog({ key: KEY, pathname })) return
    if (lastPath.current === pathname) return
    lastPath.current = pathname
    load().then((ph) => ph?.capture('$pageview', pageviewProps(window.location.href)))
  }, [pathname])

  // Identify with the internal user id (never email or phone); forget the person on sign-out.
  useEffect(() => {
    if (!shouldInitPosthog({ key: KEY, pathname: '/app' })) return
    let cancelled = false
    const apply = (userId: string | undefined | null) => {
      load().then((ph) => {
        if (!ph || cancelled) return
        if (userId) { if (ph.get_distinct_id() !== userId) ph.identify(userId) }
        else if (ph._isIdentified?.()) ph.reset()
      })
    }
    supabase.auth.getSession().then(({ data }) => apply(data.session?.user?.id)).catch(() => {})
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => apply(s?.user?.id))
    return () => { cancelled = true; sub.subscription.unsubscribe() }
  }, [])

  return null
}
