import type { NextRequest } from 'next/server'

import type { User } from './owner-user'
import { changePassword, reauthenticate, signIn } from '../server/auth/login'
import type { AuthDependencies } from '../server/auth/policy'
import { clearedSessionCookie, sessionCookie, SESSION_COOKIE_NAME } from '../server/auth/session-cookie'
import { cookieValueOf, sessionCookieState } from './session-cookie-value'
import { readSessionToken, sessionSigningKey, type SessionSigningKey } from '../server/auth/session-token'
import { authenticateSession, endOtherSessions, revealSessionId, revealSessionToken, signOut, type AuthenticatedSession, type SessionGrant } from '../server/auth/sessions'
import type { ConnectionProvider } from '../server/db/connection'
import type { Queryable } from '../server/db/queryable'
import { NativeOperationError } from '../server/security/native-error'
import { readBoundedJson } from './calculated-price-reviews'
import { credentialValue } from './credential-store'
import type { ManagerDatabase } from './manager-database'
import { managerDatabase } from './native-database'
import { isTrustedOrigin } from './origin'
import { trustedOriginPolicy } from './trusted-origins'

// The Manager's authentication runs on the native module (src/server/auth):
// native sign-in, sign-out and re-authentication in the Manager; /admin and
// Payload REST are refused.
//
// - Every request: `authenticateSession` on the database, one statement; the
//   `users_sessions` row and an active owner are the authority, never the
//   token alone. A database failure throws (never a silent "no user", the
//   flaw found in Payload's JWT strategy).
// - Sign-in, sign-out and the fresh re-authentication of approvals and
//   activations: `signIn`, `signOut`, `reauthenticate`, behind the three
//   routes under /manager/api/auth. Trusted origin, JSON only, bounded body,
//   `Cache-Control: no-store`, static texts, one answer for every refused
//   sign-in. The cookie keeps Payload's name and attributes (`session-cookie.ts`).
// - Connections: the Manager's native provider (`managerDatabase`,
//   native-database.ts), with its pool settings' `connectionTimeoutMillis`
//   (database-profile.ts), so that no sign-in waits unbounded for a connection,
//   and the native identity policy on every connection. This used to be
//   Payload's pool on the same login. No new credential, role or variable.
// - Signing key: Payload's derivation of `DJS_PAYLOAD_SECRET`, so a token
//   keeps Payload's format (the cookie name is read directly by
//   manager-draft-nonce.ts).
// - Password work: the process default limiter (`AuthDependencies.passwordWork`
//   left out), shared by every route of this process.
//
// Every Payload write to `users` is retired (the Users collection and the
// `(payload)` route group are removed; runtime-boundary.ts): Payload rewrites
// a user's whole session list on each write, which would put back a session
// this module signed out.

export { SESSION_COOKIE_NAME }

// The policy numbers the settings page states (it read them from the removed Users collection before).
export { LOCK_TIME_SECONDS, MAX_LOGIN_ATTEMPTS, MIN_PASSWORD_LENGTH, SESSION_LIFETIME_SECONDS } from '../server/auth/policy'

const noStore = { 'Cache-Control': 'no-store' } as const

/** The authenticated owner as the Manager's services expect it: the `users` shape (owner-user.ts; formerly Payload's `TypedUser`). */
export type OwnerUser = User & {
  collection: 'users'
  /** The `users_sessions` id this request authenticated: approvals and activations bind its SHA-256. */
  _sid: string
  _strategy: 'native-session'
}

export type { ManagerDatabase }

/** The request's owner session: the Manager's database and the authenticated owner (no Payload instance). */
export type OwnerSession = { db: ManagerDatabase; user: OwnerUser }

/** A failure of the native module as the routes answer it. Nothing else of the error is read. */
export type AuthFailure = 'unauthenticated' | 'invalid-session' | 'busy' | 'unavailable'

export function authFailureOf(error: unknown): AuthFailure {
  if (!(error instanceof NativeOperationError)) return 'unavailable'
  if (error.category === 'unauthenticated') return error.reason === 'invalid-session' ? 'invalid-session' : 'unauthenticated'
  // Missing, blank or oversized credentials: refused before any statement, answered as any refused sign-in.
  if (error.category === 'invalid' && error.reason === 'credentials-malformed') return 'unauthenticated'
  if (error.category === 'unavailable' && error.reason === 'busy') return 'busy'
  return 'unavailable'
}

let signing: { readonly secret: string; readonly key: SessionSigningKey } | null = null

