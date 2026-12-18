// Native reads of the store settings.
//
// The table is the singleton of migration 20261120_120000_m8_store_settings (`store_settings_singleton CHECK (id = 1)`
// on a primary key), read the way the store currency is read (currency.ts):
// - `readStoreSettingsForOwnerNative` serves the Manager's « Paramètres ». It takes an owner principal and
//   re-checks it before any statement.
// - `readPublicStoreSettingsNative` serves the public catalogue and takes no principal: every value is public
//   storefront information (read under the storefront's read-only login).
// One statement asks for up to two rows, so that a broken singleton is detected instead of hidden: exactly one row,
// with id 1, a positive revision and values that meet the table's CHECK constraints
// (src/domain/store-settings.ts `isStoredStoreSettings`), is the record; anything else refuses the result
// (`unreadable`). A value is never guessed, and no default stands in for a missing row: the callers fail closed, as
// the store currency's do.

import { isStoredStoreSettings, type StoreSettingsValues } from '../../../domain/store-settings'
import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { requireOwner, rowObject, selectRows, unreadable } from './shared'

export const STORE_SETTINGS_PUBLIC_OPERATION = 'store.settings.public'
export const STORE_SETTINGS_OWNER_OPERATION = 'store.settings.owner'

export const STORE_SETTINGS_SQL = `SELECT s.id, s.name_fr, s.name_ar, s.whatsapp, s.enquiry_email, s.appointment_url, s.revision
FROM public.store_settings s
ORDER BY s.id
LIMIT $1`

/** The one bound value: two rows are enough to tell a singleton from a broken one. */
export const STORE_SETTINGS_VALUES: readonly [number] = [2]

/** The only id the table's CHECK constraint allows. */
export const STORE_SETTINGS_ROW_ID = 1

/** The largest revision the integer column holds. */
const MAX_REVISION = 2_147_483_647

/** The five values and the revision a save must present to replace them. */
export type StoreSettingsRecord = StoreSettingsValues & { readonly revision: number }

/** Maps the rows of STORE_SETTINGS_SQL to the store settings, or throws a NativeOperationError. */
export function storeSettingsFromRows(rows: unknown, operation: string): StoreSettingsRecord {
  if (!Array.isArray(rows) || rows.length !== 1) throw unreadable(operation)
  const row = rowObject(rows[0], operation)
  const values = { nameFr: row.name_fr, nameAr: row.name_ar, whatsapp: row.whatsapp, enquiryEmail: row.enquiry_email, appointmentUrl: row.appointment_url }
  const { revision } = row
  if (row.id !== STORE_SETTINGS_ROW_ID || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1 || revision > MAX_REVISION) throw unreadable(operation)
  if (!isStoredStoreSettings(values)) throw unreadable(operation)
  return { ...values, revision }
}

/** The store settings for the public catalogue. No principal: the values are public. */
export async function readPublicStoreSettingsNative(db: Queryable): Promise<StoreSettingsRecord> {
  return storeSettingsFromRows(await selectRows(db, STORE_SETTINGS_PUBLIC_OPERATION, STORE_SETTINGS_SQL, STORE_SETTINGS_VALUES), STORE_SETTINGS_PUBLIC_OPERATION)
}

/** The store settings for the Manager, for an authenticated active owner only. */
export async function readStoreSettingsForOwnerNative(db: Queryable, principal: OwnerPrincipal): Promise<StoreSettingsRecord> {
  requireOwner(STORE_SETTINGS_OWNER_OPERATION, principal)
  return storeSettingsFromRows(await selectRows(db, STORE_SETTINGS_OWNER_OPERATION, STORE_SETTINGS_SQL, STORE_SETTINGS_VALUES), STORE_SETTINGS_OWNER_OPERATION)
}
