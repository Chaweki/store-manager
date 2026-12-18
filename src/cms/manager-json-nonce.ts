import { createHash } from 'node:crypto'
import type { NextRequest } from 'next/server'

import { consumeDatabaseNonce, issueDatabaseNonce, type NonceDatabase, type NonceOwner } from './draft-nonce-store'
import { managerLogger } from './manager-logger'
import { jsonError } from './manager-route'
import { cookieValueOf } from './session-cookie-value'
import { nonceBinding } from './nonce-binding'

// The single-use nonce of the four reference-data writes (create a rate source, deactivate it, set a rate, set the store
// rounding rules), for JSON bodies.
//
// A sibling of `managerDraftNonce` (src/cms/manager-draft-nonce.ts), which stays byte-identical: it reads multipart bodies
// only. The store, the database functions and the binding formula are the drafts', reused unchanged:
// `issueDatabaseNonce` / `consumeDatabaseNonce` (src/cms/draft-nonce-store.ts, djs_v3_nonce_issue / _consume) and
// `nonceBinding` (src/cms/nonce-binding.ts). Only the body text uses the JSON form:
//   session = hex(sha256(utf8(cookie)))
//   body    = "application/json" + "\n" + base64(raw body bytes)
//   binding = nonceBinding(session, "POST", path, body)
// The raw bytes are bound, never a re-serialization, so the dialog sends the identical string to issue and to write.
//
// The rules, checked in this order, each before any statement:
// - POST only, at the exact path, with no query string (400);
// - the `payload-token` cookie read by the strict shared reader: missing, duplicate or bare is 401;
// - the content type, ASCII-lowercased, equal to `application/json` with no parameter (400);
// - the nonce headers: `x-djs-nonce-issue: 1` to issue, or `x-djs-nonce: <token>` to write; both, or an issue header with
//   any other value, is 400;
// - the raw body, read once, at most 4 096 bytes (413), fatal UTF-8 and the operation's strict schema (400);
// - with neither nonce header: 403 « Invalid nonce », with no statement.
// Then exactly one statement, in its own transaction (the guarded provider's `query`): the issue, or the consumption,
// which is committed before the caller's business transaction begins (a failed write never restores a nonce).
//
// Only `tokenDigest(token)` and the binding digest reach PostgreSQL, never the token, the cookie or the body. Answers are
// fixed texts that echo no input; logs name the outcome only. Under V2 the routes answer 503 before calling this: the
// multi-currency pricing runs on V3 only.

/** The gold-quote route's limit, kept for these four small requests. */
export const JSON_NONCE_MAX_BODY_BYTES = 4096
/** The only content type, and the first line of the bound body text. */
export const JSON_NONCE_CONTENT_TYPE = 'application/json'

const invalidRequest = 'Invalid request'
const invalidNonce = 'Invalid nonce'
const signIn = 'Sign in as the owner'
const unavailable = 'Unavailable'

/** The caller's verified owner session (users.id and users_sessions.id) and the Manager database. */
export type JsonNonceOwner = NonceOwner & { readonly db: NonceDatabase }

export type JsonNonceStep<T> =
  /** Answer now: a refusal, or the issued nonce. Nothing else may run. */
  | { readonly kind: 'answer'; readonly response: Response }
  /** The nonce was consumed (`valid`, committed): the caller may run its one write with this validated body. */
  | { readonly kind: 'write'; readonly value: T }

/** The binding digest of a JSON request (the formula above), from the cookie value, the path and the raw body bytes. */
export function jsonNonceBinding(cookie: string, path: string, rawBody: Uint8Array): string {
  const session = createHash('sha256').update(cookie, 'utf8').digest('hex')
  return nonceBinding(session, 'POST', path, `${JSON_NONCE_CONTENT_TYPE}\n${Buffer.from(rawBody).toString('base64')}`)
}

/** ASCII lowercase only: a Unicode lowercasing could map other characters onto ASCII letters. */
function asciiLower(value: string): string {
  return value.replace(/[A-Z]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) + 32))
}

type RawBody = { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly status: 400 | 413 }

