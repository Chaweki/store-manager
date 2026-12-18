// Sign-in and fresh re-authentication, with an atomic lockout.
//
// Users.ts: five failed attempts lock the account for fifteen minutes. Payload
// 3.90.2 checks the lock, verifies the password (about half a second of
// PBKDF2), and only then counts the failure (`incrementLoginAttempts`). Every
// attempt that read "not locked" is verified, so N parallel guesses are all
// checked against the password before the lock lands (its own comment: "99
// incorrect, 1 correct parallel login attempts"), which it repairs afterwards by
// deleting sessions created in the last 20 seconds.
//
// Here an attempt is *reserved* before the password is checked, in one UPDATE
// that can only succeed while the account is unlocked: it counts the attempt
// and, at the fifth, sets the lock, atomically. A reservation refused (locked,
// unknown, inactive) is never checked against the password. So, per lock
// window, at most five passwords are ever verified, however many arrive at
// once. A verified password then signs in in a second transaction, under the
// owner lock, which re-reads the row: an account disabled, demoted or given a
// new password in between refuses.
//
// That transaction resets the counter only if it still holds the value this
// attempt's reservation left (`... AND login_attempts = $2`). If other attempts
// were reserved meanwhile, their count stays; and if they locked the account,
// the sign-in is refused, as Payload re-checks the lock after its PBKDF2. So an
// attacker's guesses made during the owner's sign-in are never erased by it,
// and a lock they reach survives. A lock this attempt's own reservation set
// (the owner's fifth try, the right one) is still the owner's to clear, as in
// Payload, where four failures and then the right password sign in.
//
// A database fault is not a failed sign-in. When that second transaction fails
// as 'unavailable' (a fault, a lock wait past the cap) after the password was
// verified, the attempt its reservation counted is taken back in a third
// transaction, on the reset's guard: only while the counter still holds the
// value this reservation left, so an attempt reserved since keeps its count and
// a lock it set stays. Refusals (the row changed, other attempts locked it, the
// session to rotate is gone) keep the attempt counted, as before; so does a
// COMMIT whose outcome is unknown, since the session and the reset may have
// been saved. If the release fails too, the attempt stays counted (fail
// closed).
// Every PBKDF2 runs under a permit of the process's password-work limiter
// (`password-work.ts`), asked for before any statement: a sign-in refused as
// 'busy' has counted nothing.
//
// Answers do not say whether the account exists. Unknown e-mail, wrong
// password, inactive account and locked account all take the same PBKDF2 time
// and refuse with the same 'unauthenticated' / 'invalid-credentials'.
// Payload differs, on purpose here: it answers a locked account with
// `LockedAuth` ("This user is locked…"), and an unknown e-mail without any
// PBKDF2 (measurably faster); an inactive owner with the right password gets
// the `beforeLogin` hook's error instead of the usual refusal.
//
// Fresh re-authentication (approvals and activations, the authentication
// freshness rule) is the same password check, bound to the current session and
// counted by the same lockout. It *rotates* the session: in one transaction the
// current session row is deleted and a new one, with a fresh sign-in time, is
// inserted. Payload's re-authentication is a second sign-in that leaves the old
// session valid for its remaining hours; here it does not survive.
//
// The owner's password change is the same password check, bound to the current
// session and counted by the same lockout; the new password is hashed under the
// same permit, then one reviewed definer (095-owner-account.sql) re-checks the
// row and the session under the owner lock, resets the counter on the same
// guard, writes the new hash and salt and ends every other session of the
// owner. The current session stays. Only through the definers: an installation
// without them refuses, nothing written.

import { randomUUID } from 'node:crypto'

