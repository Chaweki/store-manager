// Unit tests for the helpers private to the calculated-price native
// reads: the exact reading of `numeric` text, the stored forms, and the one
// boundary every history read goes through. No database.
import { describe, expect, it, vi } from 'vitest'

import { ACTIVATION_STATEMENT_VERSION } from '@/components/manager/calculated-price-activation-contract'
import { APPROVAL_STATEMENT_VERSION } from '@/components/manager/calculated-price-approval-contract'
import { BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION } from '@/components/manager/calculated-price-review-contract'
import { MAX_CALCULATED_DRAFT_ID } from '@/domain/calculated-price-draft'
import { MAX_GOLD_QUOTE_ID } from '@/domain/gold-quote'
import { ownerPrincipalFrom, type OwnerPrincipal } from '@/server/auth/owner-principal'
import type { Queryable } from '@/server/db/queryable'
import { NativeOperationError } from '@/server/security/native-error'
import { MAX_INT4, authorOf, isDigest, isId, isPlainObject, isStatementVersion, isUtcInstant, quoteBindingOf, readProductHistory, revisionOf, wholeNumber } from './shared'

const owner = ownerPrincipalFrom({ collection: 'users', role: 'owner', active: true, id: 7 })!
const read = { operation: 'calculated-prices.test', sql: 'SELECT 1 WHERE $1::integer > 0', fromRow: (row: unknown) => row as { id: number; productId: number } }

function fakeDb(rows: unknown) {
  const query = vi.fn(async (text: string, values?: unknown[]) => {
    void text; void values
    return { rows } as { rows: readonly unknown[] }
  })
  return { db: { query } as Queryable, query }
}

