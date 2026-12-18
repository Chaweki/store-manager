// Helpers private to src/server/modules/store.
//
// Not a shared module: the other native domains keep their own copies until a
// later single-writer change converges them. Nothing outside this folder
// imports this file.

import { isOwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { NativeOperationError, unavailable } from '../../security/native-error'

export type StoreRow = Readonly<Record<string, unknown>>

export function positiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function unreadable(operation: string): NativeOperationError {
  return new NativeOperationError(operation, 'unreadable')
}

/** The boundary re-check of an owner-only read: throws before any statement is sent. */
export function requireOwner(operation: string, principal: unknown): void {
  if (!isOwnerPrincipal(principal)) throw new NativeOperationError(operation, 'forbidden')
}

/**
 * Sends the one statement of a read and returns its rows as objects.
 * A driver failure becomes `unavailable` (SQLSTATE only); a result that is not
 * a list of row objects becomes `unreadable`.
 */
export async function selectRows(db: Queryable, operation: string, sql: string, values?: readonly unknown[]): Promise<StoreRow[]> {
  let rows: unknown
  try {
    rows = (values === undefined ? await db.query(sql) : await db.query(sql, [...values])).rows
  } catch (error) {
    throw unavailable(operation, error)
  }
  if (!Array.isArray(rows)) throw unreadable(operation)
  return rows.map((row: unknown) => rowObject(row, operation))
}

/** A row as an object, or `unreadable`: the exported row mappers accept anything and never throw a TypeError. */
export function rowObject(row: unknown, operation: string): StoreRow {
  if (typeof row !== 'object' || row === null || Array.isArray(row)) throw unreadable(operation)
  return row as StoreRow
}

/** Refuses a result in which two rows carry the same id (the primary key makes it unreachable). */
export function distinctIds<T extends { readonly id: number }>(operation: string, records: T[]): T[] {
  if (new Set(records.map((record) => record.id)).size !== records.length) throw unreadable(operation)
  return records
}