/** The raw bytes, read once, at most JSON_NONCE_MAX_BODY_BYTES whatever Content-Length claims. */
async function rawBodyOf(request: Pick<Request, 'headers' | 'body'>): Promise<RawBody> {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (!Number.isFinite(declared) || declared > JSON_NONCE_MAX_BODY_BYTES) return { ok: false, status: 413 }
  if (!request.body) return { ok: false, status: 400 }
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > JSON_NONCE_MAX_BODY_BYTES) { await reader.cancel().catch(() => undefined); return { ok: false, status: 413 } }
      chunks.push(value)
    }
  } catch {
    return { ok: false, status: 400 }
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return { ok: true, bytes }
}

/**
 * The issue branch: exactly one statement, `NONCE_ISSUE_SQL`, then the answer. It knows nothing of any pricing
 * operation, hold or definer: it can change no pricing data.
 */
export async function issueJsonNonce(owner: JsonNonceOwner, binding: string): Promise<Response> {
  const issued = await issueDatabaseNonce(owner.db, { ownerId: owner.ownerId, sessionId: owner.sessionId }, binding)
  if (issued.kind === 'issued') return Response.json({ nonce: issued.nonce }, { headers: { 'Cache-Control': 'no-store' } })
  if (issued.kind === 'session') return jsonError(signIn, 401)
  if (issued.kind === 'unavailable') managerLogger().error('Manager pricing nonce issuance unavailable')
  // capacity (DG008) and every other failure: nothing was issued.
  return jsonError(unavailable, 503)
}

/** The consumption, committed on its own. Null for `valid` only; otherwise the refusal to answer (401, 403 or 503). */
export async function consumeJsonNonce(owner: JsonNonceOwner, token: string, binding: string): Promise<Response | null> {
  const outcome = await consumeDatabaseNonce(owner.db, { ownerId: owner.ownerId, sessionId: owner.sessionId }, token, binding)
  if (outcome === 'valid') return null
  if (outcome === 'session') return jsonError(signIn, 401)
  if (outcome === 'unavailable') { managerLogger().error('Manager pricing nonce consumption unavailable'); return jsonError(unavailable, 503) }
  if (outcome === 'ambiguous') { managerLogger().error('Manager pricing nonce consumption outcome unknown'); return jsonError(unavailable, 503) }
  return jsonError(invalidNonce, 403)
}

/**
 * Invoke only after the trusted origin and the owner session have been checked, under the V3 authority. Applies every
 * rule above, then issues (and answers) or consumes. `parse` is the operation's strict schema: the validated value, or
 * null (400). `path` is the operation's own path: the request's pathname must equal it exactly.
 */
export async function managerJsonNonce<T>(request: NextRequest, path: string, owner: JsonNonceOwner, parse: (value: unknown) => T | null): Promise<JsonNonceStep<T>> {
  const answer = (response: Response): JsonNonceStep<T> => ({ kind: 'answer', response })
  if (request.method !== 'POST' || request.nextUrl.pathname !== path || request.nextUrl.search !== '' || request.url.includes('?')) return answer(jsonError(invalidRequest, 400))
  const cookie = cookieValueOf(request.headers.get('cookie') ?? '', 'payload-token')
  if (!cookie) return answer(jsonError(signIn, 401))
  if (asciiLower(request.headers.get('content-type') ?? '') !== JSON_NONCE_CONTENT_TYPE) return answer(jsonError(invalidRequest, 400))
  const issue = request.headers.get('x-djs-nonce-issue')
  const token = request.headers.get('x-djs-nonce')
  if ((issue !== null && token !== null) || (issue !== null && issue !== '1')) return answer(jsonError(invalidRequest, 400))
  let body: RawBody
  try { body = await rawBodyOf(request) } catch { body = { ok: false, status: 400 } }
  if (!body.ok) return answer(jsonError(body.status === 413 ? 'Request too large' : invalidRequest, body.status))
  let value: T | null
  try { value = parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body.bytes))) } catch { value = null }
  if (value === null) return answer(jsonError(invalidRequest, 400))
  // Neither header: no nonce was presented. Refused without any statement.
  if (issue === null && token === null) return answer(jsonError(invalidNonce, 403))
  const binding = jsonNonceBinding(cookie, path, body.bytes)
  if (issue === '1') return answer(await issueJsonNonce(owner, binding))
  const refused = await consumeJsonNonce(owner, token ?? '', binding)
  return refused ? answer(refused) : { kind: 'write', value }
}
