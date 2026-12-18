// The owner's password change and the sign-out of the owner's
// other sessions through the reviewed definers of database/v3/profile/12-095-owner-account.sql, on scripted
// connections (the harness of definers.test.ts): which statements are sent, that the current password is counted by
// the lockout, that nothing is written without the definers, and how their refusals are answered.
import { randomUUID } from 'node:crypto'

import { beforeAll, describe, expect, it } from 'vitest'

import {
  ACCOUNT_DEFINER_SIGNATURES, AUTH_DEFINER_SIGNATURES, AUTH_DEFINERS_SQL, CHANGE_PASSWORD_DEFINER_SQL, END_OTHER_SESSIONS_DEFINER_SQL, RELEASE_ATTEMPT_DEFINER_SQL,
  RESERVE_FOR_SESSION_DEFINER_SQL,
} from './definers'
import { changePassword } from './login'
import { hashPassword, verifyPassword } from './password'
import { admitPasswordWork, createPasswordWorkLimiter, releasePasswordWork } from './password-work'
import { MIN_PASSWORD_LENGTH, PASSWORD_WORK_DEFAULTS, type AuthDependencies } from './policy'
import { sessionSigningKey, signSessionToken } from './session-token'
import { AUTHENTICATE_SQL, endOtherSessions } from './sessions'
import { LOCK_TIMEOUT_SQL } from './shared'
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

const key = sessionSigningKey(`m5-g22-account-unit-${'k'.repeat(40)}`)
const deps: AuthDependencies = { signingKey: key, now: () => Date.now(), passwordWork: createPasswordWorkLimiter(PASSWORD_WORK_DEFAULTS) }
const USER = 7
const sid = randomUUID()
const PASSWORD = `correct horse ${randomUUID()}`
const NEW_PASSWORD = `a new staple ${randomUUID()}`
let stored: { hash: string; salt: string }
const BEGIN_RW = 'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE'
const BEGIN_RO = 'BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY'
const serverError = (code: string) => Object.assign(new Error('relation "users" password=hunter2'), { code, severity: 'ERROR' })

function tokenFor(sessionId = sid): string {
  const iat = Math.floor(Date.now() / 1000) - 1
  return signSessionToken(key, { userId: USER, sessionId, issuedAt: iat, expiresAt: iat + 600 })
}

/** Every reviewed definer installed (`account` of the seven for the owner-account check), the owner active with `stored`, the session live. */
function installed(overrides: Partial<Record<string, Answer>> = {}, account = ACCOUNT_DEFINER_SIGNATURES.length): Script {
  return (text, values) => {
    if (Object.prototype.hasOwnProperty.call(overrides, text)) return overrides[text]!
    if (text === AUTH_DEFINERS_SQL) {
      const asked = Array.isArray(values?.[0]) ? (values![0] as unknown[]).length : 0
      return { rows: [{ installed: asked === ACCOUNT_DEFINER_SIGNATURES.length ? account : AUTH_DEFINER_SIGNATURES.length }] }
    }
    if (text === RESERVE_FOR_SESSION_DEFINER_SQL) return { rows: [{ id: USER, ...stored, attempts: '1' }] }
    if (text === CHANGE_PASSWORD_DEFINER_SQL || text === END_OTHER_SESSIONS_DEFINER_SQL) return { rows: [{ ended: 2 }] }
    if (text === AUTHENTICATE_SQL) return { rows: [{ id: USER, role: 'owner', active: true, session_id: sid, created_at: new Date(), expires_at: new Date(Date.now() + 3_600_000), unexpired: true }] }
    return { rows: [] }
  }
}

async function refusal(run: () => Promise<unknown>): Promise<NativeOperationError> {
  try { await run() } catch (error) { if (error instanceof NativeOperationError) return error; throw error }
  throw new Error('expected a refusal')
}

const change = (provider: ConnectionProvider, fields: Record<string, unknown> = {}) => changePassword(provider, { token: tokenFor(), currentPassword: PASSWORD, newPassword: NEW_PASSWORD, ...fields }, deps)

beforeAll(async () => {
  const permit = await admitPasswordWork(createPasswordWorkLimiter({ concurrency: 1, maxQueue: 0 }), 'test.setup')
  try { stored = await hashPassword(permit, PASSWORD) } finally { releasePasswordWork(permit) }
}, 60_000)

