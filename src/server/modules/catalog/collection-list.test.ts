// Unit tests for the native collection list reads. No database: a fake
// connection records what the module sends. The equivalence with Payload on a
// real database is outside these unit tests.
import { describe, expect, it, vi } from 'vitest'

import { ownerPrincipalFrom, type OwnerPrincipal } from '@/server/auth/owner-principal'
import type { Queryable } from '@/server/db/queryable'
import { NativeOperationError } from '@/server/security/native-error'
import {
  COLLECTION_DRAFT_LIST_OPERATION, COLLECTION_DRAFT_LIST_SQL, COLLECTION_USES_OPERATION, COLLECTION_USES_SQL, collectionDraftFromRow, collectionUseFromRow,
  readCollectionDraftListNative, readCollectionUsesNative,
} from './collection-list'
import type { CatalogLocale } from './shared'

const owner = ownerPrincipalFrom({ collection: 'users', role: 'owner', active: true, id: 7 })!

function fakeDb(rows: unknown[] | (() => Promise<never>)) {
  const query = vi.fn(async (text: string, values?: unknown[]) => {
    void text; void values
    if (typeof rows === 'function') return rows()
    return { rows }
  })
  return { db: { query } as Queryable, query }
}

const row = { id: 4, stable_id: 'collection-fictive', has_locale: true, name: 'Collection fictive', updated_at: '2026-11-13T09:00:00.250Z', created_at: '2026-11-12T08:30:00.000Z', status: 'published' }
const record = { id: 4, stableId: 'collection-fictive', name: 'Collection fictive', updatedAt: '2026-11-13T09:00:00.250Z', createdAt: '2026-11-12T08:30:00.000Z', _status: 'published' }
const useRow = { collection_id: 4, products: '[3,9,12]', orphan_versions: false }

const reads = [
  { operation: COLLECTION_DRAFT_LIST_OPERATION, sql: COLLECTION_DRAFT_LIST_SQL, rows: [row], values: ['ar'], run: (db: Queryable, principal: OwnerPrincipal) => readCollectionDraftListNative(db, principal, 'ar') },
  { operation: COLLECTION_USES_OPERATION, sql: COLLECTION_USES_SQL, rows: [useRow], values: [], run: (db: Queryable, principal: OwnerPrincipal) => readCollectionUsesNative(db, principal) },
] as const

const WRITE_OR_LOCK = /\b(INSERT|UPDATE|DELETE|MERGE|TRUNCATE|CREATE|ALTER|DROP|GRANT|REVOKE|COPY|CALL|DO|LOCK|SET|FOR\s+UPDATE|FOR\s+SHARE)\b/i
const tables = (sql: string) => [...new Set([...sql.matchAll(/public\.(_?jewelry[a-z_]+)/g)].map((match) => match[1]))].sort()