describe('calculated-price shared checks', () => {
  it('reads a whole numeric exactly, with the column scale as trailing zeros, and refuses everything else', () => {
    expect(wholeNumber('0')).toBe(0)
    expect(wholeNumber('0.000')).toBe(0)
    expect(wholeNumber('150000')).toBe(150_000)
    expect(wholeNumber('150000.00')).toBe(150_000)
    expect(wholeNumber('-42')).toBe(-42)
    expect(wholeNumber('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER)
    expect(wholeNumber('-9007199254740991')).toBe(-Number.MAX_SAFE_INTEGER)
    for (const text of [
      '9007199254740992', '9007199254740993', '-9007199254740992', '99999999999999999999', '1.5', '1.0000001', '.5', '1.', '01', '+1', '-0', '1e3', '1E3', 'NaN', 'Infinity', '-Infinity',
      '', ' 1', '1 ', '1,000', '0x10', null, undefined, 1, 1.5, 10n, true, {}, [],
    ]) expect(wholeNumber(text), String(text)).toBeUndefined()
    // parseFloat, which Payload applies to these columns, rounds the first of these to a neighbour.
    expect(Number.parseFloat('9007199254740993')).toBe(9_007_199_254_740_992)
  })

  it('accepts a revision only as a whole number from 1 to the int4 maximum', () => {
    expect(revisionOf('1')).toBe(1)
    expect(revisionOf('2.000')).toBe(2)
    expect(revisionOf('2147483647')).toBe(MAX_INT4)
    for (const text of ['0', '-1', '2147483648', '1.5', 'NaN', 1, null]) expect(revisionOf(text)).toBeUndefined()
  })

  it('checks ids, instants, digests, statement versions and plain objects by their stored forms', () => {
    for (const id of [1, MAX_INT4]) expect(isId(id)).toBe(true)
    for (const id of [0, -1, 1.5, MAX_INT4 + 1, Number.NaN, Number.POSITIVE_INFINITY, '1', 1n, null, undefined]) expect(isId(id)).toBe(false)
    expect(isUtcInstant('2026-11-06T09:00:00.000Z')).toBe(true)
    for (const text of ['2026-11-06T09:00:00Z', '2026-11-06T09:00:00.000+00:00', '2026-11-06 09:00:00.000Z', '2026-11-06T09:00:00.000000Z', new Date(0), 0, null]) expect(isUtcInstant(text)).toBe(false)
    expect(isDigest('a'.repeat(64))).toBe(true)
    for (const text of ['a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), 'g'.repeat(64), null]) expect(isDigest(text)).toBe(false)
    // The id bound is the domain's, and the statement versions in force have the stored form.
    expect(MAX_INT4).toBe(MAX_CALCULATED_DRAFT_ID)
    expect(MAX_INT4).toBe(MAX_GOLD_QUOTE_ID)
    for (const text of [BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION, APPROVAL_STATEMENT_VERSION, ACTIVATION_STATEMENT_VERSION, 'a', '9.x-y']) expect(isStatementVersion(text)).toBe(true)
    for (const text of ['', '-v1', 'V1', 'a b', 'a'.repeat(65), null]) expect(isStatementVersion(text)).toBe(false)
    for (const value of [{}, { a: 1 }, Object.create(null)]) expect(isPlainObject(value)).toBe(true)
    for (const value of [null, [], '{}', 1, new Date(0), new Map()]) expect(isPlainObject(value)).toBe(false)
  })

  it('builds an author and a quote binding only from complete stored values', () => {
    expect(authorOf(7, 'owner@example.test')).toStrictEqual({ id: 7, label: 'owner@example.test' })
    for (const [id, email] of [[null, null], [7, null], [0, 'owner@example.test'], ['7', 'owner@example.test']]) expect(authorOf(id, email)).toBeNull()
    expect(quoteBindingOf(3, '18', '2', '61.2500')).toStrictEqual({ quoteId: 3, karat: 18, revision: 2, usdPerGram: '61.2500' })
    for (const [quoteId, karat, revision, usdPerGram] of [
      [null, '18', '2', '61.2500'], [0, '18', '2', '61.2500'], [3, '19', '2', '61.2500'], [3, 18, '2', '61.2500'], [3, '18', 2, '61.2500'], [3, '18', '0', '61.2500'],
      [3, '18', '2', '61.25'], [3, '18', '2', '0.0000'], [3, '18', '2', '100000.0001'], [3, '18', '2', 61.25],
    ]) expect(quoteBindingOf(quoteId, karat, revision, usdPerGram)).toBeNull()
  })

  it('refuses the principal, then the product id, before any statement', async () => {
    const { db, query } = fakeDb([])
    for (const principal of [undefined, null, {}, { kind: 'owner', userId: 7 }, Object.freeze({ kind: 'owner', userId: 0 }), Object.freeze({ kind: 'editor', userId: 7 })]) {
      // An unacceptable principal is reported as such even when the product id is invalid too.
      for (const productId of [5, 0]) await expect(readProductHistory(read, db, principal as unknown as OwnerPrincipal, productId)).rejects.toMatchObject({ category: 'forbidden' })
    }
    for (const productId of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, MAX_INT4 + 1, Number.MAX_SAFE_INTEGER, '5', 5n, null, undefined, {}, [5], true]) {
      const error = await readProductHistory(read, db, owner, productId as unknown as number).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(NativeOperationError)
      expect(error).toMatchObject({ category: 'invalid', sqlState: null, message: 'calculated-prices.test: invalid' })
    }
    expect(query).not.toHaveBeenCalled()
  })

  it('binds the product id as the only parameter of the one statement it sends', async () => {
    const { db, query } = fakeDb([{ id: 1, productId: 5 }, { id: 4, productId: 5 }])
    expect(await readProductHistory(read, db, owner, 5)).toStrictEqual([{ id: 1, productId: 5 }, { id: 4, productId: 5 }])
    expect(query).toHaveBeenCalledTimes(1)
    expect(query).toHaveBeenCalledWith(read.sql, [5])
    expect(await readProductHistory(read, fakeDb([]).db, owner, MAX_INT4)).toStrictEqual([])
  })

  it('refuses a result that is not the requested product\'s rows in ascending id order', async () => {
    for (const rows of [
      [{ id: 1, productId: 6 }], [{ id: 1, productId: 5 }, { id: 2, productId: 6 }], // another product's row
      [{ id: 2, productId: 5 }, { id: 1, productId: 5 }], [{ id: 1, productId: 5 }, { id: 1, productId: 5 }], // out of order, duplicated
      null, undefined, {}, 'rows', 3, // not rows at all
    ]) await expect(readProductHistory(read, fakeDb(rows).db, owner, 5)).rejects.toMatchObject({ category: 'unreadable', message: 'calculated-prices.test: unreadable' })
  })

  it('lets only NativeOperationError leave, whatever the parser or the driver throws', async () => {
    const marker = 'TEST03-SHARED-MARKER'
    const throwing = { ...read, fromRow: () => { throw new TypeError(`parser saw ${marker}`) } }
    const parsed = await readProductHistory(throwing, fakeDb([{ id: 1, productId: 5 }]).db, owner, 5).catch((caught: unknown) => caught) as NativeOperationError
    expect(parsed).toBeInstanceOf(NativeOperationError)
    expect(parsed).toMatchObject({ category: 'unreadable', sqlState: null })
    const failing: Queryable = { query: () => Promise.reject(Object.assign(new Error(`relation "${marker}" does not exist`), { code: '42P01', detail: marker })) }
    const driven = await readProductHistory(read, failing, owner, 5).catch((caught: unknown) => caught) as NativeOperationError
    expect(driven).toBeInstanceOf(NativeOperationError)
    expect(driven).toMatchObject({ category: 'unavailable', sqlState: '42P01' })
    const noRows: Queryable = { query: () => Promise.resolve(undefined as unknown as { rows: readonly unknown[] }) }
    await expect(readProductHistory(read, noRows, owner, 5)).rejects.toBeInstanceOf(NativeOperationError)
    for (const failure of [parsed, driven]) {
      expect(failure.cause).toBeUndefined()
      for (const text of [failure.message, String(failure), JSON.stringify(failure), failure.stack ?? '']) expect(text).not.toContain(marker)
    }
  })
})
