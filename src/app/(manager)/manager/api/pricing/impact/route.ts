import type { NextRequest } from 'next/server'

import { checkedOwnerSession, jsonError } from '@/cms/manager-route'
import { managerLogger } from '@/cms/manager-logger'
import { loadPricingImpact } from '@/cms/pricing-impact'
import { parseImpactQuery } from '@/components/manager/pricing/impact-contract'

// GET: the approvals not yet active that a proposed reference change would make stale, for the quote, rate, deactivation
// and rounding dialogs (src/components/manager/pricing/AffectedList.tsx) and the « Utilisé par » panel of « Cours de l’or ».
// Read only: it writes nothing, so it takes no nonce and no re-authentication. The same role as the writes it previews:
// the owner session (401 otherwise, as every Manager route). The query is read strictly
// (src/components/manager/pricing/impact-contract.ts); anything else is 400 `invalid`, before any read. A read failure
// is `unavailable` (503 for a reader's own failure, 500 otherwise), logged by error name only: no data, no SQL, no input.
// Every answer is `Cache-Control: no-store`. The list is a snapshot, never a guarantee: the write stays the only judge.
//
// Cross-site requests: a request a browser marks as coming from another site (`Sec-Fetch-Site` present and not
// `same-origin`: a link or a form elsewhere) is refused with 403 before the session is read, so no other site can start
// a read for a signed-in owner; the Manager's own fetch is same-origin. The request's signal goes to the loader, which
// stops between statements once the client has gone. A read stopped that way is not a failure: it is not logged, and its
// answer reaches no one.

const noStore = { 'Cache-Control': 'no-store' }

export async function GET(request: NextRequest): Promise<Response> {
  const site = request.headers.get('sec-fetch-site')
  if (site !== null && site !== 'same-origin') return jsonError('Invalid origin', 403)
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return jsonError('Sign in as the owner', 401)
  const parsed = parseImpactQuery(request.nextUrl.searchParams)
  if (!parsed) return Response.json({ status: 'invalid' }, { status: 400, headers: noStore })
  try {
    const { total, items } = await loadPricingImpact(session, parsed.change, parsed.language, request.signal)
    return Response.json({ status: 'ok', total, items }, { status: 200, headers: noStore })
  } catch (error) {
    const errorName = error instanceof Error ? error.name : 'Unknown error'
    if (!request.signal.aborted) managerLogger().error({ errorName }, 'Manager pricing impact read failed')
    return Response.json({ status: 'unavailable' }, { status: errorName === 'NativeOperationError' ? 503 : 500, headers: noStore })
  }
}
