// Native sessions on Payload 3.90.2's own tables, with immediate revocation.
//
// The authority is the database, read directly (the `users` and
// `users_sessions` tables, no synchronized mapping): a session is valid only
// while its `users_sessions` row exists with `expires_at` after the database's
// clock, and its `users` row is an active owner. The token only names the row
// (`session-token.ts`). Nothing about role or activity is taken from it.
//
// Why Payload's sessions are not immediately revocable, and what is different
// here: Payload reads a user's whole list of sessions, edits it in memory and
// writes the whole list back, deleting and re-inserting every row
// (`@payloadcms/drizzle` upsertRow, `deleteExistingArrayRows`). Two such
// writers that read before either commits lose one update: a stale refresh
// re-inserts a logged-out session (race 1), the second of two sign-outs puts
// back the first one's session (race 2), a sign-in puts back a session signed
// out at the same moment (race 3). Here no operation rewrites another session's
// row: sign-in INSERTs its own row, sign-out DELETEs its own row, refresh
// UPDATEs its own row only while it still exists and is unexpired. And every
// one of them first takes the owner's row lock, so they are serialized per
// owner and none acts on a read made before another committed.
//
// Lock order (a prefix of the full order "maintenance fence → owner → session →
// grant → operation/receipt → product/revision"; there is no fence or
// generation in this schema):
// 1. owner: `users` row. Lifecycle writes take FOR NO KEY UPDATE, which
//    conflicts with itself, with FOR SHARE and with any UPDATE of the row
//    (a disablement), but not with the KEY SHARE that foreign-key checks take;
// 2. session: `users_sessions` row(s), after the owner lock, never before.
// A mutation that must be revoked atomically calls `authorizeSession` first in
// its own transaction: FOR SHARE on the owner row, then on the session row,
// held until it commits. A sign-out, disablement or refresh then waits for it,
// and one committed before it makes it refuse. That is the linearization point
// of the session security rules: revocation committed before the lock denies;
// an operation authorized first may commit before the revocation.
//
// Failures: a database failure is always 'unavailable', never a silent "no
// user" (unlike Payload, whose JWT strategy catches a failed user read and
// answers null). An absent, expired or revoked session, an inactive owner and a
// bad token are 'unauthenticated' with one reason, 'invalid-session'. Messages
// are fixed; no token, session id, e-mail or SQL leaves this module.

import { randomBytes } from 'node:crypto'

import { AUTH_REASONS, type AuthDependencies } from './policy'
import {
  authenticatedSession, claimsOf, invalidSession, LOCK_TIMEOUT_SQL, lockOwner, own, principalOf, PRUNE_EXPIRED_SQL, SESSION_LIFETIME_SQL, sessionGrant, sessionOf, tokenTimes, unreadable, validDate,
  type AuthenticatedSession, type SessionGrant,
} from './shared'
import { signSessionToken } from './session-token'
import { authWritePath, definerRefusal, END_OTHER_SESSIONS_DEFINER_SQL, endedSessionsOf, notProvided, requireAccountDefiners, SIGN_OUT_DEFINER_SQL } from './definers'
import type { ConnectionProvider } from '../db/connection'
import type { Queryable } from '../db/queryable'
import { withTransaction } from '../db/transaction'
import { NativeOperationError, unavailable } from '../security/native-error'

export type { AuthenticatedSession, SessionGrant } from './shared'
export { revealSessionId, revealSessionToken } from './shared'

export const AUTHENTICATE_OPERATION = 'auth.session'
export const AUTHORIZE_OPERATION = 'auth.authorize'
export const SIGN_OUT_OPERATION = 'auth.sign-out'
export const SIGN_OUT_EVERYWHERE_OPERATION = 'auth.sign-out-everywhere'
export const END_OTHER_SESSIONS_OPERATION = 'auth.end-other-sessions'
export const REFRESH_OPERATION = 'auth.refresh'

// ---- Statements: constant text, values always bound ------------------------------------

/** Per-request check, one consistent statement: the row, its owner and expiry on database time. */
export const AUTHENTICATE_SQL = `SELECT u.id, u.role::text AS role, u.active, s.id AS session_id, s.created_at, s.expires_at, s.expires_at > clock_timestamp() AS unexpired
  FROM public.users AS u JOIN public.users_sessions AS s ON s._parent_id = u.id
 WHERE u.id = $1 AND s.id = $2`

