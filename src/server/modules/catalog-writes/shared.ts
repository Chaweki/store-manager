// Helpers shared by the native catalogue writers (collections, products).
// Unwired: nothing outside src/server imports this.
//
// Lock order (the catalogue lock first): every native write that can
// affect a product or a collection takes transaction advisory lock 207209 as
// the first statement of its transaction, before any eligibility read and
// before any row lock. It is the lock every Payload product writer takes in
// `Products.beforeOperation`, the store-currency statement triggers
// (`djs_currency_lock()`) take on both product tables, and the
// parent-reference deletes take in their `beforeOperation`. A writer that takes it first is ordered after every other
// writer instead of crossing it, and reads made after it see everything those
// writers committed (READ COMMITTED: each statement takes a new snapshot).
//
// Only the transaction-scoped form is used: `withTransaction`'s handle refuses
// the session-level `pg_advisory_lock` family.

import { isOwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable, QueryResultLike } from '../../db/queryable'
import { NativeOperationError } from '../../security/native-error'

/** The key every catalogue writer serializes on (Products.ts, `djs_currency_lock()`, the parent-reference deletes). */
export const CATALOG_WRITE_LOCK_KEY = 207209

/** Constant text: no caller value ever reaches it. */
export const CATALOG_WRITE_LOCK_SQL = `SELECT pg_advisory_xact_lock(${CATALOG_WRITE_LOCK_KEY})`

export type WriteRow = Readonly<Record<string, unknown>>

/**
 * Takes advisory lock 207209 for the rest of the transaction, then caps every
 * later lock wait of the transaction at 5 s (LOCK_TIMEOUT_SQL), unless the
 * role or database already set a stricter one: like the store-currency
 * migration's `djs_currency_lock()`, it only lowers the setting. Call it before any other
 * statement. A capped wait fails with 55P03; each module maps it.
 *
 * The wait for 207209 itself is not capped here. On the native provider it is
 * bounded by the connection's `statement_timeout`, and ends as 57014, which
 * `withTransaction` reports as 'rolled-back'.
 */
export async function lockCatalogWrites(tx: Queryable, operation = 'catalog-writes.lock'): Promise<void> {
  await tx.query(CATALOG_WRITE_LOCK_SQL)
  const { stricter } = await one(tx, operation, LOCK_TIMEOUT_STRICTER_SQL)
  if (typeof stricter !== 'boolean') throw new NativeOperationError(operation, 'unreadable')
  if (!stricter) await tx.query(LOCK_TIMEOUT_SQL)
}

/** The boundary re-check: throws `forbidden` before any connection is taken or statement sent. */
export function requireOwner(operation: string, principal: unknown): void {
  if (!isOwnerPrincipal(principal)) throw new NativeOperationError(operation, 'forbidden')
}

/** The rows of a result as objects, or `unreadable` (the statement ran; its answer is not what this module sent for). */
export function rowsOf(operation: string, result: QueryResultLike): WriteRow[] {
  const rows: unknown = result?.rows
  if (!Array.isArray(rows)) throw new NativeOperationError(operation, 'unreadable')
  return rows.map((row: unknown) => {
    if (typeof row !== 'object' || row === null || Array.isArray(row)) throw new NativeOperationError(operation, 'unreadable')
    return row as WriteRow
  })
}

/** Sends one statement and returns its rows. A driver failure propagates to `withTransaction` (rolled back, SQLSTATE only). */
export async function run(tx: Queryable, operation: string, text: string, values: unknown[] = []): Promise<WriteRow[]> {
  return rowsOf(operation, await tx.query(text, values))
}

/** Exactly one row, or `unreadable`. */
export async function one(tx: Queryable, operation: string, text: string, values: unknown[] = []): Promise<WriteRow> {
  const rows = await run(tx, operation, text, values)
  if (rows.length !== 1) throw new NativeOperationError(operation, 'unreadable')
  return rows[0]
}

export const MAX_ROW_ID = 2_147_483_647

/** A serial primary key as pg returns an `integer` column. */
export function isRowId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_ROW_ID
}

/** A clock for one operation: call it for each timestamp; `after(iso)` raises its floor. */
export type OperationClock = {
  (): string
  /** Every later reading is strictly after `iso` (an ISO timestamp the database holds). Anything unparsable is ignored. */
  after(iso: unknown): void
}

/**
 * The timestamps of one operation, as Payload writes them: JavaScript's clock
 * at millisecond precision (`new Date().toISOString()`), bound as
 * `timestamptz`. Two rules Payload does not have:
 * - every reading is strictly later than the previous one of the same
 *   operation, so the versions an operation writes are ordered by
 *   `updated_at` as they are by id;
 * - after its locks, an operation raises the floor past the newest
 *   `updated_at` the document already holds (`after`). Payload clears
 *   `latest` only on versions with a strictly earlier `updated_at`, so a
 *   writer whose stamp is not later than the current latest version leaves
 *   two versions flagged `latest`, and the next merge can take the stale one.
 *   A writer that committed stamps ahead of this host's clock (an operation
 *   faster than its own increments, or another host's clock) would otherwise
 *   cause exactly that.
 */
export function operationClock(now: () => number = Date.now): OperationClock {
  let last = Number.NEGATIVE_INFINITY
  const clock = (() => {
    const reading = Math.max(now(), last + 1)
    last = reading
    return new Date(reading).toISOString()
  }) as OperationClock
  clock.after = (iso: unknown) => {
    const at = typeof iso === 'string' ? Date.parse(iso) : Number.NaN
    if (Number.isFinite(at)) last = Math.max(last, at)
  }
  return clock
}

/** UTC ISO text with milliseconds, for a literal column expression of these modules. NULL for an infinite timestamp. */
export const isoUtc = (column: string) => `CASE WHEN isfinite(${column}) THEN to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END`

/**
 * Lock waits after 207209 are capped at five seconds, the cap the store-currency
 * migration's `djs_currency_lock()` puts on every product statement. The advisory lock
 * itself is taken before this, without a cap, as Payload's writers take it.
 */
export const LOCK_TIMEOUT_SQL = "SET LOCAL lock_timeout = '5s'"

/** True when the session's lock_timeout is already set and not above 5 s, so it is kept. */
export const LOCK_TIMEOUT_STRICTER_SQL = `SELECT (current_setting('lock_timeout')::interval > interval '0'
  AND current_setting('lock_timeout')::interval <= interval '5 seconds') AS stricter`

/**
 * An ISO timestamp read with `isoUtc`, for a clock floor: NULL (no row, or an
 * infinite value) is no floor; a value `Date.parse` cannot read (a year past
 * 9999, which to_char writes with five digits) refuses the operation instead
 * of silently dropping the floor.
 */
export function floorStamp(operation: string, value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new NativeOperationError(operation, 'unreadable')
  return value
}

/** True for an own data property `constraint` equal to `name` (pg sets it on constraint violations). Never runs a getter. */
export function violatedConstraint(error: unknown, name: string): boolean {
  if (typeof error !== 'object' || error === null) return false
  try {
    const descriptor = Object.getOwnPropertyDescriptor(error, 'constraint')
    return descriptor !== undefined && 'value' in descriptor && descriptor.value === name
  } catch {
    return false
  }
}
