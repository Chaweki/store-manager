// The native store-settings save on scripted connections: refusals before any connection, the definer as the only
// write path (none without it), the revision check, the refusals and sanitized failures. The real database, under the
// staged logins, is outside these unit tests.
import { describe, expect, it } from 'vitest'

import { AUTHORITY_HOLD_INSTALLED_SQL, AUTHORITY_HOLD_SQL } from '../../auth/authority-hold'
import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { ConnectionProvider, DedicatedConnection, ExtendedQuery } from '../../db/connection'
import { refusedStatement } from '../../db/transaction'
import { NativeOperationError } from '../../security/native-error'
import {
  setStoreSettingsNative, STORE_SETTINGS_DEFINER_LOOKUP, STORE_SETTINGS_DEFINER_SIGNATURE, STORE_SETTINGS_DEFINER_STATES as D, STORE_SETTINGS_WRITE_REASONS as R, STORE_SETTINGS_WRITE_SQL as S,
} from './settings-write'

type Answer = { rows?: unknown[]; command?: string } | Error
type Sent = { text: string; values: unknown[] }

const SECRET = 'new row for relation "store_settings" violates check constraint (secret-4242)'
const serverError = (code: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(SECRET), { code, severity: 'ERROR', detail: SECRET, ...extra })
const BEGIN = 'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE'
const SESSION = '0b3a9c1e-5d2f-4a7b-9c8d-1e2f3a4b5c6d'
const VALUES = Object.freeze({ nameFr: 'Maison Ondaine', nameAr: 'دار أوندين', whatsapp: '+213555123456', enquiryEmail: 'contact@example.com', appointmentUrl: 'https://example.com/rdv' })
const SENT_VALUES = ['Maison Ondaine', 'دار أوندين', '+213555123456', 'contact@example.com', 'https://example.com/rdv']

