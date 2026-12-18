// Helpers private to the calculated-price native reads.
//
// Nothing outside this folder imports this file. The five histories
// (drafts, overlap reviews, below-basis acknowledgements, approvals,
// activations) share one boundary and the same stored forms, so they share
// these checks; other native domains keep their own copies until a later,
// single-writer change converges them.
//
// The boundary every history read goes through (`readProductHistory`):
// 1. the principal is re-checked (`forbidden`), then the product id is
//    checked to be a positive 32-bit integer, both before any statement;
// 2. exactly one parameterized SELECT is sent, the product id as `$1`;
// 3. every row goes through the history's strict parser; one bad row
//    refuses the whole history (`unreadable`);
// 4. only NativeOperationError leaves, whatever failed.
//
// An invalid product id is reported as `invalid` (the shared category "the
// caller's arguments were refused before anything was written"), with no
// SQLSTATE and with zero statements sent. PostgreSQL itself refuses a value
// outside int4 for these columns (SQLSTATE 22003); here it is refused without
// asking.
//
// `invalid` is the category the catalogue reads also use for an invalid
// argument (catalog/shared.ts, `requireArgument`).
//
// This differs from the Payload reads, which send their statement whatever the
// id: for zero or a negative integer they return an empty list, and for a
// fraction, NaN or a value beyond int4 they reject with a "Failed query" error
// (observed against PostgreSQL). Every caller of the switched reads checks the
// product id first (the calculated-price page and route: a positive int4), so
// none passes one.

import { isOwnerPrincipal, type OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { NativeOperationError, unavailable } from '../../security/native-error'
import { isStoredUsdPerGram, karatFromStored, type GoldQuoteBinding } from '../../../domain/gold-quote'

/** Every id read here is a PostgreSQL `serial` or `integer` (int4) value. */
export const MAX_INT4 = 2_147_483_647

// The form `to_char(... AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')` produces.
const ISO_UTC_MILLIS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const SHA256_HEX = /^[0-9a-f]{64}$/
const STATEMENT_VERSION = /^[a-z0-9][a-z0-9.-]{0,63}$/
// A whole `numeric` as PostgreSQL prints it: no exponent, no sign for zero, the column's scale as trailing zeros.
const WHOLE_NUMERIC = /^(0|-?[1-9][0-9]{0,15})(?:\.0+)?$/
const SAFE = BigInt(Number.MAX_SAFE_INTEGER)

export type Row = Record<string, unknown>

export function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_INT4
}

export function isNullableId(value: unknown): value is number | null {
  return value === null || isId(value)
}

export function isUtcInstant(value: unknown): value is string {
  return typeof value === 'string' && ISO_UTC_MILLIS.test(value)
}

export function isNullableUtcInstant(value: unknown): value is string | null {
  return value === null || isUtcInstant(value)
}

export function isDigest(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX.test(value)
}

export function isStatementVersion(value: unknown): value is string {
  return typeof value === 'string' && STATEMENT_VERSION.test(value)
}

export function isPlainObject(value: unknown): value is Row {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * A `numeric` column selected as text, read exactly: the whole number it
 * holds when that is within the safe integer range, otherwise undefined.
 * Never a float conversion of the text: a fraction, an exponent, NaN,
 * Infinity or a value beyond 2^53 - 1 is refused, not rounded.
 */
export function wholeNumber(text: unknown): number | undefined {
  if (typeof text !== 'string') return undefined
  const match = WHOLE_NUMERIC.exec(text)
  if (!match) return undefined
  const exact = BigInt(match[1])
  if (exact > SAFE || exact < -SAFE) return undefined
  return Number(match[1])
}

/** A stored revision (`numeric`, CHECK 1..2147483647 and whole), selected as text. */
export function revisionOf(text: unknown): number | undefined {
  const value = wholeNumber(text)
  return value !== undefined && value >= 1 && value <= MAX_INT4 ? value : undefined
}

/** The author label is the account e-mail, as for gold quotes. */
export function authorOf(id: unknown, email: unknown): { readonly id: number; readonly label: string } | null {
  return isId(id) && typeof email === 'string' ? { id, label: email } : null
}

/**
 * The gold-quote binding a draft, an acknowledgement or an approval stores: id, karat label, revision as text, stored amount.
 *
 * The amount is checked with `isStoredUsdPerGram`: four decimal places, above 0, at most 100000. This is the one
 * column value a native parser refuses although both the table's CHECK constraint alone and Payload's document
 * mapper accept it (ids apart: they must be positive, which a serial key guarantees and the int4 type does not).
 * `calculated_price_drafts` checks the form and the range, but
 * `calculated_price_basis_acknowledgements.quote_usd_per_gram` and `calculated_price_approvals.quote_usd_per_gram`
 * carry only the form CHECK, not `> 0 AND <= 100000`. A value such as "0.0000" or "999999.9999" is reachable there
 * only with the BEFORE INSERT guards bypassed (they bind the amount to the draft's and to the gold quote's). For such
 * a row the native read refuses the whole history (`unreadable`), while Payload's mapper, which only asks for a
 * string, shows it. The unit tests of both modules pin this difference.
 *
 * (The approvals parser also goes beyond that table's CHECK alone on cents above 2^53 - 1, on the elements of
 * `overlap_review_ids` and on selling amounts beyond the safe range, and the reviews parser on the elements of
 * `making_included_keys`; Payload's mappers refuse those rows too, so nothing differs there.)
 */
export function quoteBindingOf(quoteId: unknown, karat: unknown, revision: unknown, usdPerGram: unknown): GoldQuoteBinding | null {
  const storedKarat = karatFromStored(karat)
  const storedRevision = revisionOf(revision)
  if (!isId(quoteId) || storedKarat === null || storedRevision === undefined || !isStoredUsdPerGram(usdPerGram)) return null
  return { quoteId, karat: storedKarat, revision: storedRevision, usdPerGram }
}

export interface ProductHistoryRead<T> {
  readonly operation: string
  /** One SELECT whose only parameter, `$1`, is the product id, ordered by id. */
  readonly sql: string
  /** Maps one row to the record, or throws. */
  readonly fromRow: (row: unknown) => T
}

/**
 * One product's complete history, for an authenticated active owner only.
 * The rows must be the requested product's, in strictly ascending id order,
 * as the statement asks for: anything else refuses the history.
 */
export async function readProductHistory<T extends { readonly id: number; readonly productId: number }>(
  read: ProductHistoryRead<T>, db: Queryable, principal: OwnerPrincipal, productId: number,
): Promise<T[]> {
  if (!isOwnerPrincipal(principal)) throw new NativeOperationError(read.operation, 'forbidden')
  if (!isId(productId)) throw new NativeOperationError(read.operation, 'invalid')
  let rows: readonly unknown[]
  try {
    rows = (await db.query(read.sql, [productId])).rows
  } catch (error) {
    throw unavailable(read.operation, error)
  }
  const unreadable = () => new NativeOperationError(read.operation, 'unreadable')
  if (!Array.isArray(rows)) throw unreadable()
  let records: T[]
  try {
    records = rows.map((row) => read.fromRow(row))
  } catch {
    // Whatever a parser throws, only the fixed refusal leaves: no row content, no cause.
    throw unreadable()
  }
  let previous = 0
  for (const record of records) {
    if (record.productId !== productId || record.id <= previous) throw unreadable()
    previous = record.id
  }
  return records
}
