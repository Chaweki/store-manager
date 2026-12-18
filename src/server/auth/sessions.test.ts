// Unit behaviour of the native sign-in, session check, sign-out,
// refresh and re-authentication, on scripted connections: which statements are
// sent in which order, what is refused before any statement, and that no
// refusal carries a credential, token, session id or driver text. Real
// PostgreSQL behaviour (locks, races, Payload equivalence) is outside these
// unit tests.
import { pbkdf2Sync, randomUUID } from 'node:crypto'
import { inspect } from 'node:util'

import { beforeAll, describe, expect, it } from 'vitest'

import {
  INSERT_SESSION_SQL, REAUTHENTICATE_OPERATION, reauthenticate, RELEASE_ATTEMPT_SQL, RESERVE_BY_EMAIL_SQL, RESERVE_FOR_SESSION_SQL, RESET_ATTEMPTS_SQL, ROTATE_OUT_SQL, signIn,
  SIGN_IN_LOCK_SQL, UPGRADE_HASH_SQL,
} from './login'
import { isOwnerPrincipal } from './owner-principal'
import { hashPassword } from './password'
import { admitPasswordWork, createPasswordWorkLimiter, passwordWorkLoad, processPasswordWorkLimiter, releasePasswordWork } from './password-work'
import { PASSWORD_WORK_DEFAULTS, type AuthDependencies } from './policy'
import { readSessionToken, sessionSigningKey, signSessionToken } from './session-token'
import {
  AUTHENTICATE_SQL, authenticateSession, AUTHORIZE_MARK_SQL, AUTHORIZE_OWNER_SQL, AUTHORIZE_SESSION_SQL, authorizeSession, CURRENT_SESSION_SQL, REFRESH_SQL, refreshSession,
  revealSessionId, revealSessionToken, SIGN_OUT_EVERYWHERE_SQL, SIGN_OUT_SQL, signOut, signOutEverywhere,
} from './sessions'
import { LOCK_TIMEOUT_SQL, OWNER_LOCK_SQL, PRUNE_EXPIRED_SQL } from './shared'
import { AUTH_DEFINER_SIGNATURES, AUTH_DEFINERS_SQL } from './definers'
import type { ConnectionProvider, DedicatedConnection, ExtendedQuery } from '../db/connection'
import type { Queryable } from '../db/queryable'
import { NativeOperationError } from '../security/native-error'

type Answer = { rows?: unknown[]; command?: string } | Error
type Script = (text: string, values: unknown[] | undefined) => Answer | Promise<Answer>
type Sent = { text: string; values?: unknown[] }

function database(script: Script) {
  const sent: Sent[] = []
  let connections = 0
  async function run(text: string, values: unknown[] | undefined) {
    sent.push({ text, values })
    const answer = await script(text, values)
    if (answer instanceof Error) throw answer
    return { rows: answer.rows ?? [], command: answer.command ?? (text === 'COMMIT' ? 'COMMIT' : text.split(' ')[0]) }
  }
  const provider: ConnectionProvider = {
    async connect() {
      connections += 1
      return {
        query: (textOrConfig: string | ExtendedQuery, values?: unknown[]) => (typeof textOrConfig === 'string' ? run(textOrConfig, values) : run(textOrConfig.text, textOrConfig.values)),
        release() {},
        on() {},
        off() {},
      } as unknown as DedicatedConnection
    },
  }
  const queryable: Queryable = { query: (text, values) => run(text, values) }
  return { provider, queryable, sent, texts: () => sent.map((entry) => entry.text), connections: () => connections }
}

const SECRET = `sessions-unit-${'k'.repeat(40)}`
const key = sessionSigningKey(SECRET)
let clock = Date.now()
const deps: AuthDependencies = { signingKey: key, now: () => clock, passwordWork: createPasswordWorkLimiter(PASSWORD_WORK_DEFAULTS) }
const USER = 7
const sid = randomUUID()
const EMAIL = 'Owner@Maison-Ondaine.test'
const PASSWORD = `correct horse ${randomUUID()}`
let stored: { hash: string; salt: string }
const createdAt = new Date(clock - 60_000)
const expiresAt = new Date(clock + 3_600_000)

function tokenFor(sessionId = sid, userId = USER, lifetime = 600): string {
  const iat = Math.floor(clock / 1000) - 1
  return signSessionToken(key, { userId, sessionId, issuedAt: iat, expiresAt: iat + lifetime })
}

const BEGIN_RW = 'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE'
const BEGIN_RO = 'BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY'
const SECRETISH = 'password=hunter2 relation "users" host=10.0.0.1'
const serverError = (code: string) => Object.assign(new Error(SECRETISH), { code, severity: 'ERROR', detail: SECRETISH })

/** What must never appear in a refusal. */
function expectSanitized(error: unknown, ...values: string[]) {
  expect(error).toBeInstanceOf(NativeOperationError)
  const err = error as NativeOperationError
  const texts = [err.message, String(err), err.stack ?? '', JSON.stringify(err), inspect(err, { showHidden: true, depth: 5 })]
  for (const text of texts) {
    for (const value of [SECRET, PASSWORD, EMAIL, EMAIL.toLowerCase(), stored.hash, stored.salt, 'hunter2', '10.0.0.1', ...values]) expect(text).not.toContain(value)
  }
  expect(err.cause).toBeUndefined()
}

