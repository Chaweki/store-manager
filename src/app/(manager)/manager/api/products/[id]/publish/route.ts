import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'

import { checkedOwnerSession, jsonError } from '@/cms/manager-route'
import { managerLogger } from '@/cms/manager-logger'
import { isTrustedOrigin } from '@/cms/origin'
import { readProductRevisions } from '@/cms/product-revisions'
import { managerUnavailable, publicationAnswer, publicationFailed } from '@/cms/product-write-answers'
import { forwardProductOperation, isOperationId, managerWriterSettings } from '@/writer/manager-forward'

// Publish and hide run only through the native writer (src/writer, run inside the Manager process in local mode); without one, 503 and nothing is
// written. The database applies the publication rules and refuses a calculated price.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isTrustedOrigin(request)) return Response.json({ error: 'Invalid origin' }, { status: 403 })
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return Response.json({ error: 'Sign in as the owner' }, { status: 401 })
  const id = Number((await params).id)
  if (!Number.isSafeInteger(id) || id <= 0) return Response.json({ error: 'Invalid product' }, { status: 400 })
  const writer = managerWriterSettings()
  if (!writer) return jsonError(managerUnavailable, 503)
  const { db, user } = session
  const parsed: unknown = await request.json().catch(() => null)
  const body = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as { action?: unknown; operationId?: unknown } : {}
  try {
    const expectedRevision = id <= 2_147_483_647 ? (await readProductRevisions(db, user, [id])).get(id) : undefined
    if (!expectedRevision) return Response.json({ error: 'Product not found' }, { status: 404 })
    const action = body.action
    if (action !== 'publish' && action !== 'hide') return Response.json({ error: 'Invalid action' }, { status: 400 })
    const operationId = body.operationId === undefined ? randomUUID() : body.operationId
    if (!isOperationId(operationId)) return Response.json({ error: 'Invalid action' }, { status: 400 })
    // Hiding is refused by the database unless visitors can read the product (its main row is published).
    const answer = await forwardProductOperation(request, writer, String(user.id), action === 'publish' ? 'product.publish' : 'product.hide', operationId, { productId: id, expectedRevision })
    return publicationAnswer(answer, id, action)
  } catch {
    managerLogger().error('Manager product publication change failed')
    return jsonError(publicationFailed, 500)
  }
}
