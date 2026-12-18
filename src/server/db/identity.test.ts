// The connection identity policy, on scripted connections. The real-PostgreSQL proof is outside these unit tests.
import { inspect } from 'node:util'

import { describe, expect, it } from 'vitest'

import { assertConnectionIdentity, checkIdentityPolicy, IDENTITY_SQL, IDENTITY_SQL_BEFORE_15, VERSION_SQL, type ConnectionIdentityPolicy } from './identity'
import type { Queryable } from './queryable'
import { NativeOperationError } from '../security/native-error'

const ACCEPTED = { identity: true, replication_role: true, replication_role_settable: false, attributes: false, membership: false, database_privileges: false, schema_privileges: false, ownership: false, writes: false }
const policy = (change: Partial<ConnectionIdentityPolicy> = {}) => checkIdentityPolicy({ user: 'djs_runtime', database: 'postgres', ...change })

type Answer = { rows: unknown[] } | Error
function scripted(identity: Answer = { rows: [ACCEPTED] }, version: Answer = { rows: [{ version: 160015 }] }) {
  const sent: { text: string; values?: unknown[] }[] = []
  const db: Queryable = {
    async query(text, values) {
      sent.push({ text, values })
      const answer = text === VERSION_SQL ? version : text === IDENTITY_SQL || text === IDENTITY_SQL_BEFORE_15 ? identity : new Error('unexpected statement')
      if (answer instanceof Error) throw answer
      return answer
    },
  }
  return { db, sent }
}

