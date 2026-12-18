// Unit tests for the native collection reads. No database: a fake connection
// records what the module sends. The equivalence with Payload and with the
// public reader on a real database is outside these unit tests.
import { describe, expect, it, vi } from 'vitest'

import { ownerPrincipalFrom, type OwnerPrincipal } from '@/server/auth/owner-principal'
import type { Queryable } from '@/server/db/queryable'
import { NativeOperationError } from '@/server/security/native-error'
import { COLLECTION_NAMES_PRESENT_SQL } from '@/cms/storefront-reader'

import {
  publicCollectionFromRow, publishedCollectionFromRow, readCollectionExistsForOwnerNative, readFirstPublicationsForOwnerNative, readNamedCollectionsForOwnerNative,
  readPublicCollectionsNative, readPublishedCollectionsForOwnerNative,
  STORE_COLLECTION_EXISTS_OPERATION, STORE_COLLECTION_EXISTS_SQL, STORE_COLLECTION_NAMES_PRESENT_SQL, STORE_COLLECTIONS_NAMED_OPERATION, STORE_COLLECTIONS_NAMED_SQL,
  STORE_COLLECTIONS_PUBLIC_OPERATION, STORE_COLLECTIONS_PUBLIC_SQL, STORE_COLLECTIONS_PUBLISHED_OPERATION, STORE_COLLECTIONS_PUBLISHED_SQL, STORE_COLLECTIONS_PUBLISHED_VALUES,
  STORE_FIRST_PUBLICATIONS_OPERATION, STORE_FIRST_PUBLICATIONS_SQL,
} from './collections'

const owner = ownerPrincipalFrom({ collection: 'users', role: 'owner', active: true, id: 7 })!

function fakeDb(rows: unknown | (() => Promise<never>)) {
  const query = vi.fn(async (text: string, values?: unknown[]) => {
    void text; void values
    if (typeof rows === 'function') return (rows as () => Promise<never>)()
    return { rows } as { rows: unknown[] }
  })
  return { db: { query } as Queryable, query }
}

const FORBIDDEN_SQL = /\b(INSERT|UPDATE|DELETE|MERGE|TRUNCATE|CREATE|ALTER|DROP|GRANT|REVOKE|COPY|CALL|DO|LOCK|SET|FOR\s+UPDATE|FOR\s+SHARE)\b/i

// Fictional rows. The third has no identifier: the column is nullable.
const publicRows = [{ id: 1, stable_id: 'signature' }, { id: 2, stable_id: 'mariage' }, { id: 5, stable_id: null }]
// Newest first, the last one without a French name.
const publishedRows = [{ id: 9, name_fr: 'Été' }, { id: 2, name_fr: 'Mariage' }, { id: 1, name_fr: null }]