describe('the owner\'s password change', () => {
  it('checks the current password through the session reservation, then writes the new hash and ends the other sessions in one definer', async () => {
    const db = database(installed())
    expect(await change(db.provider)).toEqual({ endedSessions: 2 })
    expect(db.texts()).toEqual([
      BEGIN_RO, AUTH_DEFINERS_SQL, AUTHENTICATE_SQL, 'COMMIT',
      BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, RESERVE_FOR_SESSION_DEFINER_SQL, 'COMMIT',
      BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, CHANGE_PASSWORD_DEFINER_SQL, 'COMMIT',
    ])
    expect(db.sent[1].values).toEqual([[...ACCOUNT_DEFINER_SIGNATURES]])
    expect(db.sent.find((entry) => entry.text === RESERVE_FOR_SESSION_DEFINER_SQL)!.values).toEqual([USER, sid])
    const values = db.sent.find((entry) => entry.text === CHANGE_PASSWORD_DEFINER_SQL)!.values!
    expect(values.slice(0, 5)).toEqual([USER, sid, stored.hash, stored.salt, '1'])
    // The new hash is the current format, of the new password, with a new salt.
    expect(values[5]).toMatch(/^pbkdf2-sha256-v1:[0-9a-f]{64}$/)
    expect(values[6]).toMatch(/^[0-9a-f]{64}$/)
    expect(values[6]).not.toBe(stored.salt)
    const permit = await admitPasswordWork(createPasswordWorkLimiter({ concurrency: 1, maxQueue: 0 }), 'test.check')
    try {
      expect((await verifyPassword(permit, NEW_PASSWORD, { hash: values[5] as string, salt: values[6] as string })).valid).toBe(true)
      expect((await verifyPassword(permit, PASSWORD, { hash: values[5] as string, salt: values[6] as string })).valid).toBe(false)
    } finally { releasePasswordWork(permit) }
    expect(JSON.stringify(db.sent)).not.toContain(NEW_PASSWORD)
  }, 30_000)

  it('refuses a weak, unchanged or missing password before any statement', async () => {
    const cases: [Record<string, unknown>, string, string][] = [
      [{ newPassword: 'x'.repeat(MIN_PASSWORD_LENGTH - 1) }, 'invalid', 'password-weak'],
      [{ newPassword: `  ${'x'.repeat(MIN_PASSWORD_LENGTH - 1)}  ` }, 'invalid', 'password-weak'],
      [{ newPassword: PASSWORD }, 'invalid', 'password-unchanged'],
      [{ newPassword: 42 }, 'invalid', 'password-weak'],
      [{ currentPassword: '   ' }, 'invalid', 'credentials-malformed'],
      [{ token: 'not a token' }, 'unauthenticated', 'invalid-session'],
    ]
    for (const [fields, category, reason] of cases) {
      const db = database(installed())
      expect(await refusal(() => change(db.provider, fields)), reason).toMatchObject({ category, reason })
      expect(db.sent, reason).toEqual([])
    }
  })

  it('writes nothing and counts nothing where the owner-account definers are not installed', async () => {
    for (const count of [5, 6, 0]) {
      const db = database(installed({}, count))
      expect(await refusal(() => change(db.provider))).toMatchObject({ category: 'unavailable', reason: 'account-definers' })
      expect(db.texts()).toEqual([BEGIN_RO, AUTH_DEFINERS_SQL, 'ROLLBACK'])
    }
  })

  it('refuses a session that is gone before counting an attempt', async () => {
    const db = database(installed({ [AUTHENTICATE_SQL]: { rows: [] } }))
    expect(await refusal(() => change(db.provider))).toMatchObject({ category: 'unauthenticated', reason: 'invalid-session' })
    expect(db.texts()).not.toContain(RESERVE_FOR_SESSION_DEFINER_SQL)
  })

  it('keeps a wrong current password\'s attempt counted and never sends the change', async () => {
    const db = database(installed())
    expect(await refusal(() => change(db.provider, { currentPassword: `wrong ${PASSWORD}` }))).toMatchObject({ category: 'unauthenticated', reason: 'invalid-credentials' })
    expect(db.texts()).toContain(RESERVE_FOR_SESSION_DEFINER_SQL)
    expect(db.texts()).not.toContain(CHANGE_PASSWORD_DEFINER_SQL)
    expect(db.texts()).not.toContain(RELEASE_ATTEMPT_DEFINER_SQL)
    // A locked account or an unknown session: no reservation, refused the same way.
    const locked = database(installed({ [RESERVE_FOR_SESSION_DEFINER_SQL]: { rows: [] } }))
    expect(await refusal(() => change(locked.provider))).toMatchObject({ reason: 'invalid-credentials' })
    expect(locked.texts()).not.toContain(CHANGE_PASSWORD_DEFINER_SQL)
  }, 30_000)

  it('answers the definer\'s refusals, and takes the attempt back only after a database failure', async () => {
    const cases: [string, Answer, Partial<NativeOperationError>][] = [
      ['credentials refused (DA003)', serverError('DA003'), { category: 'unauthenticated', reason: 'invalid-credentials' as never }],
      ['session refused (DA004)', serverError('DA004'), { category: 'unauthenticated', reason: 'invalid-session' as never }],
      ['input refused (DA001)', serverError('DA001'), { category: 'unreadable', reason: 'auth-row' as never }],
      ['permission denied (42501)', serverError('42501'), { category: 'unavailable', sqlState: '42501' }],
      ['an unreadable answer', { rows: [{ ended: -1 }] }, { category: 'unreadable' }],
    ]
    for (const [label, answer, expected] of cases) {
      const db = database(installed({ [CHANGE_PASSWORD_DEFINER_SQL]: answer }))
      const error = await refusal(() => change(db.provider))
      expect({ label, ...error.toJSON() }).toMatchObject({ label, ...expected })
      expect(JSON.stringify(error)).not.toContain('hunter2')
      if (expected.category === 'unavailable') {
        expect(db.texts().slice(-5), label).toEqual([BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, RELEASE_ATTEMPT_DEFINER_SQL, 'COMMIT'])
        expect(db.sent.find((entry) => entry.text === RELEASE_ATTEMPT_DEFINER_SQL)!.values, label).toEqual([USER, '1'])
      } else {
        expect(db.texts().at(-1), label).toBe('ROLLBACK')
        expect(db.texts(), label).not.toContain(RELEASE_ATTEMPT_DEFINER_SQL)
      }
    }
  }, 60_000)
})

