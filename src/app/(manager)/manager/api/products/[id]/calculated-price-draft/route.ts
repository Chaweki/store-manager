import { NextRequest } from 'next/server'

import { isEngineV2DraftRequest, parseCalculatedDraftSaveRequestV2, saveCalculatedDraftV2, type CalculatedDraftWriteV2 } from '@/cms/calculated-price-drafts'
import { checkedOwnerSession, jsonError } from '@/cms/manager-route'
import { managerLogger } from '@/cms/manager-logger'
import { isAuthorityFenced, isAuthorityRefused } from '@/server/auth/authority-hold'
import { isTrustedOrigin } from '@/cms/origin'
import { MAX_CALCULATED_DRAFT_REQUEST_BYTES } from '@/domain/calculated-price-draft'

// Save one calculated-price draft for a product. Trusted origin, then the
// owner session, then a bounded body and the strict request contract; the
// author is the session's user. A draft never changes the product's selling
// price. Errors carry only the static texts below and the engine's field
// paths and codes: neither database text nor submitted values reach the
// response or the log.
//
// Only engine v2 requests are accepted (draft-request-v2.ts: the gold mode, the quote and, when converted, the exchange
// rate profile, all explicit), saved by saveCalculatedDraftV2. A body without the engine v2 identifier is the retired
// engine v1's request and is refused with 400, after the same bounded body, origin and owner-session checks.

type Context = { params: Promise<{ id: string }> }
type BodyText = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly status: 400 | 413 }

/** Reads at most MAX_CALCULATED_DRAFT_REQUEST_BYTES of strict UTF-8, whatever Content-Length claims. */
async function boundedText(request: NextRequest): Promise<BodyText> {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (!Number.isFinite(declared) || declared > MAX_CALCULATED_DRAFT_REQUEST_BYTES) return { ok: false, status: 413 }
  if (!request.body) return { ok: true, text: '' }
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_CALCULATED_DRAFT_REQUEST_BYTES) { await reader.cancel().catch(() => undefined); return { ok: false, status: 413 } }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  try { return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) } } catch { return { ok: false, status: 400 } }
}

const noStore = { 'Cache-Control': 'no-store' }
const invalid = 'Invalid calculated price draft'
const unconfirmed = 'Unable to confirm the calculated price draft. Reload the page to check the saved draft.'

/**
 * The answer to an engine v2 save: 200 `{ status: 'saved', draftId, revision }`; 400 `invalid` with the engine's field
 * paths and codes only; 404 when the product is gone; 409 `{ status }` for every other refusal (`conflict`,
 * `quote_changed`, `unchanged`, `preview_mismatch`, `currency_unavailable`, `profile_unavailable`, `rate_unavailable`,
 * `rate_changed`, `store_rules_changed`). No history is returned: the page reads it again when it refreshes.
 */
function v2Answer(write: CalculatedDraftWriteV2): Response {
  switch (write.status) {
    case 'saved': return Response.json({ status: 'saved', draftId: write.draftId, revision: write.revision }, { status: 200, headers: noStore })
    case 'not_found': return jsonError('Product not found', 404)
    case 'invalid': return Response.json({ error: invalid, status: 'invalid', errors: write.errors.map(({ code, field }) => ({ code, field })) }, { status: 400, headers: noStore })
    default: return Response.json({ status: write.status }, { status: 409, headers: noStore })
  }
}

export async function POST(request: NextRequest, { params }: Context) {
  if (!isTrustedOrigin(request)) return jsonError('Invalid origin', 403)
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return jsonError('Sign in as the owner', 401)
  const productId = Number((await params).id)
  if (!Number.isSafeInteger(productId) || productId <= 0 || productId > 2_147_483_647) return jsonError('Invalid product', 400)
  let read: BodyText
  try { read = await boundedText(request) } catch { return jsonError(invalid, 400) }
  if (!read.ok) return jsonError(read.status === 413 ? 'Calculated price draft request too large' : invalid, read.status)
  let body: unknown
  try { body = JSON.parse(read.text) } catch { return jsonError(invalid, 400) }
  const { db, user } = session
  if (isEngineV2DraftRequest(body)) {
    const parsedV2 = parseCalculatedDraftSaveRequestV2(body)
    if (!parsedV2.ok) return jsonError(invalid, 400)
    try {
      return v2Answer(await saveCalculatedDraftV2(db, user, productId, parsedV2.request))
    } catch (error) {
      if (isAuthorityRefused(error)) return jsonError('Sign in as the owner', 401)
      if (isAuthorityFenced(error)) return jsonError('Changes are paused; try again later', 503)
      managerLogger().error('Manager calculated price draft save failed')
      return jsonError(unconfirmed, 500)
    }
  }
  // Engine v1 is retired (src/domain/pricing-engine-acceptance.ts): its requests are refused before any database work.
  return jsonError(invalid, 400)
}
