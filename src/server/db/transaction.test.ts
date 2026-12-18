// The shared contract: unit behaviour of withTransaction, on scripted connections.
// The real-PostgreSQL proof (a COMMIT answered with ROLLBACK, 40001, 25006, terminated backends) is outside these
// unit tests.
import { inspect } from 'node:util'

import { Pool, type PoolClient } from 'pg'
import { describe, expect, it } from 'vitest'

import type { ConnectionProvider, DedicatedConnection, ExtendedQuery } from './connection'
import { refusedStatement, withTransaction } from './transaction'
import { NativeOperationError, nativeReasons } from '../security/native-error'

type Answer = { command?: unknown; rows?: unknown[] } | Error
type Script = (text: string) => Answer | Promise<Answer>
type Sent = { text: string; extended: boolean }

function scripted(script: Script = () => ({})) {
  const sent: Sent[] = []
  const releases: unknown[] = []
  const listeners = new Set<(error: Error) => void>()
  let inFlight = 0
  let maxInFlight = 0
  const connection = {
    async query(textOrConfig: string | ExtendedQuery) {
      const extended = typeof textOrConfig !== 'string'
      const text = extended ? textOrConfig.text : textOrConfig
      sent.push({ text, extended })
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      try {
        const answer = await script(text)
        if (answer instanceof Error) throw answer
        // A result whose tag is an accessor is returned as is, so the getter reaches withTransaction.
        if (Object.getOwnPropertyDescriptor(answer, 'command')?.get) return answer as { rows: unknown[] }
        return { rows: answer.rows ?? [], command: 'command' in answer ? answer.command : text === 'COMMIT' ? 'COMMIT' : text.split(' ')[0] }
      } finally {
        inFlight -= 1
      }
    },
    release(discard?: boolean) { releases.push(discard) },
    on(_event: 'error', listener: (error: Error) => void) { listeners.add(listener) },
    off(_event: 'error', listener: (error: Error) => void) { listeners.delete(listener) },
  } as DedicatedConnection
  const provider: ConnectionProvider = { connect: async () => connection }
  return {
    provider, connection, sent, releases, listeners,
    texts: () => sent.map((entry) => entry.text),
    maxInFlight: () => maxInFlight,
    emit: (error: Error) => listeners.forEach((listener) => listener(error)),
  }
}

const SECRET = 'relation "secret_table" value=4242 password=hunter2 host=10.0.0.1'
/** A PostgreSQL ErrorResponse as pg-protocol builds it: own `code` and `severity`. */
const serverError = (code: string, severity = 'ERROR') => Object.assign(new Error(SECRET), { code, severity, detail: SECRET })
/** A Node socket error as pg forwards it: a five-letter code, with errno and syscall. */
const socketError = (code = 'EPIPE') => Object.assign(new Error(`write ${code} ${SECRET}`), { code, errno: -32, syscall: 'write' })
const plainError = () => new Error(`Connection terminated unexpectedly ${SECRET}`)

function expectNoLeak(error: unknown) {
  expect(error).toBeInstanceOf(NativeOperationError)
  const err = error as Error
  for (const text of [err.message, String(err), err.stack ?? '', JSON.stringify(err), inspect(err, { showHidden: true, depth: 5 })]) {
    expect(text).not.toMatch(/secret_table|4242|hunter2|10\.0\.0\.1/)
  }
  expect(err.cause).toBeUndefined()
}

const BEGIN_RW = 'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE'

