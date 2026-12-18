// Unit tests for the native product reads (latest draft, main row, version
// history). No database: a fake connection records what each module sends. The
// equivalence with the Payload reads on a real database is outside these unit
// tests.
import { describe, expect, it, vi } from 'vitest'

import { ownerPrincipalFrom, type OwnerPrincipal } from '@/server/auth/owner-principal'
import type { Queryable } from '@/server/db/queryable'
import { NativeOperationError } from '@/server/security/native-error'
import { PRODUCT_DRAFT_OPERATION, PRODUCT_DRAFT_SQL, readProductDraftNative } from './product-draft'
import { PRODUCT_PUBLISHED_OPERATION, PRODUCT_PUBLISHED_SQL, readProductPublishedNative } from './product-published'
import {
  PRODUCT_PUBLISHED_VERSION_OPERATION, PRODUCT_PUBLISHED_VERSION_SQL, PRODUCT_VERSIONS_OPERATION, PRODUCT_VERSIONS_SQL, productVersionFromRow, readProductHasPublishedVersionNative,
  readProductVersionsNative,
} from './product-versions'
import { MAIN_PRODUCT_COLUMNS, VERSION_PRODUCT_COLUMNS, productFieldsFromRow, sceneOrderFromText, type CatalogLocale } from './shared'

const owner = ownerPrincipalFrom({ collection: 'users', role: 'owner', active: true, id: 7 })!

function fakeDb(rows: unknown[] | (() => Promise<never>)) {
  const query = vi.fn(async (text: string, values?: unknown[]) => {
    void text; void values
    if (typeof rows === 'function') return rows()
    return { rows }
  })
  return { db: { query } as Queryable, query }
}

// A fictional row, in the aliases every product statement of this folder returns.
const images = JSON.stringify([
  { id: '66f0a1b2c3d4e5f601020304', media: 12, altFr: 'Photo fictive', altAr: 'صورة خيالية' },
  { id: '66f0a1b2c3d4e5f601020305', media: 11, altFr: null, altAr: null },
])
const columns = {
  stable_id: 'DEMO-CMS-0b0e0c5e-0000-4000-8000-000000000001', slug: 'bague-fictive', has_locale: true, name: 'Bague fictive', description: 'Texte fictif.',
  collection_id: 3, scene_id: 2, scene_order: '4', primary_media_id: 12, images, price_minor: '120000', pricing_method: 'custom',
  custom_price_minor: '95000', custom_price_reason: 'Remise fictive', calculated_price_minor: null, calculated_activation_id: null, currency: 'USD',
  updated_at: '2026-11-13T09:00:00.250Z', created_at: '2026-11-12T08:30:00.000Z', status: 'draft',
}
const fields = {
  stableId: columns.stable_id, slug: 'bague-fictive', name: 'Bague fictive', description: 'Texte fictif.', collection: 3, scene: 2, sceneOrder: 4, primaryMedia: 12,
  images: [{ id: '66f0a1b2c3d4e5f601020304', media: 12, altFr: 'Photo fictive', altAr: 'صورة خيالية' }, { id: '66f0a1b2c3d4e5f601020305', media: 11, altFr: null, altAr: null }],
  priceMinor: 120_000, pricingMethod: 'custom', customPriceMinor: 95_000, customPriceReason: 'Remise fictive', calculatedPriceMinor: null, calculatedActivation: null,
  currency: 'USD', updatedAt: '2026-11-13T09:00:00.250Z', createdAt: '2026-11-12T08:30:00.000Z', _status: 'draft',
}
const productRow = { id: 41, ...columns }
const versionRow = { total_docs: 2, version_id: 90, parent_id: 41, row_created_at: '2026-11-13T09:00:00.251Z', row_updated_at: '2026-11-13T09:00:00.251Z', snapshot: null, published_locale: null, latest: true, ...columns }
const olderVersionRow = { ...versionRow, version_id: 88, latest: false, status: 'published', row_created_at: '2026-11-12T08:30:00.010Z', row_updated_at: '2026-11-12T08:30:00.010Z' }

