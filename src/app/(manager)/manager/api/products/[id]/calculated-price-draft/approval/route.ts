import { NextRequest } from 'next/server'

import {
  approvalResponse,
  isEngineV2ApprovalRequest,
  isFreshApprovalSession,
  parseApprovalRequestV2,
  recordApprovalV2,
} from '@/cms/calculated-price-approvals'
import { readBoundedJson } from '@/cms/calculated-price-reviews'
import { checkedOwnerSession, jsonError } from '@/cms/manager-route'
import { managerLogger } from '@/cms/manager-logger'
import { isTrustedOrigin } from '@/cms/origin'
import { MAX_APPROVAL_REQUEST_BYTES } from '@/components/manager/calculated-price-approval-contract'

// The owner's approval of one product's current calculated-price draft. In
// order: a trusted origin, the owner session, the product id, a bounded
// strict-UTF-8 body and the strict request contract, then the session's
// freshness (signed in at most five minutes earlier), then the service,
// which checks everything again under its locks. The approver is the
// session's user, never the request's.
//
// An approval never publishes a product and never changes a selling price.
// Errors carry only the static texts below: neither database text nor
// submitted values reach the response or the log.
//
// Only engine v2 approvals are accepted (parseApprovalRequestV2, recordApprovalV2); a body without the engine v2
// identifier is the retired engine v1's request and is refused with 400. The answers include 409
// `rate_changed`, `profile_changed` and `store_rounding_changed` for a v2 draft.

type Context = { params: Promise<{ id: string }> }

const noStore = { 'Cache-Control': 'no-store' }
const invalid = 'Invalid approval'
const unconfirmed = 'Unable to confirm the approval. Reload the page to check what was recorded.'

export async function POST(request: NextRequest, { params }: Context) {
  if (!isTrustedOrigin(request)) return jsonError('Invalid origin', 403)
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return jsonError('Sign in as the owner', 401)
  const productId = Number((await params).id)
  if (!Number.isSafeInteger(productId) || productId <= 0 || productId > 2_147_483_647) return jsonError('Invalid product', 400)
  const body = await readBoundedJson(request, MAX_APPROVAL_REQUEST_BYTES)
  if (!body.ok) return jsonError(body.status === 413 ? 'Approval request too large' : invalid, body.status)
  // Engine v1 is retired (src/domain/pricing-engine-acceptance.ts): its requests are refused before any database work.
  const parsedV2 = isEngineV2ApprovalRequest(body.value) ? parseApprovalRequestV2(body.value) : null
  if (!parsedV2) return Response.json({ error: invalid, status: 'invalid' }, { status: 400, headers: noStore })
  const { db, user } = session
  try {
    // The early freshness check reads the session on the database's clock; the service judges again under its locks.
    if (!(await isFreshApprovalSession(db, user))) return approvalResponse({ status: 'reauthentication_required' })
    return approvalResponse(await recordApprovalV2(db, user, productId, parsedV2))
  } catch {
    // Unknown outcome: the response never says whether the approval was recorded.
    managerLogger().error('Manager calculated-price approval failed')
    return jsonError(unconfirmed, 500)
  }
}