function scripted(answers: Map<string, Answer> = new Map(), installed = true) {
  const sent: Sent[] = []
  let connects = 0
  const defaults = (text: string): Answer => {
    if (text.startsWith('BEGIN')) return { command: 'BEGIN' }
    if (text === 'COMMIT') return { command: 'COMMIT' }
    if (text === 'ROLLBACK') return { command: 'ROLLBACK' }
    if (text === S.definerInstalled) return { rows: [{ installed }] }
    if (text === AUTHORITY_HOLD_INSTALLED_SQL) return { rows: [{ installed: true, v3: false }] }
    if (text === AUTHORITY_HOLD_SQL) return { rows: [{ held: true }] }
    if (text === S.byDefiner) return { rows: [{ revision: 4 }] }
    // Any other statement would be a write path this module must not have.
    return new Error(`unexpected statement: ${text}`)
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
  for (const secret of ['secret-4242', 'store_settings', 'violates', 'Maison', '+213']) expect(serialized).not.toContain(secret)
  return error as NativeOperationError
}

describe('native store-settings save', () => {
  it('has two constant statements, the detection and the definer, both accepted by the transaction handle: no direct write', () => {
    expect(Object.keys(S)).toEqual(['definerInstalled', 'byDefiner'])
    for (const text of Object.values(S)) expect(refusedStatement(text), text).toBe(false)
    // The lookup names its types with their schema (STORE_SETTINGS_DEFINER_LOOKUP), the same function.
    expect(S.definerInstalled).toBe("SELECT pg_catalog.to_regprocedure('public.djs_store_settings_set(integer,pg_catalog.text,integer,pg_catalog.text,pg_catalog.text,pg_catalog.text,pg_catalog.text,pg_catalog.text)') IS NOT NULL AS installed")
    expect(STORE_SETTINGS_DEFINER_LOOKUP.split('pg_catalog.').join('')).toBe(STORE_SETTINGS_DEFINER_SIGNATURE)
    expect(STORE_SETTINGS_DEFINER_SIGNATURE).toBe('public.djs_store_settings_set(integer,text,integer,text,text,text,text,text)')
    expect(S.byDefiner).toBe('SELECT public.djs_store_settings_set($1::integer, $2::text, $3::integer, $4::text, $5::text, $6::text, $7::text, $8::text) AS revision')
    for (const text of Object.values(S)) expect(text).not.toMatch(/\b(UPDATE|INSERT|DELETE)\b/)
  })

  it('refuses a missing principal, values the table would not hold or a bad revision, before any connection', async () => {
    const db = scripted()
    expect(await failure(setStoreSettingsNative(db.provider, { kind: 'owner', userId: 7 } as OwnerPrincipal, VALUES, 3))).toMatchObject({ category: 'forbidden' })
    for (const values of [null, {}, { ...VALUES, nameFr: '' }, { ...VALUES, whatsapp: '0555 12 34 56' }, { ...VALUES, extra: 'x' }, { ...VALUES, appointmentUrl: 'http://example.com/' }]) {
      expect(await failure(setStoreSettingsNative(db.provider, owner, values, 3))).toMatchObject({ category: 'invalid', reason: R['settings-invalid'] })
    }
    for (const revision of [0, -1, 1.5, '3', null, undefined, 2 ** 31]) {
      expect(await failure(setStoreSettingsNative(db.provider, owner, VALUES, revision))).toMatchObject({ category: 'invalid', reason: R['settings-invalid'] })
    }
    expect(db.connects()).toBe(0)
  })

  it('without the definer: unavailable, settings-definer-missing; nothing but the detection is sent, with or without a session', async () => {
    for (const options of [{}, { sessionId: SESSION }, { sessionId: SESSION, generation: 3 }, { sessionId: 'not-a-session', generation: 3 }]) {
      const db = scripted(new Map(), false)
      expect(await failure(setStoreSettingsNative(db.provider, owner, VALUES, 3, options))).toMatchObject({ category: 'unavailable', reason: R['settings-definer-missing'] })
      expect(db.texts()).toEqual([BEGIN, S.definerInstalled, 'ROLLBACK'])
    }
    // An unreadable detection is not taken as either answer.
    for (const installed of ['yes', null, 1]) {
      const odd = scripted(new Map([[S.definerInstalled, { rows: [{ installed }] }]]))
      expect(await failure(setStoreSettingsNative(odd.provider, owner, VALUES, 3, { sessionId: SESSION, generation: 3 }))).toMatchObject({ category: 'unreadable' })
      expect(odd.texts()).toEqual([BEGIN, S.definerInstalled, 'ROLLBACK'])
    }
  })

  it('with the definer: the authority hold, then only the definer, with the owner, the session, the revision and the values', async () => {
    const db = scripted()
    expect(await setStoreSettingsNative(db.provider, owner, VALUES, 3, { sessionId: SESSION, generation: 3 })).toEqual({ ...VALUES, revision: 4 })
    expect(db.texts()).toEqual([BEGIN, S.definerInstalled, AUTHORITY_HOLD_INSTALLED_SQL, AUTHORITY_HOLD_SQL, S.byDefiner, 'COMMIT'])
    expect(db.sent.find((entry) => entry.text === AUTHORITY_HOLD_SQL)?.values).toEqual([7, SESSION, 3])
    expect(db.sent[4].values).toEqual([7, SESSION, 3, ...SENT_VALUES])
    // A revoked session is forbidden; no trusted generation, or a fenced one, unavailable; nothing is set.
    const fencedCases: [number | undefined, Answer | undefined, string][] = [[3, serverError('DC002'), 'forbidden'], [undefined, undefined, 'unavailable'], [3, serverError('DC008'), 'unavailable']]
    for (const [generation, hold, category] of fencedCases) {
      const fenced = scripted(new Map<string, Answer>(hold ? [[AUTHORITY_HOLD_SQL, hold]] : []))
      expect(await failure(setStoreSettingsNative(fenced.provider, owner, VALUES, 3, { sessionId: SESSION, generation }))).toMatchObject({ category })
      expect(fenced.texts()).not.toContain(S.byDefiner)
      expect(fenced.texts().at(-1)).toBe('ROLLBACK')
    }
    for (const sessionId of [undefined, 'not-a-session']) {
      const refused = scripted()
      expect(await failure(setStoreSettingsNative(refused.provider, owner, VALUES, 3, { sessionId }))).toMatchObject({ category: 'forbidden' })
      expect(refused.texts()).toEqual([BEGIN, S.definerInstalled, 'ROLLBACK'])
    }
  })

  it('answers a stale revision, a capped wait, a refused value and the definer refusals, and hides everything else', async () => {
    const cases: [Error, Record<string, unknown>][] = [
      [serverError('23514', { constraint: 'store_settings_whatsapp' }), { category: 'invalid', reason: R['settings-invalid'], sqlState: '23514' }],
      [serverError('55P03'), { category: 'conflict', reason: R['settings-busy'] }],
      [serverError(D.stale), { category: 'conflict', reason: R['settings-stale'] }],
      [serverError(D.authority), { category: 'forbidden' }],
      [serverError(D.invalid), { category: 'invalid', reason: R['settings-invalid'] }],
      [serverError(D.unreadable), { category: 'unreadable' }],
      [serverError('23514', { constraint: 'djs_currency_guard' }), { category: 'unavailable', reason: 'rolled-back', sqlState: '23514' }],
      [serverError('42501'), { category: 'unavailable', reason: 'rolled-back', sqlState: '42501' }],
      [serverError('XX000'), { category: 'unavailable', reason: 'rolled-back' }],
    ]
    for (const [answer, expected] of cases) {
      const db = scripted(new Map([[S.byDefiner, answer]]))
      expect(await failure(setStoreSettingsNative(db.provider, owner, VALUES, 3, { sessionId: SESSION, generation: 3 }))).toMatchObject(expected)
      expect(db.texts().at(-1)).toBe('ROLLBACK')
    }
  })

  it('refuses an answer that is not the next revision', async () => {
    for (const rows of [[{ revision: 3 }], [{ revision: '4' }], [{ revision: null }], [{ revision: 5 }], [{ revision: 4 }, { revision: 4 }], []]) {
      const db = scripted(new Map([[S.byDefiner, { rows }]]))
      expect(await failure(setStoreSettingsNative(db.provider, owner, VALUES, 3, { sessionId: SESSION, generation: 3 }))).toMatchObject({ category: 'unreadable' })
      expect(db.texts().at(-1)).toBe('ROLLBACK')
    }
  })
})