const reads = [
  { name: 'latest draft', operation: PRODUCT_DRAFT_OPERATION, sql: PRODUCT_DRAFT_SQL, row: productRow, run: (db: Queryable, principal: OwnerPrincipal, id: unknown = 41, locale: unknown = 'fr') => readProductDraftNative(db, principal, id as number, locale as CatalogLocale) },
  { name: 'main row', operation: PRODUCT_PUBLISHED_OPERATION, sql: PRODUCT_PUBLISHED_SQL, row: productRow, run: (db: Queryable, principal: OwnerPrincipal, id: unknown = 41, locale: unknown = 'fr') => readProductPublishedNative(db, principal, id as number, locale as CatalogLocale) },
  { name: 'version history', operation: PRODUCT_VERSIONS_OPERATION, sql: PRODUCT_VERSIONS_SQL, row: { ...versionRow, total_docs: 1 }, run: (db: Queryable, principal: OwnerPrincipal, id: unknown = 41, locale: unknown = 'fr') => readProductVersionsNative(db, principal, id as number, { limit: 25, page: 1, locale: locale as CatalogLocale }) },
] as const

const WRITE_OR_LOCK = /\b(INSERT|UPDATE|DELETE|MERGE|TRUNCATE|CREATE|ALTER|DROP|GRANT|REVOKE|COPY|CALL|DO|LOCK|SET|FOR\s+UPDATE|FOR\s+SHARE)\b/i