describe('withTransaction', () => {
  it('runs BEGIN, the work and COMMIT on one connection and returns it to the pool', async () => {
    const db = scripted()
    const result = await withTransaction(db.provider, 'test.op', async (tx) => {
      await tx.query('SELECT $1::int', [1])
      return 'done'
    })
    expect(result).toBe('done')
    expect(db.sent).toEqual([{ text: BEGIN_RW, extended: false }, { text: 'SELECT $1::int', extended: true }, { text: 'COMMIT', extended: false }])
    expect(db.releases).toEqual([undefined])
    expect(db.listeners.size).toBe(0)
  })

  it('states the isolation level and access mode from a fixed list only', async () => {
    const db = scripted()
    await withTransaction(db.provider, 'test.op', async () => null, { isolation: 'serializable', readOnly: true })
    await withTransaction(db.provider, 'test.op', async () => null, { isolation: 'repeatable read' })
    expect(db.texts().filter((text) => text.startsWith('BEGIN'))).toEqual(['BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY', 'BEGIN ISOLATION LEVEL REPEATABLE READ READ WRITE'])
    for (const options of [{ isolation: 'read uncommitted; DROP TABLE users' }, { isolation: 'toString' }, { readOnly: 'yes' }, null, 'serializable', 1]) {
      const fresh = scripted()
      await expect(withTransaction(fresh.provider, 'test.op', async () => null, options as never)).rejects.toMatchObject({ category: 'unavailable', reason: 'transaction-options' })
      expect(fresh.sent).toEqual([])
      expect(fresh.releases).toEqual([])
    }
  })

  it('rolls back and sanitizes a driver failure in the work, keeping only the server SQLSTATE', async () => {
    const db = scripted((text) => (text === 'INSERT x' ? serverError('23505') : {}))
    const error = await withTransaction(db.provider, 'test.op', async (tx) => { await tx.query('INSERT x') }).catch((caught: unknown) => caught)
    expectNoLeak(error)
    expect(error).toMatchObject({ category: 'unavailable', sqlState: '23505', reason: 'rolled-back', message: 'test.op: unavailable' })
    expect(db.texts()).toEqual([BEGIN_RW, 'INSERT x', 'ROLLBACK'])
    expect(db.releases).toEqual([undefined])
  })

  it('rethrows a module NativeOperationError unchanged after the rollback', async () => {
    const db = scripted()
    const R = nativeReasons('duplicate-slug')
    const refusal = new NativeOperationError('test.op', 'conflict', '23505', R['duplicate-slug'])
    await expect(withTransaction(db.provider, 'test.op', async () => { throw refusal })).rejects.toBe(refusal)
    expect(db.texts().at(-1)).toBe('ROLLBACK')
  })

  it('treats a COMMIT answered with ROLLBACK as a failure', async () => {
    // PostgreSQL answers COMMIT of an aborted transaction with the tag ROLLBACK and no error.
    const db = scripted((text) => (text === 'COMMIT' ? { command: 'ROLLBACK' } : text === 'BAD' ? serverError('22P02') : {}))
    const error = await withTransaction(db.provider, 'test.op', async (tx) => {
      await tx.query('BAD').catch(() => undefined) // a module that swallowed its own failure
      return 'claimed success'
    }).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ category: 'unavailable', reason: 'rolled-back', sqlState: null })
    expect(db.releases).toEqual([undefined])
  })

  it('reports an unexpected or unreadable COMMIT tag as outcome unknown and discards the connection', async () => {
    const getter = { rows: [] as unknown[] }
    Object.defineProperty(getter, 'command', { get: () => 'COMMIT' })
    for (const answer of [{ command: undefined }, { command: null }, { command: 'INSERT' }, getter]) {
      const db = scripted((text) => (text === 'COMMIT' ? (answer as Answer) : {}))
      await expect(withTransaction(db.provider, 'test.op', async () => 1)).rejects.toMatchObject({ category: 'unavailable', reason: 'outcome-unknown' })
      expect(db.releases).toEqual([true])
    }
  })

  it('reports a server refusal of COMMIT as rolled back, and anything else as outcome unknown, always discarding', async () => {
    const cases: Array<[string, Error, string, string | null]> = [
      ['serialization failure', serverError('40001'), 'rolled-back', '40001'],
      ['deferred constraint', serverError('23503'), 'rolled-back', '23503'],
      ['terminated backend (FATAL)', serverError('57P01', 'FATAL'), 'outcome-unknown', '57P01'],
      ['PANIC after the commit record', serverError('XX000', 'PANIC'), 'outcome-unknown', 'XX000'],
      ['connection failure class', serverError('08006'), 'outcome-unknown', '08006'],
      ['socket error with a five-letter code', socketError('EPIPE'), 'outcome-unknown', null],
      ['lost connection', plainError(), 'outcome-unknown', null],
      ['SQLSTATE without severity', Object.assign(new Error(SECRET), { code: '40001' }), 'outcome-unknown', '40001'],
      // A failure in the commit critical section is promoted to PANIC but keeps its errcode.
      ['PANIC 53100 (ENOSPC in XLogWrite)', serverError('53100', 'PANIC'), 'outcome-unknown', '53100'],
      ['FATAL in a class otherwise known', serverError('40001', 'FATAL'), 'outcome-unknown', '40001'],
      ['localized severity', serverError('40001', 'ERREUR'), 'outcome-unknown', '40001'],
      ['severity as an accessor', Object.defineProperty(Object.assign(new Error(SECRET), { code: '40001' }), 'severity', { get: () => 'ERROR' }), 'outcome-unknown', '40001'],
    ]
    for (const [label, failure, reason, sqlState] of cases) {
      const db = scripted((text) => (text === 'COMMIT' ? failure : {}))
      const error = await withTransaction(db.provider, 'test.op', async () => 1).catch((caught: unknown) => caught)
      expectNoLeak(error)
      expect(error, label).toMatchObject({ category: 'unavailable', reason, sqlState })
      expect(db.releases, label).toEqual([true])
    }
  })

  it('does not trust a server refusal of COMMIT once the connection has emitted an error', async () => {
    const db = scripted((text) => {
      if (text !== 'COMMIT') return {}
      db.emit(socketError('ECONNRESET'))
      return serverError('40001')
    })
    await expect(withTransaction(db.provider, 'test.op', async () => 1)).rejects.toMatchObject({ reason: 'outcome-unknown' })
    expect(db.releases).toEqual([true])
  })

  it('discards a connection whose BEGIN or ROLLBACK failed, or that emitted an error', async () => {
    const begin = scripted((text) => (text.startsWith('BEGIN') ? serverError('08006') : {}))
    let ran = false
    await expect(withTransaction(begin.provider, 'test.op', async () => { ran = true })).rejects.toMatchObject({ category: 'unavailable', sqlState: '08006' })
    expect(ran).toBe(false)
    expect(begin.releases).toEqual([true])

    const rollback = scripted((text) => (text === 'ROLLBACK' ? plainError() : text === 'W' ? serverError('23514') : {}))
    await expect(withTransaction(rollback.provider, 'test.op', async (tx) => { await tx.query('W') })).rejects.toMatchObject({ sqlState: '23514', reason: 'rolled-back' })
    expect(rollback.releases).toEqual([true])

    const emitted = scripted()
    await withTransaction(emitted.provider, 'test.op', async () => { emitted.emit(new Error('socket closed')) })
    expect(emitted.releases).toEqual([true])
  })

  it('never passes the driver error to release, and a throwing release does not change the outcome', async () => {
    const db = scripted((text) => (text === 'W' ? serverError('23514') : {}))
    await withTransaction(db.provider, 'test.op', async (tx) => { await tx.query('W') }).catch(() => undefined)
    expect(db.releases.every((value) => value === undefined || value === true)).toBe(true)

    const throwing = scripted()
    throwing.connection.release = () => { throw new Error('Release called on client which has already been released to the pool.') }
    await expect(withTransaction(throwing.provider, 'test.op', async () => 'saved')).resolves.toBe('saved')
  })

  it('refuses statements through the handle once the transaction has ended', async () => {
    const db = scripted()
    let kept: { query: (text: string) => Promise<unknown> } | undefined
    await withTransaction(db.provider, 'test.op', async (tx) => { kept = tx })
    await expect(kept!.query('DELETE FROM users')).rejects.toMatchObject({ category: 'unavailable', reason: 'transaction-closed' })
    expect(db.texts()).not.toContain('DELETE FROM users')
  })

  it('runs handle statements one at a time, in call order', async () => {
    const db = scripted(async (text) => {
      await new Promise((resolve) => setTimeout(resolve, text === 'SELECT 1' ? 20 : 1))
      return {}
    })
    await withTransaction(db.provider, 'test.op', async (tx) => {
      await Promise.all([tx.query('SELECT 1'), tx.query('SELECT 2'), tx.query('SELECT 3')])
    })
    expect(db.texts()).toEqual([BEGIN_RW, 'SELECT 1', 'SELECT 2', 'SELECT 3', 'COMMIT'])
    expect(db.maxInFlight()).toBe(1)
  })

  it('refuses statements that end the transaction or change session state, before sending them', async () => {
    const refused = [
      'COMMIT', '  commit', 'END', 'BEGIN', 'START TRANSACTION', 'ABORT', 'ROLLBACK', 'rollback work', 'ROLLBACK PREPARED \'x\'', 'COMMIT PREPARED \'x\'',
      'PREPARE TRANSACTION \'x\'', 'PREPARE q AS SELECT 1', 'SET ROLE postgres', 'SET search_path = evil', 'SET SESSION AUTHORIZATION x', 'set statement_timeout = 0',
      'RESET ALL', 'DISCARD ALL', 'LISTEN x', 'UNLISTEN *', 'LOAD \'x\'', '-- note\nCOMMIT', '/* a */ COMMIT', '/* /* */ */ COMMIT',
      'SELECT pg_advisory_lock(1)', 'select pg_try_advisory_lock_shared (1)', '', '   ',
    ]
    for (const text of refused) expect(refusedStatement(text), JSON.stringify(text)).toBe(true)
    const allowed = [
      'SELECT 1', 'SET LOCAL lock_timeout = \'1s\'', 'SET CONSTRAINTS ALL DEFERRED', 'SAVEPOINT a', 'ROLLBACK TO SAVEPOINT a', 'ROLLBACK TO a', 'rollback work to a',
      'RELEASE SAVEPOINT a', 'SELECT pg_advisory_xact_lock(207209)', 'UPDATE t SET x = 1 WHERE id = $1', 'WITH x AS (SELECT 1) SELECT * FROM x', 'INSERT INTO t (endpoint) VALUES ($1)',
    ]
    for (const text of allowed) expect(refusedStatement(text), JSON.stringify(text)).toBe(false)

    const db = scripted()
    const error = await withTransaction(db.provider, 'test.op', async (tx) => { await tx.query('COMMIT') }).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ category: 'unavailable', reason: 'statement-refused' })
    expect(db.texts()).toEqual([BEGIN_RW, 'ROLLBACK'])
    const badValues = scripted()
    await expect(withTransaction(badValues.provider, 'test.op', async (tx) => { await tx.query('SELECT $1', 'x' as never) })).rejects.toMatchObject({ reason: 'statement-refused' })
  })

  it('refuses statements hidden behind empty statements or comments, every SET but three, held cursors and session locks in any spelling', () => {
    const refused = [
      // PostgreSQL drops empty statements: each of these is one statement for the extended protocol.
      ';COMMIT', ' ; SET search_path = x', ';/**/COMMIT', ';;COMMIT', ';--x\nCOMMIT', '; ; SET search_path = x', ';SET statement_timeout = 0', ';LISTEN x', '\n;\tEND',
      // SET: only the transaction's lock timeout, constraint timing and transaction characteristics.
      'SET LOCAL statement_timeout = 0', 'SET LOCAL idle_in_transaction_session_timeout = 0', 'SET LOCAL ROLE postgres', 'SET LOCAL search_path = evil',
      'SET local.x = 1', 'SET transaction.x = 1', 'SET constraints.x = 1', 'SET LOCAL lock_timeoutx = 1', 'SET LOCAL/**/statement_timeout = 0', 'SET SESSION lock_timeout = 1',
      'SET lock_timeout = 1', 'SET\tLOCAL\tsession_replication_role = replica', 'SET TIME ZONE UTC',
      // Cursors that outlive the transaction, prepared statements, session advisory locks.
      'DECLARE c CURSOR WITH HOLD FOR SELECT 1', 'declare c no scroll cursor with  hold for select 1', 'DECLARE c CURSOR WITH/**/HOLD FOR SELECT 1', 'DEALLOCATE ALL', 'deallocate q',
      'SELECT "pg_advisory_lock"(1)', 'SELECT pg_advisory_lock/**/(1)', 'SELECT pg_catalog.pg_advisory_lock(1)', 'SELECT "pg_catalog"."pg_try_advisory_lock_shared" (1)', 'SELECT pg_advisory_lock--x\n(1)',
      // Comment stripping does not lex strings or quoted names: none of these may hide the lock.
      "SELECT '--', pg_advisory_lock(1)", 'SELECT $$--$$, pg_advisory_lock(1)', 'SELECT 1 AS "--", pg_advisory_lock(1)', "SELECT E'/*', pg_advisory_lock(1), '*/'",
      "SELECT '/*', pg_advisory_lock/**/(1)", 'SELECT U&"pg\\0061dvisory_lock"(1)', 'SELECT pg_catalog.U&"pg_advisory\\005Flock" (1)', "SELECT u&'x'",
      "SELECT 'pg_advisory_lock' AS name",
      'DECLARE "--" CURSOR WITH HOLD FOR SELECT 1', 'DECLARE "/*" CURSOR WITH/**/HOLD FOR SELECT 1', 'DECLARE c CURSOR WITHOUT HOLD WITH HOLD FOR SELECT 1',
      // SET TRANSACTION can turn READ ONLY into READ WRITE or lower the isolation level before the first snapshot.
      'SET TRANSACTION READ WRITE', 'SET TRANSACTION ISOLATION LEVEL READ COMMITTED', 'set transaction snapshot \'00000003-1\'', 'SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE',
      // SET CONSTRAINTS must name constraints; a dot or a comment would reach a custom session setting.
      'SET CONSTRAINTS .x = 1', 'SET CONSTRAINTS/**/.x = 1', 'SET CONSTRAINTS --x\n.x = 1', 'SET CONSTRAINTS ALL DEFERRED /* x */', 'SET LOCAL lock_timeout = \'1s\' -- x',
    ]
    for (const text of refused) expect(refusedStatement(text), JSON.stringify(text)).toBe(true)
    const allowed = [
      'SET LOCAL lock_timeout = \'5s\'', 'SET LOCAL lock_timeout TO \'5s\'', 'set local lock_timeout=\'5s\'', 'SET CONSTRAINTS ALL IMMEDIATE', 'SET CONSTRAINTS public.x_fk, "y" DEFERRED',
      'SET CONSTRAINTS _c IMMEDIATE',
      'SELECT id FROM t WHERE id = $1 FOR UPDATE', 'SELECT id FROM t WHERE id = $1 FOR NO KEY UPDATE', 'SELECT id FROM t FOR SHARE', 'SAVEPOINT s1', 'ROLLBACK TO SAVEPOINT s1',
      'SELECT pg_advisory_xact_lock(207209)', 'SELECT pg_try_advisory_xact_lock(1)', 'SELECT pg_advisory_xact_lock_shared(1)', 'SELECT pg_try_advisory_xact_lock_shared(1)',
      'DECLARE c CURSOR FOR SELECT 1', 'DECLARE c CURSOR WITHOUT HOLD FOR SELECT 1', '(SELECT 1)', "SELECT set_config('lock_timeout', $1, true)",
    ]
    for (const text of allowed) expect(refusedStatement(text), JSON.stringify(text)).toBe(false)
  })

  it('a handle statement refused after the end is a handled rejection, even when never awaited', async () => {
    const unhandled: unknown[] = []
    const record = (reason: unknown) => { unhandled.push(reason) }
    process.on('unhandledRejection', record)
    try {
      const db = scripted()
      let kept: { query: (text: string) => Promise<unknown> } | undefined
      await withTransaction(db.provider, 'test.op', async (tx) => { kept = tx })
      const late = kept!.query('SELECT 1') // not awaited, no handler attached yet
      for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setImmediate(resolve))
      expect(unhandled).toEqual([])
      await expect(late).rejects.toMatchObject({ reason: 'transaction-closed' })
      expect(db.texts()).not.toContain('SELECT 1')
    } finally {
      process.off('unhandledRejection', record)
    }
  })

  it('maps a failed connect without leaking the driver message', async () => {
    const provider: ConnectionProvider = { connect: async () => { throw serverError('28P01', 'FATAL') } }
    const error = await withTransaction(provider, 'test.op', async () => 1).catch((caught: unknown) => caught)
    expectNoLeak(error)
    expect(error).toMatchObject({ category: 'unavailable', sqlState: '28P01' })
  })

  it("keeps a provider refusal's reason and SQLSTATE under the module's operation, and maps a raw driver error as before", async () => {
    const PROVIDER = nativeReasons('provider-refusal-test')
    // What a provider throws, carrying junk a driver layer might have attached to it.
    const refusal = Object.assign(new NativeOperationError('db.connect', 'unavailable', '42501', PROVIDER['provider-refusal-test']), {
      client: { password: 'hunter2', host: '10.0.0.1' }, detail: SECRET,
    })
    refusal.stack = `NativeOperationError: ${SECRET}`
    let sent = 0
    const refusing: ConnectionProvider = { connect: async () => { sent += 1; throw refusal } }
    const kept = await withTransaction(refusing, 'collections.update', async () => 1).catch((caught: unknown) => caught)
    expectNoLeak(kept)
    expect(kept).not.toBe(refusal)
    expect((kept as NativeOperationError).toJSON()).toEqual({ name: 'NativeOperationError', operation: 'collections.update', category: 'unavailable', sqlState: '42501', reason: 'provider-refusal-test' })
    expect(Object.keys(kept as object).sort()).toEqual(['category', 'name', 'operation', 'reason', 'sqlState'])
    expect(sent).toBe(1)

    const raw: ConnectionProvider = { connect: async () => { throw Object.assign(serverError('28P01', 'FATAL'), { reason: 'provider-refusal-test' }) } }
    const mapped = await withTransaction(raw, 'collections.update', async () => 1).catch((caught: unknown) => caught)
    expectNoLeak(mapped)
    expect((mapped as NativeOperationError).toJSON()).toEqual({ name: 'NativeOperationError', operation: 'collections.update', category: 'unavailable', sqlState: '28P01', reason: null })
    const socket: ConnectionProvider = { connect: async () => { throw socketError('ECONNRESET') } }
    expect((await withTransaction(socket, 'collections.update', async () => 1).catch((caught: unknown) => caught) as NativeOperationError).toJSON()).toMatchObject({ sqlState: null, reason: null })
  })

  it('accepts a pg Pool and PoolClient structurally', () => {
    // Type-level: this file compiles under `tsc --noEmit` only if pg's types satisfy the contract.
    const pool = new Pool({ max: 1 })
    const provider: ConnectionProvider = pool
    const asConnection = (client: PoolClient): DedicatedConnection => client
    expect(typeof provider.connect).toBe('function')
    expect(typeof asConnection).toBe('function')
    void pool.end()
  })
})
