// The native store-currency change on scripted connections: refusals before
// any connection, the path detection, the definer path and the direct path,
// the guard's refusal and sanitized failures. The real database, under the
// staged logins, is outside these unit tests.
import { describe, expect, it } from 'vitest'

import { AUTHORITY_HOLD_INSTALLED_SQL, AUTHORITY_HOLD_SQL } from '../../auth/authority-hold'
import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { ConnectionProvider, DedicatedConnection, ExtendedQuery } from '../../db/connection'
import { refusedStatement } from '../../db/transaction'
import { NativeOperationError } from '../../security/native-error'
import { LOCK_TIMEOUT_SQL, LOCK_TIMEOUT_STRICTER_SQL } from '../catalog-writes/shared'
import { CURRENCY_GUARD, setStoreCurrencyNative, STORE_CURRENCY_DEFINER_STATES as D, STORE_CURRENCY_WRITE_REASONS as R, STORE_CURRENCY_WRITE_SQL as S } from './currency-write'

type Answer = { rows?: unknown[]; command?: string } | Error
type Sent = { text: string; values: unknown[] }

const SECRET = 'priced records exist in relation jewelry_products (secret-4242)'
const serverError = (code: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(SECRET), { code, severity: 'ERROR', detail: SECRET, ...extra })
const BEGIN = 'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE'
const SESSION = '0b3a9c1e-5d2f-4a7b-9c8d-1e2f3a4b5c6d'

function scripted(answers: Map<string, Answer> = new Map(), installed = false) {
  const sent: Sent[] = []
  let connects = 0
  const defaults = (text: string): Answer => {
    if (text.startsWith('BEGIN')) return { command: 'BEGIN' }
    if (text === 'COMMIT') return { command: 'COMMIT' }
    if (text === 'ROLLBACK') return { command: 'ROLLBACK' }
    if (text === S.definerInstalled) return { rows: [{ installed }] }
    // 040's hold is installed with the definers.
    if (text === AUTHORITY_HOLD_INSTALLED_SQL) return { rows: [{ installed, v3: false }] }
    if (text === AUTHORITY_HOLD_SQL) return { rows: [{ held: true }] }
    if (text === LOCK_TIMEOUT_STRICTER_SQL) return { rows: [{ stricter: false }] }
    if (text === S.byDefiner) return { rows: [{ currency: 'USD' }] }
    if (text === S.update) return { rows: [{ currency: 'USD' }] }
    return { rows: [] }
  }
  const connection = {
    async query(config: string | ExtendedQuery) {
      const text = typeof config === 'string' ? config : config.text
      const values = typeof config === 'string' ? [] : [...(config.values ?? [])]
      sent.push({ text, values })
      const answer = answers.get(text) ?? defaults(text)
      if (answer instanceof Error) throw answer
      return { rows: answer.rows ?? [], command: answer.command ?? text.split(' ')[0] }
    },
    release() { return undefined },
    on() { return undefined },
    off() { return undefined },
  } as unknown as DedicatedConnection
  const provider: ConnectionProvider = { connect: async () => { connects += 1; return connection } }
  return { provider, sent, texts: () => sent.map((entry) => entry.text), connects: () => connects }
}

const owner = Object.freeze({ kind: 'owner', userId: 7 }) as OwnerPrincipal