describe('native product reads', () => {
  it('each sends exactly one read-only, schema-qualified statement whose every value is bound', async () => {
    for (const read of reads) {
      const { db, query } = fakeDb([read.row])
      await read.run(db, owner, 41, 'ar')
      expect(query, read.name).toHaveBeenCalledTimes(1)
      const [text, values] = query.mock.calls[0]
      expect(text).toBe(read.sql)
      expect(values).toEqual(read.operation === PRODUCT_VERSIONS_OPERATION ? [41, 'ar', 25, 1] : [41, 'ar'])
      expect(read.sql).toMatch(/^(SELECT|WITH)\s/)
      expect(read.sql.replace(/\bSET NULL\b/g, '')).not.toMatch(WRITE_OR_LOCK)
      expect(read.sql).not.toMatch(/\b(hash|salt|reset_password|login_attempts|lock_until|users)\b/)
      // No unqualified table, no template residue, no inlined argument.
      for (const [, table] of read.sql.matchAll(/\b(?:FROM|JOIN)\s+([A-Za-z_.]+)/g)) expect(table, read.name).toMatch(/^(public\.[a-z_]+|main|chosen|total|entries)$/)
      expect(read.sql).not.toMatch(/\$\{|undefined|\[object/)
      expect(read.sql).not.toMatch(/'(fr|ar)'|\b41\b/)
      const parameters = [...new Set([...read.sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1])))].sort()
      expect(parameters).toEqual(read.operation === PRODUCT_VERSIONS_OPERATION ? [1, 2, 3, 4] : [1, 2])
    }
    // The only tables read: main rows for the main read, version rows for the history, both for the draft.
    const tables = (sql: string) => [...new Set([...sql.matchAll(/public\.(_?jewelry[a-z_]+)/g)].map((match) => match[1]))].sort()
    expect(tables(PRODUCT_PUBLISHED_SQL)).toEqual(['jewelry_products', 'jewelry_products_images', 'jewelry_products_locales'])
    expect(tables(PRODUCT_VERSIONS_SQL)).toEqual(['_jewelry_products_v', '_jewelry_products_v_locales', '_jewelry_products_v_version_images'])
    expect(tables(PRODUCT_DRAFT_SQL)).toEqual(['_jewelry_products_v', '_jewelry_products_v_locales', '_jewelry_products_v_version_images', 'jewelry_products', 'jewelry_products_images', 'jewelry_products_locales'])
    expect(MAIN_PRODUCT_COLUMNS).not.toMatch(/_jewelry_products_v/)
    expect(VERSION_PRODUCT_COLUMNS).not.toMatch(/public\.jewelry_products\b/)
  })

  it('refuses a missing, forged or non-owner principal before any statement', async () => {
    const refused = [
      undefined, null, {}, { kind: 'owner', userId: 7 }, // not issued by ownerPrincipalFrom (not frozen)
      Object.freeze({ kind: 'owner', userId: 0 }), Object.freeze({ kind: 'editor', userId: 7 }),
    ]
    for (const read of reads) {
      const { db, query } = fakeDb([read.row])
      for (const principal of refused) {
        await expect(read.run(db, principal as unknown as OwnerPrincipal)).rejects.toMatchObject({ category: 'forbidden', operation: read.operation })
      }
      expect(query).not.toHaveBeenCalled()
    }
  })

  it('refuses an invalid id or locale before any statement', async () => {
    for (const read of reads) {
      const { db, query } = fakeDb([read.row])
      for (const id of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648, '41', null, {}, [41], 41n]) {
        await expect(read.run(db, owner, id), `${read.name} id ${String(id)}`).rejects.toMatchObject({ category: 'invalid', sqlState: null, operation: read.operation })
      }
      for (const locale of ['en', 'FR', 'all', '', ' fr', "fr'; DROP TABLE users; --", null, 1, ['fr'], { toString: () => 'fr' }]) {
        await expect(read.run(db, owner, 41, locale), `${read.name} locale ${String(locale)}`).rejects.toMatchObject({ category: 'invalid', sqlState: null, operation: read.operation })
      }
      expect(query).not.toHaveBeenCalled()
    }
    const { db, query } = fakeDb([productRow])
    await expect(readProductDraftNative(db, owner, undefined as never, 'fr')).rejects.toMatchObject({ category: 'invalid', sqlState: null })
    await expect(readProductDraftNative(db, owner, 41, undefined as never)).rejects.toMatchObject({ category: 'invalid', sqlState: null })
    await expect(readProductPublishedNative(db, owner, undefined as never, 'fr')).rejects.toMatchObject({ category: 'invalid', sqlState: null })
    await expect(readProductPublishedNative(db, owner, 41, undefined as never)).rejects.toMatchObject({ category: 'invalid', sqlState: null })
    await expect(readProductVersionsNative(db, owner, undefined as never, { limit: 25, page: 1 })).rejects.toMatchObject({ category: 'invalid', sqlState: null })
    expect(query).not.toHaveBeenCalled()
  })

  it('refuses an invalid limit or page of the version history before any statement', async () => {
    const { db, query } = fakeDb([versionRow])
    for (const options of [
      { limit: 0, page: 1 }, { limit: 101, page: 1 }, { limit: -1, page: 1 }, { limit: 2.5, page: 1 }, { limit: Number.NaN, page: 1 }, { limit: '25', page: 1 },
      { limit: 25, page: 0 }, { limit: 25, page: -3 }, { limit: 25, page: 1.5 }, { limit: 25, page: Number.MAX_SAFE_INTEGER + 1 }, { limit: 25, page: '2' }, { limit: 25 }, { page: 1 }, null, undefined,
    ]) {
      await expect(readProductVersionsNative(db, owner, 41, options as never)).rejects.toMatchObject({ category: 'invalid', sqlState: null })
    }
    expect(query).not.toHaveBeenCalled()
    // Each option is read once: an accessor that answers differently afterwards cannot change what is bound.
    const reads: Record<string, number> = {}
    const first: Record<string, unknown> = { limit: 2, page: 1, locale: 'ar' }
    const later: Record<string, unknown> = { limit: 1_000_000, page: -1, locale: "ar'; DROP TABLE users; --" }
    const shifting = {}
    for (const key of Object.keys(first)) Object.defineProperty(shifting, key, { enumerable: true, get: () => ((reads[key] = (reads[key] ?? 0) + 1) === 1 ? first[key] : later[key]) })
    await readProductVersionsNative(db, owner, 41, shifting as never).catch(() => undefined)
    expect(query).toHaveBeenLastCalledWith(PRODUCT_VERSIONS_SQL, [41, 'ar', 2, 1])
    expect(reads).toEqual({ limit: 1, page: 1, locale: 1 })
    // Without a locale the history reads the default one, as the Manager's call does.
    await readProductVersionsNative(db, owner, 41, { limit: 2, page: 1 }).catch(() => undefined)
    expect(query).toHaveBeenLastCalledWith(PRODUCT_VERSIONS_SQL, [41, 'fr', 2, 1])
  })

  it('maps a product row to the document Payload returns at depth 0', async () => {
    for (const read of [reads[0], reads[1]]) {
      const { db } = fakeDb([productRow])
      expect(await read.run(db, owner)).toStrictEqual({ id: 41, ...fields })
      expect(await read.run(fakeDb([]).db, owner)).toBeNull()
    }
  })

  it('keeps a missing locale row apart from an empty one', () => {
    const missing = productFieldsFromRow({ ...columns, has_locale: false, name: null, description: null })!
    expect(missing.name).toBeUndefined()
    expect(missing.description).toBeUndefined()
    expect('name' in missing && 'description' in missing).toBe(true)
    const empty = productFieldsFromRow({ ...columns, has_locale: true, name: null, description: null })!
    expect([empty.name, empty.description]).toEqual([null, null])
    const partial = productFieldsFromRow({ ...columns, name: 'خاتم خيالي', description: null })!
    expect([partial.name, partial.description]).toEqual(['خاتم خيالي', null])
  })

  it('reads amounts exactly, without floats', () => {
    const read = (change: Record<string, unknown>) => productFieldsFromRow({ ...columns, ...change })
    expect(read({ price_minor: '9007199254740991' })!.priceMinor).toBe(Number.MAX_SAFE_INTEGER)
    expect(read({ price_minor: '1', custom_price_minor: '1.000', scene_order: '0' })).toMatchObject({ priceMinor: 1, customPriceMinor: 1, sceneOrder: 0 })
    expect(read({ pricing_method: 'calculated', calculated_price_minor: '254321', calculated_activation_id: 5 })).toMatchObject({ pricingMethod: 'calculated', calculatedPriceMinor: 254_321, calculatedActivation: 5 })
    expect(read({ price_minor: null, custom_price_minor: null, scene_order: null, pricing_method: null, currency: null, status: null, updated_at: null, created_at: null }))
      .toMatchObject({ priceMinor: null, customPriceMinor: null, sceneOrder: null, pricingMethod: null, currency: null, _status: null, updatedAt: null, createdAt: null })
    for (const amount of ['9007199254740992', '12345678901234567890', '1.5', '0.1', '1e3', '-5', '0', '', ' 12', '12 ', '0x10', '012', 'NaN', 120000, 1.5]) {
      expect(read({ price_minor: amount }), `price ${String(amount)}`).toBeNull()
      expect(read({ custom_price_minor: amount }), `custom ${String(amount)}`).toBeNull()
      expect(read({ calculated_price_minor: amount }), `calculated ${String(amount)}`).toBeNull()
    }
    // Money is never fractional, whatever the scene order accepts.
    for (const amount of ['0.5', '2.25', '-1']) expect(read({ price_minor: amount }), `price ${amount}`).toBeNull()
  })

  it('reads the scene order as exactly the number Payload returns, for any plain decimal and the three special values', () => {
    // An ordering weight in a plain numeric column: Payload's adapter returns Number() of the stored text,
    // which is Number.parseFloat of it for every form accepted here.
    const smallestDouble = `0.${(5n ** 1074n).toString().padStart(1074, '0')}` // the full decimal expansion of 5e-324
    for (const stored of [
      '0', '4', '0.5', '2.25', '10.0', '0.50', '123456.789', '0.1', '0.0000001', '-1', '-1.5', '-0.25',
      '9007199254740991', '9007199254740992', '100000000000000000000', '0.1000000000000000055511151231257827',
      // Values Payload itself writes and reads back: a power of two as PostgreSQL stores it, 1e21, 1e-101, the smallest double.
      '0.00000000000005684341886080802', '1000000000000000000000', `0.${'0'.repeat(100)}1`, smallestDouble,
      // More digits than a double carries: like Payload, the nearest double (two stored decimals may give one number).
      '9007199254740993', '12345678901234567890', '0.12345678901234567890123', '0.30000000000000001', '1125899906842624.3', '1125899906842624.2',
      // Forms PostgreSQL does not print for a numeric, read as parseFloat reads them, a negative zero included.
      '01', '00.5', '-0', '-0.0', `-0.${'0'.repeat(400)}1`,
      // The special values a numeric holds, which Payload's own draft saves can store, and decimals too large
      // for a double: Payload returns NaN or an infinity, and so does this read (toBe treats NaN as NaN).
      'NaN', 'Infinity', '-Infinity', '9'.repeat(400), `-${'9'.repeat(400)}`,
    ]) {
      // toBe is Object.is: -0 and +0 are told apart.
      expect(sceneOrderFromText(stored), stored.slice(0, 40)).toBe(Number.parseFloat(stored))
      expect(productFieldsFromRow({ ...columns, scene_order: stored })!.sceneOrder, stored.slice(0, 40)).toBe(Number.parseFloat(stored))
    }
    expect(sceneOrderFromText('0.5')).toBe(0.5)
    expect(sceneOrderFromText('0.00000000000005684341886080802')).toBe(2 ** -44)
    expect(sceneOrderFromText('1000000000000000000000')).toBe(1e21)
    expect(sceneOrderFromText(`0.${'0'.repeat(100)}1`)).toBe(1e-101)
    expect(sceneOrderFromText(smallestDouble)).toBe(5e-324)
    expect(sceneOrderFromText('1125899906842624.3')).toBe(sceneOrderFromText('1125899906842624.2'))
    expect(Object.is(sceneOrderFromText('-0'), -0)).toBe(true)
    expect(sceneOrderFromText(null)).toBeNull()
    expect(sceneOrderFromText('NaN')).toBeNaN()
    expect(sceneOrderFromText('Infinity')).toBe(Number.POSITIVE_INFINITY)
    expect(sceneOrderFromText('-Infinity')).toBe(Number.NEGATIVE_INFINITY)
    expect(sceneOrderFromText('9'.repeat(400))).toBe(Number.POSITIVE_INFINITY)
    expect(productFieldsFromRow({ ...columns, scene_order: 'NaN' })!.sceneOrder).toBeNaN()
    for (const stored of [
      // Exponent forms, which PostgreSQL never prints for a numeric.
      '1e3', '1E3', '1.5e0', '1e400', '5e-324',
      // The special values in any spelling but PostgreSQL's own.
      'nan', 'NAN', 'infinity', 'INFINITY', '+Infinity', 'Inf', '-inf', ' NaN', 'NaN ', '-NaN',
      // Other text that is not an optional minus sign, digits and an optional fraction.
      '', '-', ' 1', '1 ', '+1', '.5', '5.', '0x10', '1,5', '1.5.2', '--1', '1_000', 'four',
      // Not text at all.
      1.5, 0, true, undefined, {}, ['1'],
    ]) {
      expect(sceneOrderFromText(stored), String(stored).slice(0, 40)).toBeUndefined()
      expect(productFieldsFromRow({ ...columns, scene_order: stored }), String(stored).slice(0, 40)).toBeNull()
    }
  })

  it('refuses the whole result when any column is unreadable', async () => {
    const broken: Record<string, unknown>[] = [
      { id: '41' }, { id: 0 }, { id: 42 }, { stable_id: 7 }, { slug: 7 }, { has_locale: 'true' }, { has_locale: null }, { name: 7 }, { description: {} },
      { has_locale: false }, // a value without its locale row
      { collection_id: '3' }, { collection_id: 0 }, { scene_id: 1.5 }, { primary_media_id: -2 }, { calculated_activation_id: '5' },
      { pricing_method: 'gold' }, { pricing_method: 1 }, { currency: 'GBP' }, { currency: 'usd' }, { status: 'archived' }, { custom_price_reason: 3 },
      { updated_at: '2026-11-13 09:00:00+00' }, { updated_at: '2026-11-13T09:00:00Z' }, { created_at: 1762000000000 },
      { images: null }, { images: [] }, { images: 'not json' }, { images: '{}' }, { images: '[null]' }, { images: '[[]]' },
      { images: JSON.stringify([{ id: 1, media: 12, altFr: null, altAr: null }]) },
      { images: JSON.stringify([{ id: null, media: 12, altFr: null, altAr: null }]) }, // a version image row without its `_uuid` (NULL or empty: NULLIF in the statement)
      { images: JSON.stringify([{ id: 'a', media: '12', altFr: null, altAr: null }]) },
      { images: JSON.stringify([{ id: 'a', media: 12, altFr: 1, altAr: null }]) },
      { images: JSON.stringify([{ id: 'a', media: 12, altFr: null }]) },
      { images: JSON.stringify([{ id: 'a', media: 12, altFr: null, altAr: null, filename: 'x.jpg' }]) },
    ]
    for (const change of broken) {
      for (const read of [reads[0], reads[1]]) {
        await expect(read.run(fakeDb([{ ...productRow, ...change }]).db, owner), `${read.name} ${JSON.stringify(change)}`).rejects.toMatchObject({ category: 'unreadable', operation: read.operation })
      }
      if (!('id' in change)) {
        await expect(readProductVersionsNative(fakeDb([versionRow, { ...olderVersionRow, ...change }]).db, owner, 41, { limit: 25, page: 1 }), JSON.stringify(change)).rejects.toMatchObject({ category: 'unreadable' })
      }
    }
    // More than one row for one product, or a row that is not an object.
    for (const read of [reads[0], reads[1]]) {
      await expect(read.run(fakeDb([productRow, productRow]).db, owner)).rejects.toMatchObject({ category: 'unreadable' })
      await expect(read.run(fakeDb([null]).db, owner)).rejects.toMatchObject({ category: 'unreadable' })
      await expect(read.run(fakeDb(['row']).db, owner)).rejects.toMatchObject({ category: 'unreadable' })
      await expect(read.run({ query: async () => ({ rows: 'none' as unknown as unknown[] }) }, owner)).rejects.toMatchObject({ category: 'unreadable' })
    }
    // The main row's timestamps are NOT NULL; a version's own copies may be null.
    await expect(readProductPublishedNative(fakeDb([{ ...productRow, updated_at: null }]).db, owner, 41, 'fr')).rejects.toMatchObject({ category: 'unreadable' })
    expect((await readProductDraftNative(fakeDb([{ ...productRow, updated_at: null }]).db, owner, 41, 'fr'))!.updatedAt).toBeNull()
  })

  it('maps a page of versions and computes Payload\'s paging facts', async () => {
    const entry = { id: 90, parent: 41, version: fields, createdAt: '2026-11-13T09:00:00.251Z', updatedAt: '2026-11-13T09:00:00.251Z', snapshot: null, publishedLocale: null, latest: true }
    expect(productVersionFromRow(versionRow)).toStrictEqual(entry)
    expect('id' in entry.version).toBe(false)
    const page = (rows: unknown[], limit: number, number: number) => readProductVersionsNative(fakeDb(rows).db, owner, 41, { limit, page: number })
    expect(await page([versionRow, olderVersionRow], 25, 1)).toStrictEqual({
      docs: [entry, { ...entry, id: 88, latest: false, version: { ...fields, _status: 'published' }, createdAt: '2026-11-12T08:30:00.010Z', updatedAt: '2026-11-12T08:30:00.010Z' }],
      totalDocs: 2, totalPages: 1, page: 1, limit: 25, pagingCounter: 1, hasPrevPage: false, hasNextPage: false, prevPage: null, nextPage: null,
    })
    expect(await page([versionRow], 1, 1)).toMatchObject({ totalDocs: 2, totalPages: 2, page: 1, pagingCounter: 1, hasPrevPage: false, hasNextPage: true, prevPage: null, nextPage: 2 })
    expect(await page([olderVersionRow], 1, 2)).toMatchObject({ totalDocs: 2, totalPages: 2, page: 2, pagingCounter: 2, hasPrevPage: true, hasNextPage: false, prevPage: 1, nextPage: null })
    // A page past the end keeps the real totals; no version at all is "page 1 of 1".
    const none = { total_docs: 2, version_id: null }
    expect(await page([none], 25, 3)).toStrictEqual({ docs: [], totalDocs: 2, totalPages: 1, page: 3, limit: 25, pagingCounter: 51, hasPrevPage: true, hasNextPage: false, prevPage: 2, nextPage: null })
    expect(await page([{ total_docs: 0, version_id: null }], 25, 4)).toStrictEqual({ docs: [], totalDocs: 0, totalPages: 1, page: 4, limit: 25, pagingCounter: 1, hasPrevPage: false, hasNextPage: false, prevPage: null, nextPage: null })
  })

  it('refuses a page of versions that does not agree with its own count or order', async () => {
    const page = (rows: unknown[], limit = 25, number = 1) => readProductVersionsNative(fakeDb(rows).db, owner, 41, { limit, page: number })
    for (const rows of [
      [], // the statement always returns the count
      [{ ...versionRow, total_docs: -1 }], [{ ...versionRow, total_docs: '2' }], [{ ...versionRow, total_docs: 2.5 }],
      [versionRow], // the count says two
      [versionRow, { ...olderVersionRow, total_docs: 3 }],
      [olderVersionRow, versionRow], // not newest first
      [versionRow, versionRow],
      [versionRow, { ...olderVersionRow, parent_id: 42 }], // another product's version
      [{ total_docs: 2, version_id: null }], // rows are missing on page 1
      [{ ...versionRow, total_docs: 1, version_id: '90' }], [{ ...versionRow, total_docs: 1, parent_id: null }],
      [{ ...versionRow, total_docs: 1, row_created_at: null }], [{ ...versionRow, total_docs: 1, row_updated_at: '2026-11-13' }],
      [{ ...versionRow, total_docs: 1, snapshot: 'f' }], [{ ...versionRow, total_docs: 1, latest: 1 }], [{ ...versionRow, total_docs: 1, published_locale: 'en' }],
    ]) {
      await expect(page(rows), JSON.stringify(rows).slice(0, 120)).rejects.toMatchObject({ category: 'unreadable', operation: PRODUCT_VERSIONS_OPERATION })
    }
    // More rows than the limit allows.
    await expect(page([versionRow, olderVersionRow], 1)).rejects.toMatchObject({ category: 'unreadable' })
    expect((await page([{ ...versionRow, total_docs: 1, snapshot: true, published_locale: 'ar', latest: null }])).docs[0]).toMatchObject({ snapshot: true, publishedLocale: 'ar', latest: null })
  })

  it('reports a driver failure without its message, SQL, values or cause', async () => {
    const marker = 'TEST05-SYNTHETIC-SECRET-MARKER'
    const driverError = Object.assign(new Error(`permission denied for table jewelry_products "${marker}"`), { code: '42501', detail: marker, where: marker, table: 'jewelry_products', query: `SELECT '${marker}'`, parameters: [marker] })
    for (const read of reads) {
      const error = await read.run(fakeDb(() => Promise.reject(driverError)).db, owner).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(NativeOperationError)
      expect(error).toMatchObject({ category: 'unavailable', sqlState: '42501', message: `${read.operation}: unavailable` })
      const failure = error as NativeOperationError
      expect(failure.cause).toBeUndefined()
      for (const text of [failure.message, String(failure), JSON.stringify(failure), failure.stack ?? '']) {
        expect(text).not.toContain(marker)
        expect(text).not.toMatch(/jewelry_products|SELECT|permission/)
      }
      for (const code of ['not-a-code', '4250', '42501;', 42501, undefined]) {
        await expect(read.run(fakeDb(() => Promise.reject(Object.assign(new Error('x'), { code }))).db, owner)).rejects.toMatchObject({ category: 'unavailable', sqlState: null })
      }
      // A connection that answers nothing at all is a driver failure too.
      await expect(read.run({ query: async () => undefined as never }, owner)).rejects.toMatchObject({ category: 'unavailable', sqlState: null })
    }
  })

  it('does not copy row contents into an unreadable error', async () => {
    const marker = 'test05-row-marker'
    for (const read of reads) {
      const error = await read.run(fakeDb([{ ...read.row, name: marker, slug: marker, custom_price_reason: marker, price_minor: `${marker}` }]).db, owner).catch((caught: unknown) => caught) as NativeOperationError
      expect(error).toMatchObject({ category: 'unreadable', sqlState: null, message: `${read.operation}: unreadable` })
      for (const text of [error.message, JSON.stringify(error), error.stack ?? '']) expect(text).not.toContain(marker)
    }
  })
})

