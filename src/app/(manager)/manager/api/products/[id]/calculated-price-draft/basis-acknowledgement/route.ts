import { NextRequest } from 'next/server'

import {
  isEngineV2AcknowledgementRequest, parseBasisAcknowledgementRequestV2, readBoundedJson, recordBasisAcknowledgementV2,
} from '@/cms/calculated-price-reviews'
import { checkedOwnerSession, jsonError } from '@/cms/manager-route'
import { managerLogger } from '@/cms/manager-logger'
import { isAuthorityFenced, isAuthorityRefused } from '@/server/auth/authority-hold'
import { isTrustedOrigin } from '@/cms/origin'
import { MAX_REVIEW_REQUEST_BYTES } from '@/components/manager/calculated-price-review-contract'

// Record the owner's acknowledgement that a product's current
// calculated-price draft prices below its valuation basis, bound to the
// exact draft, revision, digest, quote, basis, net and statement version.
// Trusted origin, then the owner session, then a bounded body and the strict
// request contract; the owner is the session's user. An acknowledgement is
// not an approval and changes no price. Errors carry only the static texts
// below: neither database text nor submitted values reach the response.
//
// Only engine v2 acknowledgements are accepted (their strict contract binds the quote's currency and amount by value);
// a body without the engine v2 identifier is the retired engine v1's request and is refused with 400.

type Context = { params: Promise<{ id: string }> }

const noStore = { 'Cache-Control': 'no-store' }
const invalid = 'Invalid below-basis acknowledgement'
const unconfirmed = 'Unable to confirm the below-basis acknowledgement. Reload the page to check what was recorded.'

export async function POST(request: NextRequest, { params }: Context) {
  if (!isTrustedOrigin(request)) return jsonError('Invalid origin', 403)
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return jsonError('Sign in as the owner', 401)
  const productId = Number((await params).id)
  if (!Number.isSafeInteger(productId) || productId <= 0 || productId > 2_147_483_647) return jsonError('Invalid product', 400)
  const body = await readBoundedJson(request, MAX_REVIEW_REQUEST_BYTES)
  if (!body.ok) return jsonError(body.status === 413 ? 'Below-basis acknowledgement request too large' : invalid, body.status)
  // Engine v1 is retired (src/domain/pricing-engine-acceptance.ts): its requests are refused before any database work.
  const parsedV2 = isEngineV2AcknowledgementRequest(body.value) ? parseBasisAcknowledgementRequestV2(body.value) : null
  if (!parsedV2) return Response.json({ error: invalid, status: 'invalid' }, { status: 400, headers: noStore })
  const { db, user } = session
  try {
    const write = await recordBasisAcknowledgementV2(db, user, productId, parsedV2)
    switch (write.status) {
      case 'recorded': return Response.json({ status: 'recorded', acknowledgementId: write.acknowledgementId }, { status: 200, headers: noStore })
      case 'not_found': return jsonError('Product not found', 404)
      case 'not_below_basis': return Response.json({ error: invalid, status: 'invalid' }, { status: 400, headers: noStore })
      default: return Response.json({ status: write.status }, { status: 409, headers: noStore })
    }
  } catch (error) {
    // The owner or the session was revoked before the write locked them: nothing was written.
    if (isAuthorityRefused(error)) return jsonError('Sign in as the owner', 401)
    // The restore fence is closed or at another generation: nothing was written.
    if (isAuthorityFenced(error)) return jsonError('Changes are paused; try again later', 503)
    // Unknown outcome: the response never says whether the acknowledgement was recorded.
    managerLogger().error('Manager below-basis acknowledgement save failed')
    return jsonError(unconfirmed, 500)
  }
}