/**
 * Authorization for a mutation, in its transaction: a transaction-local mark,
 * then the owner, then the session, both FOR SHARE until the transaction ends.
 *
 * The mark is a fresh random nonce per call, set with `set_config(…, true)`
 * (transaction-local). The owner read must see that exact nonce, which proves
 * that both statements ran in one open transaction block, so the row locks
 * outlive the statement. Outside a block each statement is its own
 * transaction and the nonce is gone by the next one. A session-level
 * `SET djs.authorizing = …` made elsewhere on a pooled connection, or a
 * nonce left from an earlier call, never equals the new one.
 *
 * What it cannot prove: that the caller's writes run in the same transaction,
 * or that the caller will not `ROLLBACK TO SAVEPOINT` past these locks.
 * (Comparing `transaction_timestamp()` with `statement_timestamp()` does not
 * work: with pg's extended protocol the two differ in autocommit too, checked on
 * PostgreSQL 16.)
 */
export const AUTHORIZE_MARK_SQL = "SELECT set_config('djs.authorizing', $1, true) AS mark"
export const AUTHORIZE_OWNER_SQL = "SELECT id, role::text AS role, active, current_setting('djs.authorizing', true) = $2 AS in_transaction FROM public.users WHERE id = $1 FOR SHARE"
export const AUTHORIZE_SESSION_SQL = `SELECT id AS session_id, created_at, expires_at, expires_at > clock_timestamp() AS unexpired
  FROM public.users_sessions WHERE id = $2 AND _parent_id = $1 FOR SHARE`

export const SIGN_OUT_SQL = 'DELETE FROM public.users_sessions WHERE _parent_id = $1 AND id = $2 RETURNING id'
export const CURRENT_SESSION_SQL = 'SELECT expires_at > clock_timestamp() AS unexpired FROM public.users_sessions WHERE id = $2 AND _parent_id = $1'
export const SIGN_OUT_EVERYWHERE_SQL = 'DELETE FROM public.users_sessions WHERE _parent_id = $1 RETURNING id'

/** Sliding expiry, as Payload 3.90.2's refresh: now + 8 h, sign-in time unchanged; only a live row can be extended. */
export const REFRESH_SQL = `WITH t AS (SELECT clock_timestamp() AS now)
UPDATE public.users_sessions AS s SET expires_at = t.now + ${SESSION_LIFETIME_SQL}
  FROM t
 WHERE s.id = $2 AND s._parent_id = $1 AND s.expires_at > t.now
RETURNING s.created_at, s.expires_at, t.now AS issued_at`

// ---- Per-request authentication ------------------------------------------------------------

/**
 * The owner session a request's token names, confirmed by the database on this
 * call. One statement, so one consistent snapshot. Throws 'unauthenticated'
 * (bad token, absent or expired row, inactive owner), 'unreadable' (a row of the
 * wrong shape) or 'unavailable' (the database failed) — never returns null.
 */
export async function authenticateSession(db: Queryable, token: unknown, deps: AuthDependencies): Promise<AuthenticatedSession> {
  const claims = claimsOf(AUTHENTICATE_OPERATION, token, deps)
  let rows: readonly unknown[]
  try {
    rows = (await db.query(AUTHENTICATE_SQL, [claims.userId, claims.sessionId])).rows
  } catch (error) {
    throw error instanceof NativeOperationError ? error : unavailable(AUTHENTICATE_OPERATION, error)
  }
  if (!Array.isArray(rows) || rows.length > 1) throw unreadable(AUTHENTICATE_OPERATION)
  if (rows.length === 0) throw invalidSession(AUTHENTICATE_OPERATION)
  const principal = principalOf(AUTHENTICATE_OPERATION, claims.userId, rows[0])
  const session = sessionOf(AUTHENTICATE_OPERATION, claims.sessionId, rows[0])
  if (!principal || !session.unexpired) throw invalidSession(AUTHENTICATE_OPERATION)
  return authenticatedSession(principal, claims.sessionId, session.signedInAt, session.expiresAt)
}

/** A pool, client or pooled connection rather than a transaction handle: they can connect or be released. */
function isConnectionObject(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return true
  const candidate = value as { connect?: unknown; release?: unknown; end?: unknown }
  return typeof candidate.connect === 'function' || typeof candidate.release === 'function' || typeof candidate.end === 'function'
}