describe('native reads · whether a product has a published version', () => {
  it('sends one constant statement with the id cast and bound, and answers its boolean', async () => {
    for (const published of [true, false]) {
      const { db, query } = fakeDb([{ published }])
      expect(await readProductHasPublishedVersionNative(db, owner, 41)).toBe(published)
      expect(query).toHaveBeenCalledTimes(1)
      expect(query).toHaveBeenCalledWith(PRODUCT_PUBLISHED_VERSION_SQL, [41])
    }
    expect(PRODUCT_PUBLISHED_VERSION_SQL).toContain('$1::integer')
    expect(PRODUCT_PUBLISHED_VERSION_SQL).toMatch(/FROM public\._jewelry_products_v v WHERE v\.parent_id = \$1::integer AND v\.version__status = 'published'/)
    expect(PRODUCT_PUBLISHED_VERSION_SQL).not.toMatch(/users|hash|salt|session/)
  })

  it('refuses a forged principal or an invalid id before any statement', async () => {
    const { db, query } = fakeDb([{ published: true }])
    for (const principal of [undefined, null, {}, { kind: 'owner', userId: 7 }, Object.freeze({ kind: 'owner', userId: 0 })]) {
      await expect(readProductHasPublishedVersionNative(db, principal as unknown as OwnerPrincipal, 41)).rejects.toMatchObject({ category: 'forbidden', operation: PRODUCT_PUBLISHED_VERSION_OPERATION })
    }
    for (const id of [0, -1, 1.5, Number.NaN, 2_147_483_648, '41', null, undefined]) {
      await expect(readProductHasPublishedVersionNative(db, owner, id as never), String(id)).rejects.toMatchObject({ category: 'invalid', sqlState: null, operation: PRODUCT_PUBLISHED_VERSION_OPERATION })
    }
    expect(query).not.toHaveBeenCalled()
  })

  it('refuses an answer that is not exactly one boolean, and sanitizes a driver failure', async () => {
    for (const rows of [[], [{ published: 't' }], [{ published: null }], [{ published: true }, { published: true }], [{}]]) {
      await expect(readProductHasPublishedVersionNative(fakeDb(rows).db, owner, 41), JSON.stringify(rows)).rejects.toMatchObject({ category: 'unreadable', operation: PRODUCT_PUBLISHED_VERSION_OPERATION })
    }
    const marker = 'TEST-READS-SWITCH-MARKER'
    const error = await readProductHasPublishedVersionNative(fakeDb(() => Promise.reject(Object.assign(new Error(`permission denied ${marker}`), { code: '42501', severity: 'ERROR' }))).db, owner, 41)
      .catch((caught: unknown) => caught) as NativeOperationError
    expect(error).toMatchObject({ category: 'unavailable', sqlState: '42501', message: `${PRODUCT_PUBLISHED_VERSION_OPERATION}: unavailable` })
    for (const text of [error.message, JSON.stringify(error), error.stack ?? '']) expect(text).not.toContain(marker)
  })
})
