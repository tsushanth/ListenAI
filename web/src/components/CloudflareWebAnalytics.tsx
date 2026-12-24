'use client'

import { usePathname } from 'next/navigation'

// Cloudflare Web Analytics (RUM) beacon for public pages. readaloudai.org is DNS-only on Cloudflare (served by Fly),
// so Cloudflare cannot inject it; the tag is rendered here. Not on signed-in or private areas (/app, where PostHog runs,
// /admin, /oauth). It adds to Gaugemint (server-side page counts) and replaces nothing. The token is public.
export const CF_BEACON_TOKEN = 'd236c29e97ab4d35a42af8f384c52062' // gitleaks:allow (public beacon token)
const EXCLUDED = /^\/(app|admin|oauth)(\/|$)/

export function shouldLoadCfBeacon(pathname: string | null): boolean {
  return !EXCLUDED.test(pathname || '/')
}

export default function CloudflareWebAnalytics() {
  const pathname = usePathname()
  if (!shouldLoadCfBeacon(pathname)) return null
  return (
    <script
      defer
      src="https://static.cloudflareinsights.com/beacon.min.js"
      data-cf-beacon={JSON.stringify({ token: CF_BEACON_TOKEN })}
    />
  )
}
