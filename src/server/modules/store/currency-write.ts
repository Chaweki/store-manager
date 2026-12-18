// The native store-currency change, without Payload.
//
// The successor of POST /manager/api/store-currency's
// `payload.updateGlobal({ slug: 'store-currency', data: { currency }, overrideAccess: false, user })`
// (Payload 3.90.2), whose Payload path is retired. Wired only through
// src/cms/native-store-currency.ts.
//
// One READ COMMITTED transaction (`withTransaction`). Its first statement asks
// the database which path it offers (schema-qualified `to_regprocedure`; no
// configuration chooses):
// - the reviewed definer `djs_store_currency_set`
//   (database/v3/profile/10-060-store-currency.sql) where it is
//   installed: the only path. It needs the session id: it locks the owner row
//   and the live session row FOR SHARE before the write, in this transaction;
// - elsewhere (a database where the Manager's role owns the tables: local
//   development, the legacy test profile), the same writes directly, after the
//   principal check: the global's edit locks, then the row.
// What Payload's update writes, read from the installed source: it deletes the
// global's `payload_locked_documents` rows (checkDocumentLockStatus, the Local
// API's default `overrideLock: true`), then updates the singleton row with the
// merged document: `currency`, `updated_at` = now, and `created_at` = the same
// now where it was still NULL ("ensure global has createdAt"); no version (the
// global has none). Here `now` is the database clock truncated to
// milliseconds (Payload's is the host's JavaScript clock).
//
// The database is the authority on the rule: the store-currency statement
// trigger takes advisory lock 207209 and refuses anything but READ COMMITTED,
// and the row guard refuses a change of currency while any product row or
// retained version holds a price (23514, constraint djs_currency_guard):
// 'currency-locked'. A missing singleton row is refused ('unreadable'; Payload
// would have inserted one, and the store-currency trigger makes the row
// undeletable).
//
// Errors are NativeOperationError values with a fixed message and a declared
// reason; src/cms/native-store-currency.ts maps each to today's answer.

import { isCurrencyCode, type CurrencyCode } from '../../../domain/currency'
import { holdOwnerSession, isAuthorityFenced, isAuthorityRefused } from '../../auth/authority-hold'
import type { OwnerPrincipal } from '../../auth/owner-principal'
import { SESSION_ID_PATTERN } from '../../auth/session-token'
import type { ConnectionProvider } from '../../db/connection'
import type { Queryable } from '../../db/queryable'
import { withTransaction } from '../../db/transaction'
import { NativeOperationError, nativeReasons, sqlStateOf } from '../../security/native-error'
import { LOCK_TIMEOUT_SQL, LOCK_TIMEOUT_STRICTER_SQL, one, requireOwner, run, violatedConstraint } from '../catalog-writes/shared'

export const STORE_CURRENCY_SET_OPERATION = 'store.currency.set'

export const STORE_CURRENCY_WRITE_REASONS = nativeReasons('currency-invalid', 'currency-locked', 'currency-busy')
const R = STORE_CURRENCY_WRITE_REASONS

/** The reviewed definer's refusals (060-store-currency.sql): fixed SQLSTATEs, no values. */
export const STORE_CURRENCY_DEFINER_STATES = Object.freeze({ invalid: 'DS001', authority: 'DS002', unreadable: 'DS007' })

/** The constraint name the store-currency and pricing currency guards raise with (23514). */
export const CURRENCY_GUARD = 'djs_currency_guard'

export const STORE_CURRENCY_WRITE_SQL = Object.freeze({
  definerInstalled: "SELECT pg_catalog.to_regprocedure('public.djs_store_currency_set(integer,pg_catalog.text,pg_catalog.text)') IS NOT NULL AS installed",
  byDefiner: 'SELECT public.djs_store_currency_set($1::integer, $2::text, $3::text) AS currency',
  // checkDocumentLockStatus for the global (its relation rows cascade).
  deleteEditLocks: "DELETE FROM public.payload_locked_documents WHERE global_slug = 'store-currency'",
  update: `WITH t AS (SELECT date_trunc('milliseconds', clock_timestamp()) AS now)
UPDATE public.store_currency AS c SET currency = $1::public.enum_store_currency_currency, updated_at = t.now, created_at = COALESCE(c.created_at, t.now)
FROM t WHERE c.id = 1 RETURNING c.currency::text AS currency`,
})
const S = STORE_CURRENCY_WRITE_SQL

