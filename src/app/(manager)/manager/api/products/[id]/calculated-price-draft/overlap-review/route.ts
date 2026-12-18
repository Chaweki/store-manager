import { NextRequest } from 'next/server'

import { parseOverlapReviewRequest, readBoundedJson, recordOverlapReview } from '@/cms/calculated-price-reviews'
import { checkedOwnerSession, jsonError } from '@/cms/manager-route'
import { managerLogger } from '@/cms/manager-logger'
import { isAuthorityFenced, isAuthorityRefused } from '@/server/auth/authority-hold'
import { isTrustedOrigin } from '@/cms/origin'
import { MAX_REVIEW_REQUEST_BYTES } from '@/components/manager/calculated-price-review-contract'

// Record one making-charge overlap review for one line of a product's
// current calculated-price draft. Trusted origin, then the owner session,
// then a bounded body and the strict request contract; the reviewer is the
// session's user. A review never changes a charge, a draft or a price, and
// approves nothing. Errors carry only the static texts below: neither
// database text nor submitted values reach the response or the log.

type Context = { params: Promise<{ id: string }> }

const noStore = { 'Cache-Control': 'no-store' }
const invalid = 'Invalid overlap review'
const unconfirmed = 'Unable to confirm the overlap review. Reload the page to check what was recorded.'

export async function POST(request: NextRequest, { params }: Context) {
  if (!isTrustedOrigin(request)) return jsonError('Invalid origin', 403)
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return jsonError('Sign in as the owner', 401)
  const productId = Number((await params).id)
  if (!Number.isSafeInteger(productId) || productId <= 0 || productId > 2_147_483_647) return jsonError('Invalid product', 400)
  const body = await readBoundedJson(request, MAX_REVIEW_REQUEST_BYTES)
  if (!body.ok) return jsonError(body.status === 413 ? 'Overlap review request too large' : invalid, body.status)
  const parsed = parseOverlapReviewRequest(body.value)
  if (!parsed) return Response.json({ error: invalid, status: 'invalid' }, { status: 400, headers: noStore })
  const { db, user } = session
  try {
    const write = await recordOverlapReview(db, user, productId, parsed)
    switch (write.status) {
      case 'recorded': return Response.json({ status: 'recorded', reviewId: write.reviewId }, { status: 200, headers: noStore })
      case 'not_found': return jsonError('Product not found', 404)
      case 'line_mismatch': return Response.json({ error: invalid, status: 'invalid' }, { status: 400, headers: noStore })
      default: return Response.json({ status: write.status }, { status: 409, headers: noStore })
    }
  } catch (error) {
    // The owner or the session was revoked before the write locked them: nothing was written.
    if (isAuthorityRefused(error)) return jsonError('Sign in as the owner', 401)
    // The restore fence is closed or at another generation: nothing was written.
    if (isAuthorityFenced(error)) return jsonError('Changes are paused; try again later', 503)
    // Unknown outcome: the response never says whether the review was recorded.
    managerLogger().error('Manager overlap review save failed')
    return jsonError(unconfirmed, 500)
  }
}