async function refusal(run: () => Promise<unknown>): Promise<NativeOperationError> {
  try { await run() } catch (error) { return error as NativeOperationError }
  throw new Error('expected a refusal')
}

const ownerRow = (overrides: Record<string, unknown> = {}) => ({ id: USER, role: 'owner', active: true, ...overrides })
const sessionRow = (overrides: Record<string, unknown> = {}) => ({ session_id: sid, created_at: createdAt, expires_at: expiresAt, unexpired: true, ...overrides })

/** The answers of a database where the owner exists with `stored` and the session is live. */
function happy(overrides: Partial<Record<string, Answer>> = {}): Script {
  return (text, values) => {
    if (Object.prototype.hasOwnProperty.call(overrides, text)) return overrides[text]!
    // No reviewed definer is installed on these scripted databases: the direct statements.
    if (text === AUTH_DEFINERS_SQL) return { rows: [{ installed: 0 }] }
    if (text === AUTHENTICATE_SQL) return { rows: [{ ...ownerRow(), ...sessionRow() }] }
    if (text === AUTHORIZE_OWNER_SQL) return { rows: [ownerRow({ in_transaction: true })] }
    if (text === OWNER_LOCK_SQL) return { rows: [ownerRow()] }
    if (text === AUTHORIZE_SESSION_SQL) return { rows: [sessionRow()] }
    if (text === RESERVE_BY_EMAIL_SQL || text === RESERVE_FOR_SESSION_SQL) return { rows: [{ id: USER, ...stored, attempts: '1' }] }
    if (text === SIGN_IN_LOCK_SQL) return { rows: [{ ...ownerRow(), ...stored, attempts: '1', locked: false }] }
    if (text === RESET_ATTEMPTS_SQL) return { rows: values?.[1] === '1' ? [{ id: USER }] : [] }
    if (text === INSERT_SESSION_SQL) { const now = new Date(); return { rows: [{ created_at: now, expires_at: new Date(now.getTime() + 8 * 3600_000) }] } }
    if (text === REFRESH_SQL) { const now = new Date(); return { rows: [{ created_at: createdAt, expires_at: new Date(now.getTime() + 8 * 3600_000), issued_at: now }] } }
    if (text === CURRENT_SESSION_SQL) return { rows: [{ unexpired: true }] }
    if (text === SIGN_OUT_SQL || text === ROTATE_OUT_SQL) return { rows: [{ id: sid }] }
    if (text === SIGN_OUT_EVERYWHERE_SQL) return { rows: [{ id: sid }, { id: randomUUID() }] }
    return { rows: [] }
  }
}

beforeAll(async () => {
  const permit = await admitPasswordWork(createPasswordWorkLimiter({ concurrency: 1, maxQueue: 0 }), 'test.setup')
  try { stored = await hashPassword(permit, PASSWORD) } finally { releasePasswordWork(permit) }
}, 60_000)

/** Every way a value can be shown or copied: none may contain `secret`. */
function expectHidden(value: object, secret: string) {
  const shown = [
    JSON.stringify(value), String(value), `${value}`, JSON.stringify({ ...value }),
    inspect(value), inspect(value, { showHidden: true, depth: 10 }), inspect(value, { showHidden: true, getters: true, depth: 10 }),
    inspect(value, { showHidden: true, customInspect: false, getters: true, depth: 10 }), inspect({ ...value }, { showHidden: true, getters: true, depth: 10 }),
    JSON.stringify(Object.getOwnPropertyNames(value)), JSON.stringify(Reflect.ownKeys(value).map(String)),
    JSON.stringify(Object.getOwnPropertyDescriptors(value)), JSON.stringify(structuredCloneSafe(value)),
  ]
  for (const text of shown) expect(text).not.toContain(secret)
}
function structuredCloneSafe(value: object): unknown {
  try { return structuredClone(value) } catch { return null }
}

