// The native store-settings save. Its definer must preserve the existing session and authority security boundaries.
// The pattern of the store-currency change (currency-write.ts), without its direct fallback.
//
// The caller validates the owner's input first (src/domain/store-settings.ts `validateStoreSettingsInput`) and passes
// the normalized values with the revision it read. This module accepts only values that meet the table's CHECK
// constraints (`isStoredStoreSettings`) and a positive revision; anything else is refused before any connection.
//
// One READ COMMITTED transaction (`withTransaction`). The reviewed definer `djs_store_settings_set`
// (database/v3/profile/13-096-store-settings.sql) is the only write path. The first statement asks the database
// whether it is installed (schema-qualified `to_regprocedure`; no configuration chooses):
// - where it is: the runtime authority hold first (the restore fence at the Manager's external generation, then the
//   owner and the session, 040), then the definer, which locks the owner and the live session FOR SHARE again, locks
//   the row, compares the revision and writes the five values with the next revision;
// - where it is not: nothing else is sent and nothing is written ('unavailable', 'settings-definer-missing'), whatever
//   the connection's own privileges, the database owner's included.
//
// An earlier version wrote the row directly where the definer was absent, as the store-currency change does for a
// database where the Manager's role owns the tables. That path had no database-held session or authority check and
// depended on the environment's privileges, and no supported setup needs it: the database profile installs the
// definer (database/v3/profile/13-096-store-settings.sql). The fallback is removed rather than restricted.
//
// Refusals, each with nothing written:
// - the definer is not installed (an installation without 096, or none): 'unavailable', 'settings-definer-missing';
// - another save came first (the revision differs): 'conflict', 'settings-stale';
// - a lock wait past the 5 s cap: 'conflict', 'settings-busy';
// - a value the table's constraints refuse (23514 on a store_settings_* constraint, unreachable after the checks
//   above), or the definer's DS001: 'invalid', 'settings-invalid';
// - no session id, the definer's DS002 (no active owner or live session), or a revoked session at the hold:
//   'forbidden'; a closed fence or another generation: 'unavailable';
// - no singleton row (DS007): 'unreadable'.
// Errors are NativeOperationError values with a fixed message and a declared reason; no value of the request or of
// the database's message is kept.

import { isStoredStoreSettings, type StoreSettingsValues } from '../../../domain/store-settings'
import { holdOwnerSession, isAuthorityFenced, isAuthorityRefused } from '../../auth/authority-hold'
import type { OwnerPrincipal } from '../../auth/owner-principal'
import { SESSION_ID_PATTERN } from '../../auth/session-token'
import type { ConnectionProvider } from '../../db/connection'
import type { Queryable } from '../../db/queryable'
import { withTransaction } from '../../db/transaction'
import { NativeOperationError, nativeReasons, sqlStateOf } from '../../security/native-error'
import { one, requireOwner } from '../catalog-writes/shared'
import type { StoreSettingsRecord } from './settings'

export const STORE_SETTINGS_SET_OPERATION = 'store.settings.set'

export const STORE_SETTINGS_WRITE_REASONS = nativeReasons('settings-invalid', 'settings-stale', 'settings-busy', 'settings-definer-missing')
const R = STORE_SETTINGS_WRITE_REASONS

/** The reviewed definer's refusals (096-store-settings.sql): fixed SQLSTATEs, no values. */
export const STORE_SETTINGS_DEFINER_STATES = Object.freeze({ invalid: 'DS001', authority: 'DS002', stale: 'DS005', unreadable: 'DS007' })

/** The table's CHECK constraints all start with this name (migration 20261120_120000_m8_store_settings). */
const CONSTRAINT_PREFIX = 'store_settings_'

/** The definer's signature, as `to_regprocedure` and the pins name it. */
export const STORE_SETTINGS_DEFINER_SIGNATURE = 'public.djs_store_settings_set(integer,text,integer,text,text,text,text,text)'
/** The same signature with its type names schema-qualified, for to_regprocedure(): a temporary domain
 * or a session search_path cannot make the lookup miss. */
export const STORE_SETTINGS_DEFINER_LOOKUP = 'public.djs_store_settings_set(integer,pg_catalog.text,integer,pg_catalog.text,pg_catalog.text,pg_catalog.text,pg_catalog.text,pg_catalog.text)'

