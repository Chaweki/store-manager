import { headers } from 'next/headers'

import { nativeOwnerSession, SESSION_COOKIE_NAME, type OwnerSession } from './native-auth'
import { managerDatabase } from './native-database'
import { cookieValueOf } from './session-cookie-value'

/**
 * The active owner of this request, authenticated natively (`native-auth.ts`):
 * the session cookie names a `users_sessions` row the database confirms, on
 * this call, for an active owner. Returns the Manager's native database (no
 * Payload instance) for the reads and writes callers make, and a `users` user
 * object. Null when there is no valid session; throws when the database cannot
 * answer, or where the Manager has no database — never an anonymous request.
 */
export async function ownerSession(): Promise<OwnerSession | null> {
  const db = await managerDatabase()
  return nativeOwnerSession(db, await sessionCookieToken())
}

/** This request's session cookie value, read as `ownerSession` reads it; undefined without one. */
export async function sessionCookieToken(): Promise<string | undefined> {
  return cookieValueOf((await headers()).get('cookie') ?? '', SESSION_COOKIE_NAME) ?? undefined
}

/**
 * The whole-store preview's session. Native authentication already throws when
 * its database lookup fails instead of answering "no user" (as Payload's JWT
 * strategy did, which the former availability probe compensated for). Never
 * pass the backend error to Next.
 */
export async function ownerPreviewSession(): Promise<OwnerSession | null> {
  try {
    return await ownerSession()
  } catch {
    throw new Error('Preview session unavailable')
  }
}
