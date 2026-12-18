// The native connection provider on the installed pg-pool, with a scripted pg Client.
// pg-pool's own verify, release, idle-error and end logic runs unchanged; only
// the socket is scripted. The real-PostgreSQL proof is outside these unit tests.
import { EventEmitter } from 'node:events'
import { inspect } from 'node:util'

import { describe, expect, it } from 'vitest'

import { IDENTITY_SQL, VERSION_SQL } from './identity'
import { createNativeConnectionProvider, NATIVE_APPLICATION_NAME, SESSION_GUARD_PROLOGUE, type NativePoolDriver, type NativePoolSettings } from './pool'
import { withTransaction } from './transaction'
import { NativeOperationError } from '../security/native-error'

const ACCEPTED = { identity: true, replication_role: true, replication_role_settable: false, attributes: false, membership: false, database_privileges: false, schema_privileges: false, ownership: false, writes: false }
const SECRET_PARTS = ['hunter2', 'djs_runtime', '127.0.0.1', '55432', 'djs_test', 'db.example.invalid']
const SETTINGS: NativePoolSettings = { connectionString: 'postgresql://djs_runtime:hunter2@127.0.0.1:55432/djs_test', ssl: false, max: 2, connectionTimeoutMillis: 60_000 }
const POLICY = { user: 'djs_runtime', database: 'djs_test' }

type Statement = { text: string; values?: unknown[]; queryTimeout?: unknown; queryMode?: unknown; keys?: string[] }
type Reply = { rows?: unknown[]; command?: string } | Error
type Script = {
  connect?: (client: FakeClient) => Error | undefined | Promise<Error | undefined>
  reply?: (statement: Statement, client: FakeClient) => Reply | Promise<Reply>
}
interface FakeClient extends EventEmitter {
  readonly config: Record<string, unknown>
  readonly sent: Statement[]
  ended: boolean
  lose(error?: Error): void
}

const defaultReply = (statement: Statement): Reply => (statement.text === VERSION_SQL ? { rows: [{ version: 160015 }] } : statement.text === IDENTITY_SQL ? { rows: [ACCEPTED] } : {})

/** A pg Client stand-in with exactly the surface pg-pool and the provider use. */
function scriptedDriver(script: Script = {}) {
  const clients: FakeClient[] = []
  class Scripted extends EventEmitter implements FakeClient {
    readonly config: Record<string, unknown>
    readonly sent: Statement[] = []
    _queryable = true
    _ending = false
    ended = false
    constructor(config: Record<string, unknown>) {
      super()
      this.config = config
      clients.push(this)
    }
    connect(callback: (error?: Error) => void): void {
      void Promise.resolve(script.connect?.(this)).then((error) => callback(error ?? undefined))
    }
    async query(textOrConfig: string | Record<string, unknown>, values?: unknown[]) {
      const statement: Statement = typeof textOrConfig === 'string'
        ? { text: textOrConfig, values }
        : { text: String(textOrConfig.text), values: textOrConfig.values as unknown[] | undefined, queryTimeout: textOrConfig.query_timeout, queryMode: textOrConfig.queryMode, keys: Object.keys(textOrConfig).sort() }
      if (!this._queryable || this._ending) throw new Error('Client has encountered a connection error and is not queryable')
      this.sent.push(statement)
      // The server version is always answered as PostgreSQL 16 (identity.test.ts covers the variants).
      const reply = statement.text === VERSION_SQL ? defaultReply(statement) : await (script.reply ?? defaultReply)(statement, this)
      if (reply instanceof Error) throw reply
      return { rows: reply.rows ?? [], command: reply.command ?? statement.text.split(/\s/)[0].toUpperCase(), rowCount: 0 }
    }
    end(callback?: () => void): void {
      this._ending = true
      this.ended = true
      setImmediate(() => callback?.())
    }
    isConnected(): boolean { return true }
    lose(error = new Error('Connection terminated unexpectedly')): void {
      this._queryable = false
      this.emit('error', error)
    }
  }
  return { driver: { Client: Scripted as unknown as NativePoolDriver['Client'] }, clients }
}

const tick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms))