async function failure(promise: Promise<unknown>): Promise<NativeOperationError> {
  const error = await promise.then(() => null, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(NativeOperationError)
  const serialized = JSON.stringify(error) + String((error as Error).message) + String((error as Error).stack ?? '')
  for (const secret of ['secret-4242', 'jewelry_products', 'priced records']) expect(serialized).not.toContain(secret)
  return error as NativeOperationError
}

describe('native store-currency change', () => {
  it('sends statements the transaction handle accepts, all constant', () => {
    for (const text of Object.values(S)) expect(refusedStatement(text), text).toBe(false)
    expect(S.update).toContain('$1::public.enum_store_currency_currency')
    expect(S.byDefiner).toBe('SELECT public.djs_store_currency_set($1::integer, $2::text, $3::text) AS currency')
  })

  it('refuses a missing principal or an unauthorized currency before any connection', async () => {
    const db = scripted()
    expect(await failure(setStoreCurrencyNative(db.provider, { kind: 'owner', userId: 7 } as OwnerPrincipal, 'USD'))).toMatchObject({ category: 'forbidden' })
    for (const currency of ['GBP', 'usd', '', null, 1]) {
      expect(await failure(setStoreCurrencyNative(db.provider, owner, currency))).toMatchObject({ category: 'invalid', reason: R['currency-invalid'] })
    }
    expect(db.connects()).toBe(0)
  })

  it('without the definer: the global\'s edit locks, then the row, after the lock cap (Payload\'s writes)', async () => {
    const db = scripted()
    expect(await setStoreCurrencyNative(db.provider, owner, 'USD')).toEqual({ currency: 'USD' })
    expect(db.texts()).toEqual([BEGIN, S.definerInstalled, LOCK_TIMEOUT_STRICTER_SQL, LOCK_TIMEOUT_SQL, S.deleteEditLocks, S.update, 'COMMIT'])
    expect(db.sent.find((entry) => entry.text === S.update)?.values).toEqual(['USD'])
  })

  it('with the definer: only the definer, with the owner, the session and the code; no session id is refused before it', async () => {
    const db = scripted(new Map(), true)
    expect(await setStoreCurrencyNative(db.provider, owner, 'USD', { sessionId: SESSION, generation: 3 })).toEqual({ currency: 'USD' })
    expect(db.texts()).toEqual([BEGIN, S.definerInstalled, AUTHORITY_HOLD_INSTALLED_SQL, AUTHORITY_HOLD_SQL, S.byDefiner, 'COMMIT'])
    expect(db.sent.find((entry) => entry.text === AUTHORITY_HOLD_SQL)?.values).toEqual([7, SESSION, 3])
    // A revoked session is forbidden; no trusted generation, or a fenced one, unavailable; nothing is set.
    const fencedCases: [number | undefined, Answer | undefined, string][] = [[3, serverError('DC002'), 'forbidden'], [undefined, undefined, 'unavailable'], [3, serverError('DC008'), 'unavailable']]
    for (const [generation, hold, category] of fencedCases) {
      const fenced = scripted(new Map<string, Answer>(hold ? [[AUTHORITY_HOLD_SQL, hold]] : []), true)
      expect(await failure(setStoreCurrencyNative(fenced.provider, owner, 'USD', { sessionId: SESSION, generation }))).toMatchObject({ category })
      expect(fenced.texts()).not.toContain(S.byDefiner)
      expect(fenced.texts().at(-1)).toBe('ROLLBACK')
    }
    expect(db.sent[4].values).toEqual([7, SESSION, 'USD'])
    for (const sessionId of [undefined, 'not-a-session']) {
      const refused = scripted(new Map(), true)
      expect(await failure(setStoreCurrencyNative(refused.provider, owner, 'USD', { sessionId }))).toMatchObject({ category: 'forbidden' })
      expect(refused.texts()).toEqual([BEGIN, S.definerInstalled, 'ROLLBACK'])
    }
  })

  it('answers the guard as currency-locked, a capped wait as busy, the definer refusals, and hides everything else', async () => {
    const guard = serverError('23514', { constraint: CURRENCY_GUARD })
    for (const [installed, text] of [[false, S.update], [true, S.byDefiner]] as const) {
      const cases: [Error, Record<string, unknown>][] = [
        [guard, { category: 'conflict', reason: R['currency-locked'], sqlState: '23514' }],
        [serverError('55P03'), { category: 'conflict', reason: R['currency-busy'] }],
        [serverError('23514', { constraint: 'another_guard' }), { category: 'unavailable', reason: 'rolled-back', sqlState: '23514' }],
        [serverError('XX000'), { category: 'unavailable', reason: 'rolled-back' }],
      ]
      if (installed) cases.push([serverError(D.authority), { category: 'forbidden' }], [serverError(D.invalid), { category: 'invalid', reason: R['currency-invalid'] }], [serverError(D.unreadable), { category: 'unreadable' }])
      for (const [answer, expected] of cases) {
        const db = scripted(new Map([[text, answer]]), installed)
        expect(await failure(setStoreCurrencyNative(db.provider, owner, 'AED', { sessionId: SESSION, generation: 3 }))).toMatchObject(expected)
        expect(db.texts().at(-1)).toBe('ROLLBACK')
      }
    }
  })

  it('refuses an answer that is not one authorized code, and a missing singleton row', async () => {
    for (const [installed, text, rows] of [[false, S.update, []], [false, S.update, [{ currency: 'GBP' }]], [true, S.byDefiner, [{ currency: null }]]] as const) {
      const db = scripted(new Map([[text, { rows: [...rows] }]]), installed)
      expect(await failure(setStoreCurrencyNative(db.provider, owner, 'USD', { sessionId: SESSION, generation: 3 }))).toMatchObject({ category: 'unreadable' })
    }
    const odd = scripted(new Map([[S.definerInstalled, { rows: [{ installed: 'yes' }] }]]))
    expect(await failure(setStoreCurrencyNative(odd.provider, owner, 'USD', { sessionId: SESSION, generation: 3 }))).toMatchObject({ category: 'unreadable' })
  })
})
