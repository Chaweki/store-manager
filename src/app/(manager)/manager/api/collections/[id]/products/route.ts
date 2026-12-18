import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'

import { parseMoveProducts } from '@/cms/collection-input'
import { checkedOwnerSession, invalidFields, jsonError } from '@/cms/manager-route'
import { managerLogger } from '@/cms/manager-logger'
import { readCollectionExists } from '@/cms/native-reads'
import { isTrustedOrigin } from '@/cms/origin'
import { readProductRevisions } from '@/cms/product-revisions'
import { managerUnavailable, moveAnswer, moveFailed } from '@/cms/product-write-answers'
import { forwardProductOperation, isOperationId, managerWriterSettings } from '@/writer/manager-forward'

const MAX_ROW_ID = 2_147_483_647

// Products move to a collection only through the native writer (src/writer, run inside the Manager process in local mode), all of them or none; without
// one, 503 and nothing is written. The database refuses moving a published product.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isTrustedOrigin(request)) return Response.json({ error: 'Invalid origin' }, { status: 403 })
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return Response.json({ error: 'Sign in as the owner' }, { status: 401 })
  const id = Number((await params).id)
  if (!Number.isSafeInteger(id) || id <= 0) return Response.json({ error: 'Invalid collection' }, { status: 400 })
  const body: unknown = await request.json().catch(() => null)
  const productIds = parseMoveProducts(body)
  if (typeof productIds === 'string') return jsonError(productIds, 400)
  const requested = body && typeof body === 'object' ? (body as { operationId?: unknown }).operationId : undefined
  const operationId = requested === undefined ? randomUUID() : requested
  if (!isOperationId(operationId)) return jsonError(invalidFields, 400)
  const writer = managerWriterSettings()
  if (!writer) return jsonError(managerUnavailable, 503)
  const { db, user } = session
  try {
    // The target's main row, whatever its status, read natively (src/cms/native-reads.ts), as the former
    // `findByID({ collection: 'jewelry-collections', id, draft: false, depth: 0, … })` found it for the owner.
    const target = id <= MAX_ROW_ID && await readCollectionExists(session, id)
    if (!target) return jsonError('Collection not found', 400)
    if (productIds.some((productId) => productId > MAX_ROW_ID)) return jsonError('A selected product no longer exists', 400)
    const revisions = await readProductRevisions(db, user, productIds)
    const items = productIds.map((productId) => ({ productId, expectedRevision: revisions.get(productId) }))
    if (items.some((item) => !item.expectedRevision)) return jsonError('A selected product no longer exists', 400)
    const answer = await forwardProductOperation(request, writer, String(user.id), 'product.moveToCollection', operationId, { collectionId: id, items })
    return moveAnswer(answer, id, productIds.length)
  } catch {
    managerLogger().error('Manager collection move failed')
    return jsonError(moveFailed, 500)
  }
}