async function failure(promise: Promise<unknown>): Promise<NativeOperationError> {
  const error = await promise.then(() => null, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(NativeOperationError)
  return error as NativeOperationError
}

function expectNoLeak(error: unknown): void {
  for (const text of [inspect(error, { depth: 5 }), JSON.stringify(error), String(error)]) {
    for (const part of SECRET_PARTS) expect(text, part).not.toContain(part)
  }
}

function identityStatements(client: FakeClient): Statement[] {
  return client.sent.filter((statement) => statement.text === IDENTITY_SQL)
}

describe('native connection provider (scripted pg Client)', () => {
  it('creates nothing until first use, then one verified connection carrying the fixed settings', async () => {
    const { driver, clients } = scriptedDriver()
    const provider = createNativeConnectionProvider({ ...SETTINGS, statement_timeout: 7000, idleTimeoutMillis: 5000 }, POLICY, driver)
    expect(clients).toHaveLength(0)
    const lent = await provider.connect()
    expect(clients).toHaveLength(1)
    expect(clients[0].config).toMatchObject({
      connectionString: SETTINGS.connectionString, ssl: false, max: 2, connectionTimeoutMillis: 60_000, idleTimeoutMillis: 5000,
      application_name: NATIVE_APPLICATION_NAME, statement_timeout: 7000, idle_in_transaction_session_timeout: 60_000,
      maxLifetimeSeconds: 1800, keepAlive: true, keepAliveInitialDelayMillis: 10_000,
    })
    expect(clients[0].config).not.toHaveProperty('query_timeout')
    expect(clients[0].config).not.toHaveProperty('verify')
    expect(typeof clients[0].config.onConnect).toBe('function')
    expect(identityStatements(clients[0])).toEqual([{ text: IDENTITY_SQL, values: ['djs_runtime', 'djs_test', [], false], queryTimeout: 60_000, queryMode: undefined, keys: ['query_timeout', 'text', 'values'] }])
    lent.release()
    await provider.close()

    const tuned = scriptedDriver()
    const marked = createNativeConnectionProvider({ ...SETTINGS, query_timeout: 5000, maxLifetimeSeconds: 600, keepAlive: false, keepAliveInitialDelayMillis: 2000 }, POLICY, tuned.driver)
    ;(await marked.connect()).release()
    expect(tuned.clients[0].config.ssl).toBe(false)
    expect(tuned.clients[0].config).toMatchObject({ query_timeout: 5000, maxLifetimeSeconds: 600, keepAlive: false, keepAliveInitialDelayMillis: 2000 })
    expect(tuned.clients[0].sent.map((statement) => statement.text)).toEqual([VERSION_SQL, IDENTITY_SQL])
    await marked.close()
  })

  it('verifies each new physical connection once, before its first use, and reuses it without re-checking', async () => {
    const { driver, clients } = scriptedDriver()
    const provider = createNativeConnectionProvider(SETTINGS, POLICY, driver)
    const first = await provider.connect()
    await first.query('SELECT 1')
    expect(clients[0].sent.map((statement) => statement.text)).toEqual([VERSION_SQL, IDENTITY_SQL, 'SELECT 1'])
    first.release()
    const again = await provider.connect()
    await again.query('SELECT 2')
    expect(clients).toHaveLength(1)
    expect(identityStatements(clients[0])).toHaveLength(1)
    const second = await provider.connect()
    expect(clients).toHaveLength(2)
    expect(identityStatements(clients[1])).toHaveLength(1)
    again.release()
    second.release()
    await provider.close()
  })

  it('discards a refused connection and fails the connect with the reason only', async () => {
    for (const [flags, reason] of [[{ attributes: true }, 'role-attributes'], [{ identity: false }, 'identity-mismatch'], [{ writes: true }, 'not-read-only']] as const) {
      const { driver, clients } = scriptedDriver({ reply: (statement) => (statement.text === IDENTITY_SQL ? { rows: [{ ...ACCEPTED, ...flags }] } : {}) })
      const provider = createNativeConnectionProvider(SETTINGS, { ...POLICY, readOnly: true }, driver)
      const error = await failure(provider.connect())
      expect(error.toJSON()).toEqual({ name: 'NativeOperationError', operation: 'db.connect', category: 'unavailable', sqlState: null, reason })
      expectNoLeak(error)
      await tick()
      expect(clients[0].ended).toBe(true)
      expect(clients[0].sent.map((statement) => statement.text)).toEqual([VERSION_SQL, IDENTITY_SQL])
      await provider.close()
    }
    // A statement that throws something unexpected is still a sanitized refusal.
    const odd = scriptedDriver({ reply: () => { throw Object.assign(new Error('boom hunter2'), { code: 'XX000', severity: 'ERROR' }) } })
    const provider = createNativeConnectionProvider(SETTINGS, POLICY, odd.driver)
    expect((await failure(provider.connect())).toJSON()).toMatchObject({ sqlState: 'XX000', reason: 'identity-check-failed' })
    await provider.close()
  })

  it('sanitizes a driver connect failure, keeping only a server SQLSTATE, and attaches nothing of the client', async () => {
    const message = 'password authentication failed for user "djs_runtime" host=127.0.0.1 port=55432 database=djs_test password=hunter2'
    const cases: [Error, string | null][] = [
      [Object.assign(new Error(message), { code: '28P01', severity: 'FATAL', detail: message }), '28P01'],
      [Object.assign(new Error(`connect ECONNREFUSED 127.0.0.1:55432 ${message}`), { code: 'ECONNREFUSED', errno: -111, syscall: 'connect', address: '127.0.0.1', port: 55432 }), null],
      [new Error(`timeout expired ${message}`), null],
    ]
    for (const [driverError, sqlState] of cases) {
      const { driver } = scriptedDriver({ connect: () => driverError })
      const provider = createNativeConnectionProvider(SETTINGS, POLICY, driver)
      const error = await failure(provider.connect())
      expect(error.toJSON()).toEqual({ name: 'NativeOperationError', operation: 'db.connect', category: 'unavailable', sqlState, reason: null })
      expect(Object.keys(error).sort()).toEqual(['category', 'name', 'operation', 'reason', 'sqlState'])
      expectNoLeak(error)
      await expect(provider.query('SELECT 1')).rejects.toMatchObject({ operation: 'db.connect', sqlState })
      await provider.close()
    }
  })

  it("absorbs an idle connection's error and replaces the connection on the next connect", async () => {
    const { driver, clients } = scriptedDriver()
    const provider = createNativeConnectionProvider(SETTINGS, POLICY, driver)
    ;(await provider.connect()).release()
    // Without the pool-level listener pg-pool's emit('error') would throw here, uncaught in production.
    expect(() => clients[0].lose(new Error('terminating connection due to administrator command'))).not.toThrow()
    await tick()
    expect(clients[0].ended).toBe(true)
    const next = await provider.connect()
    expect(clients).toHaveLength(2)
    expect(identityStatements(clients[1])).toHaveLength(1)
    next.release()
    await provider.close()
  })

  it('absorbs an error on a lent connection and discards it at a normal release', async () => {
    const { driver, clients } = scriptedDriver()
    const provider = createNativeConnectionProvider(SETTINGS, POLICY, driver)
    const lent = await provider.connect()
    expect(() => clients[0].lose()).not.toThrow()
    await expect(lent.query('SELECT 1')).rejects.toThrow('not queryable')
    lent.release()
    await tick()
    expect(clients[0].ended).toBe(true)
    await provider.close()
  })

  it('lends a wrapper: real result and tag, extended mode, refusal after release, listeners removed, release once', async () => {
    const { driver, clients } = scriptedDriver({ reply: (statement) => (statement.text === IDENTITY_SQL ? { rows: [ACCEPTED] } : { rows: [{ n: 1 }], command: 'UPDATE' }) })
    const provider = createNativeConnectionProvider(SETTINGS, POLICY, driver)
    const lent = await provider.connect()
    await expect(lent.query('UPDATE t SET n = $1', [1])).resolves.toMatchObject({ rows: [{ n: 1 }], command: 'UPDATE' })
    await lent.query({ text: 'SELECT $1', values: [2], queryMode: 'extended', name: 'cached', rowMode: 'array' } as never)
    expect(clients[0].sent.at(-1)).toEqual({ text: 'SELECT $1', values: [2], queryTimeout: undefined, queryMode: 'extended', keys: ['queryMode', 'text', 'values'] })
    expect(Object.isFrozen(lent)).toBe(true)
    expect(lent).not.toHaveProperty('connectionParameters')

    const before = clients[0].listenerCount('error')
    const listener = () => undefined
    lent.on('error', listener)
    lent.on('error', listener)
    expect(clients[0].listenerCount('error')).toBe(before + 1)
    lent.release()
    lent.release()
    // Back in the pool: pg-pool's idle listener and the provider's lifetime one, none of the lease's.
    expect(clients[0].listenerCount('error')).toBe(2)
    lent.on('error', listener)
    expect(clients[0].listenerCount('error')).toBe(2)
    const count = clients[0].sent.length
    const refused = await failure(lent.query('DELETE FROM users'))
    expect(refused.toJSON()).toMatchObject({ operation: 'db.connect', reason: 'connection-released' })
    expect(clients[0].sent).toHaveLength(count)
    expect(clients[0].ended).toBe(false)

    const discarded = await provider.connect()
    discarded.release(true)
    await tick()
    expect(clients[0].ended).toBe(true)
    await provider.close()
  })

  it('discards a lent connection after a failure below the SQL level or a FATAL reply, keeps it after an ordinary server error', async () => {
    const replies: Record<string, Reply> = {
      'SELECT duplicate': Object.assign(new Error('duplicate key'), { code: '23505', severity: 'ERROR', constraint: 'x_key' }),
      'SELECT cancelled': Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014', severity: 'ERROR' }),
      'SELECT lost': new Error('Connection terminated unexpectedly'),
      'SELECT timeout': new Error('Query read timeout'),
      'SELECT terminated': Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01', severity: 'FATAL' }),
      'SELECT idle': Object.assign(new Error('terminating connection due to idle-in-transaction timeout'), { code: '25P03', severity: 'FATAL' }),
      'SELECT socket': Object.assign(new Error('write EPIPE'), { code: 'EPIPE', errno: -32, syscall: 'write' }),
    }
    for (const [text, keep] of [['SELECT duplicate', true], ['SELECT cancelled', true], ['SELECT lost', false], ['SELECT timeout', false], ['SELECT terminated', false], ['SELECT idle', false], ['SELECT socket', false]] as const) {
      const { driver, clients } = scriptedDriver({ reply: (statement) => (statement.text === IDENTITY_SQL ? { rows: [ACCEPTED] } : replies[statement.text] ?? {}) })
      const provider = createNativeConnectionProvider(SETTINGS, POLICY, driver)
      const lent = await provider.connect()
      // The driver's own error, unchanged: the module or withTransaction classifies and sanitizes it.
      await expect(lent.query(text)).rejects.toBe(replies[text])
      lent.release()
      await tick()
      expect(clients[0].ended, text).toBe(!keep)
      await provider.close()
    }
  })

  it('query(): one statement in extended mode on a lent connection, released after it, discarded after a failure', async () => {
    const duplicate = Object.assign(new Error('duplicate key value violates unique constraint "x_key"'), { code: '23505', severity: 'ERROR', constraint: 'x_key' })
    const { driver, clients } = scriptedDriver({ reply: (statement) => (statement.text === IDENTITY_SQL ? { rows: [ACCEPTED] } : statement.text === 'INSERT x' ? duplicate : { rows: [{ ok: true }] }) })
    const provider = createNativeConnectionProvider(SETTINGS, POLICY, driver)
    await expect(provider.query('SELECT $1::int AS n', [1])).resolves.toMatchObject({ rows: [{ ok: true }], command: 'SELECT' })
    expect(clients[0].sent.at(-1)).toEqual({ text: 'SELECT $1::int AS n', values: [1], queryTimeout: undefined, queryMode: 'extended', keys: ['queryMode', 'text', 'values'] })
    await provider.query('SELECT 2')
    expect(clients[0].sent.at(-1)).toMatchObject({ text: 'SELECT 2', queryMode: 'extended' })
    expect(clients).toHaveLength(1)
    const sentBefore = clients[0].sent.length
    for (const text of [';COMMIT', 'SET search_path = evil', 'SET LOCAL statement_timeout = 0', 'LISTEN x', 'BEGIN', 'SELECT pg_advisory_lock(1)', 'PREPARE q AS SELECT 1', '-- x\nSELECT 1']) {
      const refused = await failure(provider.query(text))
      expect(refused.toJSON(), text).toEqual({ name: 'NativeOperationError', operation: 'db.query', category: 'unavailable', sqlState: null, reason: 'statement-refused' })
    }
    expect((await failure(provider.query('SELECT $1', 'x' as never))).reason).toBe('statement-refused')
    expect(clients[0].sent).toHaveLength(sentBefore)
    expect(clients).toHaveLength(1)
    await expect(provider.query('INSERT x')).rejects.toBe(duplicate)
    await tick()
    expect(clients[0].ended).toBe(true)
    await provider.close()
    await expect(provider.query('SELECT 1')).rejects.toMatchObject({ reason: 'provider-closed' })
    expect(clients).toHaveLength(1)
  })

  it('runs withTransaction over the provider with the driver’s real command tags', async () => {
    const tags: Record<string, string> = { COMMIT: 'COMMIT' }
    const { driver, clients } = scriptedDriver({ reply: (statement) => (statement.text === IDENTITY_SQL ? { rows: [ACCEPTED] } : { rows: [], command: tags[statement.text] ?? statement.text.split(' ')[0] }) })
    const provider = createNativeConnectionProvider(SETTINGS, POLICY, driver)
    await expect(withTransaction(provider, 'test.op', async (tx) => { await tx.query('UPDATE t SET n = $1', [1]); return 'saved' }, { isolation: 'serializable' })).resolves.toBe('saved')
    expect(clients[0].sent.slice(2).map((statement) => [statement.text, statement.queryMode])).toEqual([
      ['BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE', undefined], ['UPDATE t SET n = $1', 'extended'], ['COMMIT', undefined],
    ])
    tags.COMMIT = 'ROLLBACK'
    await expect(withTransaction(provider, 'test.op', async () => 'claimed')).rejects.toMatchObject({ reason: 'rolled-back' })
    expect(clients).toHaveLength(1)
    expect(clients[0].ended).toBe(false)
    await provider.close()
  })

  it('close: idempotent, refuses later use, lets lent connections finish, fails waiting connects at once', async () => {
    const never = scriptedDriver()
    const unused = createNativeConnectionProvider(SETTINGS, POLICY, never.driver)
    const firstClose = unused.close()
    expect(unused.close()).toBe(firstClose)
    await firstClose
    await expect(unused.connect()).rejects.toMatchObject({ operation: 'db.connect', reason: 'provider-closed' })
    expect(never.clients).toHaveLength(0)

    const { driver, clients } = scriptedDriver()
    const provider = createNativeConnectionProvider({ ...SETTINGS, max: 1 }, POLICY, driver)
    const lent = await provider.connect()
    const waiter = provider.connect()
    void waiter.catch(() => undefined)
    await tick()
    const closing = provider.close()
    expect(provider.close()).toBe(closing)
    let closed = false
    void closing.then(() => { closed = true })
    // The waiter fails now, not after connectionTimeoutMillis (60 s here).
    await expect(waiter).rejects.toMatchObject({ reason: 'provider-closed' })
    await expect(provider.connect()).rejects.toMatchObject({ reason: 'provider-closed' })
    await tick(30)
    expect(closed).toBe(false)
    await expect(lent.query('SELECT 1')).resolves.toMatchObject({ command: 'SELECT' })
    lent.release()
    await closing
    expect(closed).toBe(true)
    expect(clients).toHaveLength(1)
    expect(clients[0].ended).toBe(true)
  })

  it('close during an unanswered connect fails it at once and discards the connection when it arrives', async () => {
    let answer: (error?: Error) => void = () => undefined
    const { driver, clients } = scriptedDriver({ connect: () => new Promise<Error | undefined>((resolve) => { answer = resolve }) })
    const provider = createNativeConnectionProvider(SETTINGS, POLICY, driver)
    const pending = provider.connect()
    await tick()
    expect(clients).toHaveLength(1)
    const closing = provider.close()
    await expect(pending).rejects.toMatchObject({ reason: 'provider-closed' })
    answer()
    await closing
    expect(clients[0].ended).toBe(true)
  })

  it('a caller whose wait times out during the identity check is refused; the connection is pooled, never lost, and close resolves', async () => {
    // pg-pool's verify hook ran after its timed-out check and lent the connection to a
    // promise already rejected: a lost slot, no 'error' listener, close() never resolving.
    let clients: FakeClient[] = []
    const scripted = scriptedDriver({
      reply: async (statement, client) => {
        if (statement.text === IDENTITY_SQL && client !== clients[0]) await tick(300) // past the caller's 100 ms wait
        return defaultReply(statement)
      },
    })
    clients = scripted.clients
    const provider = createNativeConnectionProvider({ ...SETTINGS, max: 1, connectionTimeoutMillis: 100 }, POLICY, scripted.driver)
    const holder = await provider.connect()
    const waiter = provider.connect()
    void waiter.catch(() => undefined)
    await tick(10)
    holder.release(true) // the freed slot opens a new connection for the waiter
    const error = await failure(waiter)
    expect(error.toJSON()).toEqual({ name: 'NativeOperationError', operation: 'db.connect', category: 'unavailable', sqlState: null, reason: null })
    expect(clients).toHaveLength(2)
    const late = clients[1]
    expect(identityStatements(late)).toHaveLength(1)
    expect(late.listenerCount('error')).toBeGreaterThanOrEqual(1) // during the identity check
    await tick(400) // the check finishes after the caller gave up
    expect(late.listenerCount('error')).toBeGreaterThanOrEqual(1)
    expect(late.ended).toBe(false) // returned to the pool, not lent to nobody
    expect(() => late.lose(new Error('terminating connection due to administrator command'))).not.toThrow()
    await tick()
    expect(late.ended).toBe(true)
    const outcome = await Promise.race([provider.close().then(() => 'closed'), tick(2000).then(() => 'still pending')])
    expect(outcome).toBe('closed')
  })

  it('every connection keeps an error listener for its whole life, so an error at any moment is absorbed', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    const { driver, clients } = scriptedDriver({ reply: async (statement) => { if (statement.text === IDENTITY_SQL) await gate; return defaultReply(statement) } })
    const provider = createNativeConnectionProvider(SETTINGS, POLICY, driver)
    const pending = provider.connect()
    await tick()
    // During the identity check: pg-pool's idle listener and the lifetime one.
    expect(clients[0].listenerCount('error')).toBe(2)
    release()
    const lent = await pending
    expect(clients[0].listenerCount('error')).toBe(2) // lifetime + the lease's guard
    lent.release()
    expect(clients[0].listenerCount('error')).toBe(2) // lifetime + pg-pool's idle listener
    await provider.close()
    expect(clients[0].listenerCount('error')).toBeGreaterThanOrEqual(1)
    expect(() => clients[0].lose()).not.toThrow()
  })

  it('validates the settings, refusing unknown keys and unsafe values without naming them', () => {
    const local = { connectionString: 'postgresql://djs_local:hunter2@127.0.0.1:55432/djs_dev', ssl: false, max: 5, connectionTimeoutMillis: 5000 } as const
    expect(() => createNativeConnectionProvider(local, POLICY)).not.toThrow()
    expect(() => createNativeConnectionProvider({ ...local, connectionString: 'postgres://u:p@localhost:5432/d' }, POLICY)).not.toThrow()
    const ca = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n'
    const remote = 'postgresql://djs_runtime:hunter2@db.example.invalid:55432/djs_test'
    const bad: unknown[] = [
      null, [], local.connectionString,
      { ...local, verify: () => undefined }, { ...local, options: '-c role=postgres' }, { ...local, Client: class {} },
      { ...local, password: 'x' }, { ...local, application_name: 'x' }, { ...local, min: 1 },
      { ...local, connectionString: 42 }, { ...local, connectionString: 'not a url hunter2' },
      { ...local, connectionString: 'http://djs_local:hunter2@127.0.0.1:55432/djs_dev' },
      { ...local, connectionString: 'postgresql://djs_local@127.0.0.1:55432/djs_dev' },
      { ...local, connectionString: 'postgresql://djs_local:hunter2@127.0.0.1/djs_dev' },
      { ...local, connectionString: 'postgresql://djs_local:hunter2@127.0.0.1:55432/' },
      { ...local, connectionString: `${local.connectionString}?sslmode=disable` },
      { ...local, connectionString: `${local.connectionString}?options=-c%20role%3Dpostgres` },
      { ...local, connectionString: `${local.connectionString}#x` },
      { ...local, connectionString: remote },
      { ...local, connectionString: remote, ssl: true }, { ...local, connectionString: remote, ssl: undefined },
      { ...local, connectionString: remote, ssl: { rejectUnauthorized: false, ca } },
      { ...local, connectionString: remote, ssl: { rejectUnauthorized: true } },
      { ...local, connectionString: remote, ssl: { rejectUnauthorized: true, ca: '  ' } },
      { ...local, connectionString: remote, ssl: { rejectUnauthorized: true, ca, servername: 'x' } },
      // This showcase runs locally: verified TLS to a remote host, or any TLS setting at all, is refused too.
      { ...local, connectionString: remote, ssl: { rejectUnauthorized: true, ca } }, { ...local, ssl: { rejectUnauthorized: true, ca } }, { ...local, ssl: true },
      { ...local, max: 0 }, { ...local, max: 1.5 }, { ...local, max: 101 }, { ...local, max: '5' },
      { ...local, connectionTimeoutMillis: undefined }, { ...local, connectionTimeoutMillis: 0 }, { ...local, connectionTimeoutMillis: 120_001 },
      { ...local, statement_timeout: 0 }, { ...local, idle_in_transaction_session_timeout: 0 }, { ...local, query_timeout: -1 },
      { ...local, idleTimeoutMillis: 0 }, { ...local, statement_timeout: 3_600_001 },
      // Plain text only to the two loopback names database-profile.ts accepts.
      { ...local, connectionString: 'postgres://u:p@[::1]:5432/d' }, { ...local, connectionString: 'postgres://u:p@127.0.0.2:5432/d' },
      { ...local, maxLifetimeSeconds: 0 }, { ...local, maxLifetimeSeconds: 86_401 }, { ...local, keepAlive: 'yes' }, { ...local, keepAlive: 1 },
      { ...local, keepAliveInitialDelayMillis: 0 }, { ...local, onConnect: async () => undefined },
    ]
    for (const settings of bad) {
      let error: unknown
      try { createNativeConnectionProvider(settings as NativePoolSettings, POLICY) } catch (caught) { error = caught }
      expect(error, inspect(settings)).toBeInstanceOf(NativeOperationError)
      expect((error as NativeOperationError).toJSON()).toEqual({ name: 'NativeOperationError', operation: 'db.provider', category: 'unavailable', sqlState: null, reason: 'pool-settings' })
      expectNoLeak(error)
    }
    let policyError: unknown
    try { createNativeConnectionProvider(local, { ...POLICY, readonly: true } as never) } catch (caught) { policyError = caught }
    expect(policyError).toMatchObject({ operation: 'db.provider', reason: 'identity-policy' })
  })
})