describe('authenticateSession', () => {
  it('refuses a bad token before any statement', async () => {
    const db = database(happy())
    for (const token of [undefined, '', 'x.y.z', tokenFor().slice(0, -2), signSessionToken(sessionSigningKey(`${SECRET}!`), { userId: USER, sessionId: sid, issuedAt: 1, expiresAt: 2 })]) {
      expect(await refusal(() => authenticateSession(db.queryable, token, deps))).toMatchObject({ category: 'unauthenticated', reason: 'invalid-session', operation: 'auth.session' })
    }
    expect(db.sent).toEqual([])
  })

  it('confirms the session in one statement and returns a principal from the row, not the token', async () => {
    const db = database(happy())
    const session = await authenticateSession(db.queryable, tokenFor(), deps)
    expect(db.sent).toEqual([{ text: AUTHENTICATE_SQL, values: [USER, sid] }])
    expect(isOwnerPrincipal(session.principal)).toBe(true)
    expect(session.principal.userId).toBe(USER)
    expect(session).toMatchObject({ signedInAt: createdAt, expiresAt })
    expect(revealSessionId(session)).toBe(sid)
    expect(Object.isFrozen(session)).toBe(true)
    // The session id is reachable only through revealSessionId: no inspection, serialization or copy shows it.
    expectHidden(session, sid)
    expect(inspect(session, { showHidden: true })).toBe(`AuthenticatedSession { userId: ${USER}, sessionId: [redacted] }`)
    expect(() => revealSessionId({ ...session } as never)).toThrow(NativeOperationError)
  })

  it('refuses an absent, expired or revoked session and an inactive or non-owner account', async () => {
    for (const rows of [[], [{ ...ownerRow({ active: false }), ...sessionRow() }], [{ ...ownerRow({ role: 'editor' }), ...sessionRow() }], [{ ...ownerRow(), ...sessionRow({ unexpired: false }) }]]) {
      const db = database(happy({ [AUTHENTICATE_SQL]: { rows } }))
      expect(await refusal(() => authenticateSession(db.queryable, tokenFor(), deps))).toMatchObject({ category: 'unauthenticated', reason: 'invalid-session' })
    }
  })

  it('refuses rows of the wrong shape as unreadable, whole', async () => {
    for (const rows of [
      [{ ...ownerRow({ id: 8 }), ...sessionRow() }], [{ ...ownerRow(), ...sessionRow({ session_id: randomUUID() }) }], [{ ...ownerRow(), ...sessionRow({ expires_at: '2030-01-01' }) }],
      [{ ...ownerRow({ active: 'true' }), ...sessionRow() }], [{ ...ownerRow(), ...sessionRow({ unexpired: null }) }], [{ ...ownerRow(), ...sessionRow({ created_at: 'x' }) }],
      [{ ...ownerRow(), ...sessionRow() }, { ...ownerRow(), ...sessionRow() }],
    ]) {
      const db = database(happy({ [AUTHENTICATE_SQL]: { rows } }))
      expect(await refusal(() => authenticateSession(db.queryable, tokenFor(), deps))).toMatchObject({ category: 'unreadable', reason: 'auth-row' })
    }
    // A sign-in time Payload left empty is not an error: the session is valid, just never "fresh".
    const db = database(happy({ [AUTHENTICATE_SQL]: { rows: [{ ...ownerRow(), ...sessionRow({ created_at: null }) }] } }))
    expect((await authenticateSession(db.queryable, tokenFor(), deps)).signedInAt).toBeNull()
  })

  it('a failed read is "unavailable" with only its SQLSTATE, never "no user"', async () => {
    const db = database(() => serverError('42501'))
    const error = await refusal(() => authenticateSession(db.queryable, tokenFor(), deps))
    expect(error).toMatchObject({ category: 'unavailable', sqlState: '42501', operation: 'auth.session' })
    expectSanitized(error, sid, tokenFor())
    const lost = database(() => Object.assign(new Error(`read ECONNRESET ${SECRETISH}`), { code: 'ECONNRESET', errno: -104, syscall: 'read' }))
    expect(await refusal(() => authenticateSession(lost.queryable, tokenFor(), deps))).toMatchObject({ category: 'unavailable', sqlState: null })
  })

  it('reads the injected clock for token expiry', async () => {
    const db = database(happy())
    const token = tokenFor(sid, USER, 10)
    const saved = clock
    try {
      clock = (Math.floor(saved / 1000) - 1 + 10) * 1000
      expect(await refusal(() => authenticateSession(db.queryable, token, deps))).toMatchObject({ reason: 'invalid-session' })
      expect(db.sent).toEqual([])
      expect(await refusal(() => authenticateSession(db.queryable, token, { ...deps, now: () => { throw new Error(SECRETISH) } }))).toMatchObject({ reason: 'invalid-session' })
    } finally { clock = saved }
  })
})

