// Helpers private to src/server/modules/jewelry-media.
//
// (A folder named `modules/media/` would be ignored by Git: the
// repository's .gitignore ignores every directory named `media`, the local
// upload directory. The folder is named after the collection instead.)
//
// Not a shared module: the other native domains keep their own copies until a
// later single-writer change converges them (as the store and catalog modules do).
// Nothing outside this folder imports this file.
//
// Reading rules shared by every read of this folder:
// - SQL text holds no caller value: every statement is a module constant and
//   every value is bound;
// - `numeric` columns are read as text and converted exactly as Payload's
//   database adapter converts them (`Number(text)`), so a native record holds
//   the number Payload returns; text PostgreSQL never prints is refused;
// - timestamps are formatted by PostgreSQL in UTC with millisecond precision;
// - aggregated rows come from PostgreSQL as JSON *text* and are parsed here,
//   so no pg type parser registered by another library takes part;
// - one value that breaks a rule refuses the whole result (`unreadable`).
//
// Errors are NativeOperationError values with a fixed message: never a driver
// message, SQL, a bound value, a file name, a storage key, a path or a bucket.

import { isOwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { NativeOperationError, unavailable } from '../../security/native-error'

/** Keys are 32-bit `serial` columns. */
export const MAX_ROW_ID = 2_147_483_647

export function isRowId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_ROW_ID
}

export function unreadable(operation: string): NativeOperationError {
  return new NativeOperationError(operation, 'unreadable')
}

/** The boundary re-check of an owner-only read: throws before any statement is sent. */
export function requireOwner(operation: string, principal: unknown): void {
  if (!isOwnerPrincipal(principal)) throw new NativeOperationError(operation, 'forbidden')
}

/**
 * Refuses an invalid argument (a programming error of the caller, never a
 * request value) before any statement: `unavailable`, no SQLSTATE. This is the
 * interim convention of every native module while the frozen error module has
 * no dedicated category. Request values (a media id) are never refused this
 * way: they give a typed "absent" result instead.
 */
export function requireArgument(operation: string, valid: boolean): void {
  if (!valid) throw new NativeOperationError(operation, 'unavailable')
}

export type MediaRow = Readonly<Record<string, unknown>>

/**
 * Sends the one statement of a read and returns its rows as objects. A driver
 * failure becomes `unavailable` (SQLSTATE only); a result that is not a list
 * of row objects becomes `unreadable`.
 */
export async function selectRows(db: Queryable, operation: string, sql: string, values: readonly unknown[]): Promise<MediaRow[]> {
  let rows: unknown
  try {
    rows = (await db.query(sql, [...values])).rows
  } catch (error) {
    throw unavailable(operation, error)
  }
  if (!Array.isArray(rows)) throw unreadable(operation)
  for (const row of rows) if (typeof row !== 'object' || row === null || Array.isArray(row)) throw unreadable(operation)
  return rows as MediaRow[]
}

/** Formats a timestamp column as UTC ISO text with milliseconds. Only for literal column names of this folder. */
export const isoUtc = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`

const ISO_UTC_MILLIS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
// A finite `numeric` as PostgreSQL prints it: an optional minus sign, digits, an optional fraction; no exponent.
const PLAIN_DECIMAL = /^-?\d+(?:\.\d+)?$/
// The three special values a PostgreSQL 16 `numeric` can hold, exactly as it prints them.
const NUMERIC_SPECIALS: ReadonlySet<string> = new Set(['NaN', 'Infinity', '-Infinity'])

// The private marker of a value that broke a reading rule (never a column value).
declare const failureBrand: unique symbol
export type Failure = { readonly [failureBrand]: true }
export const failure = Object.freeze({}) as Failure
export const failed = (value: unknown): value is Failure => value === failure

/**
 * A `numeric` read as text: null, or `Number(text)`, the number Payload's
 * adapter returns for the same stored value (NaN and the infinities
 * included). Any other text, and anything that is not text, is a failure.
 */
export function payloadNumber(value: unknown): number | null | Failure {
  if (value === null) return null
  if (typeof value !== 'string' || !(PLAIN_DECIMAL.test(value) || NUMERIC_SPECIALS.has(value))) return failure
  return Number(value)
}

export function nullableText(value: unknown): string | null | Failure {
  return value === null || typeof value === 'string' ? value : failure
}

export function nullableId(value: unknown): number | null | Failure {
  return value === null ? null : isRowId(value) ? value : failure
}

export function timestamp(value: unknown): string | Failure {
  return typeof value === 'string' && ISO_UTC_MILLIS.test(value) ? value : failure
}

/** A JSON-text column holding an array; anything else is a failure. */
export function jsonArray(value: unknown): unknown[] | Failure {
  if (typeof value !== 'string') return failure
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch { return failure }
  return Array.isArray(parsed) ? parsed : failure
}

/** A JSON object with exactly `keys` (sorted comparison), or a failure. */
export function exactObject(value: unknown, keys: readonly string[]): Readonly<Record<string, unknown>> | Failure {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return failure
  const own = Object.keys(value).sort()
  const expected = [...keys].sort()
  if (own.length !== expected.length || own.some((key, index) => key !== expected[index])) return failure
  return value as Readonly<Record<string, unknown>>
}
