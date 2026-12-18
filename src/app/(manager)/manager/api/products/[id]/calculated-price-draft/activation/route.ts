import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'

import { activationResponse, parseActivationRequest } from '@/cms/calculated-price-activations'
import { isFreshApprovalSession } from '@/cms/calculated-price-approvals'
import { readBoundedJson } from '@/cms/calculated-price-reviews'
import { checkedOwnerSession, jsonError } from '@/cms/manager-route'
import { managerLogger } from '@/cms/manager-logger'
import { isTrustedOrigin } from '@/cms/origin'
import { readProductRevisions } from '@/cms/product-revisions'
import { activationWriteOf, managerUnavailable, rateLimitedAnswer } from '@/cms/product-write-answers'
import { MAX_ACTIVATION_REQUEST_BYTES } from '@/components/manager/calculated-price-activation-contract'
import { forwardProductOperation, managerWriterSettings } from '@/writer/manager-forward'

// The owner's activation of one product's live, approved calculated price.
// In order: a trusted origin, the owner session, the product id, a bounded
// strict-UTF-8 body and the strict request contract, then the session's
// freshness (signed in at most five minutes earlier), then the write,
// which checks everything again under its locks. The activator is the
// session's user, never the request's.
//
// The write runs only through the native writer (product.activateCalculatedPrice,
// src/writer, run inside the Manager process in local mode; database/v3/profile/11-070-calculated-activation.sql),
// with the owner's cookie (the fresh session the dialog signed in with); Payload's
// write path is retired. Without a writer, 503 and nothing is written.
//
// An activation writes a draft product version and never publishes.
// Errors carry only the static texts below: neither database text nor
// submitted values reach the response or the log.

type Context = { params: Promise<{ id: string }> }

const noStore = { 'Cache-Control': 'no-store' }
const invalid = 'Invalid activation'
const unconfirmed = 'Unable to confirm the activation. Reload the page to check what was recorded.'

export async function POST(request: NextRequest, { params }: Context) {
  if (!isTrustedOrigin(request)) return jsonError('Invalid origin', 403)
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return jsonError('Sign in as the owner', 401)
  const productId = Number((await params).id)
  if (!Number.isSafeInteger(productId) || productId <= 0 || productId > 2_147_483_647) return jsonError('Invalid product', 400)
  const body = await readBoundedJson(request, MAX_ACTIVATION_REQUEST_BYTES)
  if (!body.ok) return jsonError(body.status === 413 ? 'Activation request too large' : invalid, body.status)
  const parsed = parseActivationRequest(body.value)
  if (!parsed) return Response.json({ error: invalid, status: 'invalid' }, { status: 400, headers: noStore })
  const { db, user } = session
  // The early freshness check reads the session on the database's clock; the reviewed definer (070) judges again
  // in the write's transaction. A database failure here is the route's unconfirmed answer, as for the write.
  let fresh: boolean
  try {
    fresh = await isFreshApprovalSession(db, user)
  } catch {
    managerLogger().error('Manager calculated-price activation failed')
    return jsonError(unconfirmed, 500)
  }
  if (!fresh) return activationResponse({ status: 'reauthentication_required' })
  const writer = managerWriterSettings()
  if (!writer) return jsonError(managerUnavailable, 503)
  try {
    // The revision the writer's transaction checks: the product as this route read it.
    const expectedRevision = (await readProductRevisions(db, user, [productId])).get(productId)
    if (!expectedRevision) return activationResponse({ status: 'not_found' })
    // Only the parsed request is forwarded, never the body as sent; each request is its own operation.
    const answer = await forwardProductOperation(request, writer, String(user.id), 'product.activateCalculatedPrice', randomUUID(), { productId, expectedRevision, activation: parsed })
    // Over the issuance rate the writer was never asked: a 429, nothing written.
    if (answer.kind === 'rate-limited') return rateLimitedAnswer(answer.retryAfter)
    const write = activationWriteOf(answer, productId)
    if (write !== 'unconfirmed') return activationResponse(write)
    // Unknown outcome: the response never says whether the activation was recorded.
    managerLogger().error('Manager calculated-price activation not confirmed')
    return jsonError(unconfirmed, 500)
  } catch {
    managerLogger().error('Manager calculated-price activation failed')
    return jsonError(unconfirmed, 500)
  }
}
