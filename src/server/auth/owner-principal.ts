// The authorization input of a native owner-only operation.
//
// This module does not authenticate. Authentication, sessions and revocation
// belong to `ownerSession()` (src/cms/session.ts), which checks the signed session
// cookie against the database. A native operation receives a principal derived
// from that already-authenticated user and refuses anything else: only an active owner of
// the `users` collection (`ownerPrincipalFrom` below).

declare const ownerPrincipalBrand: unique symbol

export type OwnerPrincipal = {
  readonly kind: 'owner'
  readonly userId: number
  readonly [ownerPrincipalBrand]: true
}

/**
 * Returns a principal only for an active owner of the `users` collection with
 * a positive integer ID; null otherwise. Accepts the user object returned by
 * the session check, typed as unknown so that nothing else is trusted.
 */
export function ownerPrincipalFrom(user: unknown): OwnerPrincipal | null {
  if (typeof user !== 'object' || user === null) return null
  const { collection, role, active, id } = user as { collection?: unknown; role?: unknown; active?: unknown; id?: unknown }
  if (collection !== 'users' || role !== 'owner' || active !== true) return null
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return null
  return Object.freeze({ kind: 'owner', userId: id }) as OwnerPrincipal
}

/** Runtime re-check at the operation boundary, for callers outside the type system. */
export function isOwnerPrincipal(value: unknown): value is OwnerPrincipal {
  if (typeof value !== 'object' || value === null || !Object.isFrozen(value)) return false
  const { kind, userId } = value as { kind?: unknown; userId?: unknown }
  return kind === 'owner' && typeof userId === 'number' && Number.isSafeInteger(userId) && userId > 0
}
