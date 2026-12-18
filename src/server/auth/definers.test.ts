// The authentication module where the reviewed definers are installed
// (database/v3/profile/07-030-runtime-auth.sql), on scripted connections:
// which statements are sent, that no direct write statement is, and how the
// definers' refusals are answered. The definers themselves, on PostgreSQL under
// the staged runtime login, are outside these unit tests.
import { pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto'

import { beforeAll, describe, expect, it } from 'vitest'

import {
  AUTH_DEFINER_SIGNATURES, AUTH_DEFINERS_SQL, RELEASE_ATTEMPT_DEFINER_SQL, RESERVE_BY_EMAIL_DEFINER_SQL, RESERVE_FOR_SESSION_DEFINER_SQL, SIGN_OUT_DEFINER_SQL,
  START_SESSION_DEFINER_SQL,
} from './definers'
import { INSERT_SESSION_SQL, reauthenticate, RELEASE_ATTEMPT_SQL, RESERVE_BY_EMAIL_SQL, RESET_ATTEMPTS_SQL, ROTATE_OUT_SQL, signIn, SIGN_IN_LOCK_SQL, UPGRADE_HASH_SQL } from './login'
import { hashPassword } from './password'
import { admitPasswordWork, createPasswordWorkLimiter, releasePasswordWork } from './password-work'
import { PASSWORD_WORK_DEFAULTS, type AuthDependencies } from './policy'
import { readSessionToken, sessionSigningKey, signSessionToken } from './session-token'
import { AUTHENTICATE_SQL, refreshSession, revealSessionId, revealSessionToken, SIGN_OUT_SQL, signOut, signOutEverywhere } from './sessions'
import { LOCK_TIMEOUT_SQL, OWNER_LOCK_SQL, PRUNE_EXPIRED_SQL } from './shared'
import type { ConnectionProvider, DedicatedConnection, ExtendedQuery } from '../db/connection'
import { NativeOperationError } from '../security/native-error'

type Answer = { rows?: unknown[]; command?: string } | Error
type Script = (text: string, values: unknown[] | undefined) => Answer

function database(script: Script) {
  const sent: { text: string; values?: unknown[] }[] = []
  async function run(text: string, values: unknown[] | undefined) {
    sent.push({ text, values })
    const answer = script(text, values)
    if (answer instanceof Error) throw answer
    return { rows: answer.rows ?? [], command: answer.command ?? (text === 'COMMIT' ? 'COMMIT' : text.split(' ')[0]) }
  }
  const provider: ConnectionProvider = {
    async connect() {
      return {
        query: (textOrConfig: string | ExtendedQuery, values?: unknown[]) => (typeof textOrConfig === 'string' ? run(textOrConfig, values) : run(textOrConfig.text, textOrConfig.values)),
        release() {}, on() {}, off() {},
      } as unknown as DedicatedConnection
    },
  }
  return { provider, sent, texts: () => sent.map((entry) => entry.text) }
}

const SECRET = `definers-unit-${'k'.repeat(40)}`
const key = sessionSigningKey(SECRET)
const deps: AuthDependencies = { signingKey: key, now: () => Date.now(), passwordWork: createPasswordWorkLimiter(PASSWORD_WORK_DEFAULTS) }
const USER = 7
const sid = randomUUID()
const PASSWORD = `correct horse ${randomUUID()}`
let stored: { hash: string; salt: string }
const BEGIN_RW = 'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE'
const BEGIN_RO = 'BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY'
const DIRECT_WRITES = [RESERVE_BY_EMAIL_SQL, SIGN_IN_LOCK_SQL, RESET_ATTEMPTS_SQL, RELEASE_ATTEMPT_SQL, ROTATE_OUT_SQL, PRUNE_EXPIRED_SQL, INSERT_SESSION_SQL, UPGRADE_HASH_SQL, OWNER_LOCK_SQL, SIGN_OUT_SQL]
const serverError = (code: string) => Object.assign(new Error('relation "users" password=hunter2'), { code, severity: 'ERROR' })

function tokenFor(sessionId = sid): string {
  const iat = Math.floor(Date.now() / 1000) - 1
  return signSessionToken(key, { userId: USER, sessionId, issuedAt: iat, expiresAt: iat + 600 })
}

/** A database with every reviewed definer installed, the owner active with `stored`, and the session live. */
function installed(overrides: Partial<Record<string, Answer>> = {}, count = AUTH_DEFINER_SIGNATURES.length): Script {
  return (text) => {
    if (Object.prototype.hasOwnProperty.call(overrides, text)) return overrides[text]!
    if (text === AUTH_DEFINERS_SQL) return { rows: [{ installed: count }] }
    if (text === RESERVE_BY_EMAIL_DEFINER_SQL || text === RESERVE_FOR_SESSION_DEFINER_SQL) return { rows: [{ id: USER, ...stored, attempts: '1' }] }
    if (text === START_SESSION_DEFINER_SQL) { const now = new Date(); return { rows: [{ created_at: now, expires_at: new Date(now.getTime() + 8 * 3600_000) }] } }
    if (text === SIGN_OUT_DEFINER_SQL) return { rows: [{ revoked: true }] }
    if (text === AUTHENTICATE_SQL) return { rows: [{ id: USER, role: 'owner', active: true, session_id: sid, created_at: new Date(), expires_at: new Date(Date.now() + 3_600_000), unexpired: true }] }
    return { rows: [] }
  }
}

async function refusal(run: () => Promise<unknown>): Promise<NativeOperationError> {
  try { await run() } catch (error) { if (error instanceof NativeOperationError) return error; throw error }
  throw new Error('expected a refusal')
}

beforeAll(async () => {
  const permit = await admitPasswordWork(createPasswordWorkLimiter({ concurrency: 1, maxQueue: 0 }), 'test.setup')
  try { stored = await hashPassword(permit, PASSWORD) } finally { releasePasswordWork(permit) }
}, 60_000)

describe('authentication through the reviewed definers', () => {
  it('signs in with the two definers only: the reservation, then the session transaction, each after the detection', async () => {
    const db = database(installed())
    const grant = await signIn(db.provider, { email: ' Owner@Example.invalid ', password: PASSWORD }, deps)
    expect(db.texts()).toEqual([
      BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, RESERVE_BY_EMAIL_DEFINER_SQL, 'COMMIT',
      BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, START_SESSION_DEFINER_SQL, 'COMMIT',
    ])
    expect(db.sent[1].values).toEqual([[...AUTH_DEFINER_SIGNATURES]])
    expect(db.sent[3].values).toEqual(['owner@example.invalid'])
    const start = db.sent.find((entry) => entry.text === START_SESSION_DEFINER_SQL)!
    expect(start.values!.slice(0, 5)).toEqual([USER, stored.hash, stored.salt, '1', null])
    expect(start.values![5]).toBe(revealSessionId(grant.session))
    expect(grant.session.principal.userId).toBe(USER)
    expect(readSessionToken(key, revealSessionToken(grant), Date.now())).toMatchObject({ userId: USER, sessionId: revealSessionId(grant.session) })
    for (const text of DIRECT_WRITES) expect(db.texts()).not.toContain(text)
  })

  it('answers the definers\' refusals as the module\'s own, and any other failure as unavailable', async () => {
    const cases: [string, Answer, Partial<NativeOperationError>][] = [
      ['credentials refused (DA003)', serverError('DA003'), { category: 'unauthenticated', reason: 'invalid-credentials' as never }],
      ['input refused (DA001)', serverError('DA001'), { category: 'unreadable', reason: 'auth-row' as never }],
      ['permission denied (42501)', serverError('42501'), { category: 'unavailable', sqlState: '42501' }],
    ]
    for (const [label, answer, expected] of cases) {
      const db = database(installed({ [START_SESSION_DEFINER_SQL]: answer }))
      const error = await refusal(() => signIn(db.provider, { email: 'owner@example.invalid', password: PASSWORD }, deps))
      expect({ label, ...error.toJSON() }).toMatchObject({ label, ...expected })
      expect(db.texts()[db.texts().indexOf(START_SESSION_DEFINER_SQL) + 1], label).toBe('ROLLBACK')
      expect(JSON.stringify(error)).not.toContain('hunter2')
      // Only a database failure takes the attempt back, through the reviewed release definer; a refusal keeps it counted.
      if (expected.category === 'unavailable') {
        expect(db.texts().slice(-5), label).toEqual([BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, RELEASE_ATTEMPT_DEFINER_SQL, 'COMMIT'])
        expect(db.sent.find((entry) => entry.text === RELEASE_ATTEMPT_DEFINER_SQL)!.values, label).toEqual([USER, '1'])
      } else {
        expect(db.texts().at(-1), label).toBe('ROLLBACK')
        expect(db.texts(), label).not.toContain(RELEASE_ATTEMPT_DEFINER_SQL)
      }
      for (const text of DIRECT_WRITES) expect(db.texts(), label).not.toContain(text)
    }
    // No reservation (unknown, inactive or locked): refused after the equal-cost work, no session transaction.
    const none = database(installed({ [RESERVE_BY_EMAIL_DEFINER_SQL]: { rows: [] } }))
    expect(await refusal(() => signIn(none.provider, { email: 'nobody@example.invalid', password: PASSWORD }, deps))).toMatchObject({ reason: 'invalid-credentials' })
    expect(none.texts()).not.toContain(START_SESSION_DEFINER_SQL)
  })

  it('re-authenticates through the session reservation and rotates the current session out in the definer', async () => {
    const db = database(installed())
    const fresh = await reauthenticate(db.provider, { token: tokenFor(), password: PASSWORD }, deps)
    expect(db.texts()).toEqual([
      BEGIN_RO, AUTHENTICATE_SQL, 'COMMIT',
      BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, RESERVE_FOR_SESSION_DEFINER_SQL, 'COMMIT',
      BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, START_SESSION_DEFINER_SQL, 'COMMIT',
    ])
    expect(db.sent.find((entry) => entry.text === RESERVE_FOR_SESSION_DEFINER_SQL)!.values).toEqual([USER, sid])
    expect(db.sent.find((entry) => entry.text === START_SESSION_DEFINER_SQL)!.values![4]).toBe(sid)
    expect(revealSessionId(fresh.session)).not.toBe(sid)
    const gone = database(installed({ [START_SESSION_DEFINER_SQL]: serverError('DA004') }))
    expect(await refusal(() => reauthenticate(gone.provider, { token: tokenFor(), password: PASSWORD }, deps))).toMatchObject({ category: 'unauthenticated', reason: 'invalid-session' })
  })

  it('does not rehash a legacy hash: no reviewed definer may write a password hash', async () => {
    const salt = randomBytes(32).toString('hex')
    const legacy = { hash: pbkdf2Sync(PASSWORD, salt, 25_000, 512, 'sha256').toString('hex'), salt }
    const db = database(installed({ [RESERVE_BY_EMAIL_DEFINER_SQL]: { rows: [{ id: USER, ...legacy, attempts: '1' }] } }))
    await signIn(db.provider, { email: 'owner@example.invalid', password: PASSWORD }, deps)
    expect(db.sent.find((entry) => entry.text === START_SESSION_DEFINER_SQL)!.values!.slice(1, 3)).toEqual([legacy.hash, legacy.salt])
    expect(db.texts()).not.toContain(UPGRADE_HASH_SQL)
  })

  it('signs out through the definer; an unreadable answer is refused', async () => {
    const db = database(installed())
    expect(await signOut(db.provider, tokenFor(), deps)).toEqual({ revoked: true })
    expect(db.texts()).toEqual([BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, SIGN_OUT_DEFINER_SQL, 'COMMIT'])
    expect(db.sent[3].values).toEqual([USER, sid])
    const gone = database(installed({ [SIGN_OUT_DEFINER_SQL]: { rows: [{ revoked: false }] } }))
    expect(await signOut(gone.provider, tokenFor(), deps)).toEqual({ revoked: false })
    const odd = database(installed({ [SIGN_OUT_DEFINER_SQL]: { rows: [{ revoked: 'yes' }] } }))
    expect(await refusal(() => signOut(odd.provider, tokenFor(), deps))).toMatchObject({ category: 'unreadable' })
  })

  it('refuses refresh and sign-out everywhere there, writing nothing: no reviewed definer provides them', async () => {
    for (const run of [(p: ConnectionProvider) => refreshSession(p, tokenFor(), deps), (p: ConnectionProvider) => signOutEverywhere(p, tokenFor(), deps)]) {
      const db = database(installed())
      expect(await refusal(() => run(db.provider))).toMatchObject({ category: 'unavailable', reason: 'writes-restricted' })
      expect(db.texts()).toEqual([BEGIN_RW, AUTH_DEFINERS_SQL, 'ROLLBACK'])
    }
  })

  it('refuses a partial set of definers before any write, and an unreadable detection', async () => {
    for (const answer of [{ rows: [{ installed: 2 }] }, { rows: [{ installed: 4 }] }, { rows: [{ installed: '5' }] }, { rows: [] }]) {
      const db = database(installed({ [AUTH_DEFINERS_SQL]: answer }))
      const error = await refusal(() => signIn(db.provider, { email: 'owner@example.invalid', password: PASSWORD }, deps))
      expect(error).toMatchObject({ category: 'unavailable', reason: 'auth-definers' })
      expect(db.texts()).toEqual([BEGIN_RW, AUTH_DEFINERS_SQL, 'ROLLBACK'])
    }
  })
})
