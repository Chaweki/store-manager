// The owner and session authority of the Manager's in-process writes, locked in their own transaction.
//
// Collection create and update, gold quotes, calculated-price drafts, overlap reviews, basis acknowledgements and
// approvals run in the Manager process on its own database login. Their routes check the session first, but on another
// connection and without a lock, so a sign-out (or a disablement, a demotion, an expiry) could commit between that
// check and the write. `holdOwnerSession`, called FIRST in the write's transaction (before 207209: the 001 deadlock
// rule), takes the active owner and its live session FOR SHARE until the transaction ends: a revocation that
// committed first refuses the write, one that comes later waits for it to commit.
//
// Where the earlier reviewed definer is installed (djs_runtime_authority_hold(integer, text, bigint): the staged runtime
// cannot lock those rows itself) it is the only path; elsewhere the same two statements run directly (a login that
// cannot lock them fails, closed).
//
// The restore fence: where the definer is installed, the hold also takes the restore
// fence (000) FOR SHARE, first, at the Manager's EXTERNAL generation, which the caller reads (src/cms/
// runtime-generation.ts: DJS_V205_GENERATION_FILE, the issuer's and the writer's file). Without a generation, at another
// one (a restored database, a Manager that missed the reopening) or with the fence closed, nothing is written:
// AuthorityFenced, and the routes answer 503. Every Manager write transaction calls it first.
//
// The V3 profile: where the local database profile is installed (database/v3/), its runtime hold
// `djs_runtime_authority_hold(integer, text)` is the only path. It takes the V3 write gate, the active owner and the live
// session FOR SHARE, as V2's did, and also records a hold: it is the transaction's one hold, it counts toward the
// 60/session and 300/owner limits per 60 s, and it takes no generation (the write gate replaces the restore fence). Its
// refusals are the grant codes: DG001 and DG002 refused (401), DG007 the gate closed (503, as V2's fence), DG008 over the
// limits (503, nothing written; AuthorityRateLimited, a kind of AuthorityFenced so every route answers it as "paused").
// The database decides the path in the transaction, as before; both holds installed at once is refused.
import { SESSION_ID_PATTERN } from './session-token'

export const AUTHORITY_HOLD_INSTALLED_SQL = "SELECT pg_catalog.to_regprocedure('public.djs_runtime_authority_hold(integer,pg_catalog.text,bigint)') IS NOT NULL AS installed, pg_catalog.to_regprocedure('public.djs_runtime_authority_hold(integer,pg_catalog.text)') IS NOT NULL AS v3"
export const AUTHORITY_HOLD_SQL = 'SELECT public.djs_runtime_authority_hold($1::integer, $2::text, $3::bigint) AS held'
/** The V3 profile's runtime hold (database/v3/profile/01-session-authority.sql). */
export const V3_AUTHORITY_HOLD_SQL = 'SELECT public.djs_runtime_authority_hold($1::integer, $2::text) AS held'
export const AUTHORITY_OWNER_SQL = "SELECT 1 AS held FROM public.users WHERE id = $1 AND role = 'owner' AND active FOR SHARE"
export const AUTHORITY_SESSION_SQL = 'SELECT 1 AS held FROM public.users_sessions WHERE _parent_id = $1 AND id = $2 AND expires_at > clock_timestamp() FOR SHARE'

/** The owner or the session is not (or no longer) the request's: nothing was written. Routes answer 401. */
export class AuthorityRefused extends Error {
  readonly code = 'DC002'
  constructor() { super('Owner session refused') }
}

export function isAuthorityRefused(error: unknown): error is AuthorityRefused {
  return error instanceof AuthorityRefused
}

/**
 * The restore fence is closed, or open at another generation than the Manager's: nothing was written. 503.
 * With the V3 profile: the V3 write gate is closed (code DG007).
 */
export class AuthorityFenced extends Error {
  readonly code: 'DC008' | 'DG007' | 'DG008'
  constructor(code: 'DC008' | 'DG007' | 'DG008' = 'DC008', message = 'Owner session fenced') {
    super(message)
    this.code = code
  }
}

export function isAuthorityFenced(error: unknown): error is AuthorityFenced {
  return error instanceof AuthorityFenced
}

/**
 * The V3 hold refused the write over the 60/session or 300/owner limit per 60 s (DG008): nothing was written. A
 * kind of AuthorityFenced, so the routes answer it as they answer a closed gate (503, "try again later").
 */
export class AuthorityRateLimited extends AuthorityFenced {
  constructor() { super('DG008', 'Owner session rate limited') }
}

export function isAuthorityRateLimited(error: unknown): error is AuthorityRateLimited {
  return error instanceof AuthorityRateLimited
}

/**
 * The V3 hold's limit window, in seconds. The hold counts the holds taken in the last 60 seconds
 * (`interval '60 seconds'`, database/v3/profile/01-session-authority.sql), so a write it refused fits again once this
 * has passed, unless other writes of the same session or owner fill the window meanwhile. Never a limit of its own.
 */