import { hashPassword, verifyPassword, type StoredPassword } from './password'
import { admitPasswordWork, processPasswordWorkLimiter, releasePasswordWork, type PasswordPermit } from './password-work'
import { AUTH_REASONS, LOCK_TIME_SECONDS, MAX_CREDENTIAL_LENGTH, MAX_LOGIN_ATTEMPTS, MIN_PASSWORD_LENGTH, type AuthDependencies } from './policy'
import {
  authenticatedSession, claimsOf, invalidCredentials, invalidSession, LOCK_TIMEOUT_SQL, own, principalOf, PRUNE_EXPIRED_SQL, SESSION_LIFETIME_SQL, sessionGrant,
  tokenTimes, unreadable, validDate, type SessionGrant,
} from './shared'
import {
  authWritePath, CHANGE_PASSWORD_DEFINER_SQL, definerRefusal, endedSessionsOf, RELEASE_ATTEMPT_DEFINER_SQL, requireAccountDefiners, RESERVE_BY_EMAIL_DEFINER_SQL,
  RESERVE_FOR_SESSION_DEFINER_SQL, START_SESSION_DEFINER_SQL,
} from './definers'
import { ownerPrincipalFrom } from './owner-principal'
import { authenticateSession } from './sessions'
import { signSessionToken, USERS_COLLECTION } from './session-token'
import type { ConnectionProvider } from '../db/connection'
import type { Queryable } from '../db/queryable'
import { TRANSACTION_REASONS, withTransaction } from '../db/transaction'
import { NativeOperationError } from '../security/native-error'

export const SIGN_IN_OPERATION = 'auth.sign-in'
export const REAUTHENTICATE_OPERATION = 'auth.reauthenticate'
export const CHANGE_PASSWORD_OPERATION = 'auth.change-password'

const R = AUTH_REASONS

// ---- Statements -----------------------------------------------------------------------------

/** The attempt number this reservation makes: a lock that has run out starts again at 1 (Payload). */
const NEXT_ATTEMPT = 'CASE WHEN u.lock_until IS NOT NULL AND u.lock_until <= t.now THEN 1 ELSE COALESCE(u.login_attempts, 0) + 1 END'
const RESERVE_SET = `login_attempts = ${NEXT_ATTEMPT},
       lock_until = CASE WHEN ${NEXT_ATTEMPT} >= ${MAX_LOGIN_ATTEMPTS} THEN t.now + interval '${LOCK_TIME_SECONDS} seconds' ELSE NULL END`
const RESERVABLE = `u.active AND u.role = 'owner' AND (u.lock_until IS NULL OR u.lock_until <= t.now)`

/** One attempt reserved for an unlocked active owner, by e-mail; no row for anyone else. */
export const RESERVE_BY_EMAIL_SQL = `WITH t AS (SELECT clock_timestamp() AS now)
UPDATE public.users AS u SET ${RESERVE_SET}
  FROM t
 WHERE u.email = $1 AND ${RESERVABLE}
RETURNING u.id, u.hash, u.salt, u.login_attempts::text AS attempts`

/** The same, for the owner of a session that is still live (re-authentication). */
export const RESERVE_FOR_SESSION_SQL = `WITH t AS (SELECT clock_timestamp() AS now)
UPDATE public.users AS u SET ${RESERVE_SET}
  FROM t
 WHERE u.id = $1 AND ${RESERVABLE}
   AND EXISTS (SELECT 1 FROM public.users_sessions AS s WHERE s.id = $2 AND s._parent_id = u.id AND s.expires_at > t.now)
RETURNING u.id, u.hash, u.salt, u.login_attempts::text AS attempts`

/** The owner lock of a sign-in, re-reading what the password was checked against, and the lock state now. */
export const SIGN_IN_LOCK_SQL = `SELECT id, role::text AS role, active, hash, salt, login_attempts::text AS attempts,
       (lock_until IS NOT NULL AND lock_until > clock_timestamp()) AS locked
  FROM public.users WHERE id = $1 FOR NO KEY UPDATE`
