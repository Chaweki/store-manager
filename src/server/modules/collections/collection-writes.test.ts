// Native collection writes on scripted connections: principal and argument
// refusals before any connection, the statement sequence of each Payload call,
// the lock first, reason codes and sanitized failures. Equivalence with Payload
// on a real database is outside these unit tests.
import { describe, expect, it } from 'vitest'

import { AUTHORITY_HOLD_INSTALLED_SQL, AUTHORITY_HOLD_SQL, AUTHORITY_OWNER_SQL, AUTHORITY_SESSION_SQL } from '../../auth/authority-hold'
import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { ConnectionProvider, DedicatedConnection, ExtendedQuery } from '../../db/connection'
import { refusedStatement } from '../../db/transaction'
import { NativeOperationError } from '../../security/native-error'
import { CATALOG_WRITE_LOCK_SQL, LOCK_TIMEOUT_SQL, LOCK_TIMEOUT_STRICTER_SQL, floorStamp, operationClock } from '../catalog-writes/shared'
import {
  COLLECTION_INPUT_REASONS, COLLECTION_SQL as S, COLLECTION_WRITE_REASONS as R,
  COLLECTION_DELETE_DEFINER_STATES, createCollectionNative, deleteCollectionNative, updateCollectionNative,
} from './collection-writes'

type Answer = { rows?: unknown[]; command?: string } | Error
type Sent = { text: string; values: unknown[] }

const SECRET = 'Key (stable_id)=(secret-bagues-4242) already exists in relation jewelry_collections'
const serverError = (code: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(SECRET), { code, severity: 'ERROR', detail: SECRET, ...extra })

/** Answers each statement from `answers` (by exact text), falling back to sensible defaults. */
function scripted(answers: Map<string, Answer | ((values: unknown[]) => Answer)> = new Map()) {
  const sent: Sent[] = []
  const releases: unknown[] = []
  let connects = 0
  let nextVersion = 500
  const defaults = (text: string): Answer => {
    if (text.startsWith('BEGIN')) return { command: 'BEGIN' }
    if (text === 'COMMIT') return { command: 'COMMIT' }
    if (text === 'ROLLBACK') return { command: 'ROLLBACK' }
    if (text === CATALOG_WRITE_LOCK_SQL) return { rows: [{ pg_advisory_xact_lock: '' }] }
    // The reviewed delete is not installed on these scripted databases (its own describe below).
    if (text === S.deleteDefinerInstalled) return { rows: [{ installed: false }] }
    if (text === LOCK_TIMEOUT_STRICTER_SQL) return { rows: [{ stricter: false }] }
    if (text === S.identifierTaken) return { rows: [{ taken: false }] }
    if (text === S.insertMain) return { rows: [{ id: 41 }] }
    if (text === S.insertVersionFromMain || text === S.insertVersionFromVersion) return { rows: [{ id: nextVersion++ }] }
    if (text === S.latestVersion) return { rows: [{ id: nextVersion - 1, stable_id: 'bagues' }] }
    if (text === S.versionNames) return { rows: [{ locale: 'fr', name: 'Ancien' }, { locale: 'ar', name: 'قديم' }] }
    if (text === S.lockMainForUpdate) return { rows: [{ status: 'draft' }] }
    if (text === S.lockMainForDelete) return { rows: [{ id: 41 }] }
    if (text === S.referenced) return { rows: [{ referenced: false }] }
    if (text === S.publishMainFromVersion || text === S.publishMainFromMain || text === S.deleteMain) return { rows: [{ id: 41 }] }
    if (text === S.mainBase) return { rows: [{ stable_id: 'bagues' }] }
    if (text === S.mainNames) return { rows: [{ locale: 'fr', name: 'Principal' }] }
    if (text === S.newestStamp) return { rows: [{ stamp: '2000-01-01T00:00:00.000Z' }] }
    return { rows: [] }
  }
  const connection = {
    async query(config: string | ExtendedQuery) {
      const text = typeof config === 'string' ? config : config.text
      const values = typeof config === 'string' ? [] : [...(config.values ?? [])]
      sent.push({ text, values })
      const scriptedAnswer = answers.get(text)
      const answer = typeof scriptedAnswer === 'function' ? scriptedAnswer(values) : scriptedAnswer ?? defaults(text)
      if (answer instanceof Error) throw answer
      return { rows: answer.rows ?? [], command: answer.command ?? text.split(' ')[0] }
    },
    release(discard?: boolean) { releases.push(discard) },
    on() { return undefined },
    off() { return undefined },
  } as unknown as DedicatedConnection
  const provider: ConnectionProvider = { connect: async () => { connects += 1; return connection } }
  return { provider, sent, releases, texts: () => sent.map((entry) => entry.text), connects: () => connects }
}