describe('authorizeSession', () => {
  it('locks the owner, then the session, FOR SHARE, in the caller\'s transaction', async () => {
    const db = database(happy())
    const session = await authorizeSession(db.queryable, tokenFor(), deps)
    expect(db.texts()).toEqual([AUTHORIZE_MARK_SQL, AUTHORIZE_OWNER_SQL, AUTHORIZE_SESSION_SQL])
    // A fresh random nonce, set transaction-locally, that the owner read must see exactly.
    const nonce = db.sent[0].values![0] as string
    expect(nonce).toMatch(/^[0-9a-f]{32}$/)
    expect(db.sent[1].values).toEqual([USER, nonce])
    expect(db.sent[2].values).toEqual([USER, sid])
    expect(AUTHORIZE_MARK_SQL).toBe("SELECT set_config('djs.authorizing', $1, true) AS mark")
    await authorizeSession(db.queryable, tokenFor(), deps)
    expect(db.sent[3].values![0]).not.toBe(nonce)
    expect(AUTHORIZE_OWNER_SQL).toMatch(/FOR SHARE$/)
    expect(AUTHORIZE_SESSION_SQL).toMatch(/FOR SHARE$/)
    expect(session.principal.userId).toBe(USER)
  })

  it('refuses a missing owner without touching the session, and a missing, expired or inactive one', async () => {
    const absent = database(happy({ [AUTHORIZE_OWNER_SQL]: { rows: [] } }))
    expect(await refusal(() => authorizeSession(absent.queryable, tokenFor(), deps))).toMatchObject({ reason: 'invalid-session', operation: 'auth.authorize' })
    expect(absent.texts()).toEqual([AUTHORIZE_MARK_SQL, AUTHORIZE_OWNER_SQL])
    for (const overrides of [{ [AUTHORIZE_SESSION_SQL]: { rows: [] } }, { [AUTHORIZE_SESSION_SQL]: { rows: [sessionRow({ unexpired: false })] } }, { [AUTHORIZE_OWNER_SQL]: { rows: [ownerRow({ active: false, in_transaction: true })] } }]) {
      const db = database(happy(overrides))
      expect(await refusal(() => authorizeSession(db.queryable, tokenFor(), deps))).toMatchObject({ category: 'unauthenticated', reason: 'invalid-session' })
    }
    const failing = database(() => serverError('55P03'))
    expect(await refusal(() => authorizeSession(failing.queryable, tokenFor(), deps))).toMatchObject({ category: 'unavailable', sqlState: '55P03' })
  })

  it('refuses a pool, client or pooled connection before any statement, and any handle outside a transaction block', async () => {
    const db = database(happy())
    const lookalikes = [
      { query: db.queryable.query, connect: async () => null },
      { query: db.queryable.query, release: () => undefined },
      { query: db.queryable.query, end: async () => undefined },
    ]
    for (const handle of lookalikes) {
      expect(await refusal(() => authorizeSession(handle as Queryable, tokenFor(), deps))).toMatchObject({ category: 'unavailable', reason: 'transaction-required', operation: 'auth.authorize' })
    }
    expect(db.sent).toEqual([])
    // Outside a block, SET LOCAL has no effect, so the owner read does not see the mark.
    const autocommit = database(happy({ [AUTHORIZE_OWNER_SQL]: { rows: [ownerRow({ in_transaction: null })] } }))
    expect(await refusal(() => authorizeSession(autocommit.queryable, tokenFor(), deps))).toMatchObject({ reason: 'transaction-required' })
    expect(autocommit.texts()).not.toContain(AUTHORIZE_SESSION_SQL)
  })
})

describe('sign-out and refresh', () => {
  it('signs out under the owner lock, and reports success only after COMMIT', async () => {
    const db = database(happy())
    expect(await signOut(db.provider, tokenFor(), deps)).toEqual({ revoked: true })
    expect(db.sent).toEqual([
      { text: BEGIN_RW, values: undefined }, { text: AUTH_DEFINERS_SQL, values: [[...AUTH_DEFINER_SIGNATURES]] }, { text: LOCK_TIMEOUT_SQL, values: undefined }, { text: OWNER_LOCK_SQL, values: [USER] },
      { text: SIGN_OUT_SQL, values: [USER, sid] }, { text: 'COMMIT', values: undefined },
    ])
    const gone = database(happy({ [SIGN_OUT_SQL]: { rows: [] } }))
    expect(await signOut(gone.provider, tokenFor(), deps)).toEqual({ revoked: false })
  })

  it('never reports a sign-out whose COMMIT outcome is unknown or rolled back as done', async () => {
    const unknown = database(happy({ COMMIT: new Error(`Connection terminated ${SECRETISH}`) }))
    const error = await refusal(() => signOut(unknown.provider, tokenFor(), deps))
    expect(error).toMatchObject({ category: 'unavailable', reason: 'outcome-unknown', operation: 'auth.sign-out' })
    expectSanitized(error, sid)
    const rolledBack = database(happy({ COMMIT: { command: 'ROLLBACK' } }))
    expect(await refusal(() => signOut(rolledBack.provider, tokenFor(), deps))).toMatchObject({ category: 'unavailable', reason: 'rolled-back' })
    const timeout = database(happy({ [OWNER_LOCK_SQL]: serverError('55P03') }))
    expect(await refusal(() => signOut(timeout.provider, tokenFor(), deps))).toMatchObject({ category: 'unavailable', sqlState: '55P03', reason: 'rolled-back' })
    expect(timeout.texts().at(-1)).toBe('ROLLBACK')
  })

  it('takes no connection for a bad token', async () => {
    const db = database(happy())
    for (const run of [signOut, signOutEverywhere, refreshSession]) {
      expect(await refusal(() => run(db.provider, 'nope', deps))).toMatchObject({ category: 'unauthenticated', reason: 'invalid-session' })
    }
    expect(db.connections()).toBe(0)
  })

  it('signs out everywhere only from a live session', async () => {
    const db = database(happy())
    expect(await signOutEverywhere(db.provider, tokenFor(), deps)).toEqual({ revoked: 2 })
    expect(db.texts()).toEqual([BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, OWNER_LOCK_SQL, CURRENT_SESSION_SQL, SIGN_OUT_EVERYWHERE_SQL, 'COMMIT'])
    for (const rows of [[], [{ unexpired: false }]]) {
      const stale = database(happy({ [CURRENT_SESSION_SQL]: { rows } }))
      expect(await refusal(() => signOutEverywhere(stale.provider, tokenFor(), deps))).toMatchObject({ reason: 'invalid-session' })
      expect(stale.texts()).not.toContain(SIGN_OUT_EVERYWHERE_SQL)
      expect(stale.texts().at(-1)).toBe('ROLLBACK')
    }
  })

  it('refreshes a live session with a new token for the same session id, and never one that is gone', async () => {
    const db = database(happy())
    const grant = await refreshSession(db.provider, tokenFor(), deps)
    expect(db.texts()).toEqual([BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, OWNER_LOCK_SQL, REFRESH_SQL, PRUNE_EXPIRED_SQL, 'COMMIT'])
    const claims = readSessionToken(key, revealSessionToken(grant), Date.now())
    expect(claims).toMatchObject({ userId: USER, sessionId: sid })
    expect(claims!.expiresAt - claims!.issuedAt).toBeLessThanOrEqual(8 * 3600)
    expect(grant.session.signedInAt).toBe(createdAt)
    expect(JSON.stringify(grant)).not.toContain(revealSessionToken(grant))
    expect(inspect(grant, { depth: 5 })).not.toContain(revealSessionToken(grant))
    for (const overrides of [{ [REFRESH_SQL]: { rows: [] } }, { [OWNER_LOCK_SQL]: { rows: [ownerRow({ active: false })] } }, { [OWNER_LOCK_SQL]: { rows: [] } }]) {
      const refused = database(happy(overrides))
      expect(await refusal(() => refreshSession(refused.provider, tokenFor(), deps))).toMatchObject({ category: 'unauthenticated', reason: 'invalid-session' })
      expect(refused.texts().at(-1)).toBe('ROLLBACK')
    }
    const inactive = database(happy({ [OWNER_LOCK_SQL]: { rows: [ownerRow({ active: false })] } }))
    await refusal(() => refreshSession(inactive.provider, tokenFor(), deps))
    expect(inactive.texts()).not.toContain(REFRESH_SQL)
  })
})