/** Clears the counter and the lock only if no other attempt was reserved since this one. */
export const RESET_ATTEMPTS_SQL = 'UPDATE public.users SET login_attempts = 0, lock_until = NULL WHERE id = $1 AND login_attempts = $2 RETURNING id'
/**
 * Takes back this attempt's count after its session transaction failed, on the reset's guard: the counter returns to
 * its value before the reservation, unlocked (a reservation is only made unlocked). No row when another attempt was
 * reserved since.
 */
export const RELEASE_ATTEMPT_SQL = 'UPDATE public.users SET login_attempts = login_attempts - 1, lock_until = NULL WHERE id = $1 AND login_attempts = $2 RETURNING id'
/** Payload's opportunistic rehash of a legacy hash, compare-and-set on the hash it verified. */
export const UPGRADE_HASH_SQL = 'UPDATE public.users SET hash = $2, salt = $3 WHERE id = $1 AND hash = $4 AND salt = $5'
export const ROTATE_OUT_SQL = 'DELETE FROM public.users_sessions WHERE id = $2 AND _parent_id = $1 AND expires_at > clock_timestamp() RETURNING id'

/** A new session row with a fresh sign-in time, on database time, after the owner's existing rows. */
export const INSERT_SESSION_SQL = `WITH t AS (SELECT clock_timestamp() AS now)
INSERT INTO public.users_sessions (_order, _parent_id, id, created_at, expires_at)
SELECT COALESCE((SELECT max(s._order) FROM public.users_sessions AS s WHERE s._parent_id = $1), 0) + 1, $1, $2, t.now, t.now + ${SESSION_LIFETIME_SQL}
  FROM t
RETURNING created_at, expires_at`

// ---- Inputs ---------------------------------------------------------------------------------

function ownString(value: unknown, key: string): string | null {
  const field = own(value, key)
  return typeof field === 'string' ? field : null
}

function malformed(operation: string): NativeOperationError {
  return new NativeOperationError(operation, 'invalid', null, R['credentials-malformed'])
}

/** Payload's rule: a password that is empty or only spaces is not an attempt. It is verified untrimmed. */
function passwordOf(operation: string, password: string | null): string {
  if (password === null || password.trim() === '' || password.length > MAX_CREDENTIAL_LENGTH) throw malformed(operation)
  return password
}

/** A new password of at least MIN_PASSWORD_LENGTH characters once trimmed, other than the current one. Set untrimmed. */
function newPasswordOf(operation: string, password: string | null, current: string): string {
  if (password === null || password.trim().length < MIN_PASSWORD_LENGTH || password.length > MAX_CREDENTIAL_LENGTH) throw new NativeOperationError(operation, 'invalid', null, R['password-weak'])
  if (password === current) throw new NativeOperationError(operation, 'invalid', null, R['password-unchanged'])
  return password
}

/** Payload's rule: the e-mail is trimmed and lower-cased before the lookup. */
function emailOf(operation: string, email: string | null): string {
  const normalized = email?.toLowerCase().trim() ?? ''
  if (normalized === '' || normalized.length > MAX_CREDENTIAL_LENGTH) throw malformed(operation)
  return normalized
}

type Reservation = {
  readonly userId: number
  readonly stored: StoredPassword | null
  /** The counter as this reservation left it, as PostgreSQL writes the numeric. */
  readonly attempts: string
}

function reservationOf(operation: string, rows: readonly unknown[]): Reservation | null {
  if (rows.length === 0) return null
  if (rows.length !== 1) throw unreadable(operation)
  const id = own(rows[0], 'id')
  const hash = own(rows[0], 'hash')
  const salt = own(rows[0], 'salt')
  const attempts = own(rows[0], 'attempts')
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || (hash !== null && typeof hash !== 'string') || (salt !== null && typeof salt !== 'string')
    || typeof attempts !== 'string' || !/^[0-9]+$/.test(attempts)) throw unreadable(operation)
  return { userId: id, stored: typeof hash === 'string' && typeof salt === 'string' ? { hash, salt } : null, attempts }
}

