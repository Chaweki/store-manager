// Unit tests for the native filtered, sorted, paged product list.
// No database: a fake connection records what the module sends. The
// equivalence with the Manager list's Payload query on a real database is
// outside these unit tests.
import { describe, expect, it, vi } from 'vitest'

import { ownerPrincipalFrom, type OwnerPrincipal } from '@/server/auth/owner-principal'
import type { Queryable } from '@/server/db/queryable'
import { NativeOperationError } from '@/server/security/native-error'
import {
  PRODUCT_PAGE_OPERATION, PRODUCT_PAGE_ORDER, PRODUCT_PAGE_SORTS, PRODUCT_PAGE_SQL, readFilteredProductListNative, readProductPageNative,
  type ProductPageFilters, type ProductPageSort,
} from './product-page'

const owner = ownerPrincipalFrom({ collection: 'users', role: 'owner', active: true, id: 7 })!

function fakeDb(rows: unknown[] | (() => Promise<never>)) {
  const query = vi.fn(async (text: string, values?: unknown[]) => {
    void text; void values
    if (typeof rows === 'function') return rows()
    return { rows }
  })
  return { db: { query } as Queryable, query }
}

const columns = {
  stable_id: 'DEMO-CMS-0b0e0c5e-0000-4000-8000-000000000001', slug: 'bague-fictive', has_locale: true, name: 'Bague fictive', description: null,
  collection_id: 3, scene_id: 2, scene_order: '0', primary_media_id: null, images: '[]', price_minor: '120000', pricing_method: 'fixed',
  custom_price_minor: null, custom_price_reason: null, calculated_price_minor: null, calculated_activation_id: null, currency: 'USD',
  updated_at: '2026-11-13T09:00:00.250Z', created_at: '2026-11-12T08:30:00.000Z', status: 'draft',
}
const entry = (id: number, position: number, total: number) => ({ total_docs: total, position_text: String(position), position: String(position), id, ...columns })
const none = (total: number) => ({ total_docs: total, position_text: null, position: null, id: null })
const noFilters: ProductPageFilters = { q: null, collection: null, status: 'all' }
const options = (change: Record<string, unknown> = {}) => ({ locale: 'fr', sort: 'recent', filters: noFilters, limit: 25, page: 1, ...change }) as Parameters<typeof readProductPageNative>[2]

const WRITE_OR_LOCK = /\b(INSERT|UPDATE|DELETE|MERGE|TRUNCATE|CREATE|ALTER|DROP|GRANT|REVOKE|COPY|CALL|DO|LOCK|SET|FOR\s+UPDATE|FOR\s+SHARE)\b/i