async function refusal(promise: Promise<unknown>): Promise<NativeOperationError> {
  const error = await promise.then(() => null, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(NativeOperationError)
  return error as NativeOperationError
}

describe('connection identity policy', () => {
  it('accepts a connection whose every check passes, with one constant statement and bound values', async () => {
    const db = scripted()
    await expect(assertConnectionIdentity(db.db, policy({ memberOf: ['djs_reader'], readOnly: true }))).resolves.toBeUndefined()
    expect(db.sent).toEqual([{ text: VERSION_SQL, values: undefined }, { text: IDENTITY_SQL, values: ['djs_runtime', 'postgres', ['djs_reader'], true] }])
    expect(IDENTITY_SQL).not.toMatch(/djs_runtime|postgres'/)
  })

  it('names the first failed check, in a fixed order, and nothing else', async () => {
    const cases: [Partial<typeof ACCEPTED>, string][] = [
      [{ identity: false, replication_role: false }, 'identity-mismatch'],
      [{ replication_role: false, attributes: true }, 'session-replication-role'],
      [{ replication_role_settable: true, membership: true }, 'session-replication-role'],
      [{ attributes: true, membership: true }, 'role-attributes'],
      [{ membership: true, database_privileges: true }, 'role-membership'],
      [{ database_privileges: true, schema_privileges: true }, 'database-privileges'],
      [{ schema_privileges: true, ownership: true }, 'schema-privileges'],
      [{ ownership: true, writes: true }, 'object-ownership'],
      [{ writes: true }, 'not-read-only'],
    ]
    for (const [flags, reason] of cases) {
      const error = await refusal(assertConnectionIdentity(scripted({ rows: [{ ...ACCEPTED, ...flags }] }).db, policy()))
      expect(error.toJSON(), reason).toEqual({ name: 'NativeOperationError', operation: 'db.connect', category: 'unavailable', sqlState: null, reason })
    }
  })

  it('refuses an unreadable answer or a failed statement as identity-check-failed, keeping only a server SQLSTATE', async () => {
    for (const rows of [[], [ACCEPTED, ACCEPTED], [null], [{ ...ACCEPTED, writes: null }], [{ ...ACCEPTED, identity: 'true' }], [{ identity: true }]]) {
      expect((await refusal(assertConnectionIdentity(scripted({ rows }).db, policy()))).reason, JSON.stringify(rows)).toBe('identity-check-failed')
    }
    const getter = Object.defineProperty({ ...ACCEPTED }, 'identity', { get: () => true, enumerable: true })
    expect((await refusal(assertConnectionIdentity(scripted({ rows: [getter] }).db, policy()))).reason).toBe('identity-check-failed')

    const denied = Object.assign(new Error('permission denied for table pg_roles user=djs_runtime host=10.0.0.1'), { code: '42501', severity: 'ERROR' })
    const error = await refusal(assertConnectionIdentity(scripted(denied).db, policy()))
    expect(error.toJSON()).toMatchObject({ category: 'unavailable', sqlState: '42501', reason: 'identity-check-failed' })
    expect(inspect(error)).not.toMatch(/djs_runtime|10\.0\.0\.1|permission/)
    const socket = Object.assign(new Error('read ECONNRESET'), { code: 'EPIPE', errno: -32, syscall: 'write' })
    expect((await refusal(assertConnectionIdentity(scripted(socket).db, policy()))).sqlState).toBeNull()
  })

  it('sends only the version and identity statements', async () => {
    const plain = scripted()
    await assertConnectionIdentity(plain.db, policy())
    expect(plain.sent.map((entry) => entry.text)).toEqual([VERSION_SQL, IDENTITY_SQL])
    expect(plain.sent[1].values).toEqual(['djs_runtime', 'postgres', [], false])
  })

  it('picks the statement the server can parse: the parameter-privilege check from PostgreSQL 15 on, none before', async () => {
    for (const [version, statement] of [[160015, IDENTITY_SQL], [150000, IDENTITY_SQL], [149999, IDENTITY_SQL_BEFORE_15], [130010, IDENTITY_SQL_BEFORE_15]] as const) {
      const db = scripted(undefined, { rows: [{ version }] })
      await assertConnectionIdentity(db.db, policy())
      expect(db.sent.map((entry) => entry.text), String(version)).toEqual([VERSION_SQL, statement])
    }
    expect(IDENTITY_SQL).toContain("has_parameter_privilege(reach.oid, 'session_replication_role', 'SET')")
    expect(IDENTITY_SQL_BEFORE_15).not.toContain('has_parameter_privilege')
    expect(IDENTITY_SQL_BEFORE_15).toContain('false AS replication_role_settable')
    // An unreadable version refuses the connection before the identity statement.
    const failed = Object.assign(new Error('boom'), { code: '42883', severity: 'ERROR' })
    for (const answer of [{ rows: [] }, { rows: [{ version: '160015' }] }, { rows: [{ version: 0 }] }, { rows: [{ version: 1.5 }] }, { rows: [{}, {}] }, failed]) {
      const db = scripted(undefined, answer)
      const error = await refusal(assertConnectionIdentity(db.db, policy()))
      expect(error.reason, JSON.stringify(answer)).toBe('identity-check-failed')
      expect(db.sent.map((entry) => entry.text)).toEqual([VERSION_SQL])
    }
    expect((await refusal(assertConnectionIdentity(scripted(undefined, failed).db, policy()))).sqlState).toBe('42883')
  })

  it('validates and freezes the policy, refusing unknown keys and malformed names without naming a value', () => {
    const checked = checkIdentityPolicy({ user: 'djs_runtime', database: 'postgres' })
    expect(checked).toEqual({ user: 'djs_runtime', database: 'postgres', memberOf: [], readOnly: false })
    expect(Object.isFrozen(checked) && Object.isFrozen(checked.memberOf)).toBe(true)
    const source = ['djs_reader']
    const copied = checkIdentityPolicy({ user: 'djs_runtime', database: 'postgres', memberOf: source })
    source.push('djs_writer')
    expect(copied.memberOf).toEqual(['djs_reader'])

    const bad: unknown[] = [
      null, [], 'djs_runtime',
      { user: '', database: 'postgres' }, { user: 'djs_runtime', database: '' }, { user: 'a'.repeat(64), database: 'postgres' },
      { user: 'é'.repeat(32), database: 'postgres' }, { user: 'x\0y', database: 'postgres' }, { user: 7, database: 'postgres' },
      { user: 'djs_runtime', database: 'postgres', readonly: true },
      { user: 'djs_runtime', database: 'postgres', readOnly: 'yes' },
      { user: 'djs_runtime', database: 'postgres', memberOf: 'djs_reader' },
      { user: 'djs_runtime', database: 'postgres', memberOf: ['djs_reader', 'djs_reader'] },
      { user: 'djs_runtime', database: 'postgres', memberOf: ['djs_runtime'] },
      { user: 'djs_runtime', database: 'postgres', memberOf: [''] },
      { user: 'djs_runtime', database: 'postgres', memberOf: Array.from({ length: 17 }, (_, index) => `r${index}`) },
      // The retired options are unknown keys now: refused like any other.
      { user: 'djs_runtime', database: 'postgres', marker: 'A'.repeat(32) },
      { user: 'djs_runtime', database: 'postgres', publicTemporary: false },
    ]
    for (const value of bad) {
      let error: unknown
      try { checkIdentityPolicy(value as ConnectionIdentityPolicy) } catch (caught) { error = caught }
      expect(error, JSON.stringify(value)).toBeInstanceOf(NativeOperationError)
      expect((error as NativeOperationError).toJSON()).toEqual({ name: 'NativeOperationError', operation: 'db.provider', category: 'unavailable', sqlState: null, reason: 'identity-policy' })
    }
  })
})