describe('signIn', () => {
  it('refuses missing, blank or oversized credentials before any statement', async () => {
    const db = database(happy())
    const getter = Object.defineProperty({ password: PASSWORD }, 'email', { get: () => { throw new Error(SECRETISH) }, enumerable: true })
    for (const credentials of [undefined, null, 'x', {}, { email: EMAIL }, { password: PASSWORD }, { email: '  ', password: PASSWORD }, { email: EMAIL, password: '   ' }, { email: EMAIL, password: 42 }, { email: EMAIL, password: 'x'.repeat(40_001) }, getter]) {
      const error = await refusal(() => signIn(db.provider, credentials, deps))
      expect(error).toMatchObject({ category: 'invalid', reason: 'credentials-malformed', operation: 'auth.sign-in' })
      expectSanitized(error)
    }
    expect(db.connections()).toBe(0)
  })

  it('signs in: reserve an attempt, check the password with no transaction open, then create the session under the owner lock', async () => {
    const db = database(happy())
    const grant = await signIn(db.provider, { email: `  ${EMAIL} `, password: PASSWORD }, deps)
    expect(db.sent[3]).toEqual({ text: RESERVE_BY_EMAIL_SQL, values: [EMAIL.toLowerCase()] })
    expect(db.texts()).toEqual([
      BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, RESERVE_BY_EMAIL_SQL, 'COMMIT',
      BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, SIGN_IN_LOCK_SQL, RESET_ATTEMPTS_SQL, PRUNE_EXPIRED_SQL, INSERT_SESSION_SQL, 'COMMIT',
    ])
    // The reset is guarded by the counter this attempt's reservation left.
    expect(db.sent.find((entry) => entry.text === RESET_ATTEMPTS_SQL)!.values).toEqual([USER, '1'])
    const insert = db.sent.find((entry) => entry.text === INSERT_SESSION_SQL)!
    expect(insert.values![0]).toBe(USER)
    expect(insert.values![1]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(readSessionToken(key, revealSessionToken(grant), Date.now())).toMatchObject({ userId: USER, sessionId: insert.values![1] })
    expect(revealSessionId(grant.session)).toBe(insert.values![1])
    expect(grant.session.principal.userId).toBe(USER)
    expectHidden(grant, revealSessionToken(grant))
    expectHidden(grant, insert.values![1] as string)
    expect(inspect(grant, { showHidden: true, depth: 10 })).toBe('SessionGrant { token: [redacted] }')
  }, 30_000)

  it('gives one answer for an unknown, inactive or locked account, a wrong password, and a password changed or account disabled meanwhile', async () => {
    const cases: Array<[string, Script, string]> = [
      ['no reservation (unknown, inactive or locked)', happy({ [RESERVE_BY_EMAIL_SQL]: { rows: [] } }), PASSWORD],
      ['wrong password', happy(), `${PASSWORD}x`],
      ['no stored hash', happy({ [RESERVE_BY_EMAIL_SQL]: { rows: [{ id: USER, hash: null, salt: null, attempts: '1' }] } }), PASSWORD],
      ['password changed meanwhile', happy({ [SIGN_IN_LOCK_SQL]: { rows: [{ ...ownerRow(), hash: `${stored.hash.slice(0, -1)}${stored.hash.endsWith('0') ? '1' : '0'}`, salt: stored.salt, attempts: '1', locked: false }] } }), PASSWORD],
      ['disabled meanwhile', happy({ [SIGN_IN_LOCK_SQL]: { rows: [{ ...ownerRow({ active: false }), ...stored, attempts: '1', locked: false }] } }), PASSWORD],
      ['locked meanwhile by other attempts', happy({ [SIGN_IN_LOCK_SQL]: { rows: [{ ...ownerRow(), ...stored, attempts: '5', locked: true }] }, [RESET_ATTEMPTS_SQL]: { rows: [] } }), PASSWORD],
      ['deleted meanwhile', happy({ [SIGN_IN_LOCK_SQL]: { rows: [] } }), PASSWORD],
    ]
    const answers = new Set<string>()
    for (const [label, script, password] of cases) {
      const db = database(script)
      const error = await refusal(() => signIn(db.provider, { email: EMAIL, password }, deps))
      expectSanitized(error, password)
      answers.add(JSON.stringify(error))
      expect(db.texts(), label).not.toContain(INSERT_SESSION_SQL)
      // A refusal in the session transaction rolls it back: nothing reset, nothing created, and the attempt stays counted.
      if (db.texts().includes(SIGN_IN_LOCK_SQL)) expect(db.texts().at(-1), label).toBe('ROLLBACK')
      expect(db.texts(), label).not.toContain(RELEASE_ATTEMPT_SQL)
    }
    expect([...answers]).toEqual([JSON.stringify({ name: 'NativeOperationError', operation: 'auth.sign-in', category: 'unauthenticated', sqlState: null, reason: 'invalid-credentials' })])
  }, 60_000)

  it('resets only a counter no other attempt moved; refuses when other attempts locked the account; keeps their count otherwise', async () => {
    // The scripted reset answers like PostgreSQL would: a row only when the guard matches the stored counter.
    const counterIs = (current: string, locked: boolean): Script => {
      const base = happy({ [SIGN_IN_LOCK_SQL]: { rows: [{ ...ownerRow(), ...stored, attempts: current, locked }] } })
      return (text, values) => (text === RESET_ATTEMPTS_SQL ? { rows: values?.[1] === current ? [{ id: USER }] : [] } : base(text, values))
    }
    // Four attempts reserved by someone else during this sign-in's PBKDF2, the last one locking: refused, nothing reset or created.
    const lockedMeanwhile = database(counterIs('5', true))
    expect(await refusal(() => signIn(lockedMeanwhile.provider, { email: EMAIL, password: PASSWORD }, deps))).toMatchObject({ category: 'unauthenticated', reason: 'invalid-credentials' })
    expect(lockedMeanwhile.sent.find((entry) => entry.text === RESET_ATTEMPTS_SQL)!.values).toEqual([USER, '1'])
    expect(lockedMeanwhile.texts()).not.toContain(INSERT_SESSION_SQL)
    expect(lockedMeanwhile.texts().at(-1)).toBe('ROLLBACK')
    // Two others meanwhile, no lock: signed in, their count kept (the guard matched no row).
    const movedMeanwhile = database(counterIs('3', false))
    await signIn(movedMeanwhile.provider, { email: EMAIL, password: PASSWORD }, deps)
    expect(movedMeanwhile.texts()).toContain(INSERT_SESSION_SQL)
    expect(movedMeanwhile.texts().at(-1)).toBe('COMMIT')
    // This attempt's own reservation set the lock (the owner's fifth try, the right one): cleared, signed in, as in Payload.
    const ownFifth = database((text, values) => {
      if (text === RESERVE_BY_EMAIL_SQL) return { rows: [{ id: USER, ...stored, attempts: '5' }] }
      return counterIs('5', true)(text, values)
    })
    await signIn(ownFifth.provider, { email: EMAIL, password: PASSWORD }, deps)
    expect(ownFifth.sent.find((entry) => entry.text === RESET_ATTEMPTS_SQL)!.values).toEqual([USER, '5'])
    expect(ownFifth.texts()).toContain(INSERT_SESSION_SQL)
    expect(RESET_ATTEMPTS_SQL).toMatch(/WHERE id = \$1 AND login_attempts = \$2 RETURNING id$/)
  }, 60_000)

  it('a full password-work queue refuses at once, before any statement, so nothing is counted', async () => {
    const limiter = createPasswordWorkLimiter({ concurrency: 1, maxQueue: 1 })
    const held = await admitPasswordWork(limiter, 'test.hold')
    const queued = admitPasswordWork(limiter, 'test.queue')
    const db = database(happy())
    const started = Date.now()
    const error = await refusal(() => signIn(db.provider, { email: EMAIL, password: PASSWORD }, { ...deps, passwordWork: limiter }))
    expect(Date.now() - started).toBeLessThan(50)
    expect(error).toMatchObject({ category: 'unavailable', reason: 'busy', operation: 'auth.sign-in' })
    expectSanitized(error)
    expect(db.connections()).toBe(0)
    const reauth = await refusal(() => reauthenticate(db.provider, { token: tokenFor(), password: PASSWORD }, { ...deps, passwordWork: limiter }))
    expect(reauth).toMatchObject({ category: 'unavailable', reason: 'busy' })
    expect(db.texts()).not.toContain(RESERVE_FOR_SESSION_SQL)
    releasePasswordWork(held)
    releasePasswordWork(await queued)
    expect(passwordWorkLoad(limiter)).toEqual({ active: 0, waiting: 0 })
    const missing = await refusal(() => signIn(db.provider, { email: EMAIL, password: PASSWORD }, { ...deps, passwordWork: {} as never }))
    expect(missing).toMatchObject({ category: 'unavailable', reason: 'password-work-options' })
  })

  it('without an explicit limiter every sign-in shares the process default, so per-request dependencies stay bounded', async () => {
    expect(processPasswordWorkLimiter()).toBe(processPasswordWorkLimiter())
    const shared = processPasswordWorkLimiter()
    // Fill the default bound: 2 permits held, 8 callers waiting.
    const held = [await admitPasswordWork(shared, 'test.hold'), await admitPasswordWork(shared, 'test.hold')]
    const queued = Array.from({ length: 8 }, () => admitPasswordWork(shared, 'test.queue'))
    expect(passwordWorkLoad(shared)).toEqual({ active: 2, waiting: 8 })
    const perRequest = (): typeof deps => ({ signingKey: key, now: () => clock })
    const db = database(happy())
    expect(await refusal(() => signIn(db.provider, { email: EMAIL, password: PASSWORD }, perRequest()))).toMatchObject({ category: 'unavailable', reason: 'busy' })
    expect(await refusal(() => signIn(db.provider, { email: EMAIL, password: PASSWORD }, perRequest()))).toMatchObject({ reason: 'busy' })
    expect(db.connections()).toBe(0)
    for (const permit of held) releasePasswordWork(permit)
    // Each release hands the slot to the next waiter, so release them in order.
    for (const waiting of queued) releasePasswordWork(await waiting)
    expect(passwordWorkLoad(shared)).toEqual({ active: 0, waiting: 0 })
    expect(revealSessionToken(await signIn(db.provider, { email: EMAIL, password: PASSWORD }, perRequest()))).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/)
  }, 30_000)

  it('rewrites a legacy hash in the current format, compare-and-set, as Payload does', async () => {
    const salt = 'a'.repeat(64)
    const legacy = { hash: pbkdf2Sync(PASSWORD, salt, 25_000, 512, 'sha256').toString('hex'), salt }
    const db = database(happy({ [RESERVE_BY_EMAIL_SQL]: { rows: [{ id: USER, ...legacy, attempts: '1' }] }, [SIGN_IN_LOCK_SQL]: { rows: [{ ...ownerRow(), ...legacy, attempts: '1', locked: false }] } }))
    await signIn(db.provider, { email: EMAIL, password: PASSWORD }, deps)
    const upgrade = db.sent.find((entry) => entry.text === UPGRADE_HASH_SQL)!
    expect(upgrade.values![0]).toBe(USER)
    expect(upgrade.values![1]).toMatch(/^pbkdf2-sha256-v1:[0-9a-f]{64}$/)
    expect(upgrade.values![2]).toMatch(/^[0-9a-f]{64}$/)
    expect(upgrade.values!.slice(3)).toEqual([legacy.hash, legacy.salt])
  }, 60_000)

  it('reports a database failure as unavailable, sanitized, and creates nothing', async () => {
    const db = database(happy({ [RESERVE_BY_EMAIL_SQL]: serverError('53300') }))
    const error = await refusal(() => signIn(db.provider, { email: EMAIL, password: PASSWORD }, deps))
    expect(error).toMatchObject({ category: 'unavailable', sqlState: '53300', reason: 'rolled-back' })
    expectSanitized(error)
    // The reservation failed: nothing was counted, so nothing is taken back.
    expect(db.texts()).not.toContain(RELEASE_ATTEMPT_SQL)
  }, 60_000)

  it('a database fault after the verified password takes its attempt back, on the reset\'s guard', async () => {
    // The session row's INSERT fails: rolled back, then the release in its own transaction, guarded by the counter this reservation left.
    const insertFails = database(happy({ [INSERT_SESSION_SQL]: serverError('23505') }))
    const error = await refusal(() => signIn(insertFails.provider, { email: EMAIL, password: PASSWORD }, deps))
    expect(error).toMatchObject({ category: 'unavailable', sqlState: '23505', reason: 'rolled-back', operation: 'auth.sign-in' })
    expectSanitized(error)
    expect(insertFails.texts()).toEqual([
      BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, RESERVE_BY_EMAIL_SQL, 'COMMIT',
      BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, SIGN_IN_LOCK_SQL, RESET_ATTEMPTS_SQL, PRUNE_EXPIRED_SQL, INSERT_SESSION_SQL, 'ROLLBACK',
      BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, RELEASE_ATTEMPT_SQL, 'COMMIT',
    ])
    expect(insertFails.sent.find((entry) => entry.text === RELEASE_ATTEMPT_SQL)!.values).toEqual([USER, '1'])
    expect(RELEASE_ATTEMPT_SQL).toMatch(/SET login_attempts = login_attempts - 1, lock_until = NULL WHERE id = \$1 AND login_attempts = \$2 RETURNING id$/)
    // A lock wait past the cap on the owner lock: the same release.
    const lockWait = database(happy({ [SIGN_IN_LOCK_SQL]: serverError('55P03') }))
    expect(await refusal(() => signIn(lockWait.provider, { email: EMAIL, password: PASSWORD }, deps))).toMatchObject({ category: 'unavailable', sqlState: '55P03' })
    expect(lockWait.texts().slice(-5)).toEqual([BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, RELEASE_ATTEMPT_SQL, 'COMMIT'])
    // The release fails too: the attempt stays counted (fail closed); the answer is still the session transaction's failure.
    const both = database(happy({ [INSERT_SESSION_SQL]: serverError('23505'), [RELEASE_ATTEMPT_SQL]: serverError('53300') }))
    const bothError = await refusal(() => signIn(both.provider, { email: EMAIL, password: PASSWORD }, deps))
    expect(bothError).toMatchObject({ category: 'unavailable', sqlState: '23505', reason: 'rolled-back' })
    expectSanitized(bothError)
    expect(both.texts().slice(-2)).toEqual([RELEASE_ATTEMPT_SQL, 'ROLLBACK'])
    // An unknown COMMIT outcome: the session and the reset may be saved, so nothing is taken back.
    let commits = 0
    const lost = database((text, values) => (text === 'COMMIT' && ++commits === 2 ? new Error(`Connection terminated ${SECRETISH}`) : happy()(text, values)))
    expect(await refusal(() => signIn(lost.provider, { email: EMAIL, password: PASSWORD }, deps))).toMatchObject({ category: 'unavailable', reason: 'outcome-unknown' })
    expect(lost.texts()).toContain(INSERT_SESSION_SQL)
    expect(lost.texts()).not.toContain(RELEASE_ATTEMPT_SQL)
    // Re-authentication: the same.
    const reauthFault = database(happy({ [INSERT_SESSION_SQL]: serverError('23505') }))
    expect(await refusal(() => reauthenticate(reauthFault.provider, { token: tokenFor(), password: PASSWORD }, deps))).toMatchObject({ category: 'unavailable', sqlState: '23505', operation: REAUTHENTICATE_OPERATION })
    expect(reauthFault.texts().slice(-5)).toEqual([BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, RELEASE_ATTEMPT_SQL, 'COMMIT'])
    expect(reauthFault.sent.find((entry) => entry.text === RELEASE_ATTEMPT_SQL)!.values).toEqual([USER, '1'])
  }, 60_000)
})