function transactionRequired(): NativeOperationError {
  return new NativeOperationError(AUTHORIZE_OPERATION, 'unavailable', null, AUTH_REASONS['transaction-required'])
}

/**
 * Authorization at a mutation's linearization point. Call it first in the
 * mutation's own read-write `withTransaction`, with the handle `work` receives:
 * it locks the owner row, then the session row, FOR SHARE, and the locks hold
 * until that transaction ends. A sign-out, a refresh or a disablement of the
 * owner waits until then; one that committed before makes this refuse. The
 * caller's transaction settings (lock and statement timeouts) apply.
 *
 * Refused ('unavailable' / 'transaction-required'): a pool, client or pooled
 * connection, before any statement; any other handle whose first statement does
 * not run inside an open transaction block (the lock would end with the
 * statement). Do not write `users` later in the same transaction: two such
 * transactions would each wait for the other's FOR SHARE.
 */
export async function authorizeSession(transaction: Queryable, token: unknown, deps: AuthDependencies): Promise<AuthenticatedSession> {
  const claims = claimsOf(AUTHORIZE_OPERATION, token, deps)
  if (isConnectionObject(transaction)) throw transactionRequired()
  let owner: readonly unknown[]
  let session: readonly unknown[]
  try {
    const nonce = randomBytes(16).toString('hex')
    await transaction.query(AUTHORIZE_MARK_SQL, [nonce])
    owner = (await transaction.query(AUTHORIZE_OWNER_SQL, [claims.userId, nonce])).rows
    if (owner.length === 0) throw invalidSession(AUTHORIZE_OPERATION)
    if (owner.length === 1 && own(owner[0], 'in_transaction') !== true) throw transactionRequired()
    session = (await transaction.query(AUTHORIZE_SESSION_SQL, [claims.userId, claims.sessionId])).rows
  } catch (error) {
    throw error instanceof NativeOperationError ? error : unavailable(AUTHORIZE_OPERATION, error)
  }
  if (owner.length !== 1 || session.length > 1) throw unreadable(AUTHORIZE_OPERATION)
  const principal = principalOf(AUTHORIZE_OPERATION, claims.userId, owner[0])
  if (!principal || session.length === 0) throw invalidSession(AUTHORIZE_OPERATION)
  const row = sessionOf(AUTHORIZE_OPERATION, claims.sessionId, session[0])
  if (!row.unexpired) throw invalidSession(AUTHORIZE_OPERATION)
  return authenticatedSession(principal, claims.sessionId, row.signedInAt, row.expiresAt)
}

// ---- Lifecycle writes ----------------------------------------------------------------------

/**
 * Signs out the token's own session: deletes its row under the owner lock.
 * Idempotent: a session already gone answers `revoked: false`. Succeeds only
 * after a confirmed COMMIT; a COMMIT with an unknown outcome is an error, never
 * a success. The token must be validly signed and unexpired (an expired token's
 * cookie has expired too).
 */
export async function signOut(provider: ConnectionProvider, token: unknown, deps: AuthDependencies): Promise<{ readonly revoked: boolean }> {
  const claims = claimsOf(SIGN_OUT_OPERATION, token, deps)
  return withTransaction(provider, SIGN_OUT_OPERATION, async (transaction) => {
    if (await authWritePath(transaction, SIGN_OUT_OPERATION) === 'definers') {
      // The same owner lock and DELETE, in the reviewed definer.
      await transaction.query(LOCK_TIMEOUT_SQL)
      const rows = (await transaction.query(SIGN_OUT_DEFINER_SQL, [claims.userId, claims.sessionId])).rows
      const revoked = rows.length === 1 ? own(rows[0], 'revoked') : undefined
      if (typeof revoked !== 'boolean') throw unreadable(SIGN_OUT_OPERATION)
      return Object.freeze({ revoked })
    }
    const owner = await lockOwner(SIGN_OUT_OPERATION, transaction, claims.userId)
    if (owner === 'absent') return Object.freeze({ revoked: false })
    const deleted = (await transaction.query(SIGN_OUT_SQL, [claims.userId, claims.sessionId])).rows
    return Object.freeze({ revoked: deleted.length === 1 })
  })
}

/**
 * Payload's `logout?allSessions=true`: deletes every session of the owner,
 * under the owner lock. Only from a session that is itself still valid (an
 * old token cannot sign everyone out), whatever the owner's activity.
 */
