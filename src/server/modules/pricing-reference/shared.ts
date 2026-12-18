// Helpers private to the reference-data native reads: exchange-rate profiles (« sources de taux »), their rate
// entries, and the store pricing rules.
//
// Nothing outside this folder imports this file. The reads follow the native-reader pattern of
// src/server/modules/gold-quotes/history.ts and src/server/modules/calculated-prices/shared.ts, whose helpers stay private
// to their folders (calculated-prices/shared.ts: « other native domains keep their own copies »):
// 1. the principal is re-checked (`forbidden`) before any statement;
// 2. exactly one parameterized SELECT is sent per read;
// 3. every row goes through the read's strict parser, then the read's whole-history invariants; one bad row or one
//    broken chain refuses the whole read (`unreadable`, fail closed);
// 4. only NativeOperationError leaves, with a fixed message, whatever failed: no row content, no driver text.
//
// Times are formatted by PostgreSQL in UTC with millisecond precision (the columns are timestamp(3) with time zone),
// independent of the session's TimeZone and of any pg type parser another library registers. Amounts and rates stay the
// stored decimal strings; increments are read as JSON text and parsed here. No float conversion anywhere.

import { isOwnerPrincipal, type OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { NativeOperationError, unavailable } from '../../security/native-error'

/** Every id read here is a PostgreSQL `serial` or `integer` (int4) value. */
export const MAX_INT4 = 2_147_483_647

// The form `to_char(... AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')` produces.
const ISO_UTC_MILLIS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

export type Row = Record<string, unknown>

/** An author or deactivator as the histories show them: the account e-mail. */
export interface AuthorLabel {
  readonly id: number
  readonly label: string
}

/** The SQL that prints a timestamp(3) column in UTC, milliseconds, as ISO 8601 (`ISO_UTC_MILLIS`). */
export function utcText(column: string): string {
  return `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
}

export function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_INT4
}

export function isUtcInstant(value: unknown): value is string {
  return typeof value === 'string' && ISO_UTC_MILLIS.test(value)
}

export function isRow(value: unknown): value is Row {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

export function authorOf(id: unknown, email: unknown): AuthorLabel | null {
  return isId(id) && typeof email === 'string' ? Object.freeze({ id, label: email }) : null
}

/** The fixed refusal of a read whose rows break its invariants. */
export function unreadableRead(operation: string): NativeOperationError {
  return new NativeOperationError(operation, 'unreadable')
}

/** Thrown by a row parser; turned into the read's own `unreadable` by `readRows`. */
export class UnreadableRow extends Error {
  constructor() { super('Unreadable row') }
}

/**
 * One owner-only read: the principal re-checked before any statement, exactly one statement, every row parsed by
 * `fromRow`, then `check` over the whole result. Any failure leaves as the operation's NativeOperationError only.
 */
export async function readRows<T>(
  operation: string, db: Queryable, principal: OwnerPrincipal, sql: string, values: readonly unknown[] | null,
  fromRow: (row: unknown) => T, check: (records: readonly T[]) => boolean = () => true,
): Promise<T[]> {
  if (!isOwnerPrincipal(principal)) throw new NativeOperationError(operation, 'forbidden')
  let rows: readonly unknown[]
  try {
    rows = (values === null ? await db.query(sql) : await db.query(sql, [...values])).rows
  } catch (error) {
    throw unavailable(operation, error)
  }
  if (!Array.isArray(rows)) throw unreadableRead(operation)
  let records: T[]
  try {
    records = rows.map((row) => fromRow(row))
  } catch {
    // Whatever a parser throws, only the fixed refusal leaves: no row content, no cause.
    throw unreadableRead(operation)
  }
  if (!check(records)) throw unreadableRead(operation)
  return records
}

/** Strictly ascending ids, as every read here orders its rows. */
export function ascendingIds(records: readonly { readonly id: number }[]): boolean {
  return records.every((record, index) => index === 0 || record.id > records[index - 1].id)
}

/**
 * One append-only revision chain, in id order (the guards' pattern for gold quotes, rates and store rules: revisions
 * 1..n, each entry superseding the previous one, superseded exactly once, inside its successor's transaction): the
 * first entry supersedes nothing, entry i has revision i + 1 and supersedes entry i - 1, every entry but the last is
 * superseded, and the last (the chain's head, its active entry) is not.
 */
export function isUnbrokenChain(entries: readonly { readonly id: number; readonly revision: number; readonly supersedes: number | null; readonly supersededAt: string | null }[]): boolean {
  if (entries.length === 0) return false
  return entries.every((entry, index) => {
    const previous = index === 0 ? null : entries[index - 1]
    const last = index === entries.length - 1
    return entry.revision === index + 1 && entry.supersedes === (previous ? previous.id : null) && (entry.supersededAt === null) === last
  })
}