/** Payload's key for `DJS_PAYLOAD_SECRET`, derived once per secret. Throws on a missing, short or example secret. */
function signingKey(): SessionSigningKey {
  // The file-loaded credential of this process, never written to process.env.
  const secret = credentialValue('DJS_PAYLOAD_SECRET') ?? ''
  if (signing?.secret !== secret) signing = { secret, key: sessionSigningKey(secret) }
  return signing.key
}

export function authDependencies(): AuthDependencies {
  return { signingKey: signingKey(), now: () => Date.now() }
}

/**
 * The owner and session a request's `Cookie` header names, when it holds exactly one session cookie whose token
 * carries this Manager's signature and has not expired; null otherwise. The token only: the session row is checked by
 * whoever relies on it (the V3 product hold locks it, live, FOR SHARE). It lives here, outside src/writer, so that the
 * writer's code never holds the session key.
 */
export function cookieSessionOf(cookieHeader: string | null): { readonly userId: number; readonly sessionId: string } | null {
  if (!cookieHeader) return null
  const token = cookieValueOf(cookieHeader, SESSION_COOKIE_NAME)
  if (!token) return null
  let key: SessionSigningKey
  try { key = signingKey() } catch { return null }
  const claims = readSessionToken(key, token, Date.now())
  return claims ? Object.freeze({ userId: claims.userId, sessionId: claims.sessionId }) : null
}

const PROFILE_SQL = 'SELECT email, created_at, updated_at FROM public.users WHERE id = $1'

function iso(value: unknown): string | null {
  return value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString() : null
}

/** The user object of a confirmed session; null when its row has gone since (the next request refuses it anyway). */
async function ownerUser(db: Queryable, session: AuthenticatedSession): Promise<OwnerUser | null> {
  const id = session.principal.userId
  const rows = (await db.query(PROFILE_SQL, [id])).rows
  if (rows.length !== 1) return null
  const row = rows[0] as { email?: unknown; created_at?: unknown; updated_at?: unknown }
  const createdAt = iso(row.created_at)
  const updatedAt = iso(row.updated_at)
  if (typeof row.email !== 'string' || !createdAt || !updatedAt) throw new Error('Owner session unavailable')
  const sid = revealSessionId(session)
  return {
    id, email: row.email, role: 'owner', active: true, createdAt, updatedAt, collection: 'users', _sid: sid, _strategy: 'native-session',
    // Only the authenticated session, with its database times. The approval and activation freshness checks do not
    // read this entry; they ask the database, on its own clock (SESSION_FRESHNESS_SQL).
    sessions: [{ id: sid, createdAt: session.signedInAt ? session.signedInAt.toISOString() : null, expiresAt: session.expiresAt.toISOString() }],
  }
}

/**
 * The owner session a request's cookie value names, or null (no cookie, or a
 * token or session that is not valid). Throws a generic error when the
 * database cannot answer: a failure is never an anonymous request.
 */
export async function nativeOwnerSession(db: ManagerDatabase, token: string | undefined): Promise<OwnerSession | null> {
  const user = await nativeOwnerUser(db, token)
  return user ? { db, user } : null
}

/**
 * `nativeOwnerSession`'s check, unchanged, on any query handle: the owner preview runs it inside its own read
 * transaction (native-media-delivery.ts). The same two statements in the same order (the session, on the database
 * clock, then the profile), the same nulls and the same generic error; only the owner user is returned, never the
 * handle, which ends with its transaction.
 */
export async function nativeOwnerUser(db: Queryable, token: string | undefined): Promise<OwnerUser | null> {
  if (!token) return null
  let session: AuthenticatedSession
  try {
    session = await authenticateSession(db, token, authDependencies())
  } catch (error) {
    const failure = authFailureOf(error)
    if (failure === 'invalid-session' || failure === 'unauthenticated') return null
    throw new Error('Owner session unavailable')
  }
  try {
    return await ownerUser(db, session)
  } catch {
    throw new Error('Owner session unavailable')
  }
}

// ---- Routes ---------------------------------------------------------------------------------

/** Larger than any credential the login form sends; Payload's field limit is 40,000 characters. */
export const MAX_AUTH_REQUEST_BYTES = 16 * 1024

const invalidRequest = 'Invalid request'
const invalidCredentials = 'Invalid credentials'
const signInAsOwner = 'Sign in as the owner'
const signInUnavailable = 'Sign-in is temporarily unavailable. Please try again.'
const signOutUnconfirmed = 'Sign-out could not be confirmed. Please try again.'
const accountUnavailable = 'Account management is not installed on this database'
const passwordTooWeak = 'New password too weak'
const passwordUnchanged = 'New password unchanged'