/** The reviewed definer of each reservation statement (definers.ts). */
const RESERVATION_DEFINERS: ReadonlyMap<string, string> = new Map([[RESERVE_BY_EMAIL_SQL, RESERVE_BY_EMAIL_DEFINER_SQL], [RESERVE_FOR_SESSION_SQL, RESERVE_FOR_SESSION_DEFINER_SQL]])

async function reserve(provider: ConnectionProvider, operation: string, sql: string, values: unknown[]): Promise<Reservation | null> {
  return withTransaction(provider, operation, async (transaction) => {
    const path = await authWritePath(transaction, operation)
    await transaction.query(LOCK_TIMEOUT_SQL)
    const definer = RESERVATION_DEFINERS.get(sql)
    if (path === 'definers' && !definer) throw unreadable(operation)
    return reservationOf(operation, (await transaction.query(path === 'definers' ? definer! : sql, values)).rows)
  })
}

// ---- The session transaction ----------------------------------------------------------------

type Verified = { readonly reservation: Reservation & { readonly stored: StoredPassword }; readonly upgrade: StoredPassword | null }

/**
 * Under the owner lock: the row is still an active owner with the hash and salt
 * the password was checked against; reset the counter if no other attempt was
 * reserved since this one, and refuse if other attempts locked the account;
 * optionally rotate the current session out; upgrade a legacy hash; drop
 * expired sessions; insert the new session; sign its token from the
 * database's times.
 */
async function startSession(transaction: Queryable, operation: string, verified: Verified, deps: AuthDependencies, rotateOut: string | null): Promise<SessionGrant> {
  const { userId, stored } = verified.reservation
  const path = await authWritePath(transaction, operation)
  await transaction.query(LOCK_TIMEOUT_SQL)
  if (path === 'definers') return startSessionByDefiner(transaction, operation, verified, deps, rotateOut)
  const rows = (await transaction.query(SIGN_IN_LOCK_SQL, [userId])).rows
  if (rows.length === 0) throw invalidCredentials(operation)
  if (rows.length !== 1) throw unreadable(operation)
  const principal = principalOf(operation, userId, rows[0])
  const locked = own(rows[0], 'locked')
  if (typeof locked !== 'boolean') throw unreadable(operation)
  if (!principal || own(rows[0], 'hash') !== stored.hash || own(rows[0], 'salt') !== stored.salt) throw invalidCredentials(operation)

  // Only this attempt since its reservation: clear the counter (and a lock only it set).
  // Other attempts since: keep their count; refuse if they locked the account.
  const reset = (await transaction.query(RESET_ATTEMPTS_SQL, [userId, verified.reservation.attempts])).rows.length === 1
  if (!reset && locked) throw invalidCredentials(operation)

  if (rotateOut !== null) {
    const rotated = (await transaction.query(ROTATE_OUT_SQL, [userId, rotateOut])).rows
    if (rotated.length !== 1) throw invalidSession(operation)
  }
  if (verified.upgrade) await transaction.query(UPGRADE_HASH_SQL, [userId, verified.upgrade.hash, verified.upgrade.salt, stored.hash, stored.salt])
  await transaction.query(PRUNE_EXPIRED_SQL, [userId])

  const sessionId = randomUUID()
  const inserted = (await transaction.query(INSERT_SESSION_SQL, [userId, sessionId])).rows
  if (inserted.length !== 1) throw unreadable(operation)
  const createdAt = own(inserted[0], 'created_at')
  const expiresAt = own(inserted[0], 'expires_at')
  if (!validDate(createdAt) || !validDate(expiresAt)) throw unreadable(operation)
  const times = tokenTimes(createdAt, expiresAt)
  if (!times) throw unreadable(operation)
  const token = signSessionToken(deps.signingKey, { userId, sessionId, ...times })
  return sessionGrant(token, authenticatedSession(principal, sessionId, createdAt, expiresAt))
}

