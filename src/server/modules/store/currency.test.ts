// Unit tests for the native store-currency reads. No database: a fake
// connection records what the module sends. The equivalence with Payload and
// with the public reader on a real database is outside these unit tests.
import { describe, expect, it, vi } from 'vitest'

import { currencyPrecision } from '@/domain/currency'
import { ownerPrincipalFrom, type OwnerPrincipal } from '@/server/auth/owner-principal'
import type { Queryable } from '@/server/db/queryable'
import { NativeOperationError } from '@/server/security/native-error'
import {
  readPublicStoreCurrencyNative, readStoreCurrencyForOwnerNative, readStoreCurrencyLockedForOwnerNative, STORE_CURRENCY_LOCK_OPERATION, STORE_CURRENCY_LOCK_SQL,
  STORE_CURRENCY_OWNER_OPERATION, STORE_CURRENCY_PUBLIC_OPERATION, STORE_CURRENCY_SQL, STORE_CURRENCY_VALUES, storeCurrencyFromRows,
} from './currency'

const owner = ownerPrincipalFrom({ collection: 'users', role: 'owner', active: true, id: 7 })!

function fakeDb(rows: unknown | (() => Promise<never>)) {
  const query = vi.fn(async (text: string, values?: unknown[]) => {
    void text; void values
    if (typeof rows === 'function') return (rows as () => Promise<never>)()
    return { rows } as { rows: unknown[] }
  })
  return { db: { query } as Queryable, query }
}

const reads = [
  { name: 'public', operation: STORE_CURRENCY_PUBLIC_OPERATION, read: (db: Queryable) => readPublicStoreCurrencyNative(db) },
  { name: 'owner', operation: STORE_CURRENCY_OWNER_OPERATION, read: (db: Queryable) => readStoreCurrencyForOwnerNative(db, owner) },
]