export const AUTHORITY_RATE_WINDOW_SECONDS = 60

/** The largest generation the generation file may hold (src/cms/runtime-generation.ts: at most 15 digits). */
const MAX_GENERATION = 999_999_999_999_999

const isGeneration = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_GENERATION

/** A `Queryable` (src/server/db/queryable.ts) or a `pg` client, inside the caller's open transaction. */
type Query = { query(text: string, values?: unknown[]): Promise<{ readonly rows: readonly unknown[] }> }

const first = (rows: readonly unknown[]): Readonly<Record<string, unknown>> | undefined => {
  const row = rows[0]
  return typeof row === 'object' && row !== null ? row as Readonly<Record<string, unknown>> : undefined
}

const stateOf = (error: unknown) => typeof error === 'object' && error !== null && Object.prototype.hasOwnProperty.call(error, 'code') ? (error as { code: unknown }).code : undefined

/**
 * Locks the restore fence at `generation` (where the definer is installed), then the owner and its session, in the
 * caller's open transaction; throws AuthorityRefused (401) or AuthorityFenced (503).
 */
export async function holdOwnerSession(tx: Query, ownerId: number, sessionId: unknown, generation?: number | null): Promise<void> {
  if (!Number.isSafeInteger(ownerId) || ownerId <= 0 || ownerId > 2_147_483_647 || typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId)) throw new AuthorityRefused()
  // The detection is exactly one row whose `installed` (V2) and `v3` are both booleans, never both
  // true; anything else fails closed here, before any hold or fallback statement is sent.
  const rows = (await tx.query(AUTHORITY_HOLD_INSTALLED_SQL)).rows
  const detected = rows.length === 1 ? first(rows) : undefined
  const installed = detected?.installed
  const v3 = detected?.v3
  if (typeof installed !== 'boolean' || typeof v3 !== 'boolean' || (installed && v3)) throw new Error('Owner session state unreadable')
  if (v3) {
    // The V3 hold, without a generation (the write gate replaces the fence).
    let held: unknown
    try {
      held = first((await tx.query(V3_AUTHORITY_HOLD_SQL, [ownerId, sessionId])).rows)?.held
    } catch (error) {
      if (stateOf(error) === 'DG002' || stateOf(error) === 'DG001') throw new AuthorityRefused()
      if (stateOf(error) === 'DG007') throw new AuthorityFenced('DG007')
      if (stateOf(error) === 'DG008') throw new AuthorityRateLimited()
      throw error
    }
    if (held !== true) throw new AuthorityRefused()
    return
  }
  if (installed) {
    // No trusted generation, no write: nothing is sent.
    if (!isGeneration(generation)) throw new AuthorityFenced()
    let held: unknown
    try {
      held = first((await tx.query(AUTHORITY_HOLD_SQL, [ownerId, sessionId, generation])).rows)?.held
    } catch (error) {
      if (stateOf(error) === 'DC002' || stateOf(error) === 'DC001') throw new AuthorityRefused()
      if (stateOf(error) === 'DC008') throw new AuthorityFenced()
      throw error
    }
    if (held !== true) throw new AuthorityRefused()
    return
  }
  // Neither installed (both false, checked above): the direct locks.
  if ((await tx.query(AUTHORITY_OWNER_SQL, [ownerId])).rows.length !== 1) throw new AuthorityRefused()
  // A FOR SHARE that waited on a rewrite of the session rows skips the deleted row: once more, with a new snapshot.
  if ((await tx.query(AUTHORITY_SESSION_SQL, [ownerId, sessionId])).rows.length === 1) return
  if ((await tx.query(AUTHORITY_SESSION_SQL, [ownerId, sessionId])).rows.length !== 1) throw new AuthorityRefused()
}

/** The `users_sessions` id the request authenticated (`OwnerUser._sid`, src/cms/native-auth.ts), own data property only. */
export function authenticatedSessionId(user: unknown): string | undefined {
  if (typeof user !== 'object' || user === null) return undefined
  const descriptor = Object.getOwnPropertyDescriptor(user, '_sid')
  return descriptor && 'value' in descriptor && typeof descriptor.value === 'string' ? descriptor.value : undefined
}

/**
 * The hold for one authenticated Manager user, as a transaction hook of the pricing writes, at the Manager's external
 * generation (read by the caller before the transaction: src/cms/runtime-generation.ts).
 */
export function ownerSessionHold(user: { readonly id?: unknown }, generation?: number | null): (tx: Query) => Promise<void> {
  const ownerId = typeof user.id === 'number' ? user.id : Number.NaN
  const sessionId = authenticatedSessionId(user)
  return (tx) => holdOwnerSession(tx, ownerId, sessionId, generation)
}