const owner = Object.freeze({ kind: 'owner', userId: 7 }) as OwnerPrincipal
const create = { stableId: 'secret-bagues-4242', nameFr: 'Bagues secrètes', nameAr: 'خواتم سرية', publish: false }
const update = { nameFr: 'Nouveau nom secret', nameAr: 'اسم سري جديد', publish: false }

async function failure(promise: Promise<unknown>): Promise<NativeOperationError> {
  const error = await promise.then(() => null, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(NativeOperationError)
  const serialized = JSON.stringify(error) + String((error as Error).message) + String((error as Error).stack ?? '')
  for (const secret of ['secret-bagues-4242', 'Bagues secrètes', 'Nouveau nom secret', 'jewelry_collections', 'already exists']) expect(serialized).not.toContain(secret)
  expect((error as Error).cause).toBeUndefined()
  return error as NativeOperationError
}

const BEGIN = 'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE'
/** The statements of `createVersion` + `enforceMaxVersions` after a version insert with `locales` locale rows. */
const versionTail = (insert: string, locales: number) => [insert, ...Array(locales).fill(S.insertVersionLocale), S.clearOlderLatest, S.pruneVersions]
const draftSave = (locales: number) => [S.latestVersion, S.versionNames, ...versionTail(S.insertVersionFromVersion, locales)]
const publication = (locales: number) => [S.latestVersion, S.versionNames, S.publishMainFromVersion, S.deleteMainLocales, ...Array(locales).fill(S.insertMainLocale), ...versionTail(S.insertVersionFromMain, locales)]

describe('native collection writes — refusals before any connection', () => {
  const principals: unknown[] = [null, undefined, {}, { kind: 'owner', userId: 7 }, Object.freeze({ kind: 'admin', userId: 7 }), Object.freeze({ kind: 'owner', userId: 0 }), Object.freeze({ kind: 'owner', userId: 1.5 }), 'owner']

  it('refuses every principal that is not an owner principal, for each operation', async () => {
    for (const principal of principals) {
      const db = scripted()
      for (const call of [
        createCollectionNative(db.provider, principal as OwnerPrincipal, create),
        updateCollectionNative(db.provider, principal as OwnerPrincipal, 41, update),
        deleteCollectionNative(db.provider, principal as OwnerPrincipal, 41),
      ]) expect(await failure(call)).toMatchObject({ category: 'forbidden', reason: null, sqlState: null })
      expect(db.connects()).toBe(0)
    }
  })

  it('checks the principal before the arguments', async () => {
    const db = scripted()
    expect(await failure(createCollectionNative(db.provider, null as unknown as OwnerPrincipal, { ...create, nameFr: '' }))).toMatchObject({ category: 'forbidden' })
    expect(await failure(deleteCollectionNative(db.provider, null as unknown as OwnerPrincipal, -1))).toMatchObject({ category: 'forbidden' })
  })

  it('refuses invalid arguments with their reason, before any connection', async () => {
    const db = scripted()
    const cases: [Promise<unknown>, string][] = [
      [createCollectionNative(db.provider, owner, { ...create, nameFr: '' }), COLLECTION_INPUT_REASONS['collection-name-fr-required']],
      [createCollectionNative(db.provider, owner, { ...create, nameAr: '' }), COLLECTION_INPUT_REASONS['collection-name-ar-required']],
      [createCollectionNative(db.provider, owner, { ...create, nameAr: 'خ'.repeat(121) }), COLLECTION_INPUT_REASONS['collection-name-too-long']],
      [createCollectionNative(db.provider, owner, { ...create, stableId: 'Secret Bagues' }), COLLECTION_INPUT_REASONS['collection-identifier-format']],
      [createCollectionNative(db.provider, owner, { ...create, publish: 'true' as unknown as boolean }), COLLECTION_INPUT_REASONS['collection-arguments']],
      [updateCollectionNative(db.provider, owner, 41, { ...update, stableId: 'other' } as typeof update), COLLECTION_INPUT_REASONS['collection-identifier-immutable']],
      [updateCollectionNative(db.provider, owner, 0, update), COLLECTION_INPUT_REASONS['collection-id-invalid']],
      [updateCollectionNative(db.provider, owner, 41, { ...update, nameFr: ' padded' }), COLLECTION_INPUT_REASONS['collection-arguments']],
      [deleteCollectionNative(db.provider, owner, 2_147_483_648), COLLECTION_INPUT_REASONS['collection-id-invalid']],
      [deleteCollectionNative(db.provider, owner, '41' as unknown as number), COLLECTION_INPUT_REASONS['collection-id-invalid']],
    ]
    for (const [call, reason] of cases) expect(await failure(call)).toMatchObject({ category: 'invalid', reason, sqlState: null })
    expect(db.connects()).toBe(0)
  })
})

describe('native collection writes — statement sequence', () => {
  it('creates a draft as payload.create (fr) then a draft save (ar), lock first, every value bound', async () => {
    const db = scripted(new Map([[S.latestVersion, { rows: [{ id: 500, stable_id: 'secret-bagues-4242' }] }], [S.versionNames, { rows: [{ locale: 'fr', name: 'Bagues secrètes' }] }]]))
    expect(await createCollectionNative(db.provider, owner, create)).toEqual({ id: 41 })
    expect(db.texts()).toEqual([
      BEGIN, CATALOG_WRITE_LOCK_SQL, LOCK_TIMEOUT_STRICTER_SQL, LOCK_TIMEOUT_SQL, S.identifierTaken,
      S.insertMain, S.insertMainLocale, ...versionTail(S.insertVersionFromMain, 1),
      ...draftSave(2),
      'COMMIT',
    ])
    for (const { text } of db.sent) {
      expect(refusedStatement(text) && !text.startsWith('BEGIN') && text !== 'COMMIT', text).toBe(false)
      for (const value of Object.values(create)) if (typeof value === 'string') expect(text).not.toContain(value)
    }
    const values = (text: string) => db.sent.filter((entry) => entry.text === text).map((entry) => entry.values)
    expect(values(S.identifierTaken)).toEqual([['secret-bagues-4242']])
    const [[stableId, mainStamp]] = values(S.insertMain)
    expect(stableId).toBe('secret-bagues-4242')
    expect(values(S.insertMainLocale)).toEqual([['Bagues secrètes', 'fr', 41]])
    const [first, second] = [...values(S.insertVersionFromMain), ...values(S.insertVersionFromVersion)]
    // The create's version copies the main row: version_updated_at = the main row's updated_at.
    expect(first).toEqual([41, 'secret-bagues-4242', mainStamp, 'draft', expect.any(String)])
    expect(Date.parse(first[4] as string)).toBeGreaterThan(Date.parse(mainStamp as string))
    // A draft save: version_updated_at = the version's own created_at = updated_at; base version 500.
    expect(second).toEqual([41, 'secret-bagues-4242', second[4], 'draft', second[4], 500])
    expect(Date.parse(second[4] as string)).toBeGreaterThan(Date.parse(first[4] as string))
    expect(values(S.insertVersionLocale)).toEqual([['Bagues secrètes', 'fr', 500], ['Bagues secrètes', 'fr', 501], ['خواتم سرية', 'ar', 501]])
    expect(values(S.clearOlderLatest)).toEqual([[41, 500, first[4]], [41, 501, second[4]]])
    expect(values(S.pruneVersions)).toEqual([[41], [41]])
    expect(db.releases).toEqual([undefined])
  })

  it('creates and publishes: the publication copies the merged latest version into the main row, then versions it', async () => {
    const db = scripted()
    await createCollectionNative(db.provider, owner, { ...create, publish: true })
    expect(db.texts().slice(-publication(2).length - 1)).toEqual([...publication(2), 'COMMIT'])
    const publish = db.sent.find((entry) => entry.text === S.publishMainFromVersion)!.values
    const version = db.sent.filter((entry) => entry.text === S.insertVersionFromMain).at(-1)!.values
    expect(version.slice(0, 4)).toEqual([41, 'bagues', publish[1], 'published'])
    expect(Date.parse(version[4] as string)).toBeGreaterThan(Date.parse(publish[1] as string))
  })

  it('renames a published collection as two publications (fr, then ar), never as a draft', async () => {
    const db = scripted(new Map([[S.lockMainForUpdate, { rows: [{ status: 'published' }] }]]))
    await updateCollectionNative(db.provider, owner, 41, { ...update, publish: false })
    expect(db.texts()).toEqual([BEGIN, CATALOG_WRITE_LOCK_SQL, LOCK_TIMEOUT_STRICTER_SQL, LOCK_TIMEOUT_SQL, S.deleteEditLocks, S.lockMainForUpdate, S.newestStamp, ...publication(2), ...publication(2), 'COMMIT'])
    expect(db.texts()).not.toContain(S.insertVersionFromVersion)
    const locales = db.sent.filter((entry) => entry.text === S.insertMainLocale).map((entry) => entry.values)
    // The base keeps its locale order; the written locale takes the new name.
    expect(locales).toEqual([['Nouveau nom secret', 'fr', 41], ['قديم', 'ar', 41], ['Ancien', 'fr', 41], ['اسم سري جديد', 'ar', 41]])
  })

  it('renames a draft as two draft saves, and publishes only when asked', async () => {
    const draft = scripted()
    await updateCollectionNative(draft.provider, owner, 41, update)
    expect(draft.texts()).toEqual([BEGIN, CATALOG_WRITE_LOCK_SQL, LOCK_TIMEOUT_STRICTER_SQL, LOCK_TIMEOUT_SQL, S.deleteEditLocks, S.lockMainForUpdate, S.newestStamp, ...draftSave(2), ...draftSave(2), 'COMMIT'])
    const published = scripted()
    await updateCollectionNative(published.provider, owner, 41, { ...update, publish: true })
    expect(published.texts()).toEqual([BEGIN, CATALOG_WRITE_LOCK_SQL, LOCK_TIMEOUT_STRICTER_SQL, LOCK_TIMEOUT_SQL, S.deleteEditLocks, S.lockMainForUpdate, S.newestStamp, ...draftSave(2), ...draftSave(2), ...publication(2), 'COMMIT'])
    const nullStatus = scripted(new Map([[S.lockMainForUpdate, { rows: [{ status: null }] }]]))
    await updateCollectionNative(nullStatus.provider, owner, 41, update)
    expect(nullStatus.texts()).toEqual(draft.texts())
  })

  it('merges from the main row when no version is flagged latest', async () => {
    const db = scripted(new Map([[S.latestVersion, { rows: [] }]]))
    await updateCollectionNative(db.provider, owner, 41, update)
    // The scripted main row has a French name only, and it does not change between the two saves.
    const fromMain = (locales: number) => [S.latestVersion, S.mainBase, S.mainNames, ...versionTail(S.insertVersionFromMain, locales)]
    expect(db.texts()).toEqual([BEGIN, CATALOG_WRITE_LOCK_SQL, LOCK_TIMEOUT_STRICTER_SQL, LOCK_TIMEOUT_SQL, S.deleteEditLocks, S.lockMainForUpdate, S.newestStamp, ...fromMain(1), ...fromMain(2), 'COMMIT'])
    const versions = db.sent.filter((entry) => entry.text === S.insertVersionFromMain).map((entry) => entry.values)
    for (const values of versions) expect(values[2]).toBe(values[4])
    expect(db.sent.filter((entry) => entry.text === S.insertVersionLocale).map((entry) => entry.values)).toEqual([['Nouveau nom secret', 'fr', 500], ['Principal', 'fr', 501], ['اسم سري جديد', 'ar', 501]])
  })

  it('deletes the versions, then the main row, after the lock, the row lock and the reference check', async () => {
    const db = scripted()
    expect(await deleteCollectionNative(db.provider, owner, 41)).toEqual({ id: 41 })
    expect(db.texts()).toEqual([BEGIN, S.deleteDefinerInstalled, CATALOG_WRITE_LOCK_SQL, LOCK_TIMEOUT_STRICTER_SQL, LOCK_TIMEOUT_SQL, S.deleteEditLocks, S.lockMainForDelete, S.referenced, S.deleteVersions, S.deleteMain, 'COMMIT'])
    expect(db.sent.slice(5, -1).every((entry) => entry.values.length === 1 && entry.values[0] === 41)).toBe(true)
  })
})

describe('native collection writes — rule refusals and failures', () => {
  it('refuses a used identifier before any insert', async () => {
    const db = scripted(new Map([[S.identifierTaken, { rows: [{ taken: true }] }]]))
    expect(await failure(createCollectionNative(db.provider, owner, create))).toMatchObject({ category: 'conflict', reason: R['collection-identifier-taken'], sqlState: null })
    expect(db.texts()).toEqual([BEGIN, CATALOG_WRITE_LOCK_SQL, LOCK_TIMEOUT_STRICTER_SQL, LOCK_TIMEOUT_SQL, S.identifierTaken, 'ROLLBACK'])
  })

  it('reports the identifier unique violation as its own conflict, and any other violation as a rollback', async () => {
    const race = scripted(new Map([[S.insertMain, serverError('23505', { constraint: 'jewelry_collections_stable_id_idx' })]]))
    expect(await failure(createCollectionNative(race.provider, owner, create))).toMatchObject({ category: 'conflict', reason: R['collection-identifier-conflict'], sqlState: '23505', message: 'collections.create: conflict' })
    expect(race.texts().at(-1)).toBe('ROLLBACK')
    const other = scripted(new Map([[S.insertMain, serverError('23505', { constraint: 'some_other_idx' })]]))
    expect(await failure(createCollectionNative(other.provider, owner, create))).toMatchObject({ category: 'unavailable', reason: 'rolled-back', sqlState: '23505' })
    const accessor = scripted(new Map([[S.insertMain, Object.defineProperty(serverError('23505'), 'constraint', { get: () => { throw new Error('getter ran') } })]]))
    expect(await failure(createCollectionNative(accessor.provider, owner, create))).toMatchObject({ category: 'unavailable', reason: 'rolled-back' })
    const publish = scripted(new Map<string, Answer>([[S.lockMainForUpdate, { rows: [{ status: 'published' }] }], [S.publishMainFromVersion, serverError('23505', { constraint: 'jewelry_collections_stable_id_idx' })]]))
    expect(await failure(updateCollectionNative(publish.provider, owner, 41, update))).toMatchObject({ category: 'conflict', reason: R['collection-identifier-conflict'] })
  })

  it('answers not-found for a missing collection, with nothing written', async () => {
    for (const [call, lock] of [
      [(db: ReturnType<typeof scripted>) => updateCollectionNative(db.provider, owner, 41, update), S.lockMainForUpdate],
      [(db: ReturnType<typeof scripted>) => deleteCollectionNative(db.provider, owner, 41), S.lockMainForDelete],
    ] as const) {
      const db = scripted(new Map([[lock, { rows: [] }]]))
      expect(await failure(call(db))).toMatchObject({ category: 'not-found', reason: R['collection-not-found'] })
      // The edit-lock removal precedes the row lock, as in Payload; the rollback undoes it.
      // A delete first asks whether the reviewed delete is installed (it is not here).
      const detection = lock === S.lockMainForDelete ? [S.deleteDefinerInstalled] : []
      expect(db.texts()).toEqual([BEGIN, ...detection, CATALOG_WRITE_LOCK_SQL, LOCK_TIMEOUT_STRICTER_SQL, LOCK_TIMEOUT_SQL, S.deleteEditLocks, lock, 'ROLLBACK'])
    }
  })

  it('refuses the delete of a collection a product or retained version uses, deleting nothing', async () => {
    const db = scripted(new Map([[S.referenced, { rows: [{ referenced: true }] }]]))
    expect(await failure(deleteCollectionNative(db.provider, owner, 41))).toMatchObject({ category: 'conflict', reason: R['collection-in-use'], sqlState: null })
    expect(db.texts()).toEqual([BEGIN, S.deleteDefinerInstalled, CATALOG_WRITE_LOCK_SQL, LOCK_TIMEOUT_STRICTER_SQL, LOCK_TIMEOUT_SQL, S.deleteEditLocks, S.lockMainForDelete, S.referenced, 'ROLLBACK'])
  })

  it('refuses to publish a merged document without its identifier or the written name, as Payload validation does', async () => {
    for (const answers of [
      new Map<string, Answer>([[S.latestVersion, { rows: [{ id: 9, stable_id: null }] }]]),
      new Map<string, Answer>([[S.latestVersion, { rows: [{ id: 9, stable_id: '' }] }]]),
      new Map<string, Answer>([[S.versionNames, { rows: [{ locale: 'ar', name: 'قديم' }] }]]),
      new Map<string, Answer>([[S.versionNames, { rows: [{ locale: 'fr', name: '' }, { locale: 'ar', name: 'قديم' }] }]]),
    ]) {
      const db = scripted(new Map([...answers, [S.lockMainForUpdate, { rows: [{ status: 'draft' }] }]]))
      // A draft rename never validates; its publication does, on the base written by the two saves.
      expect(await failure(updateCollectionNative(db.provider, owner, 41, { ...update, publish: true }))).toMatchObject({ category: 'invalid', reason: R['collection-fields-invalid'] })
      expect(db.texts()).not.toContain(S.publishMainFromVersion)
      expect(db.texts().at(-1)).toBe('ROLLBACK')
    }
  })

  it('refuses rows it did not ask for as unreadable', async () => {
    for (const answers of [
      new Map<string, Answer>([[S.insertMain, { rows: [{ id: '41' }] }]]),
      new Map<string, Answer>([[S.insertMain, { rows: [] }]]),
      new Map<string, Answer>([[S.identifierTaken, { rows: [{ taken: 'f' }] }]]),
      new Map<string, Answer>([[S.versionNames, { rows: [{ locale: 'en', name: 'x' }] }]]),
      new Map<string, Answer>([[S.versionNames, { rows: [{ locale: 'fr', name: 'x' }, { locale: 'fr', name: 'y' }] }]]),
      new Map<string, Answer>([[S.versionNames, { rows: [{ locale: 'fr', name: 4 }] }]]),
      new Map<string, Answer>([[S.latestVersion, { rows: [{ id: 0, stable_id: 'x' }] }]]),
      new Map<string, Answer>([[S.insertVersionFromMain, { rows: [null] }]]),
    ]) {
      const db = scripted(answers)
      expect(await failure(createCollectionNative(db.provider, owner, create))).toMatchObject({ category: 'unreadable' })
      expect(db.texts().at(-1)).toBe('ROLLBACK')
    }
    const status = scripted(new Map([[S.lockMainForUpdate, { rows: [{ status: 'archived' }] }]]))
    expect(await failure(updateCollectionNative(status.provider, owner, 41, update))).toMatchObject({ category: 'unreadable' })
    const referenced = scripted(new Map([[S.referenced, { rows: [{ referenced: null }] }]]))
    expect(await failure(deleteCollectionNative(referenced.provider, owner, 41))).toMatchObject({ category: 'unreadable' })
  })

  it('rolls back on a driver failure at any statement, keeping only the SQLSTATE', async () => {
    for (const [text, run] of [
      [S.deleteVersions, (db: ReturnType<typeof scripted>) => deleteCollectionNative(db.provider, owner, 41)],
      [CATALOG_WRITE_LOCK_SQL, (db: ReturnType<typeof scripted>) => createCollectionNative(db.provider, owner, create)],
      [S.clearOlderLatest, (db: ReturnType<typeof scripted>) => updateCollectionNative(db.provider, owner, 41, update)],
      [S.pruneVersions, (db: ReturnType<typeof scripted>) => createCollectionNative(db.provider, owner, create)],
    ] as const) {
      const db = scripted(new Map([[text, serverError('42501')]]))
      expect(await failure(run(db))).toMatchObject({ category: 'unavailable', reason: 'rolled-back', sqlState: '42501' })
      expect(db.texts().at(-1)).toBe('ROLLBACK')
      expect(db.texts().filter((sent) => sent === text)).toHaveLength(1)
    }
  })
})

describe('lock waits, the clock floor and the publication length rule', () => {
  it('maps a lock wait past the cap (55P03) to collection-busy, at any statement after the lock', async () => {
    for (const [text, run] of [
      [S.lockMainForUpdate, (db: ReturnType<typeof scripted>) => updateCollectionNative(db.provider, owner, 41, update)],
      [S.insertMain, (db: ReturnType<typeof scripted>) => createCollectionNative(db.provider, owner, create)],
      [S.deleteMain, (db: ReturnType<typeof scripted>) => deleteCollectionNative(db.provider, owner, 41)],
    ] as const) {
      const db = scripted(new Map([[text, serverError('55P03')]]))
      expect(await failure(run(db))).toMatchObject({ category: 'conflict', reason: R['collection-busy'], sqlState: '55P03' })
      expect(db.texts().filter((statement) => statement !== S.deleteDefinerInstalled).slice(0, 4)).toEqual([BEGIN, CATALOG_WRITE_LOCK_SQL, LOCK_TIMEOUT_STRICTER_SQL, LOCK_TIMEOUT_SQL])
      expect(db.texts().at(-1)).toBe('ROLLBACK')
    }
  })

  it('starts a rename after the newest timestamp the collection holds, even one ahead of this clock', async () => {
    const future = new Date(Date.now() + 3_600_000).toISOString()
    const db = scripted(new Map([[S.newestStamp, { rows: [{ stamp: future }] }]]))
    await updateCollectionNative(db.provider, owner, 41, update)
    const stamps = db.sent.filter((entry) => entry.text === S.insertVersionFromVersion).map((entry) => entry.values[4] as string)
    expect(stamps).toHaveLength(2)
    expect(Date.parse(stamps[0])).toBeGreaterThan(Date.parse(future))
    expect(Date.parse(stamps[1])).toBeGreaterThan(Date.parse(stamps[0]))
    for (const stamp of [null]) {
      const ignored = scripted(new Map([[S.newestStamp, { rows: [{ stamp }] }]]))
      await expect(updateCollectionNative(ignored.provider, owner, 41, update)).resolves.toEqual({ id: 41 })
    }
  })

  it('refuses a publication whose identifier or written name exceeds Payload\'s 40,000-unit text limit', async () => {
    for (const answers of [
      new Map<string, Answer>([[S.latestVersion, { rows: [{ id: 9, stable_id: 'a'.repeat(40_001) }] }]]),
      new Map<string, Answer>([[S.versionNames, { rows: [{ locale: 'fr', name: 'n'.repeat(40_001) }] }]]),
    ]) {
      const db = scripted(answers)
      expect(await failure(createCollectionNative(db.provider, owner, { ...create, publish: true }))).toMatchObject({ category: 'invalid', reason: R['collection-fields-invalid'] })
    }
    const limit = scripted(new Map([[S.latestVersion, { rows: [{ id: 9, stable_id: 'a'.repeat(40_000) }] }]]))
    await expect(createCollectionNative(limit.provider, owner, { ...create, publish: true })).resolves.toEqual({ id: 41 })
  })
})

describe('operation clock', () => {
  it('is strictly increasing within an operation, even when the clock stands still or goes back', () => {
    const readings = [1000, 1000, 999, 1005, 1005]
    const clock = operationClock(() => readings.shift()!)
    expect([clock(), clock(), clock(), clock(), clock()]).toEqual(['1970-01-01T00:00:01.000Z', '1970-01-01T00:00:01.001Z', '1970-01-01T00:00:01.002Z', '1970-01-01T00:00:01.005Z', '1970-01-01T00:00:01.006Z'])
  })

  it('keeps a stricter lock_timeout of the role or database, and lowers any other', async () => {
    const kept = scripted(new Map([[LOCK_TIMEOUT_STRICTER_SQL, { rows: [{ stricter: true }] }]]))
    await deleteCollectionNative(kept.provider, owner, 41)
    expect(kept.texts()).not.toContain(LOCK_TIMEOUT_SQL)
    const broken = scripted(new Map([[LOCK_TIMEOUT_STRICTER_SQL, { rows: [{ stricter: 't' }] }]]))
    expect(await failure(deleteCollectionNative(broken.provider, owner, 41))).toMatchObject({ category: 'unreadable' })
  })

  it('refuses a clock floor it cannot read instead of ignoring it (a year past 9999)', async () => {
    expect(floorStamp('x', null)).toBeNull()
    expect(floorStamp('x', '2026-11-13T10:00:00.000Z')).toBe('2026-11-13T10:00:00.000Z')
    for (const value of ['10000-01-01T00:00:00.000Z', 'garbage', 5, undefined]) expect(() => floorStamp('x', value)).toThrow(NativeOperationError)
    const db = scripted(new Map([[S.newestStamp, { rows: [{ stamp: '10000-01-01T00:00:00.000Z' }] }]]))
    expect(await failure(updateCollectionNative(db.provider, owner, 41, update))).toMatchObject({ category: 'unreadable' })
    expect(db.texts()).not.toContain(S.insertVersionFromVersion)
  })

  it('never reads at or before a floor set with after()', () => {
    const clock = operationClock(() => 1000)
    clock.after('1970-01-01T00:00:05.000Z')
    expect(clock()).toBe('1970-01-01T00:00:05.001Z')
    clock.after('1970-01-01T00:00:01.000Z')
    clock.after(undefined)
    clock.after('garbage')
    expect(clock()).toBe('1970-01-01T00:00:05.002Z')
  })
})

describe('collection delete through the reviewed definer (040-collection-delete.sql)', () => {
  const SESSION = '4a3c5f0e-1b2d-4c6e-8f00-123456789abc'
  const installed = (extra: [string, Answer][] = []) => scripted(new Map<string, Answer>([[S.deleteDefinerInstalled, { rows: [{ installed: true }] }], [S.deleteByDefiner, { rows: [{ id: 41 }] }],
    [AUTHORITY_HOLD_INSTALLED_SQL, { rows: [{ installed: true, v3: false }] }], [AUTHORITY_HOLD_SQL, { rows: [{ held: true }] }], ...extra]))

  it('holds the fence, the owner and the session first (040\'s hold), then calls only the definer, with the owner, the session and the id', async () => {
    const db = installed()
    expect(await deleteCollectionNative(db.provider, owner, 41, { sessionId: SESSION, generation: 3 })).toEqual({ id: 41 })
    expect(db.texts()).toEqual([BEGIN, S.deleteDefinerInstalled, AUTHORITY_HOLD_INSTALLED_SQL, AUTHORITY_HOLD_SQL, S.deleteByDefiner, 'COMMIT'])
    expect(db.sent[3].values).toEqual([7, SESSION, 3])
    expect(db.sent[4].values).toEqual([7, SESSION, 41])
  })

  it('writes nothing without a trusted generation, or at another one (fenced: unavailable)', async () => {
    for (const [generation, extra] of [[undefined, []], [null, []], [0, []], [3, [[AUTHORITY_HOLD_SQL, serverError('DC008')]]]] as [number | null | undefined, [string, Answer][]][]) {
      const db = installed(extra)
      expect(await failure(deleteCollectionNative(db.provider, owner, 41, { sessionId: SESSION, generation }))).toMatchObject({ category: 'unavailable', reason: null, sqlState: null })
      expect(db.texts()).not.toContain(S.deleteByDefiner)
      expect(db.texts().at(-1)).toBe('ROLLBACK')
    }
  })

  it('refuses without a well-formed session id, before calling it', async () => {
    for (const sessionId of [undefined, '', 'not-a-session', SESSION.toUpperCase()]) {
      const db = installed()
      expect(await failure(deleteCollectionNative(db.provider, owner, 41, { sessionId }))).toMatchObject({ category: 'forbidden' })
      expect(db.texts()).toEqual([BEGIN, S.deleteDefinerInstalled, 'ROLLBACK'])
    }
  })

  it('answers the definer refusals as the direct path does, a capped wait as busy, anything else as a failure', async () => {
    const D = COLLECTION_DELETE_DEFINER_STATES
    const cases: [Answer, Partial<NativeOperationError>][] = [
      [serverError(D.authority), { category: 'forbidden' }],
      [serverError(D.notFound), { category: 'not-found', reason: R['collection-not-found'] }],
      [serverError(D.inUse), { category: 'conflict', reason: R['collection-in-use'] }],
      [serverError(D.invalid), { category: 'invalid', reason: COLLECTION_INPUT_REASONS['collection-id-invalid'] }],
      [serverError('55P03'), { category: 'conflict', reason: R['collection-busy'] }],
      [serverError('42501'), { category: 'unavailable', sqlState: '42501' }],
      [{ rows: [{ id: 42 }] }, { category: 'unreadable' }],
    ]
    for (const [answer, expected] of cases) {
      const db = installed([[S.deleteByDefiner, answer]])
      expect(await failure(deleteCollectionNative(db.provider, owner, 41, { sessionId: SESSION, generation: 3 }))).toMatchObject(expected)
      expect(db.texts().at(-1)).toBe('ROLLBACK')
    }
  })

  it('refuses an unreadable detection', async () => {
    const db = scripted(new Map([[S.deleteDefinerInstalled, { rows: [{ installed: 'yes' }] }]]))
    expect(await failure(deleteCollectionNative(db.provider, owner, 41, { sessionId: SESSION }))).toMatchObject({ category: 'unreadable' })
    expect(db.texts()).not.toContain(S.deleteMain)
  })
})

describe('the owner session hold of the collection create and rename (src/server/auth/authority-hold.ts)', () => {
  const SESSION = '4a3c5f0e-1b2d-4c6e-8f00-123456789abc'
  const held = (installed: boolean, extra: [string, Answer][] = []) => scripted(new Map<string, Answer>([[AUTHORITY_HOLD_INSTALLED_SQL, { rows: [{ installed, v3: false }] }],
    [AUTHORITY_HOLD_SQL, { rows: [{ held: true }] }], [AUTHORITY_OWNER_SQL, { rows: [{ held: 1 }] }], [AUTHORITY_SESSION_SQL, { rows: [{ held: 1 }] }], ...extra]))

  it('locks the owner and the session first, before the catalog write lock: through the definer where installed, directly otherwise', async () => {
    const definer = held(true)
    expect(await createCollectionNative(definer.provider, owner, create, { sessionId: SESSION, generation: 3 })).toEqual({ id: 41 })
    expect(definer.texts().slice(0, 4)).toEqual([BEGIN, AUTHORITY_HOLD_INSTALLED_SQL, AUTHORITY_HOLD_SQL, CATALOG_WRITE_LOCK_SQL])
    expect(definer.sent[2].values).toEqual([7, SESSION, 3])
    const direct = held(false)
    expect(await updateCollectionNative(direct.provider, owner, 41, update, { sessionId: SESSION })).toEqual({ id: 41 })
    expect(direct.texts().slice(0, 5)).toEqual([BEGIN, AUTHORITY_HOLD_INSTALLED_SQL, AUTHORITY_OWNER_SQL, AUTHORITY_SESSION_SQL, CATALOG_WRITE_LOCK_SQL])
    expect(direct.sent.slice(2, 4).map((entry) => entry.values)).toEqual([[7], [7, SESSION]])
    // Without a session option (the module's direct callers), no hold: the sequences above are unchanged.
    const none = held(true)
    await createCollectionNative(none.provider, owner, create)
    expect(none.texts()).not.toContain(AUTHORITY_HOLD_INSTALLED_SQL)
  })

  it('refuses a session it cannot confirm as forbidden, before the catalog write lock, rolled back', async () => {
    const cases: [boolean, [string, Answer][]][] = [
      [true, [[AUTHORITY_HOLD_SQL, serverError('DC002')]]],
      [true, [[AUTHORITY_HOLD_SQL, { rows: [{ held: false }] }]]],
      [false, [[AUTHORITY_OWNER_SQL, { rows: [] }]]],
      [false, [[AUTHORITY_SESSION_SQL, { rows: [] }]]],
    ]
    for (const [installed, extra] of cases) {
      const db = held(installed, extra)
      expect(await failure(createCollectionNative(db.provider, owner, create, { sessionId: SESSION, generation: 3 }))).toMatchObject({ category: 'forbidden', reason: null, sqlState: null })
      expect(db.texts()).not.toContain(CATALOG_WRITE_LOCK_SQL)
      expect(db.texts().at(-1)).toBe('ROLLBACK')
    }
    // Where the hold is installed: no trusted generation, or a closed or foreign fence (DC008), writes
    // nothing and is unavailable (503), not forbidden. Without the definer (no fence) the generation is not needed.
    for (const [generation, extra] of [[undefined, []], [0, []], [3, [[AUTHORITY_HOLD_SQL, serverError('DC008')]]]] as [number | undefined, [string, Answer][]][]) {
      const db = held(true, extra)
      expect(await failure(createCollectionNative(db.provider, owner, create, { sessionId: SESSION, generation }))).toMatchObject({ category: 'unavailable', reason: null, sqlState: null })
      expect(db.texts()).not.toContain(CATALOG_WRITE_LOCK_SQL)
      expect(db.texts().at(-1)).toBe('ROLLBACK')
    }
    expect(await updateCollectionNative(held(false).provider, owner, 41, update, { sessionId: SESSION })).toEqual({ id: 41 })
    // Without a well-formed session id: refused before any statement of the hold.
    for (const sessionId of [undefined, 'not-a-session']) {
      const db = held(true)
      expect(await failure(updateCollectionNative(db.provider, owner, 41, update, { sessionId }))).toMatchObject({ category: 'forbidden' })
      expect(db.texts()).toEqual([BEGIN, 'ROLLBACK'])
    }
  })
})