describe('reauthenticate', () => {
  it('checks the session, reserves an attempt for it, then rotates it in one transaction', async () => {
    const db = database(happy())
    const grant = await reauthenticate(db.provider, { token: tokenFor(), password: PASSWORD }, deps)
    expect(db.texts()).toEqual([
      BEGIN_RO, AUTHENTICATE_SQL, 'COMMIT',
      BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, RESERVE_FOR_SESSION_SQL, 'COMMIT',
      BEGIN_RW, AUTH_DEFINERS_SQL, LOCK_TIMEOUT_SQL, SIGN_IN_LOCK_SQL, RESET_ATTEMPTS_SQL, ROTATE_OUT_SQL, PRUNE_EXPIRED_SQL, INSERT_SESSION_SQL, 'COMMIT',
    ])
    expect(db.sent.find((entry) => entry.text === RESERVE_FOR_SESSION_SQL)!.values).toEqual([USER, sid])
    expect(db.sent.find((entry) => entry.text === ROTATE_OUT_SQL)!.values).toEqual([USER, sid])
    expect(revealSessionId(grant.session)).not.toBe(sid)
    expect(readSessionToken(key, revealSessionToken(grant), Date.now())!.sessionId).toBe(revealSessionId(grant.session))
  }, 30_000)

  it('refuses a dead session before counting anything, and a wrong password, a lock or a session revoked meanwhile after', async () => {
    const dead = database(happy({ [AUTHENTICATE_SQL]: { rows: [] } }))
    expect(await refusal(() => reauthenticate(dead.provider, { token: tokenFor(), password: PASSWORD }, deps))).toMatchObject({ operation: REAUTHENTICATE_OPERATION, reason: 'invalid-session' })
    expect(dead.texts()).not.toContain(RESERVE_FOR_SESSION_SQL)
    const wrong = database(happy())
    expect(await refusal(() => reauthenticate(wrong.provider, { token: tokenFor(), password: 'nope' }, deps))).toMatchObject({ reason: 'invalid-credentials' })
    expect(wrong.texts()).not.toContain(SIGN_IN_LOCK_SQL)
    const locked = database(happy({ [RESERVE_FOR_SESSION_SQL]: { rows: [] } }))
    expect(await refusal(() => reauthenticate(locked.provider, { token: tokenFor(), password: PASSWORD }, deps))).toMatchObject({ reason: 'invalid-credentials' })
    const revoked = database(happy({ [ROTATE_OUT_SQL]: { rows: [] } }))
    const error = await refusal(() => reauthenticate(revoked.provider, { token: tokenFor(), password: PASSWORD }, deps))
    expect(error).toMatchObject({ category: 'unauthenticated', reason: 'invalid-session' })
    expectSanitized(error, sid)
    expect(revoked.texts()).not.toContain(INSERT_SESSION_SQL)
    expect(revoked.texts().at(-1)).toBe('ROLLBACK')
    expect(await refusal(() => reauthenticate(wrong.provider, { token: 'bad', password: PASSWORD }, deps))).toMatchObject({ reason: 'invalid-session' })
    expect(await refusal(() => reauthenticate(wrong.provider, { token: tokenFor(), password: '' }, deps))).toMatchObject({ reason: 'credentials-malformed' })
  }, 60_000)
})