function answer(body: object, status: number, cookie?: string): Response {
  const headers = new Headers(noStore)
  if (cookie) headers.set('Set-Cookie', cookie)
  return Response.json(body, { status, headers })
}

function secureCookies(): boolean {
  return trustedOriginPolicy(process.env.DJS_TRUSTED_ORIGINS).secureCookies
}

function isJson(request: Pick<NextRequest, 'headers'>): boolean {
  const type = (request.headers.get('content-type') ?? '').toLowerCase()
  return type === 'application/json' || type.startsWith('application/json;')
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype
}

/** Exactly these keys, each a string; anything else is an invalid request (nothing is read from the database). */
function stringFields<K extends string>(value: unknown, keys: readonly K[]): Record<K, string> | null {
  if (!plainObject(value)) return null
  const present = Object.keys(value)
  if (present.length !== keys.length || !keys.every((key) => present.includes(key) && typeof value[key] === 'string')) return null
  return value as Record<K, string>
}

/** Origin, JSON, bound and exact keys; a Response for anything refused. */
async function credentialsOf<K extends string>(request: NextRequest, keys: readonly K[]): Promise<Record<K, string> | Response> {
  if (!isTrustedOrigin(request)) return answer({ error: 'Invalid origin' }, 403)
  if (!isJson(request)) return answer({ error: invalidRequest }, 400)
  const body = await readBoundedJson(request, MAX_AUTH_REQUEST_BYTES)
  if (!body.ok) return answer({ error: body.status === 413 ? 'Request too large' : invalidRequest }, body.status)
  return stringFields(body.value, keys) ?? answer({ error: invalidRequest }, 400)
}

function failureResponse(failure: AuthFailure, event: string): Response {
  if (failure === 'invalid-session') return answer({ error: signInAsOwner }, 401)
  if (failure === 'unauthenticated') return answer({ error: invalidCredentials }, 401)
  if (failure === 'unavailable') console.error(event)
  return answer({ error: signInUnavailable }, 503)
}

/**
 * The Set-Cookie of a new grant. If it cannot be built (an unusable expiry on a
 * disagreeing clock), the new session is signed out again rather than left
 * live without its cookie, and the request fails.
 */
async function grantCookie(provider: ConnectionProvider, grant: SessionGrant, deps: AuthDependencies): Promise<string | null> {
  const token = revealSessionToken(grant)
  try {
    return sessionCookie({ token, expiresAt: grant.session.expiresAt, now: deps.now(), secure: secureCookies() })
  } catch {
    await signOut(provider, token, deps).catch(() => undefined)
    return null
  }
}

/** POST /manager/api/auth/login: `{ email, password }`; sets the session cookie. */
export async function signInResponse(request: NextRequest): Promise<Response> {
  const credentials = await credentialsOf(request, ['email', 'password'] as const)
  if (credentials instanceof Response) return credentials
  let provider: ConnectionProvider
  let deps: AuthDependencies
  let grant: SessionGrant
  try {
    provider = await managerDatabase()
    deps = authDependencies()
    grant = await signIn(provider, credentials, deps)
  } catch (error) {
    return failureResponse(authFailureOf(error), 'Manager sign-in failed')
  }
  const cookie = await grantCookie(provider, grant, deps)
  if (!cookie) return failureResponse('unavailable', 'Manager sign-in cookie refused')
  return answer({ signedIn: true }, 200, cookie)
}

/**
 * POST /manager/api/auth/logout: revokes this cookie's session, then clears
 * the cookie. A cookie naming no valid session has nothing to revoke: cleared,
 * 200. A sign-out whose COMMIT is not confirmed (lock timeout, unknown outcome)
 * is a 503 that keeps the cookie: the session may still be valid.
 */
export async function signOutResponse(request: NextRequest): Promise<Response> {
  if (!isTrustedOrigin(request)) return answer({ error: 'Invalid origin' }, 403)
  const cleared = clearedSessionCookie({ secure: secureCookies() })
  const state = sessionCookieState(request.headers.get('cookie') ?? '', SESSION_COOKIE_NAME)
  // An ambiguous cookie names no session this route can revoke; never answer it as signed out.
  if (state.kind === 'ambiguous') return answer({ error: signOutUnconfirmed }, 400)
  if (state.kind === 'absent') return answer({ signedOut: true }, 200, cleared)
  const token = state.value
  try {
    await signOut(await managerDatabase(), token, authDependencies())
  } catch (error) {
    const failure = authFailureOf(error)
    if (failure === 'invalid-session' || failure === 'unauthenticated') return answer({ signedOut: true }, 200, cleared)
    console.error('Manager sign-out failed')
    return answer({ error: signOutUnconfirmed }, 503)
  }
  return answer({ signedOut: true }, 200, cleared)
}