describe('native Manager product list', () => {
  it('sends one read-only statement per sort, every filter value bound', async () => {
    for (const sort of PRODUCT_PAGE_SORTS) {
      const { db, query } = fakeDb([entry(41, 1, 1)])
      await readProductPageNative(db, owner, options({ locale: 'ar', sort, filters: { q: "o'r_%", collection: 3, status: 'draft' } }))
      expect(query).toHaveBeenCalledTimes(1)
      expect(query).toHaveBeenCalledWith(PRODUCT_PAGE_SQL[sort], ['ar', "o'r_%", 3, 'draft', 25, 1])
      const sql = PRODUCT_PAGE_SQL[sort]
      expect(sql).toMatch(/^WITH\s/)
      expect(sql).not.toMatch(WRITE_OR_LOCK)
      expect(sql).not.toMatch(/\b(hash|salt|reset_password|login_attempts|lock_until|users)\b/)
      expect(sql).not.toMatch(/\$\{|undefined|\[object|'(fr|ar)'/)
      expect(sql).toContain(`row_number() OVER (ORDER BY ${PRODUCT_PAGE_ORDER[sort]})`)
      for (const [, table] of sql.matchAll(/\b(?:FROM|JOIN)\s+([A-Za-z_.]+)/g)) expect(table).toMatch(/^(public\.[a-z_]+|matched|total|entries)$/)
      expect([...new Set([...sql.matchAll(/\$(\d+)/g)].map((match) => match[1]))].sort()).toEqual(['1', '2', '3', '4', '5', '6'])
      // The only literals are the fixed status names, the LIKE wildcards and SQL formats: no search text.
      expect([...new Set([...sql.matchAll(/'([^']*)'/g)].map((match) => match[1]))].sort()).toEqual(['', '%', '[]', 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"', 'all', 'altAr', 'altFr', 'draft', 'id', 'media', 'published'].sort())
      expect([...new Set([...sql.matchAll(/public\.(_?jewelry[a-z_]+)/g)].map((match) => match[1]))].sort()).toEqual(['_jewelry_products_v', '_jewelry_products_v_locales', '_jewelry_products_v_version_images', 'jewelry_products'])
    }
    expect(new Set(Object.values(PRODUCT_PAGE_SQL)).size).toBe(PRODUCT_PAGE_SORTS.length)
    expect(Object.isFrozen(PRODUCT_PAGE_SQL) && Object.isFrozen(PRODUCT_PAGE_ORDER)).toBe(true)
    // Payload's `productSort` columns (src/lib/manager-products.ts), then the version row's created_at descending, then its id.
    expect(PRODUCT_PAGE_ORDER).toEqual({
      recent: 'v.version_updated_at DESC, v.parent_id DESC, v.created_at DESC, v.id DESC', // ['-updatedAt', '-id']
      oldest: 'v.version_updated_at ASC, v.parent_id ASC, v.created_at DESC, v.id DESC', // ['updatedAt', 'id']
      name: 'l.version_name ASC, v.parent_id ASC, v.created_at DESC, v.id DESC', // ['name', 'id']
      'price-asc': 'v.version_price_minor ASC, v.parent_id ASC, v.created_at DESC, v.id DESC', // ['priceMinor', 'id']
      'price-desc': 'v.version_price_minor DESC, v.parent_id DESC, v.created_at DESC, v.id DESC', // ['-priceMinor', '-id']
      id: 'v.parent_id ASC, v.created_at DESC, v.id DESC', // ['id']
    })
  })

  it('binds absent filters as NULL and the complete list as one unbounded page', async () => {
    const { db, query } = fakeDb([none(0)])
    expect(await readProductPageNative(db, owner, options())).toStrictEqual({ docs: [], totalDocs: 0, totalPages: 0, page: 1, limit: 25 })
    expect(query).toHaveBeenLastCalledWith(PRODUCT_PAGE_SQL.recent, ['fr', null, null, 'all', 25, 1])
    expect(await readFilteredProductListNative(db, owner, { locale: 'fr', sort: 'id', filters: { q: 'bague', collection: null, status: 'published' } })).toEqual([])
    expect(query).toHaveBeenLastCalledWith(PRODUCT_PAGE_SQL.id, ['fr', 'bague', null, 'published', 2_147_483_647, 1])
  })

  it('refuses a missing, forged or non-owner principal before any statement', async () => {
    const { db, query } = fakeDb([entry(41, 1, 1)])
    for (const principal of [undefined, null, {}, { kind: 'owner', userId: 7 }, Object.freeze({ kind: 'owner', userId: 0 }), Object.freeze({ kind: 'editor', userId: 7 })]) {
      await expect(readProductPageNative(db, principal as unknown as OwnerPrincipal, options())).rejects.toMatchObject({ category: 'forbidden', operation: PRODUCT_PAGE_OPERATION })
      await expect(readFilteredProductListNative(db, principal as unknown as OwnerPrincipal, options())).rejects.toMatchObject({ category: 'forbidden' })
      // The principal is checked before the arguments.
      await expect(readProductPageNative(db, principal as unknown as OwnerPrincipal, null as never)).rejects.toMatchObject({ category: 'forbidden' })
    }
    expect(query).not.toHaveBeenCalled()
  })

  it('refuses an invalid sort, locale, filter, limit or page before any statement', async () => {
    const { db, query } = fakeDb([entry(41, 1, 1)])
    const invalid: Record<string, unknown>[] = [
      { sort: 'price' }, { sort: 'updated-desc' }, { sort: 'v.id DESC' }, { sort: '__proto__' }, { sort: 'constructor' }, { sort: null }, { sort: ['name'] },
      { locale: 'en' }, { locale: 'all' }, { locale: null }, { locale: "fr'--" },
      { filters: null }, { filters: 'bague' }, { filters: {} }, { filters: { ...noFilters, q: '' } }, { filters: { ...noFilters, q: 'x'.repeat(101) } },
      { filters: { ...noFilters, q: 'ba\0gue' } }, { filters: { ...noFilters, q: 7 } }, { filters: { ...noFilters, q: undefined } }, { filters: { ...noFilters, q: ['bague'] } },
      { filters: { ...noFilters, collection: 0 } }, { filters: { ...noFilters, collection: -3 } }, { filters: { ...noFilters, collection: 1.5 } }, { filters: { ...noFilters, collection: '3' } },
      { filters: { ...noFilters, collection: 2_147_483_648 } }, { filters: { ...noFilters, collection: undefined } }, { filters: { ...noFilters, collection: [3] } },
      { filters: { ...noFilters, status: 'archived' } }, { filters: { ...noFilters, status: 'ALL' } }, { filters: { ...noFilters, status: null } }, { filters: { q: null, collection: null } },
      { limit: 0 }, { limit: 101 }, { limit: -1 }, { limit: 2.5 }, { limit: '25' }, { limit: undefined }, { limit: Number.NaN }, { limit: 2_147_483_647 },
      { page: 0 }, { page: -1 }, { page: 1.5 }, { page: '1' }, { page: undefined }, { page: Number.MAX_SAFE_INTEGER + 1 },
    ]
    for (const change of invalid) {
      await expect(readProductPageNative(db, owner, options(change)), JSON.stringify(change)).rejects.toMatchObject({ category: 'invalid', sqlState: null, operation: PRODUCT_PAGE_OPERATION })
    }
    for (const value of [null, undefined, 'recent', 3]) await expect(readProductPageNative(db, owner, value as never)).rejects.toMatchObject({ category: 'invalid', sqlState: null })
    await expect(readFilteredProductListNative(db, owner, { locale: 'fr', sort: 'nope' as ProductPageSort, filters: noFilters })).rejects.toMatchObject({ category: 'invalid', sqlState: null })
    await expect(readFilteredProductListNative(db, owner, { locale: 'fr', sort: 'id', filters: { ...noFilters, q: '' } })).rejects.toMatchObject({ category: 'invalid', sqlState: null })
    expect(query).not.toHaveBeenCalled()
    // The longest search text and both ends of the limit are accepted.
    await readProductPageNative(db, owner, options({ filters: { ...noFilters, q: 'x'.repeat(100) }, limit: 1 }))
    await readProductPageNative(fakeDb([entry(41, 1, 1)]).db, owner, options({ limit: 100 }))
    expect(query).toHaveBeenCalledTimes(1)
  })

  it('reads each option and each filter once, so an accessor cannot change what is bound after the check', async () => {
    const shifting = (first: Record<string, unknown>, later: Record<string, unknown>) => {
      const reads: Record<string, number> = {}
      const target = {}
      for (const key of Object.keys(first)) Object.defineProperty(target, key, { enumerable: true, get: () => ((reads[key] = (reads[key] ?? 0) + 1) === 1 ? first[key] : later[key]) })
      return { target, reads }
    }
    // What a second read would give: a limit above the maximum, an unknown sort, an oversized search text.
    const filters = shifting({ q: 'bague', collection: 3, status: 'draft' }, { q: 'x'.repeat(5_000), collection: 'x', status: 'archived' })
    const paged = shifting({ locale: 'ar', sort: 'name', filters: filters.target, limit: 25, page: 1 }, { locale: 'zz', sort: { toString: () => 'constructor' }, filters: null, limit: 1_000_000, page: -5 })
    const { db, query } = fakeDb([entry(41, 1, 1)])
    expect((await readProductPageNative(db, owner, paged.target as never)).limit).toBe(25)
    expect(query).toHaveBeenCalledTimes(1)
    expect(query).toHaveBeenCalledWith(PRODUCT_PAGE_SQL.name, ['ar', 'bague', 3, 'draft', 25, 1])
    expect(paged.reads).toEqual({ locale: 1, sort: 1, filters: 1, limit: 1, page: 1 })
    expect(filters.reads).toEqual({ q: 1, collection: 1, status: 1 })
    // The complete list never reads a caller's limit or page.
    const listFilters = shifting({ q: null, collection: null, status: 'all' }, { q: 7, collection: -1, status: 'x' })
    const whole = shifting({ locale: 'fr', sort: 'id', filters: listFilters.target, limit: 5, page: 9 }, { locale: 'zz', sort: 'nope', filters: null, limit: 5, page: 9 })
    await readFilteredProductListNative(db, owner, whole.target as never)
    expect(query).toHaveBeenLastCalledWith(PRODUCT_PAGE_SQL.id, ['fr', null, null, 'all', 2_147_483_647, 1])
    expect(whole.reads).toEqual({ locale: 1, sort: 1, filters: 1 })
    expect(listFilters.reads).toEqual({ q: 1, collection: 1, status: 1 })
  })

  it('maps a page and its totals', async () => {
    const page = (rows: unknown[], limit: number, number: number) => readProductPageNative(fakeDb(rows).db, owner, options({ limit, page: number }))
    const first = await page([entry(41, 1, 3), entry(12, 2, 3)], 2, 1)
    expect(first).toMatchObject({ totalDocs: 3, totalPages: 2, page: 1, limit: 2 })
    expect(first.docs.map((product) => product.id)).toEqual([41, 12])
    expect(first.docs[0]).toMatchObject({ id: 41, name: 'Bague fictive', priceMinor: 120_000, _status: 'draft' })
    expect('position' in first.docs[0] || 'total_docs' in first.docs[0]).toBe(false)
    expect(await page([entry(7, 3, 3)], 2, 2)).toMatchObject({ totalDocs: 3, totalPages: 2, page: 2 })
    // A page past the end keeps the real totals.
    expect(await page([none(3)], 2, 5)).toStrictEqual({ docs: [], totalDocs: 3, totalPages: 2, page: 5, limit: 2 })
    expect((await readFilteredProductListNative(fakeDb([entry(41, 1, 2), entry(12, 2, 2)]).db, owner, { locale: 'fr', sort: 'id', filters: noFilters })).map((product) => product.id)).toEqual([41, 12])
  })

  it('refuses a page that does not agree with its own count or positions, or holds an unreadable row', async () => {
    const page = (rows: unknown[], limit = 25, number = 1) => readProductPageNative(fakeDb(rows).db, owner, options({ limit, page: number }))
    for (const rows of [
      [], // the statement always returns the count
      [{ ...entry(41, 1, 1), total_docs: '1' }], [{ ...entry(41, 1, 1), total_docs: -1 }], [{ ...entry(41, 1, 1), total_docs: 1.5 }],
      [entry(41, 1, 2)], // the count says two
      [entry(41, 1, 2), entry(12, 2, 3)],
      [entry(41, 2, 1)], [entry(41, 1, 2), entry(12, 3, 2)], [entry(12, 2, 2), entry(41, 1, 2)], // not consecutive positions from the offset
      [{ ...entry(41, 1, 1), position_text: 1 }],
      [none(2)], // rows are missing on page 1
      [entry(41, 1, 1), none(1)],
      [{ ...entry(41, 1, 1), id: null }], // a latest version whose product is gone
      [{ ...entry(41, 1, 1), id: '41' }], [{ ...entry(41, 1, 1), price_minor: '12.5' }], [{ ...entry(41, 1, 1), status: 'archived' }], [{ ...entry(41, 1, 1), images: '{}' }],
    ]) {
      await expect(page(rows), JSON.stringify(rows).slice(0, 100)).rejects.toMatchObject({ category: 'unreadable', operation: PRODUCT_PAGE_OPERATION })
    }
    await expect(page([entry(41, 1, 2), entry(12, 2, 2)], 1)).rejects.toMatchObject({ category: 'unreadable' })
    await expect(page([entry(41, 1, 3)], 2, 2)).rejects.toMatchObject({ category: 'unreadable' })
  })

  it('reports a driver failure without its message, SQL, values or cause, and no row content in an unreadable error', async () => {
    const marker = 'TEST05-PAGE-SECRET-MARKER'
    const driverError = Object.assign(new Error(`invalid input for "${marker}"`), { code: '22025', detail: marker, query: `SELECT '${marker}'`, parameters: [marker] })
    const failure = await readProductPageNative(fakeDb(() => Promise.reject(driverError)).db, owner, options({ filters: { ...noFilters, q: marker } })).catch((caught: unknown) => caught) as NativeOperationError
    expect(failure).toBeInstanceOf(NativeOperationError)
    expect(failure).toMatchObject({ category: 'unavailable', sqlState: '22025', message: 'catalog.product-page: unavailable' })
    expect(failure.cause).toBeUndefined()
    for (const text of [failure.message, String(failure), JSON.stringify(failure), failure.stack ?? '']) expect(text).not.toContain(marker)
    const unreadable = await readProductPageNative(fakeDb([{ ...entry(41, 1, 1), slug: marker, price_minor: marker }]).db, owner, options({ filters: { ...noFilters, q: marker } })).catch((caught: unknown) => caught) as NativeOperationError
    expect(unreadable).toMatchObject({ category: 'unreadable', sqlState: null, message: 'catalog.product-page: unreadable' })
    for (const text of [unreadable.message, JSON.stringify(unreadable), unreadable.stack ?? '']) expect(text).not.toContain(marker)
  })
})
