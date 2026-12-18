// The Manager's draft creation and its idempotency receipt, run in the Manager's own process under the database's product
// hold (src/writer/v3-operations.ts runV3Creation). The route has already checked the trusted origin and the owner's
// session; this module checks the single-use draft nonce, reads the multipart form strictly, and answers with the
// created product or the stored receipt for the operation id.
import type { NextRequest } from 'next/server'

import { managerDraftNonce, type DraftNonceOwner } from '../cms/manager-draft-nonce'
import { jsonError } from '../cms/manager-route'
import { managerDatabase } from '../cms/native-database'
import { rateLimitedAnswer } from '../cms/product-write-answers'
import { parseCreationFields } from './creation'
import { MAX_WRITER_BODY, v3InProcess, v3SessionOf } from './manager-forward'
import { runV3Creation, V3_RATE_LIMITED } from './v3-operations'

/** Creates one draft product from the request's form: exactly these fields, each once, as text. */
export async function forwardDraftCreation(request: NextRequest, ownerId: string, nonceOwner?: DraftNonceOwner): Promise<Response> {
  if (process.env.DJS_RUNTIME_IDENTITY !== 'manager') return jsonError('Unavailable', 503)
  const nonceResult = await managerDraftNonce(request, nonceOwner)
  if (nonceResult) return nonceResult
  const form = await request.formData().catch(() => null)
  const keys = ['slug', 'nameFr', 'nameAr', 'descriptionFr', 'descriptionAr', 'operationId'] as const
  if (!form || [...form.keys()].length !== keys.length || keys.some(key => form.getAll(key).length !== 1 || typeof form.get(key) !== 'string')) return jsonError('Invalid request', 400)
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(String(form.get('operationId')))) return jsonError('Invalid request', 400)
  if (!v3InProcess()) return jsonError('Unavailable', 503)
  return createInProcess(request, ownerId, Object.fromEntries(keys.map(key => [key, form.get(key)])))
}

/** The creation's outcome, read strictly: 201 with the new product's ids, or a refusal that wrote nothing. */
function creationResponse(status: number, result: unknown): Response {
  if (status === 201 && result && typeof result === 'object' && 'version' in result && result.version === 1 && 'productId' in result && Number.isSafeInteger(result.productId) && 'stableId' in result && typeof result.stableId === 'string' && /^DEMO-CMS-[0-9a-f-]{36}$/.test(result.stableId)) return Response.json(result, { status: 201, headers: { 'Cache-Control': 'no-store' } })
  if (status === 413) return jsonError('Draft creation refused', 400)
  return jsonError('Draft creation refused', status === 400 || status === 403 || status === 409 ? status : 503)
}

/** The receipt's answer: not found, or found with the product it created. */
function receiptResponse(ok: boolean, data: unknown): Response {
  if (ok && data && typeof data === 'object' && 'version' in data && data.version === 1 && 'found' in data) {
    if (data.found === false) return Response.json({ found: false }, { headers: { 'Cache-Control': 'no-store' } })
    if (data.found === true && 'productId' in data && Number.isSafeInteger(data.productId) && 'stableId' in data && typeof data.stableId === 'string' && /^DEMO-CMS-[0-9a-f-]{36}$/.test(data.stableId)) return Response.json(data, { headers: { 'Cache-Control': 'no-store' } })
  }
  return jsonError('Unavailable', 503)
}

async function createInProcess(request: NextRequest, ownerId: string, fields: Record<string, unknown>): Promise<Response> {
  const session = v3SessionOf(request.headers.get('cookie'), ownerId)
  if (!session) return jsonError('Forbidden', 403)
  if (Buffer.byteLength(JSON.stringify({ version: 1, operation: 'product.createDraft', ownerId, ...fields }), 'utf8') > MAX_WRITER_BODY) return jsonError('Draft creation refused', 400)
  const input = parseCreationFields(fields)
  if (!input) return jsonError('Draft creation refused', 400)
  let provider: Awaited<ReturnType<typeof managerDatabase>>
  try { provider = await managerDatabase() } catch { return jsonError('Unavailable', 503) }
  const result = await runV3Creation(provider, session, input, String(fields.operationId))
  if (result.status === V3_RATE_LIMITED.status) return rateLimitedAnswer(null)
  return creationResponse(result.status, result.body)
}

/** The stored receipt of one creation (operation id), for the owner the session cookie names. */
export async function lookupDraftReceipt(request: NextRequest, ownerId: string, operationId: string): Promise<Response> {
  if (!v3InProcess()) return jsonError('Unavailable', 503)
  const session = v3SessionOf(request.headers.get('cookie'), ownerId)
  if (!session) return jsonError('Forbidden', 403)
  let provider: Awaited<ReturnType<typeof managerDatabase>>
  try { provider = await managerDatabase() } catch { return jsonError('Unavailable', 503) }
  const result = await runV3Creation(provider, session, null, operationId)
  if (result.status === V3_RATE_LIMITED.status) return rateLimitedAnswer(null)
  return receiptResponse(result.status === 200, result.body)
}