// The transaction-pooling guard (pool.ts `sessionGuard`): no server-side timeout in the startup
// packet, the prologue in every transaction, a single statement inside its own guarded transaction.
describe('sessionGuard', () => {
  const GUARDED: NativePoolSettings = { ...SETTINGS, sessionGuard: true }

  it('sends no server-side timeout in the startup packet and refuses one in the settings', async () => {
    const { driver, clients } = scriptedDriver()
    const provider = createNativeConnectionProvider(GUARDED, POLICY, driver)
    await provider.query('SELECT 1')
    expect(clients[0].config.statement_timeout).toBeUndefined()
    expect(clients[0].config.idle_in_transaction_session_timeout).toBeUndefined()
    expect(clients[0].config.application_name).toBe(NATIVE_APPLICATION_NAME)
    await provider.close()
    for (const bad of [{ ...GUARDED, statement_timeout: 1000 }, { ...GUARDED, idle_in_transaction_session_timeout: 1000 }, { ...SETTINGS, sessionGuard: 'yes' }]) {
      expect(() => createNativeConnectionProvider(bad as NativePoolSettings, POLICY, driver)).toThrow(NativeOperationError)
    }
    // Unguarded providers keep their startup timeouts.
    const plain = scriptedDriver()
    const unguarded = createNativeConnectionProvider(SETTINGS, POLICY, plain.driver)
    await unguarded.query('SELECT 1')
    expect(plain.clients[0].config.statement_timeout).toBe(30_000)
    await unguarded.close()
  })

  it('the lease adds the guard to every BEGIN it carries (withTransaction\'s or a module\'s own) and refuses any other statement outside a transaction', async () => {
    const { driver, clients } = scriptedDriver()
    const provider = createNativeConnectionProvider(GUARDED, POLICY, driver)
    await withTransaction(provider, 'g2.test', async (tx) => { await tx.query('SELECT $1::int AS n', [1]) }, { isolation: 'repeatable read' })
    const lease = await provider.connect()
    expect(((await failure(lease.query('SELECT 1'))).toJSON())).toMatchObject({ operation: 'db.connect', reason: 'outside-transaction' })
    await expect(lease.query('ROLLBACK')).resolves.toBeDefined() // harmless outside a transaction
    await lease.query('BEGIN ISOLATION LEVEL READ COMMITTED') // a module's own transaction (gold-quotes.ts and the like)
    await lease.query('SELECT $1::int AS n', [2])
    await lease.query('COMMIT')
    expect((await failure(lease.query({ text: 'SELECT 3', queryMode: 'extended' }))).toJSON()).toMatchObject({ reason: 'outside-transaction' })
    expect((await failure(lease.query('BEGIN; SELECT 4'))).toJSON(), 'a batch is not a transaction start').toMatchObject({ reason: 'outside-transaction' })
    lease.release()
    const sent = clients[0].sent.filter((s) => s.text !== VERSION_SQL && s.text !== IDENTITY_SQL).map((s) => s.text)
    expect(sent).toEqual([
      `BEGIN ISOLATION LEVEL REPEATABLE READ READ WRITE; ${SESSION_GUARD_PROLOGUE}`, 'SELECT $1::int AS n', 'COMMIT',
      'ROLLBACK', `BEGIN ISOLATION LEVEL READ COMMITTED; ${SESSION_GUARD_PROLOGUE}`, 'SELECT $1::int AS n', 'COMMIT',
    ])
    await provider.close()
    // An unguarded lease sends what it is given, as before.
    const plain = scriptedDriver()
    const unguarded = createNativeConnectionProvider(SETTINGS, POLICY, plain.driver)
    const plainLease = await unguarded.connect()
    await plainLease.query('SELECT 5')
    await plainLease.query('BEGIN')
    plainLease.release(true)
    expect(plain.clients[0].sent.filter((s) => s.text !== VERSION_SQL && s.text !== IDENTITY_SQL).map((s) => s.text)).toEqual(['SELECT 5', 'BEGIN'])
    await unguarded.close()
  })

  it('sends a single statement inside its own guarded transaction; its own failure rolls back and is rethrown unchanged', async () => {
    const failure = Object.assign(new Error('duplicate key'), { code: '23505', severity: 'ERROR' })
    const { driver, clients } = scriptedDriver({ reply: (statement) => (statement.text === 'INSERT x' ? failure : defaultReply(statement)) })
    const provider = createNativeConnectionProvider(GUARDED, POLICY, driver)
    expect((await provider.query('SELECT $1::int AS n', [2])).command).toBe('SELECT')
    await expect(provider.query('INSERT x')).rejects.toBe(failure)
    const sent = clients.flatMap((c) => c.sent).filter((s) => s.text !== VERSION_SQL && s.text !== IDENTITY_SQL).map((s) => [s.text, s.queryMode ?? null])
    expect(sent).toEqual([
      [`BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE; ${SESSION_GUARD_PROLOGUE}`, null], ['SELECT $1::int AS n', 'extended'], ['COMMIT', null],
      [`BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE; ${SESSION_GUARD_PROLOGUE}`, null], ['INSERT x', 'extended'], ['ROLLBACK', null],
    ])
    // The failed statement's connection is discarded, never pooled again.
    expect(clients.some((c) => c.ended)).toBe(true)
    await provider.close()
  })

  it('fails closed, sanitized, when the guard or COMMIT fails, or COMMIT answers ROLLBACK', async () => {
    for (const [name, broken] of [
      ['the guard', (s: Statement) => s.text.startsWith('BEGIN') ? Object.assign(new Error('boom'), { code: '08006', severity: 'FATAL' }) : null],
      ['COMMIT', (s: Statement) => s.text === 'COMMIT' ? Object.assign(new Error('boom'), { code: '08006', severity: 'FATAL' }) : null],
      ['COMMIT answering ROLLBACK', (s: Statement) => s.text === 'COMMIT' ? { command: 'ROLLBACK' } : null],
    ] as const) {
      const { driver } = scriptedDriver({ reply: (statement) => broken(statement) ?? defaultReply(statement) })
      const provider = createNativeConnectionProvider(GUARDED, POLICY, driver)
      const error = await failure(provider.query('SELECT 1'))
      expect(error.operation, name).toBe('db.query')
      expectNoLeak(error)
      await provider.close()
    }
  })
})
