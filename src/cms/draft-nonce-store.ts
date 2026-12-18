// The Manager's draft nonce under the V3 authority, kept in PostgreSQL (database/v3/profile/16-draft-nonces.sql) so
// that every Manager instance, and a restarted one, accepts a nonce another issued. The contract is the former
// process-local store's: 30 seconds, single use, bound to the owner's session, the exact session cookie, the
// method, the path and the exact request bytes. It is anti-replay only: never a receipt or an idempotency key.
//
// What reaches PostgreSQL: the owner id, the session id, sha256 of the token, and the binding digest (computed by the
// caller, src/cms/manager-draft-nonce.ts). Never the token, the cookie or the body. Both statements run through the
// Manager's guarded provider, each in its own transaction: consumption is committed before the product operation starts,
// so a failed or rolled-back operation never restores a nonce (the browser issues a new one for every attempt).
//
// The same store, statements and binding formula also cover the four reference-data writes
// under /manager/api/pricing/ (rate sources, their deactivation, rates, store rules). Their caller is
// src/cms/manager-json-nonce.ts, which binds a JSON body ("application/json\n" + base64 of the raw bytes) instead of a
// multipart one; nothing here changed for them.
import { createHash, randomBytes } from 'node:crypto'

import type { Queryable } from '../server/db/queryable'
import { NativeOperationError, sqlStateOf } from '../server/security/native-error'

export const NONCE_ISSUE_SQL = 'SELECT public.djs_v3_nonce_issue($1::pg_catalog.int4, $2::pg_catalog.text, $3::pg_catalog.text, $4::pg_catalog.text)'
export const NONCE_CONSUME_SQL = 'SELECT public.djs_v3_nonce_consume($1::pg_catalog.int4, $2::pg_catalog.text, $3::pg_catalog.text, $4::pg_catalog.text) AS outcome'

/** The Manager database as the store uses it: one statement at a time, through the guarded provider. */
export type NonceDatabase = Queryable

/** The verified owner session a nonce belongs to (the hold's values: users.id and users_sessions.id). */
export type NonceOwner = { readonly ownerId: number; readonly sessionId: string }

export type IssueOutcome =
  | { readonly kind: 'issued'; readonly nonce: string }
  /** No live owner session for these ids (signed out, expired or revoked meanwhile). */
  | { readonly kind: 'session' }
  /** Over a limit (32 per session, 128 per owner, 1000 in all), as a full process-local store was. */
  | { readonly kind: 'capacity' }
  /** The database refused or could not be reached: nothing was issued. */
  | { readonly kind: 'unavailable' }

/**
 * - valid: consumed, may be used once, now;
 * - invalid / expired / mismatch: consumed or never usable (unknown, used, malformed; past its 30 s; another owner,
 *   session, cookie, method, path or body);
 * - session: the caller's owner session is no longer live (the nonce is consumed);
 * - unavailable: the consumption did not run or was rolled back (the nonce, if any, is untouched);
 * - ambiguous: its COMMIT was sent and no answer came back: consumed or not, unknown. No operation runs either way.
 */
export type ConsumeOutcome = 'valid' | 'invalid' | 'expired' | 'mismatch' | 'session' | 'unavailable' | 'ambiguous'

const SESSION_ID = /^[A-Za-z0-9-]{8,64}$/
const DIGEST = /^[0-9a-f]{64}$/
const TOKEN = /^[0-9a-f]{64}$/
const CONSUMED = new Set<ConsumeOutcome>(['valid', 'invalid', 'expired', 'mismatch', 'session'])

const ownerValid = (owner: NonceOwner) => Number.isSafeInteger(owner.ownerId) && owner.ownerId > 0 && owner.ownerId <= 2_147_483_647 && SESSION_ID.test(owner.sessionId)
export const tokenDigest = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex')

export async function issueDatabaseNonce(db: NonceDatabase, owner: NonceOwner, binding: string): Promise<IssueOutcome> {
  if (!ownerValid(owner) || !DIGEST.test(binding)) return { kind: 'unavailable' }
  const nonce = randomBytes(32).toString('hex')
  try {
    await db.query(NONCE_ISSUE_SQL, [owner.ownerId, owner.sessionId, tokenDigest(nonce), binding])
    return { kind: 'issued', nonce }
  } catch (error) {
    const code = error instanceof NativeOperationError ? error.sqlState : sqlStateOf(error)
    if (code === 'DG002') return { kind: 'session' }
    if (code === 'DG008') return { kind: 'capacity' }
    return { kind: 'unavailable' }
  }
}

export async function consumeDatabaseNonce(db: NonceDatabase, owner: NonceOwner, token: string, binding: string): Promise<ConsumeOutcome> {
  // A presented value that cannot be a token is refused without a statement (the function would answer 'invalid').
  if (!TOKEN.test(token)) return 'invalid'
  if (!ownerValid(owner) || !DIGEST.test(binding)) return 'unavailable'
  try {
    const result = await db.query(NONCE_CONSUME_SQL, [owner.ownerId, owner.sessionId, tokenDigest(token), binding])
    const outcome = (result.rows[0] as { outcome?: unknown } | undefined)?.outcome
    return typeof outcome === 'string' && CONSUMED.has(outcome as ConsumeOutcome) ? outcome as ConsumeOutcome : 'unavailable'
  } catch (error) {
    // The guarded provider reports a COMMIT that got no answer as 'outcome-unknown'; every other failure ran before the
    // commit, so the transaction rolled back and the nonce, if any, is untouched.
    return error instanceof NativeOperationError && error.reason === 'outcome-unknown' ? 'ambiguous' : 'unavailable'
  }
}
