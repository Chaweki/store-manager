// Unit tests for the native scene reads. No database: a fake connection
// records what the module sends. The equivalence with Payload and with the
// public reader on a real database is outside these unit tests.
import { describe, expect, it, vi } from 'vitest'

import type { Queryable } from '@/server/db/queryable'
import { NativeOperationError } from '@/server/security/native-error'
import {
  readPublicScenesNative, readScenesNewestFirstNative, sceneFromRow, STORE_SCENES_NEWEST_FIRST_OPERATION, STORE_SCENES_NEWEST_FIRST_SQL,
  STORE_SCENES_PUBLIC_OPERATION, STORE_SCENES_PUBLIC_SQL,
} from './scenes'

function fakeDb(rows: unknown | (() => Promise<never>)) {
  const query = vi.fn(async (text: string, values?: unknown[]) => {
    void text; void values
    if (typeof rows === 'function') return (rows as () => Promise<never>)()
    return { rows } as { rows: unknown[] }
  })
  return { db: { query } as Queryable, query }
}

// The four scenes of the seed, as either statement returns them.
const rows = [
  { id: 1, scene_key: 'new-arrivals' }, { id: 2, scene_key: 'rings' }, { id: 3, scene_key: 'necklaces' }, { id: 4, scene_key: 'bracelets' },
]

const reads = [
  { name: 'public', operation: STORE_SCENES_PUBLIC_OPERATION, sql: STORE_SCENES_PUBLIC_SQL, read: readPublicScenesNative },
  { name: 'newest-first', operation: STORE_SCENES_NEWEST_FIRST_OPERATION, sql: STORE_SCENES_NEWEST_FIRST_SQL, read: readScenesNewestFirstNative },
]

