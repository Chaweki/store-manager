// What `sessions.ts` and `login.ts` share: the session records they
// return, row parsing, the owner lock and the refusals. Private to src/server/auth.

import { ownerPrincipalFrom, type OwnerPrincipal } from './owner-principal'
import { AUTH_LOCK_TIMEOUT, AUTH_REASONS, SESSION_LIFETIME_SECONDS, type AuthDependencies } from './policy'
import { readSessionToken, SESSION_ID_PATTERN, USERS_COLLECTION, type SessionTokenClaims } from './session-token'
import type { Queryable } from '../db/queryable'
import { NativeOperationError } from '../security/native-error'

const R = AUTH_REASONS

/** `interval '28800 seconds'`, from the policy constant (never a caller value). */
export const SESSION_LIFETIME_SQL = `interval '${SESSION_LIFETIME_SECONDS} seconds'`

/** First statement of every lifecycle transaction: a lock wait longer than this fails closed. */
export const LOCK_TIMEOUT_SQL = `SET LOCAL lock_timeout = '${AUTH_LOCK_TIMEOUT}'`

/**
 * The owner lock every session lifecycle write takes first. FOR NO KEY UPDATE
 * conflicts with itself, with FOR SHARE (`authorizeSession`) and with any UPDATE
 * of the row (a disablement), not with the KEY SHARE of foreign-key checks.
 */
export const OWNER_LOCK_SQL = 'SELECT id, role::text AS role, active FROM public.users WHERE id = $1 FOR NO KEY UPDATE'

/** Payload's sign-in and refresh drop the owner's expired sessions (`removeExpiredSessions`); so do these. */
export const PRUNE_EXPIRED_SQL = 'DELETE FROM public.users_sessions WHERE _parent_id = $1 AND expires_at <= clock_timestamp()'

/** A session the database confirmed for an active owner, at the moment of the check. Its session id: `revealSessionId`. */
export interface AuthenticatedSession {
  readonly principal: OwnerPrincipal
  /** The row's `created_at`: when the password was entered. Approvals bind it; a refresh never moves it. */
  readonly signedInAt: Date | null
  readonly expiresAt: Date
}

/** A newly signed token for a session. The token is the bearer credential: `revealSessionToken`, and never log it. */
export interface SessionGrant {
  readonly session: AuthenticatedSession
}

// The session id and the token are held here, not on the objects: no property,
// getter, inspection (`util.inspect`, with `showHidden`, `getters` or not),
// serialization, `String()` or spread can reach them. Only the two reveal
// functions below can, and only for objects this module made.
const sessionIds = new WeakMap<object, string>()
const tokens = new WeakMap<object, string>()
const INSPECT = Symbol.for('nodejs.util.inspect.custom')

class NativeAuthenticatedSession implements AuthenticatedSession {
  readonly principal: OwnerPrincipal
  readonly signedInAt: Date | null
  readonly expiresAt: Date
  constructor(principal: OwnerPrincipal, sessionId: string, signedInAt: Date | null, expiresAt: Date) {
    this.principal = principal
    this.signedInAt = signedInAt
    this.expiresAt = expiresAt
    sessionIds.set(this, sessionId)
    Object.freeze(this)
  }
  toJSON() { return { userId: this.principal.userId, signedInAt: this.signedInAt, expiresAt: this.expiresAt } }
  toString() { return '[AuthenticatedSession]' }
  [INSPECT]() { return `AuthenticatedSession { userId: ${this.principal.userId}, sessionId: [redacted] }` }
}

class NativeSessionGrant implements SessionGrant {
  readonly session: AuthenticatedSession
  constructor(token: string, session: AuthenticatedSession) {
    this.session = session
    tokens.set(this, token)
    Object.freeze(this)
  }
  toJSON() { return { session: this.session } }
  toString() { return '[SessionGrant]' }
  [INSPECT]() { return 'SessionGrant { token: [redacted] }' }
}

/** Built only from database values. */
export function authenticatedSession(principal: OwnerPrincipal, sessionId: string, signedInAt: Date | null, expiresAt: Date): AuthenticatedSession {
  return new NativeAuthenticatedSession(principal, sessionId, signedInAt, expiresAt)
}

export function sessionGrant(token: string, session: AuthenticatedSession): SessionGrant {
  return new NativeSessionGrant(token, session)
}

