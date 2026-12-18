import type { NextRequest } from 'next/server'

import { checkedOwnerSession, jsonError } from '@/cms/manager-route'
import { managerLogger } from '@/cms/manager-logger'
import { loadDeactivationUsage } from '@/cms/pricing-impact'
import { parseUsageQuery } from '@/components/manager/pricing/usage-contract'

// GET: « Utilisée par … » for every active rate source of « Taux de change », in one read
// (src/components/manager/pricing/usage-contract.ts; src/cms/pricing-impact.ts, loadDeactivationUsage). Each count is the
// one the impact route gives that source's deactivation. The impact route's posture, unchanged: read only (no nonce, no
// re-authentication); a request another site starts is refused with 403 before the session is read; the owner session
// (401 otherwise); the query read strictly (400 `invalid` before any read); the request's signal stops the read between
// statements; a failure is `unavailable` (503 for a reader's own failure, 500 otherwise), logged by error name only;
// every answer `Cache-Control: no-store`. The counts are a snapshot, never a guarantee: the write stays the only judge.

const noStore = { 'Cache-Control': 'no-store' }

export async function GET(request: NextRequest): Promise<Response> {
  const site = request.headers.get('sec-fetch-site')
  if (site !== null && site !== 'same-origin') return jsonError('Invalid origin', 403)
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return jsonError('Sign in as the owner', 401)
  const profileIds = parseUsageQuery(request.nextUrl.searchParams)
  if (!profileIds) return Response.json({ status: 'invalid' }, { status: 400, headers: noStore })
  try {
    const usage = await loadDeactivationUsage(session, profileIds, request.signal)
    return Response.json({ status: 'ok', usage }, { status: 200, headers: noStore })
  } catch (error) {
    const errorName = error instanceof Error ? error.name : 'Unknown error'
    if (!request.signal.aborted) managerLogger().error({ errorName }, 'Manager pricing usage read failed')
    return Response.json({ status: 'unavailable' }, { status: errorName === 'NativeOperationError' ? 503 : 500, headers: noStore })
  }
}