export async function signOutEverywhere(provider: ConnectionProvider, token: unknown, deps: AuthDependencies): Promise<{ readonly revoked: number }> {
  const claims = claimsOf(SIGN_OUT_EVERYWHERE_OPERATION, token, deps)
  return withTransaction(provider, SIGN_OUT_EVERYWHERE_OPERATION, async (transaction) => {
    if (await authWritePath(transaction, SIGN_OUT_EVERYWHERE_OPERATION) === 'definers') throw notProvided(SIGN_OUT_EVERYWHERE_OPERATION)
    const owner = await lockOwner(SIGN_OUT_EVERYWHERE_OPERATION, transaction, claims.userId)
    if (owner === 'absent') throw invalidSession(SIGN_OUT_EVERYWHERE_OPERATION)
    const current = (await transaction.query(CURRENT_SESSION_SQL, [claims.userId, claims.sessionId])).rows
    if (current.length !== 1 || own(current[0], 'unexpired') !== true) throw invalidSession(SIGN_OUT_EVERYWHERE_OPERATION)
    const deleted = (await transaction.query(SIGN_OUT_EVERYWHERE_SQL, [claims.userId])).rows
    return Object.freeze({ revoked: deleted.length })
  })
}

/**
 * Ends every other session of the current session's owner, through the reviewed
 * definer of 095-owner-account.sql only, under the owner lock; the current
 * session stays. Refused 'invalid-session' unless the current session is live
 * and its owner an active owner; 'account-definers' (nothing written) where the
 * definer is not installed.
 */
export async function endOtherSessions(provider: ConnectionProvider, token: unknown, deps: AuthDependencies): Promise<{ readonly endedSessions: number }> {
  const operation = END_OTHER_SESSIONS_OPERATION
  const claims = claimsOf(operation, token, deps)
  return withTransaction(provider, operation, async (transaction) => {
    await requireAccountDefiners(transaction, operation)
    await transaction.query(LOCK_TIMEOUT_SQL)
    let rows: readonly unknown[]
    try {
      rows = (await transaction.query(END_OTHER_SESSIONS_DEFINER_SQL, [claims.userId, claims.sessionId])).rows
    } catch (error) {
      definerRefusal(error, operation, { credentials: () => invalidSession(operation), session: () => invalidSession(operation) })
    }
    const endedSessions = endedSessionsOf(rows)
    if (endedSessions === null) throw unreadable(operation)
    return Object.freeze({ endedSessions })
  })
}

/**
 * Refresh, with Payload 3.90.2's sliding semantics: the session's expiry
 * becomes database time + 8 h, its sign-in time does not move, and a new token
 * is signed for the same session id. Under the owner lock, and only while the
 * row exists unexpired and its owner is an active owner: a refresh never
 * re-creates or extends a signed-out session.
 */
export async function refreshSession(provider: ConnectionProvider, token: unknown, deps: AuthDependencies): Promise<SessionGrant> {
  const claims = claimsOf(REFRESH_OPERATION, token, deps)
  return withTransaction(provider, REFRESH_OPERATION, async (transaction) => {
    // No reviewed definer may extend a session.
    if (await authWritePath(transaction, REFRESH_OPERATION) === 'definers') throw notProvided(REFRESH_OPERATION)
    const owner = await lockOwner(REFRESH_OPERATION, transaction, claims.userId)
    if (owner === 'absent' || owner === null) throw invalidSession(REFRESH_OPERATION)
    const rows = (await transaction.query(REFRESH_SQL, [claims.userId, claims.sessionId])).rows
    if (rows.length === 0) throw invalidSession(REFRESH_OPERATION)
    if (rows.length !== 1) throw unreadable(REFRESH_OPERATION)
    const createdAt = own(rows[0], 'created_at')
    const expiresAt = own(rows[0], 'expires_at')
    const issuedAt = own(rows[0], 'issued_at')
    if ((createdAt !== null && !validDate(createdAt)) || !validDate(expiresAt) || !validDate(issuedAt)) throw unreadable(REFRESH_OPERATION)
    const times = tokenTimes(issuedAt, expiresAt)
    if (!times) throw unreadable(REFRESH_OPERATION)
    await transaction.query(PRUNE_EXPIRED_SQL, [claims.userId])
    const signed = signSessionToken(deps.signingKey, { userId: claims.userId, sessionId: claims.sessionId, ...times })
    return sessionGrant(signed, authenticatedSession(owner, claims.sessionId, createdAt as Date | null, expiresAt))
  })
}