const unreadable = (operation: string) => new NativeOperationError(operation, 'unreadable')

function saved(operation: string, value: unknown): { currency: CurrencyCode } {
  if (!isCurrencyCode(value)) throw unreadable(operation)
  return { currency: value }
}

/** The guard's refusal, a capped lock wait, or the definer's fixed refusals; anything else propagates (rolled back). */
function mapped(operation: string, error: unknown): unknown {
  const state = sqlStateOf(error)
  const D = STORE_CURRENCY_DEFINER_STATES
  if (state === '23514' && violatedConstraint(error, CURRENCY_GUARD)) return new NativeOperationError(operation, 'conflict', '23514', R['currency-locked'])
  if (state === '55P03') return new NativeOperationError(operation, 'conflict', '55P03', R['currency-busy'])
  if (state === D.authority) return new NativeOperationError(operation, 'forbidden')
  if (state === D.invalid) return new NativeOperationError(operation, 'invalid', null, R['currency-invalid'])
  if (state === D.unreadable) return unreadable(operation)
  return error
}

async function direct(tx: Queryable, operation: string, currency: CurrencyCode): Promise<{ currency: CurrencyCode }> {
  const { stricter } = await one(tx, operation, LOCK_TIMEOUT_STRICTER_SQL)
  if (typeof stricter !== 'boolean') throw unreadable(operation)
  if (!stricter) await tx.query(LOCK_TIMEOUT_SQL)
  await run(tx, operation, S.deleteEditLocks)
  const rows = await run(tx, operation, S.update, [currency])
  if (rows.length !== 1) throw unreadable(operation)
  return saved(operation, rows[0].currency)
}

/**
 * Where the reviewed definers are installed, the restore fence at the Manager's external generation, the owner and the
 * session are locked first (040's runtime authority hold), before the currency is read or set. A revoked session is
 * 'forbidden'; a closed fence or another generation 'unavailable' (503): nothing is written.
 */
async function holdAuthority(tx: Queryable, operation: string, principal: OwnerPrincipal, sessionId: string, generation: number | null | undefined): Promise<void> {
  try {
    await holdOwnerSession(tx, principal.userId, sessionId, generation)
  } catch (error) {
    if (isAuthorityRefused(error)) throw new NativeOperationError(operation, 'forbidden')
    if (isAuthorityFenced(error)) throw new NativeOperationError(operation, 'unavailable')
    throw error
  }
}

/**
 * Sets the store currency for an authenticated active owner. Refused
 * ('conflict', 'currency-locked') while any price exists; nothing is written
 * on any refusal.
 */
export async function setStoreCurrencyNative(provider: ConnectionProvider, principal: OwnerPrincipal, currency: unknown, options: { readonly sessionId?: string; readonly generation?: number | null } = {}): Promise<{ currency: CurrencyCode }> {
  const operation = STORE_CURRENCY_SET_OPERATION
  requireOwner(operation, principal)
  if (!isCurrencyCode(currency)) throw new NativeOperationError(operation, 'invalid', null, R['currency-invalid'])
  return withTransaction(provider, operation, async (tx) => {
    const { installed } = await one(tx, operation, S.definerInstalled)
    if (typeof installed !== 'boolean') throw unreadable(operation)
    // The definer checks the session row; without the session's id there is nothing to check: refused, nothing sent.
    if (installed && (typeof options.sessionId !== 'string' || !SESSION_ID_PATTERN.test(options.sessionId))) throw new NativeOperationError(operation, 'forbidden')
    if (installed) await holdAuthority(tx, operation, principal, options.sessionId ?? '', options.generation)
    try {
      if (installed) return saved(operation, (await one(tx, operation, S.byDefiner, [principal.userId, options.sessionId, currency])).currency)
      return await direct(tx, operation, currency)
    } catch (error) {
      throw mapped(operation, error)
    }
  })
}