describe('native collection lists', () => {
  it('each sends exactly one read-only, schema-qualified statement', async () => {
    for (const read of reads) {
      const { db, query } = fakeDb([...read.rows])
      await read.run(db, owner)
      expect(query).toHaveBeenCalledTimes(1)
      expect(query).toHaveBeenCalledWith(read.sql, [...read.values])
      expect(read.sql).toMatch(/^SELECT\s/)
      expect(read.sql).not.toMatch(WRITE_OR_LOCK)
      expect(read.sql).not.toMatch(/\b(hash|salt|reset_password|login_attempts|lock_until|users)\b/)
      expect(read.sql).not.toMatch(/\$\{|undefined|\[object|'(fr|ar)'/)
      for (const [, table] of read.sql.matchAll(/\b(?:FROM|JOIN)\s+([A-Za-z_.(]+)/g)) expect(table).toMatch(/^(public\.[a-z_]+|\()$/)
    }
    expect(tables(COLLECTION_DRAFT_LIST_SQL)).toEqual(['_jewelry_collections_v', '_jewelry_collections_v_locales'])
    expect(tables(COLLECTION_USES_SQL)).toEqual(['_jewelry_products_v', 'jewelry_products'])
    expect([...COLLECTION_DRAFT_LIST_SQL.matchAll(/\$(\d+)/g)].map((match) => match[1])).toEqual(['1'])
    expect(COLLECTION_USES_SQL).not.toMatch(/\$\d/)
    expect(COLLECTION_DRAFT_LIST_SQL.endsWith('WHERE v.latest = true\nORDER BY l.version_name ASC, v.created_at DESC, v.id DESC')).toBe(true)
  })

  it('refuses a missing, forged or non-owner principal, and an unknown locale, before any statement', async () => {
    for (const read of reads) {
      const { db, query } = fakeDb([...read.rows])
      for (const principal of [undefined, null, {}, { kind: 'owner', userId: 7 }, Object.freeze({ kind: 'owner', userId: 0 }), Object.freeze({ kind: 'editor', userId: 7 })]) {
        await expect(read.run(db, principal as unknown as OwnerPrincipal)).rejects.toMatchObject({ category: 'forbidden', operation: read.operation })
      }
      expect(query).not.toHaveBeenCalled()
    }
    const { db, query } = fakeDb([row])
    for (const locale of ['en', 'all', '', 'FR', "ar'--", null, undefined, 1, ['fr']]) {
      await expect(readCollectionDraftListNative(db, owner, locale as CatalogLocale), String(locale)).rejects.toMatchObject({ category: 'invalid', sqlState: null, operation: COLLECTION_DRAFT_LIST_OPERATION })
    }
    expect(query).not.toHaveBeenCalled()
  })

  it('maps collection rows, keeping a missing locale row apart from an empty one', async () => {
    expect(await readCollectionDraftListNative(fakeDb([row, { ...row, id: 9, has_locale: false, name: null, status: 'draft' }]).db, owner, 'fr'))
      .toStrictEqual([record, { ...record, id: 9, name: undefined, _status: 'draft' }])
    expect(collectionDraftFromRow({ ...row, name: null })).toStrictEqual({ ...record, name: null })
    expect(collectionDraftFromRow({ ...row, stable_id: null, updated_at: null, created_at: null, status: null })).toStrictEqual({ ...record, stableId: null, updatedAt: null, createdAt: null, _status: null })
    expect(await readCollectionDraftListNative(fakeDb([]).db, owner, 'fr')).toEqual([])
    for (const change of [
      { id: null }, { id: '4' }, { id: 0 }, { stable_id: 4 }, { has_locale: 'true' }, { has_locale: false }, { name: 4 },
      { updated_at: '2026-11-13 09:00:00+00' }, { created_at: 4 }, { status: 'archived' }, { status: 1 },
    ]) {
      await expect(readCollectionDraftListNative(fakeDb([row, { ...row, id: 9, ...change }]).db, owner, 'fr'), JSON.stringify(change)).rejects.toMatchObject({ category: 'unreadable', operation: COLLECTION_DRAFT_LIST_OPERATION })
    }
  })

  it('maps collection references, product ids ascending, and refuses an unreadable row', async () => {
    expect(await readCollectionUsesNative(fakeDb([useRow, { collection_id: 7, products: '[]', orphan_versions: true }]).db, owner))
      .toStrictEqual([{ collection: 4, products: [3, 9, 12], orphanVersions: false }, { collection: 7, products: [], orphanVersions: true }])
    expect(collectionUseFromRow(useRow)).toStrictEqual({ collection: 4, products: [3, 9, 12], orphanVersions: false })
    expect(await readCollectionUsesNative(fakeDb([]).db, owner)).toEqual([])
    for (const change of [
      { collection_id: null }, { collection_id: '4' }, { collection_id: 0 }, { orphan_versions: null }, { orphan_versions: 'f' },
      { products: null }, { products: [3] }, { products: 'x' }, { products: '{}' }, { products: '[3,"9"]' }, { products: '[3,3]' }, { products: '[9,3]' }, { products: '[0]' }, { products: '[null]' }, { products: '[1.5]' },
    ]) {
      await expect(readCollectionUsesNative(fakeDb([{ ...useRow, ...change }]).db, owner), JSON.stringify(change)).rejects.toMatchObject({ category: 'unreadable', operation: COLLECTION_USES_OPERATION })
    }
    // Collections ascending, each once.
    await expect(readCollectionUsesNative(fakeDb([useRow, useRow]).db, owner)).rejects.toMatchObject({ category: 'unreadable' })
    await expect(readCollectionUsesNative(fakeDb([{ ...useRow, collection_id: 9 }, useRow]).db, owner)).rejects.toMatchObject({ category: 'unreadable' })
  })

  it('reports a driver failure without its message, SQL, values or cause, and no row content in an unreadable error', async () => {
    const marker = 'TEST05-COLLECTION-SECRET-MARKER'
    const driverError = Object.assign(new Error(`permission denied for table _jewelry_collections_v "${marker}"`), { code: '42501', detail: marker, query: `SELECT '${marker}'` })
    for (const read of reads) {
      const failure = await read.run(fakeDb(() => Promise.reject(driverError)).db, owner).catch((caught: unknown) => caught) as NativeOperationError
      expect(failure).toBeInstanceOf(NativeOperationError)
      expect(failure).toMatchObject({ category: 'unavailable', sqlState: '42501', message: `${read.operation}: unavailable` })
      expect(failure.cause).toBeUndefined()
      for (const text of [failure.message, String(failure), JSON.stringify(failure), failure.stack ?? '']) {
        expect(text).not.toContain(marker)
        expect(text).not.toMatch(/jewelry_collections|SELECT\s|permission/)
      }
      const unreadable = await read.run(fakeDb([{ ...read.rows[0], id: marker, collection_id: marker, name: marker }]).db, owner).catch((caught: unknown) => caught) as NativeOperationError
      expect(unreadable).toMatchObject({ category: 'unreadable', sqlState: null, message: `${read.operation}: unreadable` })
      for (const text of [unreadable.message, JSON.stringify(unreadable), unreadable.stack ?? '']) expect(text).not.toContain(marker)
    }
  })
})