/** Every statement this module sends: the definer's detection and the definer. Nothing else writes. */
export const STORE_SETTINGS_WRITE_SQL = Object.freeze({
  definerInstalled: `SELECT pg_catalog.to_regprocedure('${STORE_SETTINGS_DEFINER_LOOKUP}') IS NOT NULL AS installed`,
  byDefiner: 'SELECT public.djs_store_settings_set($1::integer, $2::text, $3::integer, $4::text, $5::text, $6::text, $7::text, $8::text) AS revision',
})
const S = STORE_SETTINGS_WRITE_SQL

/** The largest revision the integer column holds. */
const MAX_REVISION = 2_147_483_647

const isRevision = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= MAX_REVISION

const unreadable = (operation: string) => new NativeOperationError(operation, 'unreadable')

/** The saved record: the values that were sent, and the revision the database answered, which must be the next one. */
function saved(operation: string, values: StoreSettingsValues, expected: number, revision: unknown): StoreSettingsRecord {
  if (revision !== expected + 1) throw unreadable(operation)
  return { nameFr: values.nameFr, nameAr: values.nameAr, whatsapp: values.whatsapp, enquiryEmail: values.enquiryEmail, appointmentUrl: values.appointmentUrl, revision }
}

/** The constraint a server error names (an own data property of pg's DatabaseError); '' otherwise. */
function constraintName(error: unknown): string {
  if (typeof error !== 'object' || error === null) return ''
  const descriptor = Object.getOwnPropertyDescriptor(error, 'constraint')
  return descriptor && typeof descriptor.value === 'string' ? descriptor.value : ''
}

/** A capped lock wait, a constraint's refusal, or the definer's fixed refusals; anything else propagates (rolled back). */
function mapped(operation: string, error: unknown): unknown {
  if (error instanceof NativeOperationError) return error
  const state = sqlStateOf(error)
  const D = STORE_SETTINGS_DEFINER_STATES
  if (state === '55P03') return new NativeOperationError(operation, 'conflict', '55P03', R['settings-busy'])
  if (state === '23514' && constraintName(error).startsWith(CONSTRAINT_PREFIX)) return new NativeOperationError(operation, 'invalid', '23514', R['settings-invalid'])
  if (state === D.stale) return new NativeOperationError(operation, 'conflict', null, R['settings-stale'])
  if (state === D.authority) return new NativeOperationError(operation, 'forbidden')
  if (state === D.invalid) return new NativeOperationError(operation, 'invalid', null, R['settings-invalid'])
  if (state === D.unreadable) return unreadable(operation)
  return error
}

const valuesOf = (values: StoreSettingsValues) => [values.nameFr, values.nameAr, values.whatsapp, values.enquiryEmail, values.appointmentUrl]

/**
 * The restore fence at the Manager's external generation, the owner and the session are locked first (040's
 * runtime authority hold), before the definer. A revoked session is 'forbidden'; a closed fence or another generation
 * 'unavailable' (503): nothing is written.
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
 * Replaces the store settings for an authenticated active owner, if they are still at `expectedRevision`, through the
 * reviewed definer only. Answers the saved values with the new revision; refused ('conflict', 'settings-stale') when
 * another save came first, and ('unavailable', 'settings-definer-missing') where the definer is not installed.
 */
export async function setStoreSettingsNative(provider: ConnectionProvider, principal: OwnerPrincipal, values: unknown, expectedRevision: unknown, options: { readonly sessionId?: string; readonly generation?: number | null } = {}): Promise<StoreSettingsRecord> {
  const operation = STORE_SETTINGS_SET_OPERATION
  requireOwner(operation, principal)
  if (!isStoredStoreSettings(values) || !isRevision(expectedRevision)) throw new NativeOperationError(operation, 'invalid', null, R['settings-invalid'])
  return withTransaction(provider, operation, async (tx) => {
    const { installed } = await one(tx, operation, S.definerInstalled)
    if (typeof installed !== 'boolean') throw unreadable(operation)
    // No reviewed definer, no write: nothing else is sent.
    if (!installed) throw new NativeOperationError(operation, 'unavailable', null, R['settings-definer-missing'])
    // The definer checks the session row; without the session's id there is nothing to check: refused, nothing sent.
    if (typeof options.sessionId !== 'string' || !SESSION_ID_PATTERN.test(options.sessionId)) throw new NativeOperationError(operation, 'forbidden')
    await holdAuthority(tx, operation, principal, options.sessionId, options.generation)
    try {
      return saved(operation, values, expectedRevision, (await one(tx, operation, S.byDefiner, [principal.userId, options.sessionId, expectedRevision, ...valuesOf(values)])).revision)
    } catch (error) {
      throw mapped(operation, error)
    }
  })
}
