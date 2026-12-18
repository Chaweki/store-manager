// The native photo record on scripted connections and a scripted storage:
// refusals before any connection, the name choice (Payload's suffixes, the
// reservation, the row and storage checks), the order "reserve → store →
// record", and what is removed on each failure. The real database, under the
// staged logins, is outside these unit tests.
import { describe, expect, it } from 'vitest'

import { AUTHORITY_HOLD_INSTALLED_SQL, AUTHORITY_HOLD_SQL, V3_AUTHORITY_HOLD_SQL } from '../../auth/authority-hold'
import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { ConnectionProvider, DedicatedConnection, ExtendedQuery } from '../../db/connection'
import { refusedStatement } from '../../db/transaction'
import { NativeOperationError } from '../../security/native-error'
import { LOCK_TIMEOUT_SQL, LOCK_TIMEOUT_STRICTER_SQL } from '../catalog-writes/shared'
import {
  createPhotoNative, incrementPhotoName, isStorablePhotoName, MAX_NAME_CANDIDATES, PHOTO_CREATE_DEFINER_STATES as D, PHOTO_CREATE_REASONS as R,
  PHOTO_CREATE_SQL as S, type NativePhotoRecord, type PhotoObjectStorage,
} from './photo-create'

type Answer = { rows?: unknown[]; command?: string } | Error
type Sent = { text: string; values: unknown[] }
type Responder = Answer | ((values: unknown[]) => Answer)

const SECRET = 'duplicate key value violates unique constraint jewelry_media_filename_idx (secret-4242)'
const serverError = (code: string) => Object.assign(new Error(SECRET), { code, severity: 'ERROR', detail: SECRET })
const BEGIN = 'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE'
const SESSION = '0b3a9c1e-5d2f-4a7b-9c8d-1e2f3a4b5c6d'

function scripted(answers: Map<string, Responder> = new Map(), installed = false, events: string[] = []) {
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
    if (text === S.reserveName) return { rows: [{ reserved: true }] }
    if (text === S.nameRecorded) return { rows: [{ recorded: false }] }
    if (text === S.byDefiner || text === S.insert) return { rows: [{ id: 91 }] }
    return { rows: [] }
  }
  const connection = {
    async query(config: string | ExtendedQuery) {
      const text = typeof config === 'string' ? config : config.text
      const values = typeof config === 'string' ? [] : [...(config.values ?? [])]
      sent.push({ text, values })
      events.push(`sql:${text === S.reserveName || text === S.nameRecorded ? `${text === S.reserveName ? 'reserve' : 'recorded'} ${String(values[0])}` : text.split(/\s/)[0]}`)
      const scriptedAnswer = answers.get(text)
      const answer = typeof scriptedAnswer === 'function' ? scriptedAnswer(values) : scriptedAnswer ?? defaults(text)
      if (answer instanceof Error) throw answer
      return { rows: answer.rows ?? [], command: answer.command ?? text.split(' ')[0] }
    },
    release() { return undefined },
    on() { return undefined },
    off() { return undefined },
  } as unknown as DedicatedConnection
  const provider: ConnectionProvider = { connect: async () => { connects += 1; return connection } }
  return { provider, sent, events, texts: () => sent.map((entry) => entry.text), connects: () => connects }
}

/** A storage that records every call into `events` (shared with the database), with optional failures. */
function storage(events: string[], options: { stored?: readonly string[]; existsFails?: boolean; storeFails?: boolean; removeFails?: boolean } = {}): PhotoObjectStorage {
  return {
    async exists(name) { events.push(`exists ${name}`); if (options.existsFails) throw new Error(SECRET); return (options.stored ?? []).includes(name) },
    async store(name) { events.push(`store ${name}`); if (options.storeFails) throw new Error(SECRET) },
    async remove(name) { events.push(`remove ${name}`); if (options.removeFails) throw new Error(SECRET) },
  }
}

const owner = Object.freeze({ kind: 'owner', userId: 7 }) as OwnerPrincipal
const record: NativePhotoRecord = { filename: 'bague-secret.jpg', mimeType: 'image/jpeg', filesize: 120_000, width: 900, height: 800, altFr: null, altAr: null }