/**
 * The same session transaction through the reviewed definer
 * `djs_auth_start_session` (030-runtime-auth.sql), which re-reads the row under
 * the owner lock, resets the counter on the same guard, rotates the current
 * session out, prunes and inserts. No legacy-hash rehash: no reviewed sign-in
 * function may write a password hash (a legacy hash keeps verifying; only the
 * owner's own password change writes one).
 */
async function startSessionByDefiner(transaction: Queryable, operation: string, verified: Verified, deps: AuthDependencies, rotateOut: string | null): Promise<SessionGrant> {
  const { userId, stored, attempts } = verified.reservation
  const sessionId = randomUUID()
  let rows: readonly unknown[]
  try {
    rows = (await transaction.query(START_SESSION_DEFINER_SQL, [userId, stored.hash, stored.salt, attempts, rotateOut, sessionId])).rows
  } catch (error) {
    definerRefusal(error, operation, { credentials: () => invalidCredentials(operation), session: () => invalidSession(operation) })
  }
  if (rows.length !== 1) throw unreadable(operation)
  const createdAt = own(rows[0], 'created_at')
  const expiresAt = own(rows[0], 'expires_at')
  if (!validDate(createdAt) || !validDate(expiresAt)) throw unreadable(operation)
  const times = tokenTimes(createdAt, expiresAt)
  // The definer answers only for an active owner of this id; the principal is built from that, as principalOf does.
  const principal = ownerPrincipalFrom({ collection: USERS_COLLECTION, id: userId, role: 'owner', active: true })
  if (!times || !principal) throw unreadable(operation)
  const token = signSessionToken(deps.signingKey, { userId, sessionId, ...times })
  return sessionGrant(token, authenticatedSession(principal, sessionId, createdAt, expiresAt))
}

/**
 * A failure of the session transaction after which the attempt is taken back: the database failed ('unavailable')
 * and the transaction is known not to have committed. Refusals ('unauthenticated'), invariant failures ('unreadable')
 * and a COMMIT whose outcome is unknown keep the attempt counted.
 */
function releasable(error: unknown): boolean {
  return error instanceof NativeOperationError && error.category === 'unavailable' && error.reason !== TRANSACTION_REASONS['outcome-unknown']
}

/**
 * Takes back the attempt `reservation` counted, in its own transaction, on the reset's guard (030-runtime-auth.sql,
 * `djs_auth_release_attempt`, where the reviewed definers are installed). Best effort: a failure here leaves the
 * attempt counted (fail closed), and the caller answers with the session transaction's own failure.
 */
async function releaseAttempt(provider: ConnectionProvider, operation: string, reservation: Reservation): Promise<void> {
  try {
    await withTransaction(provider, operation, async (transaction) => {
      const path = await authWritePath(transaction, operation)
      await transaction.query(LOCK_TIMEOUT_SQL)
      await transaction.query(path === 'definers' ? RELEASE_ATTEMPT_DEFINER_SQL : RELEASE_ATTEMPT_SQL, [reservation.userId, reservation.attempts])
    })
  } catch {
    // Deliberately not rethrown: the session transaction's failure is the answer, and the attempt stays counted.
  }
}

/** The session transaction of a verified password; a database fault in it does not count as a failed attempt. */
async function sessionAfterVerified(provider: ConnectionProvider, operation: string, verified: Verified, deps: AuthDependencies, rotateOut: string | null): Promise<SessionGrant> {
  try {
    return await withTransaction(provider, operation, (transaction) => startSession(transaction, operation, verified, deps, rotateOut))
  } catch (error) {
    if (releasable(error)) await releaseAttempt(provider, operation, verified.reservation)
    throw error
  }
}