describe('native public collections', () => {
  it('is one read-only, schema-qualified statement on the main table, without values and without a status filter', () => {
    expect(STORE_COLLECTIONS_PUBLIC_SQL).toMatch(/^SELECT\s/)
    expect(STORE_COLLECTIONS_PUBLIC_SQL).not.toMatch(FORBIDDEN_SQL)
    expect(STORE_COLLECTIONS_PUBLIC_SQL).not.toContain(';')
    expect(STORE_COLLECTIONS_PUBLIC_SQL.match(/\b(?:FROM|JOIN)\s+\S+/g)).toEqual(['FROM public.jewelry_collections'])
    expect(STORE_COLLECTIONS_PUBLIC_SQL).not.toMatch(/\$\d|'|WHERE|_status|_v\b/)
    expect(STORE_COLLECTIONS_PUBLIC_SQL).toMatch(/ORDER BY c\.id$/)
  })

  it('sends its statement once, with no value list, and returns id and stableId in row order', async () => {
    const { db, query } = fakeDb(publicRows)
    expect(await readPublicCollectionsNative(db)).toStrictEqual([{ id: 1, stableId: 'signature' }, { id: 2, stableId: 'mariage' }, { id: 5, stableId: null }])
    expect(query).toHaveBeenCalledTimes(1)
    expect(query).toHaveBeenCalledWith(STORE_COLLECTIONS_PUBLIC_SQL)
    expect(await readPublicCollectionsNative(fakeDb([]).db)).toStrictEqual([])
  })

  it('keeps a stored identifier exactly, including an empty one, and drops every other column', async () => {
    const { db } = fakeDb([{ id: 3, stable_id: '', _status: 'draft', name: 'x' }])
    expect(await readPublicCollectionsNative(db)).toStrictEqual([{ id: 3, stableId: '' }])
  })

  it('refuses the whole result when any row is unreadable', async () => {
    const changes: Record<string, unknown>[] = [
      { id: '2' }, { id: 0 }, { id: -2 }, { id: 2.5 }, { id: null }, { id: undefined }, { id: Number.MAX_SAFE_INTEGER + 1 },
      { stable_id: undefined }, { stable_id: 7 }, { stable_id: ['mariage'] }, { stable_id: {} },
      { id: 1 }, // the id of another row
    ]
    for (const change of changes) {
      const { db } = fakeDb([publicRows[0], { ...publicRows[1], ...change }, publicRows[2]])
      await expect(readPublicCollectionsNative(db), JSON.stringify(change)).rejects.toMatchObject({ category: 'unreadable', operation: STORE_COLLECTIONS_PUBLIC_OPERATION })
    }
    for (const result of [null, undefined, 'rows', { id: 1, stable_id: 'signature' }, [null], ['signature'], [[1, 'signature']]]) {
      await expect(readPublicCollectionsNative(fakeDb(result).db), JSON.stringify(result)).rejects.toMatchObject({ category: 'unreadable' })
    }
    expect(() => publicCollectionFromRow({ id: 1 })).toThrow(NativeOperationError)
  })
})

describe('native published collections (owner)', () => {
  it('is one read-only, schema-qualified statement on the main and locale tables, every value bound', () => {
    expect(STORE_COLLECTIONS_PUBLISHED_SQL).toMatch(/^SELECT\s/)
    expect(STORE_COLLECTIONS_PUBLISHED_SQL).not.toMatch(FORBIDDEN_SQL)
    expect(STORE_COLLECTIONS_PUBLISHED_SQL).not.toContain(';')
    expect(STORE_COLLECTIONS_PUBLISHED_SQL.match(/\b(?:FROM|JOIN)\s+\S+/g)).toEqual(['FROM public.jewelry_collections', 'JOIN public.jewelry_collections_locales'])
    expect(STORE_COLLECTIONS_PUBLISHED_SQL).not.toMatch(/'|_v\b/)
    expect([...new Set(STORE_COLLECTIONS_PUBLISHED_SQL.match(/\$\d+/g))].sort()).toEqual(['$1', '$2'])
    expect(STORE_COLLECTIONS_PUBLISHED_SQL).toMatch(/WHERE c\._status::text = \$1/)
    expect(STORE_COLLECTIONS_PUBLISHED_SQL).toMatch(/l\._locale::text = \$2/)
    expect(STORE_COLLECTIONS_PUBLISHED_SQL).toMatch(/ORDER BY c\.created_at DESC, c\.id DESC$/)
    expect(STORE_COLLECTIONS_PUBLISHED_VALUES).toEqual(['published', 'fr'])
  })

  it('sends its statement once with the bound status and locale, and returns id and nameFr in row order', async () => {
    const { db, query } = fakeDb(publishedRows)
    expect(await readPublishedCollectionsForOwnerNative(db, owner)).toStrictEqual([{ id: 9, nameFr: 'Été' }, { id: 2, nameFr: 'Mariage' }, { id: 1, nameFr: null }])
    expect(query).toHaveBeenCalledTimes(1)
    expect(query).toHaveBeenCalledWith(STORE_COLLECTIONS_PUBLISHED_SQL, ['published', 'fr'])
    expect(query.mock.calls[0][1]).not.toBe(STORE_COLLECTIONS_PUBLISHED_VALUES)
    expect(await readPublishedCollectionsForOwnerNative(fakeDb([]).db, owner)).toStrictEqual([])
  })

  it('refuses a missing, forged or non-owner principal before any statement', async () => {
    const { db, query } = fakeDb(publishedRows)
    const refused = [
      undefined, null, {}, { kind: 'owner', userId: 7 }, // not issued by ownerPrincipalFrom (not frozen)
      Object.freeze({ kind: 'owner', userId: 0 }), Object.freeze({ kind: 'editor', userId: 7 }),
      ownerPrincipalFrom({ collection: 'users', role: 'owner', active: false, id: 7 }),
    ]
    for (const principal of refused) {
      const error = await readPublishedCollectionsForOwnerNative(db, principal as unknown as OwnerPrincipal).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(NativeOperationError)
      expect(error).toMatchObject({ category: 'forbidden', operation: STORE_COLLECTIONS_PUBLISHED_OPERATION, sqlState: null })
    }
    expect(query).not.toHaveBeenCalled()
  })

  it('refuses the whole result when any row is unreadable', async () => {
    const changes: Record<string, unknown>[] = [
      { id: '2' }, { id: 0 }, { id: -2 }, { id: 2.5 }, { id: null }, { id: undefined },
      { name_fr: undefined }, { name_fr: 7 }, { name_fr: ['Mariage'] }, { name_fr: { fr: 'Mariage' } },
      { id: 9 }, // the id of another row: the locale join returned two names
    ]
    for (const change of changes) {
      const { db } = fakeDb([publishedRows[0], { ...publishedRows[1], ...change }, publishedRows[2]])
      await expect(readPublishedCollectionsForOwnerNative(db, owner), JSON.stringify(change)).rejects.toMatchObject({ category: 'unreadable', operation: STORE_COLLECTIONS_PUBLISHED_OPERATION })
    }
    for (const result of [null, undefined, 'rows', [null], ['Mariage']]) {
      await expect(readPublishedCollectionsForOwnerNative(fakeDb(result).db, owner), JSON.stringify(result)).rejects.toMatchObject({ category: 'unreadable' })
    }
    expect(() => publishedCollectionFromRow({ id: 1 })).toThrow(NativeOperationError)
  })
})

describe('native collection row mappers', () => {
  it('refuse a row that is not an object with a NativeOperationError, never a TypeError', () => {
    const mappers = [
      { map: publicCollectionFromRow, operation: STORE_COLLECTIONS_PUBLIC_OPERATION },
      { map: publishedCollectionFromRow, operation: STORE_COLLECTIONS_PUBLISHED_OPERATION },
    ]
    for (const { map, operation } of mappers) {
      for (const row of [null, undefined, 'signature', 7, true, [], [1, 'signature']]) {
        const refused = (() => { try { return map(row) } catch (caught) { return caught } })()
        expect(refused, JSON.stringify(row)).toBeInstanceOf(NativeOperationError)
        expect(refused).toMatchObject({ operation, category: 'unreadable' })
        expect(() => map(row, 'x')).toThrow('x: unreadable')
      }
    }
  })

  it('map a row object without a connection', () => {
    expect(publicCollectionFromRow({ id: 4, stable_id: 'mariage' })).toStrictEqual({ id: 4, stableId: 'mariage' })
    expect(publishedCollectionFromRow({ id: 4, name_fr: 'Mariage' })).toStrictEqual({ id: 4, nameFr: 'Mariage' })
  })
})

describe('native collections failures', () => {
  const reads = [
    { name: 'public', operation: STORE_COLLECTIONS_PUBLIC_OPERATION, read: (db: Queryable) => readPublicCollectionsNative(db) },
    { name: 'published', operation: STORE_COLLECTIONS_PUBLISHED_OPERATION, read: (db: Queryable) => readPublishedCollectionsForOwnerNative(db, owner) },
  ]

  it.each(reads)('$name read: reports a driver failure without its message, SQL, values or cause', async ({ read, operation }) => {
    const marker = 'TEST04-SYNTHETIC-SECRET-MARKER'
    const driverError = Object.assign(new Error(`permission denied for table jewelry_collections "${marker}"`), { code: '42501', detail: marker, where: marker, table: 'jewelry_collections', query: `SELECT '${marker}'`, parameters: [marker, 'published', 'fr'] })
    const { db } = fakeDb(() => Promise.reject(driverError))
    const error = await read(db).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(NativeOperationError)
    expect(error).toMatchObject({ category: 'unavailable', sqlState: '42501', message: `${operation}: unavailable` })
    const failure = error as NativeOperationError
    expect(failure.cause).toBeUndefined()
    for (const text of [failure.message, String(failure), JSON.stringify(failure), failure.stack ?? '']) {
      expect(text).not.toContain(marker)
      expect(text).not.toMatch(/jewelry_collections|SELECT|permission/)
    }
  })

  it.each(reads)('$name read: keeps no SQLSTATE that is not exactly five characters', async ({ read }) => {
    for (const code of ['not-a-code', '4250', '42501;', 42501, undefined]) {
      const { db } = fakeDb(() => Promise.reject(Object.assign(new Error('x'), { code })))
      await expect(read(db)).rejects.toMatchObject({ category: 'unavailable', sqlState: null })
    }
  })

  it.each(reads)('$name read: does not copy row contents into an unreadable error', async ({ read }) => {
    const marker = 'test04-row-marker'
    const { db } = fakeDb([{ id: 'not-an-id', stable_id: marker, name_fr: marker }])
    const error = await read(db).catch((caught: unknown) => caught) as NativeOperationError
    expect(error).toMatchObject({ category: 'unreadable' })
    for (const text of [error.message, JSON.stringify(error), error.stack ?? '']) expect(text).not.toContain(marker)
  })
})

describe('native collection existence (owner)', () => {
  it('is one read-only, schema-qualified statement on the main table, the id as its only bound value', () => {
    expect(STORE_COLLECTION_EXISTS_SQL).toMatch(/^SELECT\s/)
    expect(STORE_COLLECTION_EXISTS_SQL).not.toMatch(FORBIDDEN_SQL)
    expect(STORE_COLLECTION_EXISTS_SQL).not.toContain(';')
    expect(STORE_COLLECTION_EXISTS_SQL.match(/\b(?:FROM|JOIN)\s+\S+/g)).toEqual(['FROM public.jewelry_collections'])
    // Whatever the status: the former owner read found a never-published collection too.
    expect(STORE_COLLECTION_EXISTS_SQL).not.toMatch(/'|_status|_v\b|_locales/)
    expect(STORE_COLLECTION_EXISTS_SQL.match(/\$\d+/g)).toEqual(['$1'])
    expect(STORE_COLLECTION_EXISTS_SQL).toMatch(/WHERE c\.id = \$1$/)
  })

  it('sends its statement once with the id, and answers whether the row exists', async () => {
    const found = fakeDb([{ id: 4 }])
    expect(await readCollectionExistsForOwnerNative(found.db, owner, 4)).toBe(true)
    expect(found.query).toHaveBeenCalledTimes(1)
    expect(found.query).toHaveBeenCalledWith(STORE_COLLECTION_EXISTS_SQL, [4])
    expect(await readCollectionExistsForOwnerNative(fakeDb([]).db, owner, 4)).toBe(false)
    expect(await readCollectionExistsForOwnerNative(fakeDb([{ id: 2_147_483_647 }]).db, owner, 2_147_483_647)).toBe(true)
  })

  it('refuses a missing, forged or non-owner principal, then an id that is not a positive int4, before any statement', async () => {
    const { db, query } = fakeDb([{ id: 4 }])
    const refused = [
      undefined, null, {}, { kind: 'owner', userId: 7 }, Object.freeze({ kind: 'owner', userId: 0 }), Object.freeze({ kind: 'editor', userId: 7 }),
      ownerPrincipalFrom({ collection: 'users', role: 'owner', active: false, id: 7 }),
    ]
    // An unacceptable principal is reported as such even when the id is invalid too.
    for (const principal of refused) for (const id of [4, 0]) {
      await expect(readCollectionExistsForOwnerNative(db, principal as unknown as OwnerPrincipal, id)).rejects.toMatchObject({ category: 'forbidden', operation: STORE_COLLECTION_EXISTS_OPERATION, sqlState: null })
    }
    for (const id of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648, Number.MAX_SAFE_INTEGER, '4', 4n, null, undefined, {}, [4], true]) {
      const error = await readCollectionExistsForOwnerNative(db, owner, id as unknown as number).catch((caught: unknown) => caught)
      expect(error, String(id)).toBeInstanceOf(NativeOperationError)
      expect(error).toMatchObject({ category: 'invalid', operation: STORE_COLLECTION_EXISTS_OPERATION, sqlState: null, message: `${STORE_COLLECTION_EXISTS_OPERATION}: invalid` })
    }
    expect(query).not.toHaveBeenCalled()
  })

  it('refuses a result that cannot answer for that id: another id, two rows, or no row list', async () => {
    for (const rows of [[{ id: 5 }], [{ id: '4' }], [{}], [{ id: 4 }, { id: 4 }], [null], null, undefined, 'rows', { id: 4 }]) {
      await expect(readCollectionExistsForOwnerNative(fakeDb(rows).db, owner, 4), JSON.stringify(rows)).rejects.toMatchObject({ category: 'unreadable', operation: STORE_COLLECTION_EXISTS_OPERATION })
    }
  })

  it('reports a driver failure without its message, SQL, values or cause', async () => {
    const marker = 'TEST11-SYNTHETIC-SECRET-MARKER'
    const driverError = Object.assign(new Error(`permission denied for table jewelry_collections "${marker}"`), { code: '42501', detail: marker, query: `SELECT '${marker}'`, parameters: [marker] })
    const error = await readCollectionExistsForOwnerNative(fakeDb(() => Promise.reject(driverError)).db, owner, 4).catch((caught: unknown) => caught) as NativeOperationError
    expect(error).toBeInstanceOf(NativeOperationError)
    expect(error).toMatchObject({ category: 'unavailable', sqlState: '42501', message: `${STORE_COLLECTION_EXISTS_OPERATION}: unavailable` })
    expect(error.cause).toBeUndefined()
    for (const text of [error.message, String(error), JSON.stringify(error), error.stack ?? '']) {
      expect(text).not.toContain(marker)
      expect(text).not.toMatch(/jewelry_collections|SELECT|permission/)
    }
  })
})

describe('the owner preview\'s named collections and first publications', () => {
  /** A connection that answers the file-21 lookup, then the named collections. */
  function scriptedDb(present: unknown, named: unknown) {
    const query = vi.fn(async (text: string) => ({ rows: text === STORE_COLLECTION_NAMES_PRESENT_SQL ? present : named }) as { rows: unknown[] })
    return { db: { query } as Queryable, query }
  }

  it('looks up file 21 exactly as the storefront does, in the system catalogue only', () => {
    expect(STORE_COLLECTION_NAMES_PRESENT_SQL).toBe(COLLECTION_NAMES_PRESENT_SQL)
    expect(STORE_COLLECTION_NAMES_PRESENT_SQL).not.toMatch(/\bpublic\./)
    expect(STORE_COLLECTION_NAMES_PRESENT_SQL.match(/\b(?:FROM|JOIN)\s+\S+/g)).toEqual(['FROM pg_catalog.pg_attribute', 'JOIN pg_catalog.pg_class', 'JOIN pg_catalog.pg_namespace'])
  })

  it('reads published collections with a key and both names, read-only and bound, and the first publications', () => {
    for (const sql of [STORE_COLLECTIONS_NAMED_SQL, STORE_FIRST_PUBLICATIONS_SQL]) {
      expect(sql).toMatch(/^SELECT\s/)
      expect(sql).not.toMatch(FORBIDDEN_SQL)
      expect(sql).not.toContain(';')
    }
    expect(STORE_COLLECTIONS_NAMED_SQL).toContain("c._status::text = $1 AND c.stable_id IS NOT NULL AND fr.name IS NOT NULL AND ar.name IS NOT NULL")
    expect(STORE_FIRST_PUBLICATIONS_SQL.match(/\b(?:FROM|JOIN)\s+\S+/g)).toEqual(['FROM public.djs_v3_product_first_publication'])
  })

  it('answers null before reading a collection when file 21 is not installed', async () => {
    const { db, query } = scriptedDb([{ present: false }], [])
    await expect(readNamedCollectionsForOwnerNative(db, owner)).resolves.toBeNull()
    expect(query.mock.calls.map(([text]) => text)).toEqual([STORE_COLLECTION_NAMES_PRESENT_SQL])
  })

  it('maps the rows, with the status bound', async () => {
    const { db, query } = scriptedDb([{ present: true }], [{ id: 2, stable_id: 'mariage', name_fr: 'Mariage', name_ar: 'زفاف' }])
    await expect(readNamedCollectionsForOwnerNative(db, owner)).resolves.toEqual([{ id: 2, stableId: 'mariage', nameFr: 'Mariage', nameAr: 'زفاف' }])
    expect(query.mock.calls[1]).toEqual([STORE_COLLECTIONS_NAMED_SQL, ['published']])
  })

  it('refuses a non-owner before any statement, and an unreadable lookup or row', async () => {
    const { db, query } = scriptedDb([{ present: true }], [])
    await expect(readNamedCollectionsForOwnerNative(db, { ...owner, role: 'editor' } as unknown as OwnerPrincipal)).rejects.toMatchObject({ category: 'forbidden' })
    await expect(readFirstPublicationsForOwnerNative(db, { ...owner, active: false } as unknown as OwnerPrincipal)).rejects.toMatchObject({ category: 'forbidden' })
    expect(query).not.toHaveBeenCalled()
    for (const present of [[], [{ present: 'true' }], [{ present: true }, { present: true }]]) {
      await expect(readNamedCollectionsForOwnerNative(scriptedDb(present, []).db, owner), JSON.stringify(present)).rejects.toMatchObject({ category: 'unreadable', operation: STORE_COLLECTIONS_NAMED_OPERATION })
    }
    for (const row of [{ id: 2, stable_id: null, name_fr: 'A', name_ar: 'ب' }, { id: 2, stable_id: 'a', name_fr: null, name_ar: 'ب' }, { id: 0, stable_id: 'a', name_fr: 'A', name_ar: 'ب' }]) {
      await expect(readNamedCollectionsForOwnerNative(scriptedDb([{ present: true }], [row]).db, owner), JSON.stringify(row)).rejects.toMatchObject({ category: 'unreadable', operation: STORE_COLLECTIONS_NAMED_OPERATION })
    }
    for (const row of [{ id: 4, first_published_at: '2026-12-01 10:00:00' }, { id: 4, first_published_at: null }]) {
      await expect(readFirstPublicationsForOwnerNative(fakeDb([row]).db, owner), JSON.stringify(row)).rejects.toMatchObject({ category: 'unreadable', operation: STORE_FIRST_PUBLICATIONS_OPERATION })
    }
    await expect(readFirstPublicationsForOwnerNative(fakeDb([{ id: 4, first_published_at: '2026-12-01T10:00:00.000Z' }]).db, owner)).resolves.toEqual([{ id: 4, firstPublishedAt: '2026-12-01T10:00:00.000Z' }])
  })
})