describe('native store currency', () => {
  it('is one read-only, schema-qualified statement with one bound value', () => {
    expect(STORE_CURRENCY_SQL).toMatch(/^SELECT\s/)
    expect(STORE_CURRENCY_SQL).not.toMatch(/\b(INSERT|UPDATE|DELETE|MERGE|TRUNCATE|CREATE|ALTER|DROP|GRANT|REVOKE|COPY|CALL|DO|LOCK|SET|FOR\s+UPDATE|FOR\s+SHARE)\b/i)
    expect(STORE_CURRENCY_SQL).not.toContain(';')
    expect(STORE_CURRENCY_SQL.match(/\b(?:FROM|JOIN)\s+\S+/g)).toEqual(['FROM public.store_currency'])
    expect(STORE_CURRENCY_SQL.match(/\$\d+/g)).toEqual(['$1'])
    expect(STORE_CURRENCY_SQL).toMatch(/currency::text AS currency/)
    expect(STORE_CURRENCY_SQL).toMatch(/ORDER BY c\.id\s+LIMIT \$1$/)
    expect(STORE_CURRENCY_VALUES).toEqual([2])
  })

  it.each(reads)('$name read: sends that statement once and returns the currency', async ({ read }) => {
    for (const currency of Object.keys(currencyPrecision)) {
      const { db, query } = fakeDb([{ id: 1, currency }])
      expect(await read(db)).toStrictEqual({ currency })
      expect(query).toHaveBeenCalledTimes(1)
      expect(query).toHaveBeenCalledWith(STORE_CURRENCY_SQL, [2])
    }
  })

  it('never hands the module\'s own value list to the driver', async () => {
    const { db, query } = fakeDb([{ id: 1, currency: 'EUR' }])
    await readPublicStoreCurrencyNative(db)
    expect(query.mock.calls[0][1]).not.toBe(STORE_CURRENCY_VALUES)
  })

  it('owner read: refuses a missing, forged or non-owner principal before any statement', async () => {
    const { db, query } = fakeDb([{ id: 1, currency: 'EUR' }])
    const refused = [
      undefined, null, {}, { kind: 'owner', userId: 7 }, // not issued by ownerPrincipalFrom (not frozen)
      Object.freeze({ kind: 'owner', userId: 0 }), Object.freeze({ kind: 'editor', userId: 7 }),
      ownerPrincipalFrom({ collection: 'users', role: 'owner', active: false, id: 7 }),
    ]
    for (const principal of refused) {
      const error = await readStoreCurrencyForOwnerNative(db, principal as unknown as OwnerPrincipal).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(NativeOperationError)
      expect(error).toMatchObject({ category: 'forbidden', operation: STORE_CURRENCY_OWNER_OPERATION, sqlState: null })
    }
    expect(query).not.toHaveBeenCalled()
  })

  it.each(reads)('$name read: an absent currency row is refused, never defaulted', async ({ read, operation }) => {
    const { db } = fakeDb([])
    await expect(read(db)).rejects.toMatchObject({ category: 'unreadable', operation, message: `${operation}: unreadable` })
  })

  it.each(reads)('$name read: refuses a broken singleton or an unauthorized code', async ({ read, operation }) => {
    const refused: unknown[] = [
      [{ id: 1, currency: 'EUR' }, { id: 2, currency: 'EUR' }], // a second row
      [{ id: 2, currency: 'EUR' }], // not the singleton's id
      [{ id: '1', currency: 'EUR' }], [{ currency: 'EUR' }],
      [{ id: 1, currency: 'GBP' }], [{ id: 1, currency: 'eur' }], [{ id: 1, currency: '' }], [{ id: 1, currency: null }], [{ id: 1 }],
      [{ id: 1, currency: 'toString' }], [{ id: 1, currency: ['EUR'] }],
      [null], ['EUR'], [[1, 'EUR']], null, undefined, 'EUR', { id: 1, currency: 'EUR' },
    ]
    for (const rows of refused) {
      const { db } = fakeDb(rows)
      await expect(read(db), JSON.stringify(rows)).rejects.toMatchObject({ category: 'unreadable', operation })
    }
  })

  it('maps rows without a connection, for the operation it is given', () => {
    expect(storeCurrencyFromRows([{ id: 1, currency: 'DZD' }], 'x')).toStrictEqual({ currency: 'DZD' })
    expect(() => storeCurrencyFromRows([], 'x')).toThrow(NativeOperationError)
  })

  it('refuses anything that is not a list of one row object with a NativeOperationError, never a TypeError', () => {
    for (const rows of [null, undefined, 'EUR', 7, {}, { id: 1, currency: 'EUR' }, [null], [undefined], ['EUR'], [7], [[1, 'EUR']]]) {
      const error = (() => { try { return storeCurrencyFromRows(rows, 'x') } catch (caught) { return caught } })()
      expect(error, JSON.stringify(rows)).toBeInstanceOf(NativeOperationError)
      expect(error).toMatchObject({ operation: 'x', category: 'unreadable' })
    }
  })

  it.each(reads)('$name read: reports a driver failure without its message, SQL, values or cause', async ({ read, operation }) => {
    const marker = 'TEST04-SYNTHETIC-SECRET-MARKER'
    const driverError = Object.assign(new Error(`permission denied for table store_currency "${marker}"`), { code: '42501', detail: marker, where: marker, table: 'store_currency', query: `SELECT '${marker}'`, parameters: [marker] })
    const { db } = fakeDb(() => Promise.reject(driverError))
    const error = await read(db).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(NativeOperationError)
    expect(error).toMatchObject({ category: 'unavailable', sqlState: '42501', message: `${operation}: unavailable` })
    const failure = error as NativeOperationError
    expect(failure.cause).toBeUndefined()
    for (const text of [failure.message, String(failure), JSON.stringify(failure), failure.stack ?? '']) {
      expect(text).not.toContain(marker)
      expect(text).not.toMatch(/store_currency|SELECT|permission/)
    }
  })

  it('keeps no SQLSTATE that is not exactly five characters', async () => {
    for (const code of ['not-a-code', '4250', '42501;', 42501, undefined]) {
      const { db } = fakeDb(() => Promise.reject(Object.assign(new Error('x'), { code })))
      await expect(readPublicStoreCurrencyNative(db)).rejects.toMatchObject({ category: 'unavailable', sqlState: null })
    }
  })

  it('does not copy row contents into an unreadable error', async () => {
    const marker = 'TEST04-ROW-MARKER'
    const { db } = fakeDb([{ id: 1, currency: marker }])
    const error = await readPublicStoreCurrencyNative(db).catch((caught: unknown) => caught) as NativeOperationError
    expect(error).toMatchObject({ category: 'unreadable' })
    for (const text of [error.message, JSON.stringify(error), error.stack ?? '']) expect(text).not.toContain(marker)
  })
})

