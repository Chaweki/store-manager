import type { ManagerDatabase } from '../../src/cms/manager-database'
import { nativeOwnerSession, type OwnerUser } from '../../src/cms/native-auth'
import { signIn } from '../../src/server/auth/login'
import { hashPassword, type StoredPassword } from '../../src/server/auth/password'
import { admitPasswordWork, processPasswordWorkLimiter, releasePasswordWork } from '../../src/server/auth/password-work'
import type { AuthDependencies } from '../../src/server/auth/policy'
import { sessionSigningKey, signSessionToken } from '../../src/server/auth/session-token'
import { revealSessionToken } from '../../src/server/auth/sessions'
import type { Queryable } from '../../src/server/db/queryable'

// Owners and sessions for integration tests, natively.
//
// Payload's writes to `users` are retired (Users.ts: login, create, update,
// delete... refused for every caller), so a test no longer signs in with
// `payload.login` or creates an owner with `payload.create`. It signs in with
// the native module, exactly as the Manager's sign-in route does, and gets
// the user object `ownerSession()` gives route handlers (with `_sid` and the
// session's entry); owners are inserted with Payload's current hash format.
//
// This module imports nothing from Payload. The former re-export with a helper taking a Payload instance
// (`nativeSignIn`) is deleted; every test file imports from here.

/** What the Manager passes to the native module: Payload's key for `DJS_PAYLOAD_SECRET`, the application clock. */
export function nativeAuthDeps(): AuthDependencies {
  return { signingKey: sessionSigningKey(process.env.DJS_PAYLOAD_SECRET ?? ''), now: () => Date.now() }
}

/** A native sign-in on `db` (as the route does): the session token and the user `ownerSession()` returns for it. */
export async function nativeSignInOn(db: ManagerDatabase, email = process.env.DJS_OWNER_EMAIL!, password = process.env.DJS_OWNER_PASSWORD!): Promise<{ token: string; user: OwnerUser }> {
  const grant = await signIn(db, { email, password }, nativeAuthDeps())
  const token = revealSessionToken(grant)
  const session = await nativeOwnerSession(db, token)
  if (!session) throw new Error('the native sign-in did not authenticate')
  return { token, user: session.user }
}

/**
 * A session token for a `users_sessions` row a test inserted itself (no
 * sign-in): Payload's format, signed with the Manager's key, as the native
 * check requires (exact header, `iat`, a lower-case UUID v4 session id).
 */
export function nativeToken(userId: number, sessionId: string, lifetimeSeconds = 3600): string {
  const issuedAt = Math.floor(Date.now() / 1000) - 1
  return signSessionToken(nativeAuthDeps().signingKey, { userId, sessionId, issuedAt, expiresAt: issuedAt + lifetimeSeconds })
}

/** A new hash in Payload's current format, under a permit of the process limiter. */
export async function nativeHash(password: string): Promise<StoredPassword> {
  const permit = await admitPasswordWork(processPasswordWorkLimiter(), 'test-owner')
  try {
    return await hashPassword(permit, password)
  } finally {
    releasePasswordWork(permit)
  }
}

/** Inserts an owner row as Payload would store it (e-mail trimmed and lower case); returns its id. */
export async function createNativeOwner(db: Queryable, owner: { email: string; password: string; active?: boolean; stored?: StoredPassword | null }): Promise<number> {
  const stored = owner.stored === undefined ? await nativeHash(owner.password) : owner.stored
  const rows = (await db.query(
    "INSERT INTO public.users (email, hash, salt, role, active, login_attempts) VALUES ($1, $2, $3, 'owner', $4, 0) RETURNING id",
    [owner.email.trim().toLowerCase(), stored?.hash ?? null, stored?.salt ?? null, owner.active ?? true],
  )).rows as Array<{ id: number }>
  return rows[0].id
}

/** Removes test owners and, by cascade, their sessions. Rows another table still references stay (append-only records). */
export async function deleteNativeOwners(db: Queryable, ids: readonly number[]): Promise<void> {
  for (const id of ids) await db.query('DELETE FROM public.users WHERE id = $1', [id]).catch(() => undefined)
}