/** The password check outside any transaction (no lock is held during PBKDF2), and the legacy upgrade hash, under the permit. */
async function check(permit: PasswordPermit, operation: string, reservation: Reservation | null, password: string): Promise<Verified> {
  const result = await verifyPassword(permit, password, reservation?.stored ?? null)
  if (!reservation || !reservation.stored || !result.valid) throw invalidCredentials(operation)
  let upgrade: StoredPassword | null = null
  if (result.needsUpgrade) {
    // Opportunistic, as Payload: a failure to hash leaves the legacy hash for the next sign-in.
    upgrade = await hashPassword(permit, password).catch(() => null)
  }
  return { reservation: { userId: reservation.userId, stored: reservation.stored, attempts: reservation.attempts }, upgrade }
}

/** Admission first (refused 'busy' before any statement), then the reservation and the password check under the permit. */
async function reservedAndChecked(provider: ConnectionProvider, deps: AuthDependencies, operation: string, sql: string, values: unknown[], password: string, userId: number | null): Promise<Verified> {
  // The process default unless the caller overrides it (`AuthDependencies.passwordWork`).
  const permit = await admitPasswordWork(deps.passwordWork ?? processPasswordWorkLimiter(), operation)
  try {
    const reservation = await reserve(provider, operation, sql, values)
    if (reservation && userId !== null && reservation.userId !== userId) throw unreadable(operation)
    return await check(permit, operation, reservation, password)
  } finally {
    releasePasswordWork(permit)
  }
}

// ---- Operations -----------------------------------------------------------------------------

/**
 * Signs an owner in with e-mail and password and creates a session row (eight
 * hours, database time). Refusals: 'invalid' / 'credentials-malformed' for
 * missing or oversized fields (nothing read); 'unavailable' / 'busy' when the
 * password-work queue is full (nothing read or counted); 'unauthenticated' /
 * 'invalid-credentials' for everything about the account; 'unavailable' when
 * the database fails. The returned token is the bearer credential.
 */
export async function signIn(provider: ConnectionProvider, credentials: unknown, deps: AuthDependencies): Promise<SessionGrant> {
  const email = emailOf(SIGN_IN_OPERATION, ownString(credentials, 'email'))
  const password = passwordOf(SIGN_IN_OPERATION, ownString(credentials, 'password'))
  const verified = await reservedAndChecked(provider, deps, SIGN_IN_OPERATION, RESERVE_BY_EMAIL_SQL, [email], password, null)
  return sessionAfterVerified(provider, SIGN_IN_OPERATION, verified, deps, null)
}

/**
 * Fresh re-authentication of the current session's owner: the password again,
 * counted by the same lockout, then the session is rotated (old row deleted,
 * new row with a fresh sign-in time) in one transaction. Refusals:
 * 'invalid-session' when the current session is not valid (nothing counted),
 * 'invalid-credentials' for a wrong password or a locked account,
 * 'credentials-malformed', 'busy' (nothing counted), 'unavailable'. A database
 * failure of the session transaction after a verified password (a lock timeout,
 * say) takes the attempt back where no other attempt was reserved since; a
 * refusal there, or an unknown COMMIT outcome, leaves it counted.
 */
export async function reauthenticate(provider: ConnectionProvider, request: unknown, deps: AuthDependencies): Promise<SessionGrant> {
  const claims = claimsOf(REAUTHENTICATE_OPERATION, own(request, 'token'), deps)
  const password = passwordOf(REAUTHENTICATE_OPERATION, ownString(request, 'password'))
  // A precise answer for a session that is already gone or whose owner is inactive; the reservation re-checks it atomically.
  await withTransaction(provider, REAUTHENTICATE_OPERATION, async (transaction) => {
    try {
      return await authenticateSession(transaction, own(request, 'token'), deps)
    } catch (error) {
      if (error instanceof NativeOperationError && error.category === 'unauthenticated') throw invalidSession(REAUTHENTICATE_OPERATION)
      throw error
    }
  }, { readOnly: true })
  const verified = await reservedAndChecked(provider, deps, REAUTHENTICATE_OPERATION, RESERVE_FOR_SESSION_SQL, [claims.userId, claims.sessionId], password, claims.userId)
  return sessionAfterVerified(provider, REAUTHENTICATE_OPERATION, verified, deps, claims.sessionId)
}