describe('the sign-out of the owner\'s other sessions', () => {
  it('ends them through the definer only, keeping the current session', async () => {
    const db = database(installed())
    expect(await endOtherSessions(db.provider, tokenFor(), deps)).toEqual({ endedSessions: 2 })
    expect(db.texts()).toEqual([BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, END_OTHER_SESSIONS_DEFINER_SQL, 'COMMIT'])
    expect(db.sent[1].values).toEqual([[...ACCOUNT_DEFINER_SIGNATURES]])
    expect(db.sent[3].values).toEqual([USER, sid])
  })

  it('refuses without the definers, for a session that is gone, and for an unreadable answer', async () => {
    const missing = database(installed({}, 5))
    expect(await refusal(() => endOtherSessions(missing.provider, tokenFor(), deps))).toMatchObject({ category: 'unavailable', reason: 'account-definers' })
    expect(missing.texts()).toEqual([BEGIN_RW, AUTH_DEFINERS_SQL, 'ROLLBACK'])
    for (const answer of [serverError('DA004'), serverError('DA003')]) {
      const gone = database(installed({ [END_OTHER_SESSIONS_DEFINER_SQL]: answer }))
      expect(await refusal(() => endOtherSessions(gone.provider, tokenFor(), deps))).toMatchObject({ category: 'unauthenticated', reason: 'invalid-session' })
    }
    const odd = database(installed({ [END_OTHER_SESSIONS_DEFINER_SQL]: { rows: [{ ended: '2' }] } }))
    expect(await refusal(() => endOtherSessions(odd.provider, tokenFor(), deps))).toMatchObject({ category: 'unreadable' })
    const forged = database(installed())
    expect(await refusal(() => endOtherSessions(forged.provider, 'forged', deps))).toMatchObject({ category: 'unauthenticated', reason: 'invalid-session' })
    expect(forged.sent).toEqual([])
  })
})
