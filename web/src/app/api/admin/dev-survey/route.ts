// GET /api/admin/dev-survey: developer survey results for the "API" tab of /admin. Forwards the bearer to the backend,
// which checks the admin account itself (404 for everyone else).
import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'
const BACKEND = process.env.ADMIN_BACKEND_URL || 'https://listenai-backend.fly.dev'

export async function GET(request: Request) {
  const authorization = request.headers.get('authorization')
  if (!authorization?.startsWith('Bearer ')) return new NextResponse('Not found', { status: 404 })
  try {
    const res = await fetch(`${BACKEND.replace(/\/$/, '')}/api/admin/dev-survey`, {
      headers: { Authorization: authorization }, cache: 'no-store', signal: AbortSignal.timeout(20000),
    })
    return new NextResponse(await res.text(), { status: res.status, headers: { 'Content-Type': res.headers.get('content-type') ?? 'application/json', 'Cache-Control': 'no-store' } })
  } catch {
    return NextResponse.json({ error: 'survey results unavailable' }, { status: 502 })
  }
}