function revealFrom(store: WeakMap<object, string>, value: unknown): string {
  const found = typeof value === 'object' && value !== null ? store.get(value) : undefined
  if (found === undefined) throw new NativeOperationError('auth.reveal', 'invalid', null, R['invalid-session'])
  return found
}

/** The `users_sessions` id of a session this module confirmed (an approval binds its SHA-256, never the id). */
export function revealSessionId(session: AuthenticatedSession): string {
  return revealFrom(sessionIds, session)
}

/** The bearer token of a grant this module signed: for the Set-Cookie value only. */
export function revealSessionToken(grant: SessionGrant): string {
  return revealFrom(tokens, grant)
}

/** An own data property of a row (a getter never runs). */
export function own(row: unknown, key: string): unknown {
  if (typeof row !== 'object' || row === null) return undefined
  try {
    const descriptor = Object.getOwnPropertyDescriptor(row, key)
    return descriptor && 'value' in descriptor ? descriptor.value : undefined
  } catch {
    return undefined
  }
}

export function validDate(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime())
}

/** No principal: bad token, absent, expired or revoked session, inactive owner. */
export function invalidSession(operation: string): NativeOperationError {
  return new NativeOperationError(operation, 'unauthenticated', null, R['invalid-session'])
}

export function invalidCredentials(operation: string): NativeOperationError {
  return new NativeOperationError(operation, 'unauthenticated', null, R['invalid-credentials'])
}

export function unreadable(operation: string): NativeOperationError {
  return new NativeOperationError(operation, 'unreadable', null, R['auth-row'])
}

/** The claims of the request's token, or a refusal; no statement is sent for a bad token. */
export function claimsOf(operation: string, token: unknown, deps: AuthDependencies): SessionTokenClaims {
  let now: number
  try {
    now = deps.now()
  } catch {
    throw invalidSession(operation)
  }
  const claims = readSessionToken(deps.signingKey, token, now)
  if (!claims) throw invalidSession(operation)
  return claims
}

/**
 * The principal of an owner row as Payload stores it (`id`, `role` as text,
 * `active`), or null when it is not an active owner. Throws when the row does
 * not have that shape. Role and activity come from this row, never a token.
 */
export function principalOf(operation: string, userId: number, row: unknown): OwnerPrincipal | null {
  const id = own(row, 'id')
  const role = own(row, 'role')
  const active = own(row, 'active')
  if (id !== userId || typeof role !== 'string' || typeof active !== 'boolean') throw unreadable(operation)
  return ownerPrincipalFrom({ collection: USERS_COLLECTION, id, role, active })
}

/** A session row's times and liveness on database time; throws when the row does not have Payload's shape. */
export function sessionOf(operation: string, sessionId: string, row: unknown): { signedInAt: Date | null; expiresAt: Date; unexpired: boolean } {
  const id = own(row, 'session_id')
  const createdAt = own(row, 'created_at')
  const expiresAt = own(row, 'expires_at')
  const unexpired = own(row, 'unexpired')
  if (id !== sessionId || !validDate(expiresAt) || typeof unexpired !== 'boolean' || (createdAt !== null && !validDate(createdAt))) throw unreadable(operation)
  return { signedInAt: createdAt as Date | null, expiresAt, unexpired }
}

/**
 * Sets the lock timeout, then takes the owner lock. Returns the principal, null
 * for a row that is not an active owner, or 'absent' when the user is gone.
 */
export async function lockOwner(operation: string, transaction: Queryable, userId: number): Promise<OwnerPrincipal | null | 'absent'> {
  await transaction.query(LOCK_TIMEOUT_SQL)
  const rows = (await transaction.query(OWNER_LOCK_SQL, [userId])).rows
  if (rows.length === 0) return 'absent'
  if (rows.length !== 1) throw unreadable(operation)
  return principalOf(operation, userId, rows[0])
}

/** Token times in seconds from database times: `iat` from the issue instant, `exp` never after the row's expiry nor 8 h after `iat`. */
export function tokenTimes(issuedAt: Date, expiresAt: Date): { issuedAt: number; expiresAt: number } | null {
  if (!validDate(issuedAt) || !validDate(expiresAt)) return null
  const iat = Math.floor(issuedAt.getTime() / 1000)
  const exp = Math.min(Math.floor(expiresAt.getTime() / 1000), iat + SESSION_LIFETIME_SECONDS)
  return exp > iat && iat > 0 ? { issuedAt: iat, expiresAt: exp } : null
}

/** A session id for a new row: Payload's form (uuid v4). */
export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID_PATTERN.test(value)
}