type Replacement = { readonly verified: Verified } & ({ readonly stored: StoredPassword } | { readonly failure: unknown })

/** Admission first, then the session reservation, the current password's check and the new password's hash, under one permit. */
async function checkedWithReplacement(provider: ConnectionProvider, deps: AuthDependencies, operation: string, userId: number, sessionId: string, current: string, next: string): Promise<Replacement> {
  const permit = await admitPasswordWork(deps.passwordWork ?? processPasswordWorkLimiter(), operation)
  try {
    const reservation = await reserve(provider, operation, RESERVE_FOR_SESSION_SQL, [userId, sessionId])
    if (reservation && reservation.userId !== userId) throw unreadable(operation)
    const verified = await check(permit, operation, reservation, current)
    try {
      return { verified, stored: await hashPassword(permit, next) }
    } catch (failure) {
      return { verified, failure }
    }
  } finally {
    releasePasswordWork(permit)
  }
}

/**
 * The current session's owner sets a new password. The current password
 * is checked as a re-authentication is (counted by the lockout; a locked
 * account refuses); the new one must have at least MIN_PASSWORD_LENGTH
 * characters once trimmed and differ from it. Then, in one transaction, the
 * reviewed definer writes the new hash and salt and ends every other session of
 * the owner; the current one stays. Refusals: 'invalid-session' when the
 * session is not valid (nothing counted); 'invalid-credentials' for a wrong
 * current password or a locked account; 'password-weak', 'password-unchanged',
 * 'credentials-malformed' and 'busy' (nothing counted); 'account-definers' when
 * the reviewed definers are not installed (nothing counted); 'unavailable'. A
 * database failure after the current password was verified takes the attempt
 * back, as for a sign-in.
 */
export async function changePassword(provider: ConnectionProvider, request: unknown, deps: AuthDependencies): Promise<{ readonly endedSessions: number }> {
  const operation = CHANGE_PASSWORD_OPERATION
  const token = own(request, 'token')
  const claims = claimsOf(operation, token, deps)
  const current = passwordOf(operation, ownString(request, 'currentPassword'))
  const next = newPasswordOf(operation, ownString(request, 'newPassword'), current)
  // The definers first, then a precise answer for a session that is already gone; the reservation re-checks it atomically.
  await withTransaction(provider, operation, async (transaction) => {
    await requireAccountDefiners(transaction, operation)
    try {
      return await authenticateSession(transaction, token, deps)
    } catch (error) {
      if (error instanceof NativeOperationError && error.category === 'unauthenticated') throw invalidSession(operation)
      throw error
    }
  }, { readOnly: true })
  const replacement = await checkedWithReplacement(provider, deps, operation, claims.userId, claims.sessionId, current, next)
  const { verified } = replacement
  if ('failure' in replacement) {
    // The new password could not be hashed: a fault, not a failed attempt.
    await releaseAttempt(provider, operation, verified.reservation)
    throw replacement.failure
  }
  try {
    return await withTransaction(provider, operation, async (transaction) => {
      await requireAccountDefiners(transaction, operation)
      await transaction.query(LOCK_TIMEOUT_SQL)
      const { userId, stored, attempts } = verified.reservation
      let rows: readonly unknown[]
      try {
        rows = (await transaction.query(CHANGE_PASSWORD_DEFINER_SQL, [userId, claims.sessionId, stored.hash, stored.salt, attempts, replacement.stored.hash, replacement.stored.salt])).rows
      } catch (error) {
        definerRefusal(error, operation, { credentials: () => invalidCredentials(operation), session: () => invalidSession(operation) })
      }
      const endedSessions = endedSessionsOf(rows)
      if (endedSessions === null) throw unreadable(operation)
      return Object.freeze({ endedSessions })
    })
  } catch (error) {
    if (releasable(error)) await releaseAttempt(provider, operation, verified.reservation)
    throw error
  }
}
