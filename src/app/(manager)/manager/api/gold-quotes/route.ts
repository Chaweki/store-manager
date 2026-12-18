import { NextRequest } from 'next/server'

import { replaceGoldQuoteV2 } from '@/cms/gold-quotes'
import { checkedOwnerSession, jsonError } from '@/cms/manager-route'
import { managerLogger } from '@/cms/manager-logger'
import { isAuthorityFenced, isAuthorityRefused } from '@/server/auth/authority-hold'
import { isTrustedOrigin } from '@/cms/origin'
import { parseGoldQuoteReplacementRequestV2 } from '@/domain/gold-quote-v2'

// Replace one karat's gold quote. Trusted origin, then the owner session,
// then a bounded body and the strict request contract; the author is the
// session's user. Errors carry only the static texts below: database text
// never reaches the response or the log.
//
// Every request names its currency (src/domain/gold-quote-v2.ts); one without a currency, the retired USD-only form, is
// refused (400). The quote is written in its (karat, currency) chain and the answer carries the history in every
// currency under `quotesV2`. No re-authentication and no nonce: a gold quote alone changes no selling price.

/** The request has three or four short fields; anything larger is refused before parsing. */
const MAX_BODY_BYTES = 4096

type BodyText = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly status: 400 | 413 }

/** Reads at most MAX_BODY_BYTES of strict UTF-8, whatever Content-Length claims. */
async function boundedText(request: NextRequest): Promise<BodyText> {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (!Number.isFinite(declared) || declared > MAX_BODY_BYTES) return { ok: false, status: 413 }
  if (!request.body) return { ok: true, text: '' }
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY_BYTES) { await reader.cancel().catch(() => undefined); return { ok: false, status: 413 } }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  try { return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) } } catch { return { ok: false, status: 400 } }
}

const noStore = { 'Cache-Control': 'no-store' }
const unconfirmed = 'Unable to confirm the gold quote. Reload the page to check the current quote.'

export async function POST(request: NextRequest) {
  if (!isTrustedOrigin(request)) return jsonError('Invalid origin', 403)
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return jsonError('Sign in as the owner', 401)
  let read: BodyText
  try { read = await boundedText(request) } catch { return jsonError('Invalid gold quote', 400) }
  if (!read.ok) return jsonError(read.status === 413 ? 'Gold quote request too large' : 'Invalid gold quote', read.status)
  let body: unknown
  try { body = JSON.parse(read.text) } catch { return jsonError('Invalid gold quote', 400) }
  const parsed = parseGoldQuoteReplacementRequestV2(body)
  if (!parsed.ok) return jsonError('Invalid gold quote', 400)
  const { db, user } = session
  try {
    const result = await replaceGoldQuoteV2(db, user, parsed.request)
    if (!result.quotes) {
      // The write finished (perhaps saved) but the history could not be read back: claim nothing.
      managerLogger().error('Manager gold quote written; history read failed')
      return jsonError(unconfirmed, 500)
    }
    return Response.json({ status: result.status, quotesV2: result.quotes }, { status: result.status === 'saved' ? 200 : 409, headers: noStore })
  } catch (error) {
    // The owner or the session was revoked before the write locked them: nothing was written.
    if (isAuthorityRefused(error)) return jsonError('Sign in as the owner', 401)
    // The restore fence is closed or at another generation: nothing was written.
    if (isAuthorityFenced(error)) return jsonError('Changes are paused; try again later', 503)
    // Unknown outcome: the response never says whether a quote was saved.
    managerLogger().error('Manager gold quote replacement failed')
    return jsonError(unconfirmed, 500)
  }
}