/**
 * POST /manager/api/auth/reauth: `{ password }` from the current session, for
 * the approval and activation dialogs (the authentication freshness rule). The
 * session is rotated: the current row is deleted and a new one with a fresh
 * sign-in time is inserted, in one transaction; the cookie is replaced.
 */
export async function reauthenticateResponse(request: NextRequest): Promise<Response> {
  const credentials = await credentialsOf(request, ['password'] as const)
  if (credentials instanceof Response) return credentials
  const token = cookieValueOf(request.headers.get('cookie') ?? '', SESSION_COOKIE_NAME)
  if (!token) return answer({ error: signInAsOwner }, 401)
  let provider: ConnectionProvider
  let deps: AuthDependencies
  let grant: SessionGrant
  try {
    provider = await managerDatabase()
    deps = authDependencies()
    grant = await reauthenticate(provider, { token, password: credentials.password }, deps)
  } catch (error) {
    return failureResponse(authFailureOf(error), 'Manager re-authentication failed')
  }
  const cookie = await grantCookie(provider, grant, deps)
  if (!cookie) return failureResponse('unavailable', 'Manager re-authentication cookie refused')
  return answer({ reauthenticated: true }, 200, cookie)
}

/**
 * The refusals of the owner-account routes (password change, signing out other sessions). A wrong current password is
 * 403, not 401: the session is still valid. Only a session that is gone asks to sign in again.
 */
function accountFailureResponse(error: unknown, event: string): Response {
  if (error instanceof NativeOperationError) {
    if (error.category === 'unauthenticated') return error.reason === 'invalid-session' ? answer({ error: signInAsOwner }, 401) : answer({ error: invalidCredentials }, 403)
    if (error.category === 'invalid' && error.reason === 'password-weak') return answer({ error: passwordTooWeak }, 400)
    if (error.category === 'invalid' && error.reason === 'password-unchanged') return answer({ error: passwordUnchanged }, 400)
    if (error.category === 'invalid') return answer({ error: invalidRequest }, 400)
    if (error.category === 'unavailable' && error.reason === 'busy') return answer({ error: signInUnavailable }, 503)
    if (error.category === 'unavailable' && error.reason === 'account-definers') {
      console.error(`${event}: account definers not installed`)
      return answer({ error: accountUnavailable }, 503)
    }
  }
  console.error(event)
  return answer({ error: signInUnavailable }, 503)
}

/**
 * POST /manager/api/auth/password: `{ currentPassword, newPassword }` from the current session. The current password is
 * checked and counted like a re-authentication; the new one replaces it and every other session of the owner ends. The
 * current session and its cookie stay.
 */
export async function changePasswordResponse(request: NextRequest): Promise<Response> {
  const fields = await credentialsOf(request, ['currentPassword', 'newPassword'] as const)
  if (fields instanceof Response) return fields
  const token = cookieValueOf(request.headers.get('cookie') ?? '', SESSION_COOKIE_NAME)
  if (!token) return answer({ error: signInAsOwner }, 401)
  try {
    const { endedSessions } = await changePassword(await managerDatabase(), { token, currentPassword: fields.currentPassword, newPassword: fields.newPassword }, authDependencies())
    return answer({ changed: true, endedSessions }, 200)
  } catch (error) {
    return accountFailureResponse(error, 'Manager password change failed')
  }
}

/** POST /manager/api/auth/sign-out-others: `{}` from the current session: ends every other session of its owner. */
export async function signOutOthersResponse(request: NextRequest): Promise<Response> {
  const fields = await credentialsOf(request, [] as const)
  if (fields instanceof Response) return fields
  const token = cookieValueOf(request.headers.get('cookie') ?? '', SESSION_COOKIE_NAME)
  if (!token) return answer({ error: signInAsOwner }, 401)
  try {
    const { endedSessions } = await endOtherSessions(await managerDatabase(), token, authDependencies())
    return answer({ endedSessions }, 200)
  } catch (error) {
    return accountFailureResponse(error, 'Manager sign-out of other sessions failed')
  }
}
