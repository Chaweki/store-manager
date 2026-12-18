// The shared contract: the categories and reason codes added for the native writes and authentication.
import { describe, expect, it } from 'vitest'

import { isServerError, NativeOperationError, nativeReasons, sqlStateOf, unavailable, type NativeReason } from './native-error'

const R = nativeReasons('duplicate-slug', 'photo-limit-10')

describe('NativeOperationError contract', () => {
  it('keeps the fixed message and serializes only its own fields', () => {
    const error = new NativeOperationError('collections.update', 'conflict', '23505', R['duplicate-slug'])
    expect(error.message).toBe('collections.update: conflict')
    expect(error.toJSON()).toEqual({ name: 'NativeOperationError', operation: 'collections.update', category: 'conflict', sqlState: '23505', reason: 'duplicate-slug' })
    expect(new NativeOperationError('op', 'forbidden').reason).toBeNull()
  })

  it('declares reasons from literals only and refuses malformed codes loudly', () => {
    expect(R['photo-limit-10']).toBe('photo-limit-10')
    expect(Object.isFrozen(R)).toBe(true)
    for (const code of ['Duplicate slug', 'slug=ring-01', 'a'.repeat(65), '-leading', 'trailing-', 'two--dashes', 'snake_case', 'x\ny', '']) {
      expect(() => nativeReasons(code as 'x'), JSON.stringify(code)).toThrow('Invalid native reason code')
    }
    const runtimeValue: string = 'type-check-only-value'
    // @ts-expect-error a non-literal string cannot be declared as a reason
    expect(() => nativeReasons(runtimeValue)).not.toThrow()
  })

  it('drops a reason that was never declared, even if it is well formed', () => {
    // A module that casts data to a reason (here a slug or an id) gets no reason at all.
    for (const value of ['gold-ring-18k', 'a1b2c3d4-0000-4000-8000-000000000000', 'not-declared-anywhere']) {
      expect(new NativeOperationError('op', 'invalid', null, value as NativeReason).reason, value).toBeNull()
    }
  })

  it('keeps only a server SQLSTATE, read from own data properties', () => {
    expect(unavailable('op', { code: '42501', message: 'permission denied for table users' }).toJSON()).toEqual({ name: 'NativeOperationError', operation: 'op', category: 'unavailable', sqlState: '42501', reason: null })
    expect(unavailable('op', { code: 'ECONNREFUSED' }).sqlState).toBeNull()
    // Node socket errors: five-letter codes with errno/syscall are not SQLSTATEs.
    expect(sqlStateOf(Object.assign(new Error('write EPIPE'), { code: 'EPIPE', errno: -32, syscall: 'write' }))).toBeNull()
    expect(sqlStateOf({ code: '40001' })).toBe('40001')
    expect(sqlStateOf({ code: '4000' })).toBeNull()
    expect(sqlStateOf(Object.create({ code: '40001' }))).toBeNull()
  })

  it('never runs a getter, in sqlStateOf or in unavailable', () => {
    let read = false
    const getter = Object.defineProperty({}, 'code', { get: () => { read = true; throw new Error('getter ran') } })
    expect(sqlStateOf(getter)).toBeNull()
    expect(unavailable('op', getter).sqlState).toBeNull()
    expect(read).toBe(false)
  })

  it('recognizes a PostgreSQL ErrorResponse by its own severity and code', () => {
    expect(isServerError(Object.assign(new Error('x'), { code: '40001', severity: 'ERROR' }))).toBe(true)
    expect(isServerError(Object.assign(new Error('x'), { code: '40001' }))).toBe(false)
    expect(isServerError(Object.assign(new Error('x'), { code: 'EPIPE', severity: 'ERROR', errno: -32 }))).toBe(false)
  })
})
