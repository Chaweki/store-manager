// Native reads of the store currency, without Payload.
//
// The owner read serves the Manager's pages through src/cms/native-reads.ts; the
// public read stays unwired. Two reads share one statement:
//
// - `readPublicStoreCurrencyNative` is the successor of the currency statement
//   of the public reader (`readPublicCatalog` in src/cms/storefront-reader.ts:
//   `SELECT currency FROM public.store_currency ORDER BY id LIMIT 1`) and of
//   the public catalogue's `findGlobal({ slug: 'store-currency', overrideAccess: true })`
//   (src/cms/catalog.ts). It takes no principal and runs under a read-only role.
// - `readStoreCurrencyForOwnerNative` is the successor of the five Manager
//   pages' `findGlobal({ slug: 'store-currency', overrideAccess: false, user })`
//   (the global's `read: isOwner`). It takes an owner principal and re-checks it
//   before any statement.
//
// Every one of those consumers uses a single field, `currency`. That is the
// record. What they do with a value that is not an authorized code differs:
// - the public catalogue, the currency page and the product editor throw;
// - the pricing page and the settings page report the currency as unavailable;
// - the calculated-price page does not check: it passes
//   `String(setting.currency)` on to its components.
// The native reads check for all of them: the record's `currency` is always an
// authorized code (src/domain/currency), or the read throws.
//
// The table is a singleton: `store_currency_singleton CHECK (id = 1)` on a
// primary key, and a trigger refuses its deletion. The statement asks for up
// to two rows so that a broken singleton is detected instead of hidden:
// - exactly one row with id 1 and an authorized code is the store currency;
// - an absent row, a second row, another id or another code refuses the result
//   (`unreadable`). The currency is never guessed.
//
// An absent row is where the native reads diverge from Payload, for the public
// read and for the owner read alike:
// - the public reader returns no currency and `loadCatalog` throws "Store
//   currency is unavailable": the native public read fails closed the same way;
// - Payload's `findGlobal` fills the field's default value ('EUR') for a global
//   that has no row. Today the public catalogue's Payload path and all five
//   Manager pages therefore receive 'EUR' and render; with the native owner
//   read they would get `unreadable` instead. A later switch has to map that
//   failure for each page. The trigger makes the case unreachable in a
//   migrated database.
//
// Other differences from the existing reads, all stricter: the enum is cast to
// text; the row id is checked; only `id` and `currency` are read (Payload also
// loads both timestamps).

import { isCurrencyCode, type CurrencyCode } from '../../../domain/currency'
import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { requireOwner, rowObject, selectRows, unreadable } from './shared'

export const STORE_CURRENCY_PUBLIC_OPERATION = 'store.currency.public'
export const STORE_CURRENCY_OWNER_OPERATION = 'store.currency.owner'

export const STORE_CURRENCY_SQL = `SELECT c.id,
  c.currency::text AS currency
FROM public.store_currency c
ORDER BY c.id
LIMIT $1`

/** The one bound value: two rows are enough to tell a singleton from a broken one. */
export const STORE_CURRENCY_VALUES: readonly [number] = [2]

/** The only id the table's CHECK constraint allows. */
export const STORE_CURRENCY_ROW_ID = 1

export type StoreCurrencyRecord = { readonly currency: CurrencyCode }

/** Maps the rows of STORE_CURRENCY_SQL to the store currency, or throws a NativeOperationError. */
export function storeCurrencyFromRows(rows: unknown, operation: string): StoreCurrencyRecord {
  if (!Array.isArray(rows) || rows.length !== 1) throw unreadable(operation)
  const { id, currency } = rowObject(rows[0], operation)
  if (id !== STORE_CURRENCY_ROW_ID || !isCurrencyCode(currency)) throw unreadable(operation)
  return { currency }
}

/** The store currency for the public catalogue. No principal: the data is public. */
export async function readPublicStoreCurrencyNative(db: Queryable): Promise<StoreCurrencyRecord> {
  return storeCurrencyFromRows(await selectRows(db, STORE_CURRENCY_PUBLIC_OPERATION, STORE_CURRENCY_SQL, STORE_CURRENCY_VALUES), STORE_CURRENCY_PUBLIC_OPERATION)
}

/** The store currency for a Manager page, for an authenticated active owner only. */
export async function readStoreCurrencyForOwnerNative(db: Queryable, principal: OwnerPrincipal): Promise<StoreCurrencyRecord> {
  requireOwner(STORE_CURRENCY_OWNER_OPERATION, principal)
  return storeCurrencyFromRows(await selectRows(db, STORE_CURRENCY_OWNER_OPERATION, STORE_CURRENCY_SQL, STORE_CURRENCY_VALUES), STORE_CURRENCY_OWNER_OPERATION)
}

// Whether the store currency is locked, for the currency page.
//
// The successor of the former `storeCurrencyLocked`, which sent this same
// statement through Payload's drizzle handle on Payload's
// pool. It is an informative snapshot for the page: the store-currency database
// guard (`djs_currency_guard`, which refuses a change while any price exists)
// stays authoritative at write time. Differences, both stricter: an owner
// principal is required and re-checked before the statement (the former helper
// took none; its page already required the owner's session), and a result other
// than one row holding a boolean refuses the read (`unreadable`), where the
// former helper threw a plain error.
//
// The statement also counts calculated amounts
// (`calculated_price_minor`, `version_calculated_price_minor`), as the guard does
// since migration 20261106_193035, so the page no longer offers a change the
// database refuses.

export const STORE_CURRENCY_LOCK_OPERATION = 'store.currency.lock'

/** True when any product row or product version holds a fixed, custom or calculated price. Read-only; no value is bound. */
export const STORE_CURRENCY_LOCK_SQL = `SELECT EXISTS (SELECT 1 FROM public.jewelry_products WHERE price_minor IS NOT NULL OR custom_price_minor IS NOT NULL OR calculated_price_minor IS NOT NULL)
  OR EXISTS (SELECT 1 FROM public._jewelry_products_v WHERE version_price_minor IS NOT NULL OR version_custom_price_minor IS NOT NULL OR version_calculated_price_minor IS NOT NULL) AS locked`

/** Whether a price exists that the store-currency guard protects (the currency page's "locked" state), for an authenticated active owner only. */
export async function readStoreCurrencyLockedForOwnerNative(db: Queryable, principal: OwnerPrincipal): Promise<boolean> {
  requireOwner(STORE_CURRENCY_LOCK_OPERATION, principal)
  const rows = await selectRows(db, STORE_CURRENCY_LOCK_OPERATION, STORE_CURRENCY_LOCK_SQL)
  const locked = rows.length === 1 ? rows[0].locked : undefined
  if (typeof locked !== 'boolean') throw unreadable(STORE_CURRENCY_LOCK_OPERATION)
  return locked
}