describe('native store-currency lock (owner)', () => {
  // The former `storeCurrencyLocked`, plus the calculated amounts the guard counts since
  // migration 20261106_193035: the page is locked exactly when `djs_currency_guard` refuses a change.
  const FORMER_SQL = 'SELECT EXISTS (SELECT 1 FROM public.jewelry_products WHERE price_minor IS NOT NULL OR custom_price_minor IS NOT NULL OR calculated_price_minor IS NOT NULL) OR EXISTS (SELECT 1 FROM public._jewelry_products_v WHERE version_price_minor IS NOT NULL OR version_custom_price_minor IS NOT NULL OR version_calculated_price_minor IS NOT NULL) AS locked'

  it('is the former read-only statement with the calculated amounts, with no bound value', () => {
    expect(STORE_CURRENCY_LOCK_SQL.replace(/\s+/g, ' ')).toBe(FORMER_SQL)
    expect(STORE_CURRENCY_LOCK_SQL).not.toMatch(/\b(INSERT|UPDATE|DELETE|MERGE|TRUNCATE|CREATE|ALTER|DROP|GRANT|REVOKE|COPY|CALL|DO|LOCK|SET|FOR\s+UPDATE|FOR\s+SHARE)\b/i)
    expect(STORE_CURRENCY_LOCK_SQL).not.toContain(';')
    expect(STORE_CURRENCY_LOCK_SQL).not.toMatch(/\$\d/)
    expect(STORE_CURRENCY_LOCK_SQL.match(/\bFROM\s+\S+/g)).toEqual(['FROM public.jewelry_products', 'FROM public._jewelry_products_v'])
  })

  it('sends its statement once, without a value list, and returns the boolean', async () => {
    for (const locked of [true, false]) {
      const { db, query } = fakeDb([{ locked }])
      expect(await readStoreCurrencyLockedForOwnerNative(db, owner)).toBe(locked)
      expect(query).toHaveBeenCalledTimes(1)
      expect(query).toHaveBeenCalledWith(STORE_CURRENCY_LOCK_SQL)
    }
  })

  it('refuses a missing, forged or non-owner principal before any statement', async () => {
    const { db, query } = fakeDb([{ locked: true }])
    for (const principal of [undefined, null, {}, { kind: 'owner', userId: 7 }, Object.freeze({ kind: 'editor', userId: 7 }), ownerPrincipalFrom({ collection: 'users', role: 'owner', active: false, id: 7 })]) {
      await expect(readStoreCurrencyLockedForOwnerNative(db, principal as unknown as OwnerPrincipal)).rejects.toMatchObject({ category: 'forbidden', operation: STORE_CURRENCY_LOCK_OPERATION, sqlState: null })
    }
    expect(query).not.toHaveBeenCalled()
  })

  it('refuses a result that is not exactly one row holding a boolean', async () => {
    for (const rows of [[], [{ locked: true }, { locked: true }], [{ locked: 't' }], [{ locked: 1 }], [{ locked: null }], [{}], [null], null, undefined, 'rows', { locked: true }]) {
      await expect(readStoreCurrencyLockedForOwnerNative(fakeDb(rows).db, owner), JSON.stringify(rows)).rejects.toMatchObject({ category: 'unreadable', operation: STORE_CURRENCY_LOCK_OPERATION })
    }
  })

  it('reports a driver failure without its message, SQL or cause', async () => {
    const marker = 'TEST11-SYNTHETIC-SECRET-MARKER'
    const driverError = Object.assign(new Error(`permission denied for table _jewelry_products_v "${marker}"`), { code: '42501', detail: marker, query: `SELECT '${marker}'` })
    const error = await readStoreCurrencyLockedForOwnerNative(fakeDb(() => Promise.reject(driverError)).db, owner).catch((caught: unknown) => caught) as NativeOperationError
    expect(error).toBeInstanceOf(NativeOperationError)
    expect(error).toMatchObject({ category: 'unavailable', sqlState: '42501', message: `${STORE_CURRENCY_LOCK_OPERATION}: unavailable` })
    expect(error.cause).toBeUndefined()
    for (const text of [error.message, String(error), JSON.stringify(error), error.stack ?? '']) {
      expect(text).not.toContain(marker)
      expect(text).not.toMatch(/jewelry_products|SELECT|permission/)
    }
  })
})