async function failure(promise: Promise<unknown>): Promise<NativeOperationError> {
  const error = await promise.then(() => null, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(NativeOperationError)
  const serialized = JSON.stringify(error) + String((error as Error).message) + String((error as Error).stack ?? '')
  for (const secret of ['secret-4242', 'bague-secret', 'jewelry_media']) expect(serialized).not.toContain(secret)
  return error as NativeOperationError
}

describe('native photo record: names', () => {
  it('increments a taken name as Payload 3.90.2 does', () => {
    expect(incrementPhotoName('ring.jpg')).toBe('ring-1.jpg')
    expect(incrementPhotoName('ring-1.jpg')).toBe('ring-2.jpg')
    expect(incrementPhotoName('ring-99.JPG')).toBe('ring-100.JPG')
    expect(incrementPhotoName('ring-007.webp')).toBe('ring-8.webp')
    expect(incrementPhotoName('a.b.png')).toBe('a.b-1.png')
  })

  it('stores only plain names whose extension is the type\'s, never a device name', () => {
    expect(isStorablePhotoName('Ring.JPEG', 'image/jpeg')).toBe(true)
    expect(isStorablePhotoName('ring.webp', 'image/webp')).toBe(true)
    for (const [name, type] of [['ring.png', 'image/jpeg'], ['../ring.jpg', 'image/jpeg'], ['ring..jpg', 'image/jpeg'], ['.jpg', 'image/jpeg'], ['ri ng.jpg', 'image/jpeg'],
      ['con.jpg', 'image/jpeg'], ['LPT1.png', 'image/png'], [`${'a'.repeat(252)}.jpg`, 'image/jpeg'], [42, 'image/jpeg']] as const) {
      expect(isStorablePhotoName(name, type), String(name)).toBe(false)
    }
  })

  it('sends statements the transaction handle accepts, all constant', () => {
    for (const text of Object.values(S)) expect(refusedStatement(text), text).toBe(false)
    expect(S.byDefiner).toBe('SELECT public.djs_media_create($1::integer, $2::text, $3::text, $4::text, $5::integer, $6::integer, $7::integer, $8::text, $9::text) AS id')
  })
})

describe('native photo record: the operation', () => {
  it('refuses a missing principal or a record no valid upload has, before any connection', async () => {
    const events: string[] = []
    const db = scripted(new Map(), false, events)
    expect(await failure(createPhotoNative(db.provider, { kind: 'owner', userId: 7 } as OwnerPrincipal, record, { storage: storage(events) }))).toMatchObject({ category: 'forbidden' })
    for (const patch of [{ filename: 'bague.png' }, { mimeType: 'image/gif' }, { filesize: 0 }, { filesize: 4_400_001 }, { width: 399 }, { height: 8001 }, { width: 900.5 }, { altFr: 'x'.repeat(40_001) }, { altAr: 7 }]) {
      expect(await failure(createPhotoNative(db.provider, owner, { ...record, ...patch } as NativePhotoRecord, { storage: storage(events) })), JSON.stringify(patch).slice(0, 40)).toMatchObject({ category: 'invalid', reason: R['photo-input-invalid'] })
    }
    expect(db.connects()).toBe(0)
    expect(events).toEqual([])
  })

  it('without the definer: reserves the name, checks the row and storage, stores, then inserts (Payload\'s values)', async () => {
    const events: string[] = []
    const db = scripted(new Map(), false, events)
    expect(await createPhotoNative(db.provider, owner, { ...record, altFr: 'Bague', altAr: 'خاتم' }, { storage: storage(events) })).toEqual({ id: 91, filename: 'bague-secret.jpg' })
    expect(db.texts()).toEqual([BEGIN, S.definerInstalled, LOCK_TIMEOUT_STRICTER_SQL, LOCK_TIMEOUT_SQL, S.reserveName, S.nameRecorded, S.insert, 'COMMIT'])
    expect(db.sent.find((entry) => entry.text === S.insert)?.values).toEqual(['bague-secret.jpg', 'image/jpeg', 120_000, 900, 800, 'Bague', 'خاتم'])
    expect(events.filter((event) => !event.startsWith('sql:BEGIN') && !event.startsWith('sql:SELECT') && !event.startsWith('sql:SET'))).toEqual([
      'sql:reserve bague-secret.jpg', 'sql:recorded bague-secret.jpg', 'exists bague-secret.jpg', 'store bague-secret.jpg', 'sql:INSERT', 'sql:COMMIT'])
    expect(S.insert).toContain("'/api/jewelry-media/file/' || $1::text")
  })

  it('with the definer: the same order, the definer with the owner and session; no session id is refused before anything is stored', async () => {
    const events: string[] = []
    const db = scripted(new Map(), true, events)
    expect(await createPhotoNative(db.provider, owner, record, { sessionId: SESSION, generation: 3, storage: storage(events) })).toEqual({ id: 91, filename: 'bague-secret.jpg' })
    expect(db.texts()).toEqual([BEGIN, S.definerInstalled, AUTHORITY_HOLD_INSTALLED_SQL, AUTHORITY_HOLD_SQL, LOCK_TIMEOUT_STRICTER_SQL, LOCK_TIMEOUT_SQL, S.reserveName, S.nameRecorded, S.byDefiner, 'COMMIT'])
    expect(db.sent.find((entry) => entry.text === AUTHORITY_HOLD_SQL)?.values).toEqual([7, SESSION, 3])
    expect(db.sent.find((entry) => entry.text === S.byDefiner)?.values).toEqual([7, SESSION, 'bague-secret.jpg', 'image/jpeg', 120_000, 900, 800, null, null])
    for (const sessionId of [undefined, 'nope']) {
      const refusedEvents: string[] = []
      const refused = scripted(new Map(), true, refusedEvents)
      expect(await failure(createPhotoNative(refused.provider, owner, record, { sessionId, storage: storage(refusedEvents) }))).toMatchObject({ category: 'forbidden' })
      expect(refused.texts()).toEqual([BEGIN, S.definerInstalled, 'ROLLBACK'])
      expect(refusedEvents.filter((event) => !event.startsWith('sql:'))).toEqual([])
    }
  })

  it('skips a name another upload holds, a recorded name and a stored one, with Payload\'s suffixes', async () => {
    const events: string[] = []
    const db = scripted(new Map<string, Responder>([
      [S.reserveName, (values) => ({ rows: [{ reserved: values[0] !== 'bague-secret.jpg' }] })],
      [S.nameRecorded, (values) => ({ rows: [{ recorded: values[0] === 'bague-secret-1.jpg' }] })],
    ]), false, events)
    expect(await createPhotoNative(db.provider, owner, record, { storage: storage(events, { stored: ['bague-secret-2.jpg'] }) })).toEqual({ id: 91, filename: 'bague-secret-3.jpg' })
    expect(events.filter((event) => !event.startsWith('sql:BEGIN') && !event.startsWith('sql:SELECT') && !event.startsWith('sql:SET'))).toEqual([
      'sql:reserve bague-secret.jpg', 'sql:reserve bague-secret-1.jpg', 'sql:recorded bague-secret-1.jpg', 'sql:reserve bague-secret-2.jpg', 'sql:recorded bague-secret-2.jpg',
      'exists bague-secret-2.jpg', 'sql:reserve bague-secret-3.jpg', 'sql:recorded bague-secret-3.jpg', 'exists bague-secret-3.jpg', 'store bague-secret-3.jpg', 'sql:INSERT', 'sql:COMMIT'])
  })

  it('with the definer, a revoked session, no trusted generation or a fenced one stores and records nothing', async () => {
    const cases: [number | undefined, Responder | undefined, string][] = [[3, serverError('DC002'), 'forbidden'], [undefined, undefined, 'unavailable'], [3, serverError('DC008'), 'unavailable']]
    for (const [generation, hold, category] of cases) {
      const events: string[] = []
      const db = scripted(new Map<string, Responder>(hold ? [[AUTHORITY_HOLD_SQL, hold]] : []), true, events)
      expect(await failure(createPhotoNative(db.provider, owner, record, { sessionId: SESSION, generation, storage: storage(events) }))).toMatchObject({ category })
      expect(db.texts()).not.toContain(S.reserveName)
      expect(events.filter((event) => !event.startsWith('sql:'))).toEqual([])
      expect(db.texts().at(-1)).toBe('ROLLBACK')
    }
  })

  it('the V3 hold: over its rate limit (DG008) the reason « photo-rate-limited », kept apart from a closed gate (DG007) and a refused session; each before any name, object or row', async () => {
    const cases: [string, string, string | null, string | null][] = [
      ['DG008', 'unavailable', R['photo-rate-limited'], 'DG008'], ['DG007', 'unavailable', null, null], ['DG002', 'forbidden', null, null], ['DG001', 'forbidden', null, null],
    ]
    for (const [code, category, reason, sqlState] of cases) {
      const events: string[] = []
      const db = scripted(new Map<string, Responder>([[AUTHORITY_HOLD_INSTALLED_SQL, { rows: [{ installed: false, v3: true }] }], [V3_AUTHORITY_HOLD_SQL, serverError(code)]]), true, events)
      const error = await failure(createPhotoNative(db.provider, owner, record, { sessionId: SESSION, storage: storage(events) }))
      expect({ code, category: error.category, reason: error.reason, sqlState: error.sqlState }).toEqual({ code, category, reason, sqlState })
      expect(db.texts()).toEqual([BEGIN, S.definerInstalled, AUTHORITY_HOLD_INSTALLED_SQL, V3_AUTHORITY_HOLD_SQL, 'ROLLBACK'])
      // No name reserved, nothing asked of storage, nothing removed.
      expect(events.filter((event) => !event.startsWith('sql:'))).toEqual([])
    }
    // Within the limits the V3 hold lets the same upload through, in the same order.
    const events: string[] = []
    const held = scripted(new Map<string, Responder>([[AUTHORITY_HOLD_INSTALLED_SQL, { rows: [{ installed: false, v3: true }] }], [V3_AUTHORITY_HOLD_SQL, { rows: [{ held: true }] }]]), true, events)
    expect(await createPhotoNative(held.provider, owner, record, { sessionId: SESSION, storage: storage(events) })).toEqual({ id: 91, filename: 'bague-secret.jpg' })
    expect(held.texts()).toEqual([BEGIN, S.definerInstalled, AUTHORITY_HOLD_INSTALLED_SQL, V3_AUTHORITY_HOLD_SQL, LOCK_TIMEOUT_STRICTER_SQL, LOCK_TIMEOUT_SQL, S.reserveName, S.nameRecorded, S.byDefiner, 'COMMIT'])
  })

  it(`gives up after ${MAX_NAME_CANDIDATES} names, and when storage cannot answer, storing nothing`, async () => {
    const events: string[] = []
    const full = scripted(new Map([[S.nameRecorded, { rows: [{ recorded: true }] }]]), false, events)
    expect(await failure(createPhotoNative(full.provider, owner, record, { storage: storage(events) }))).toMatchObject({ category: 'unavailable', reason: R['photo-name-unavailable'] })
    expect(full.texts().filter((text) => text === S.reserveName)).toHaveLength(MAX_NAME_CANDIDATES)
    const blind = scripted()
    const blindEvents: string[] = []
    expect(await failure(createPhotoNative(blind.provider, owner, record, { storage: storage(blindEvents, { existsFails: true }) }))).toMatchObject({ category: 'unavailable', reason: R['photo-storage-unavailable'] })
    expect(blindEvents).toEqual(['exists bague-secret.jpg'])
    expect(blind.texts().at(-1)).toBe('ROLLBACK')
  })

  it('a failed store removes what may be stored, still reserved, and records nothing', async () => {
    const events: string[] = []
    const db = scripted(new Map(), true, events)
    expect(await failure(createPhotoNative(db.provider, owner, record, { sessionId: SESSION, generation: 3, storage: storage(events, { storeFails: true }) }))).toMatchObject({ category: 'unavailable', reason: R['photo-storage-unavailable'] })
    expect(events.slice(-3)).toEqual(['store bague-secret.jpg', 'remove bague-secret.jpg', 'sql:ROLLBACK'])
    expect(db.texts()).not.toContain(S.byDefiner)
  })

  it('a refused or failed row removes the stored object before the rollback; a failed removal leaves it (an orphan) and keeps the refusal', async () => {
    const cases: [Responder, Record<string, unknown>, boolean][] = [
      [serverError(D.authority), { category: 'forbidden' }, true],
      [serverError(D.nameTaken), { category: 'conflict', reason: R['photo-name-taken'] }, true],
      [serverError(D.invalid), { category: 'invalid', reason: R['photo-input-invalid'] }, true],
      [serverError('55P03'), { category: 'conflict', reason: R['photo-busy'] }, true],
      [serverError('XX000'), { category: 'unavailable', reason: 'rolled-back' }, true],
      [{ rows: [] }, { category: 'conflict', reason: R['photo-name-taken'] }, false],
      [{ rows: [{ id: 'x' }] }, { category: 'unreadable' }, false],
    ]
    for (const [answer, expected, installed] of cases) {
      for (const removeFails of [false, true]) {
        const events: string[] = []
        const db = scripted(new Map([[installed ? S.byDefiner : S.insert, answer]]), installed, events)
        expect(await failure(createPhotoNative(db.provider, owner, record, { sessionId: SESSION, generation: 3, storage: storage(events, { removeFails }) }))).toMatchObject(expected)
        expect(events.slice(-4)).toEqual(['store bague-secret.jpg', `sql:${installed ? 'SELECT' : 'INSERT'}`, 'remove bague-secret.jpg', 'sql:ROLLBACK'])
      }
    }
  })

  it('a COMMIT that fails or whose outcome is unknown removes nothing (the reservation is gone)', async () => {
    for (const [answer, reason] of [[serverError('40001'), 'rolled-back'], [serverError('08006'), 'outcome-unknown'], [{ command: 'ROLLBACK' }, 'rolled-back']] as const) {
      const events: string[] = []
      const db = scripted(new Map<string, Responder>([['COMMIT', answer]]), true, events)
      expect(await failure(createPhotoNative(db.provider, owner, record, { sessionId: SESSION, generation: 3, storage: storage(events) }))).toMatchObject({ category: 'unavailable', reason })
      expect(events.filter((event) => event.startsWith('remove'))).toEqual([])
    }
  })
})
