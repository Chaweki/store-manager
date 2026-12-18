import { createHash } from 'node:crypto'
import type { NextRequest } from 'next/server'

import { consumeDatabaseNonce, issueDatabaseNonce, type NonceDatabase, type NonceOwner } from './draft-nonce-store'
import { nonceBinding } from './nonce-binding'
import { jsonError } from './manager-route'
import { managerLogger } from './manager-logger'
import { databaseAuthority } from './runtime-boundary'
import { cookieValueOf } from './session-cookie-value'

// The single-use draft nonce of draft creation and draft saves: issued by one request (`x-djs-nonce-issue: 1`), presented
// by the next (`x-djs-nonce`), bound to the exact session cookie, method, path and multipart bytes. It is kept in
// PostgreSQL (src/cms/draft-nonce-store.ts, profile position 16), so any Manager instance accepts it, and bound to the
// owner's verified session (owner id and session id), checked again by the database at issue and at consumption.
const maxBytes = 64 * 1024

/** Under V3: the caller's verified owner session and its database (the route's checkedOwnerSession). */
export type DraftNonceOwner = NonceOwner & { readonly db: NonceDatabase }

/** Invoke only after origin and active-owner authentication have succeeded. */
export async function managerDraftNonce(request: NextRequest, owner?: DraftNonceOwner | null): Promise<Response | null> {
  if (process.env.DJS_RUNTIME_IDENTITY !== 'manager') return null
  // The shared strict reader: a duplicate or bare session cookie is refused (fb85a35 review, finding 2).
  const cookie = cookieValueOf(request.headers.get('cookie') ?? '', 'payload-token') ?? undefined
  if (!cookie) return jsonError('Sign in as the owner', 401)
  const type = request.headers.get('content-type') ?? ''
  if (!type.toLowerCase().startsWith('multipart/form-data;')) return jsonError('Invalid request', 400)
  const reader = request.clone().body?.getReader()
  if (!reader) return jsonError('Invalid request', 400)
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      length += chunk.value.byteLength
      if (length > maxBytes) { void reader.cancel(); return jsonError('Invalid request', 413) }
      chunks.push(chunk.value)
    }
  } catch { return jsonError('Invalid request', 400) }
  const session = createHash('sha256').update(cookie).digest('hex')
  const body = `${type}\n${Buffer.concat(chunks).toString('base64')}`
  const path = request.nextUrl.pathname
  if (databaseAuthority() !== 'v3') return jsonError('Unavailable', 503)
  return databaseNonce(request, owner ?? null, nonceBinding(session, request.method, path, body), path)
}

/**
 * Issues or consumes through PostgreSQL: 200 with the nonce, 403 « Invalid nonce », 503 « Unavailable »; a session the
 * database no longer finds live answers 401, as the route would have. Logs name the outcome only: never a nonce, a
 * digest, a cookie or a session.
 */
async function databaseNonce(request: NextRequest, owner: DraftNonceOwner | null, binding: string, path: string): Promise<Response | null> {
  // Issuance only for a draft write's method and an absolute path (503 otherwise).
  if (!owner || !['POST', 'PUT'].includes(request.method) || !path.startsWith('/')) return jsonError('Unavailable', 503)
  const { db, ownerId, sessionId } = owner
  if (request.headers.get('x-djs-nonce-issue') === '1') {
    const issued = await issueDatabaseNonce(db, { ownerId, sessionId }, binding)
    if (issued.kind === 'issued') return Response.json({ nonce: issued.nonce }, { headers: { 'Cache-Control': 'no-store' } })
    if (issued.kind === 'session') return jsonError('Sign in as the owner', 401)
    if (issued.kind === 'unavailable') managerLogger().error('Manager draft nonce issuance unavailable')
    return jsonError('Unavailable', 503)
  }
  const outcome = await consumeDatabaseNonce(db, { ownerId, sessionId }, request.headers.get('x-djs-nonce') ?? '', binding)
  if (outcome === 'valid') return null
  if (outcome === 'session') return jsonError('Sign in as the owner', 401)
  if (outcome === 'unavailable') { managerLogger().error('Manager draft nonce consumption unavailable'); return jsonError('Unavailable', 503) }
  if (outcome === 'ambiguous') { managerLogger().error('Manager draft nonce consumption outcome unknown'); return jsonError('Unavailable', 503) }
  return jsonError('Invalid nonce', 403)
}