describe('native scenes', () => {
  it.each(reads)('$name read: is one read-only, schema-qualified statement without values', ({ sql }) => {
    expect(sql).toMatch(/^SELECT\s/)
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|MERGE|TRUNCATE|CREATE|ALTER|DROP|GRANT|REVOKE|COPY|CALL|DO|LOCK|SET|FOR\s+UPDATE|FOR\s+SHARE)\b/i)
    expect(sql).not.toContain(';')
    // Only the scenes table: neither the relationship rows nor the products.
    expect(sql.match(/\b(?:FROM|JOIN)\s+\S+/g)).toEqual(['FROM public.jewelry_scenes'])
    expect(sql).not.toMatch(/\$\d|'/)
    expect(sql).toMatch(/s\.scene_key::text AS scene_key/)
  })

  it('orders the public read by id and the editor read newest first, id breaking ties', () => {
    expect(STORE_SCENES_PUBLIC_SQL).toMatch(/ORDER BY s\.id$/)
    expect(STORE_SCENES_NEWEST_FIRST_SQL).toMatch(/ORDER BY s\.created_at DESC, s\.id DESC$/)
  })

  it.each(reads)('$name read: sends its statement once, with no value list, and keeps the row order', async ({ read, sql }) => {
    for (const ordered of [rows, [...rows].reverse()]) {
      const { db, query } = fakeDb(ordered)
      expect(await read(db)).toStrictEqual(ordered.map((row) => ({ id: row.id, sceneKey: row.scene_key })))
      expect(query).toHaveBeenCalledTimes(1)
      expect(query).toHaveBeenCalledWith(sql)
    }
  })

  it.each(reads)('$name read: returns an empty list for an empty table', async ({ read }) => {
    expect(await read(fakeDb([]).db)).toStrictEqual([])
  })

  it.each(reads)('$name read: returns only id and sceneKey, whatever else a row carries', async ({ read }) => {
    const { db } = fakeDb([{ id: 5, scene_key: 'promotions', stable_id: 'scene-promotions', created_at: '2026-11-12T23:51:54.165Z', ordered_products: [9] }])
    expect(await read(db)).toStrictEqual([{ id: 5, sceneKey: 'promotions' }])
  })

  it.each(reads)('$name read: refuses the whole result when any row is unreadable', async ({ read, operation }) => {
    const changes: Record<string, unknown>[] = [
      { id: '2' }, { id: 0 }, { id: -2 }, { id: 2.5 }, { id: null }, { id: undefined }, { id: Number.MAX_SAFE_INTEGER + 1 },
      { scene_key: '' }, { scene_key: null }, { scene_key: undefined }, { scene_key: 2 }, { scene_key: ['rings'] },
      { id: 1 }, // the id of another row
      { scene_key: 'necklaces' }, // the key of another row
    ]
    for (const change of changes) {
      const { db } = fakeDb([rows[0], { ...rows[1], ...change }, rows[2]])
      await expect(read(db), JSON.stringify(change)).rejects.toMatchObject({ category: 'unreadable', operation, message: `${operation}: unreadable` })
    }
    for (const result of [null, undefined, 'rows', { id: 1, scene_key: 'rings' }, [null], ['rings'], [[1, 'rings']], [1]]) {
      await expect(read(fakeDb(result).db), JSON.stringify(result)).rejects.toMatchObject({ category: 'unreadable', operation })
    }
  })

  it('maps one row without a connection, for the operation it is given', () => {
    expect(sceneFromRow({ id: 3, scene_key: 'necklaces' }, 'x')).toStrictEqual({ id: 3, sceneKey: 'necklaces' })
    const error = (() => { try { return sceneFromRow({ id: 3 }, 'x') } catch (caught) { return caught } })()
    expect(error).toBeInstanceOf(NativeOperationError)
    expect(error).toMatchObject({ operation: 'x', category: 'unreadable' })
  })

  it('refuses a row that is not an object with a NativeOperationError, never a TypeError', () => {
    for (const row of [null, undefined, 'rings', 7, true, [], [1, 'rings']]) {
      const refused = (() => { try { return sceneFromRow(row, 'x') } catch (caught) { return caught } })()
      expect(refused, JSON.stringify(row)).toBeInstanceOf(NativeOperationError)
      expect(refused).toMatchObject({ operation: 'x', category: 'unreadable' })
    }
  })

  it.each(reads)('$name read: reports a driver failure without its message, SQL, values or cause', async ({ read, operation }) => {
    const marker = 'TEST04-SYNTHETIC-SECRET-MARKER'
    const driverError = Object.assign(new Error(`permission denied for table jewelry_scenes "${marker}"`), { code: '42501', detail: marker, where: marker, table: 'jewelry_scenes', query: `SELECT '${marker}'`, parameters: [marker] })
    const { db } = fakeDb(() => Promise.reject(driverError))
    const error = await read(db).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(NativeOperationError)
    expect(error).toMatchObject({ category: 'unavailable', sqlState: '42501', message: `${operation}: unavailable` })
    const failure = error as NativeOperationError
    expect(failure.cause).toBeUndefined()
    for (const text of [failure.message, String(failure), JSON.stringify(failure), failure.stack ?? '']) {
      expect(text).not.toContain(marker)
      expect(text).not.toMatch(/jewelry_scenes|SELECT|permission/)
    }
  })

  it('keeps no SQLSTATE that is not exactly five characters', async () => {
    for (const code of ['not-a-code', '4250', '42501;', 42501, undefined]) {
      const { db } = fakeDb(() => Promise.reject(Object.assign(new Error('x'), { code })))
      await expect(readPublicScenesNative(db)).rejects.toMatchObject({ category: 'unavailable', sqlState: null })
    }
  })

  it('does not copy row contents into an unreadable error', async () => {
    const marker = 'test04-row-marker'
    const { db } = fakeDb([{ id: 'not-an-id', scene_key: marker }])
    const error = await readPublicScenesNative(db).catch((caught: unknown) => caught) as NativeOperationError
    expect(error).toMatchObject({ category: 'unreadable' })
    for (const text of [error.message, JSON.stringify(error), error.stack ?? '']) expect(text).not.toContain(marker)
  })
})
