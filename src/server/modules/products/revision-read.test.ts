// Unit tests for the native revision read. No database: a fake connection
// records what the module sends. The real read, on a disposable database, is
// outside these unit tests.
import { describe, expect, it, vi } from 'vitest'

import { ownerPrincipalFrom, type OwnerPrincipal } from '@/server/auth/owner-principal'
import type { Queryable } from '@/server/db/queryable'
import { NativeOperationError } from '@/server/security/native-error'
import { PRODUCT_REVISION_READ_OPERATION, REVISION_READ_SQL, readProductRevisionsNative } from './revision-read'

const owner = ownerPrincipalFrom({ collection: 'users', role: 'owner', active: true, id: 7 })!
const epoch = 'a'.repeat(32)

function fakeDb(rows: unknown, fail?: unknown) {
  const query = vi.fn(async (text: string, values?: unknown[]) => {
    void text; void values
    if (fail !== undefined) throw fail
    return { rows } as { rows: unknown[] }
  })
  return { db: { query } as Queryable, query }
}

async function failure(promise: Promise<unknown>): Promise<NativeOperationError> {
  try { await promise } catch (error) { if (error instanceof NativeOperationError) return error; throw error }
  throw new Error('expected a failure')
}

describe('native product revision read', () => {
  it('sends one read-only statement with the ids bound', async () => {
    const { db, query } = fakeDb([{ id: 3, revision: `${epoch}.4` }, { id: 9, revision: `${epoch}.1` }])
    const revisions = await readProductRevisionsNative(db, owner, [9, 3, 12])
    expect(query).toHaveBeenCalledTimes(1)
    expect(query).toHaveBeenCalledWith(REVISION_READ_SQL, [[9, 3, 12]])
    expect(REVISION_READ_SQL).toMatch(/^SELECT\s/)
    expect(REVISION_READ_SQL).not.toMatch(/\b(INSERT|UPDATE|DELETE|MERGE|TRUNCATE|CREATE|ALTER|DROP|GRANT|REVOKE|COPY|CALL|DO|LOCK|SET|FOR\s+UPDATE|FOR\s+SHARE)\b/i)
    // A missing product is simply absent.
    expect([...revisions]).toEqual([[3, `${epoch}.4`], [9, `${epoch}.1`]])
  })

  it('refuses anyone but the owner before any statement', async () => {
    const { db, query } = fakeDb([])
    for (const principal of [null, {}, { kind: 'owner', userId: 7 }, ownerPrincipalFrom({ collection: 'users', role: 'owner', active: false, id: 7 })]) {
      expect((await failure(readProductRevisionsNative(db, principal as OwnerPrincipal, [1]))).category).toBe('forbidden')
    }
    expect(query).not.toHaveBeenCalled()
  })

  it.each([[[]], [[0]], [[1, 1]], [[2_147_483_648]], [[1.5]], [Array.from({ length: 101 }, (_, index) => index + 1)]])('refuses the ids %j before any statement', async (ids) => {
    const { db, query } = fakeDb([])
    expect((await failure(readProductRevisionsNative(db, owner, ids as number[]))).category).toBe('invalid')
    expect(query).not.toHaveBeenCalled()
  })

  it.each([
    ['no revision row', [{ id: 1, revision: null }]],
    ['a malformed token', [{ id: 1, revision: '1' }]],
    ['a zero counter', [{ id: 1, revision: `${epoch}.0` }]],
    ['an id not asked for', [{ id: 2, revision: `${epoch}.1` }]],
    ['a repeated id', [{ id: 1, revision: `${epoch}.1` }, { id: 1, revision: `${epoch}.2` }]],
    ['a string id', [{ id: '1', revision: `${epoch}.1` }]],
  ])('fails closed on %s', async (_label, rows) => {
    const { db } = fakeDb(rows)
    const error = await failure(readProductRevisionsNative(db, owner, [1]))
    expect(error.category).toBe('unreadable')
    expect(error.operation).toBe(PRODUCT_REVISION_READ_OPERATION)
  })

  it('answers a driver failure without its text', async () => {
    const { db } = fakeDb([], Object.assign(new Error('relation "secret" does not exist'), { code: '42501', severity: 'ERROR' }))
    const error = await failure(readProductRevisionsNative(db, owner, [1]))
    expect(error.category).toBe('unavailable')
    expect(error.sqlState).toBe('42501')
    expect(error.message).toBe('products.revision-read: unavailable')
  })
})
