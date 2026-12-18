// The concrete, role-checked connection provider for native operations.
//
// Unwired: nothing outside src/server and the tests imports it, and no runtime
// connection moves to it here. It replaces the architectural dependency on
// Payload's pool for future native operations only.
//
// It builds one pg Pool from settings the caller has already validated (the
// shape `databaseProfile()` produces: connection string, size, timeouts)
// and an identity policy (identity.ts). It reads no environment variable and
// imports nothing from src/cms.
//
// Guarantees:
// - every new physical connection passes the identity policy on itself before
//   its first use, in pg-pool's `onConnect` hook (pg-pool 3.14.0, index.js):
//   pg-pool's idle listener is already attached while the hook runs, a rejected
//   hook ends the connection, and a caller whose wait timed out during the hook
//   is checked only after it, so the connection then goes back to the pool
//   instead of being lent to nobody. The connect fails with a sanitized
//   `NativeOperationError`. There is no re-check during a connection's
//   lifetime: `maxLifetimeSeconds` (default 30 min) bounds it;
// - every connection carries `application_name` 'djs-native' and server-side
//   `statement_timeout` and `idle_in_transaction_session_timeout`. pg sends all
//   three in the startup packet (pg `Client#getStartupConf`), so they apply from
//   the first statement, take precedence over a role's `ALTER ROLE … SET`, and
//   need no `SET` (and `withTransaction` refuses a `SET` of them). A hung `work`
//   therefore cannot hold locks or a connection forever. A fixed, set
//   application name also stops pg from taking one from the environment
//   (PGAPPNAME) and lets pg_stat_activity tell native connections apart;
// - plain TCP to a loopback host only (127.0.0.1 or localhost): this showcase
//   runs locally, so any other host, and any TLS setting, is refused;
// - TCP keepalive is on by default (pg `keepAlive`, first probe after 10 s), so
//   a silently dead peer is noticed by the operating system;
// - `connectionTimeoutMillis` is required: it bounds the TCP and startup phase,
//   each identity statement, and the wait for a free connection, so a nested
//   `withTransaction` on a full pool fails instead of waiting forever;
// - lazy: no pool exists until the first `connect()` or `query()`; one pool per
//   provider, never re-created after `close()`;
// - no lost connection can become an uncaught 'error' that crashes the process:
//   a pool-level listener absorbs an idle connection's failure (pg-pool has
//   already removed it; the next connect opens and checks a new one), every
//   connection carries a no-op listener for its whole life from the identity
//   check on, and every lent connection its own listener, which marks it broken;
// - errors from `connect()`, and from `query()` before a statement is sent, are
//   `NativeOperationError` values only: no credential, host, port, user or
//   database name, no driver message. A statement's own failure is the driver's
//   error, unchanged, exactly as from a pg Pool: `withTransaction` and the
//   modules sanitize it, and need its SQLSTATE and constraint to classify it.
//
// Lent connections (`connect()`) are wrappers, not pg clients: no access to
// connection parameters; a statement after release is refused instead of
// reaching another caller's session; release is once only; 'error' listeners
// added through the wrapper are removed at release; a connection that emitted
// 'error' or failed below the SQL level is discarded even when released
// normally. pg's own result is returned, command tag included. A lease sends
// what it is given (`withTransaction` needs BEGIN, COMMIT and ROLLBACK): leases
// are for `withTransaction` alone.
//
// `query()` sends one statement in pg's extended protocol (never a `;`-joined
// batch) and refuses, before connecting, the statements `withTransaction`'s
// handle refuses (`refusedStatement`): no session SET, LISTEN, PREPARE, session
// advisory lock or transaction control reaches a pooled session through it.
//
// Transaction pooling · `sessionGuard: true` (the V3 Manager's provider):
// a physical connection may then be a pooler's client connection whose server backend changes from one transaction to
// the next and was used before by another client of the same role (Supavisor or PgBouncer in transaction mode reset
// nothing between clients). So nothing may rest on session state:
// - no server-side timeout in the startup packet (a pooler applies it to no particular backend, and may refuse it): the
//   role's own settings apply (database/v3/profile/00-roles.sql, pinned by the verifier's role-attributes check),
//   restored in every transaction by the prologue below; `statement_timeout` and `idle_in_transaction_session_timeout`
//   are refused in the settings, `query_timeout` stays the client-side bound;
// - the LEASE enforces it, whoever drives the transaction (withTransaction, or a module that sends its own BEGIN on a
//   leased connection: gold-quotes.ts, calculated-price-drafts.ts, -reviews.ts, -approvals.ts, found by the pooler
//   tests): a BEGIN or START TRANSACTION it is given is sent with SESSION_GUARD_PROLOGUE in the same round trip: RESET
//   ALL (every setting back to the login's and the database's defaults: DateStyle, TimeZone, extra_float_digits, the
//   timeouts, default_transaction_read_only…), SET LOCAL ROLE NONE (hardening: RESET ALL keeps a role an earlier client
//   set with SET ROLE; this makes current_user the login itself for the transaction, whatever the runtime login's
//   memberships, which the identity check requires to be none), and SET LOCAL search_path = pg_catalog, public, pg_temp
//   (the temporary schema last, so a temporary relation or type can shadow neither a built-in name nor a DJS one);
//   BEGIN's own isolation level and access mode survive RESET ALL. None of this removes temporary objects, session
//   advisory locks, prepared statements, held cursors or LISTEN registrations an earlier client left; the pinned path
//   keeps them from redirecting a statement. Outside a transaction a guarded lease refuses every other statement but
//   COMMIT, ROLLBACK, END and ABORT (reason 'outside-transaction'), so no statement ever runs on a pooled session
//   without the guard;
// - `query()` sends its one statement inside such a transaction: BEGIN READ WRITE (with the guard), the statement,
//   COMMIT (three round trips instead of one).
//
// close(): idempotent (every call returns the first call's promise). At once,
// connects not yet answered fail with reason 'provider-closed', and so does any
// later connect or query. Connections already lent keep working until
// released, so a transaction in progress finishes; close resolves when every
// one is released and every physical connection has ended. A lease that is
// never released keeps close pending.

import { Pool, type ClientBase, type PoolClient, type PoolConfig, type QueryConfig } from 'pg'

import type { ConnectionProvider, DedicatedConnection, ExtendedQuery } from './connection'
import { assertConnectionIdentity, checkIdentityPolicy, CONNECT_OPERATION, IDENTITY_REASONS, PROVIDER_OPERATION, type CheckedIdentityPolicy, type ConnectionIdentityPolicy } from './identity'
import type { Queryable, QueryResultLike } from './queryable'
import { refusedStatement, TRANSACTION_REASONS } from './transaction'
import { isServerError, nativeReasons, NativeOperationError, sqlStateOf } from '../security/native-error'

/** Sent in the startup packet of every native connection. */
export const NATIVE_APPLICATION_NAME = 'djs-native'
/** The operation named when `query()` refuses a statement. */
export const QUERY_OPERATION = 'db.query'
/** Used when the settings name none. */
export const DEFAULT_STATEMENT_TIMEOUT_MS = 30_000
export const DEFAULT_IDLE_IN_TRANSACTION_TIMEOUT_MS = 60_000
/** A physical connection is replaced after this long, so the identity check runs again at least this often. */
export const DEFAULT_MAX_LIFETIME_SECONDS = 1800
export const DEFAULT_KEEPALIVE_INITIAL_DELAY_MS = 10_000

/**
 * What a guarded provider runs at the start of every transaction (see the header). Constant: no value is ever
 * interpolated.
 */
export const SESSION_GUARD_PROLOGUE = 'RESET ALL; SET LOCAL ROLE NONE; SET LOCAL search_path = pg_catalog, public, pg_temp'
/** The guarded `query()`'s transaction: PostgreSQL's default isolation, read-write, as an unguarded single statement. */
const GUARDED_QUERY_BEGIN = 'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE'
/** A transaction start a guarded lease completes with the guard: one statement, no `;`. */
const TRANSACTION_START = /^\s*(?:begin|start\s+transaction)\b[^;]*$/i
/** What ends a transaction (not ROLLBACK TO SAVEPOINT); allowed outside one (a harmless warning there). */
const TRANSACTION_END = /^\s*(?:commit|end|abort|rollback)\b(?!\s+(?:work\s+|transaction\s+)?to\b)[^;]*$/i

export const POOL_REASONS = nativeReasons('pool-settings', 'provider-closed', 'connection-released', 'outside-transaction')
const R = POOL_REASONS

export type NativePoolSettings = {
  /** postgres:// or postgresql:// with user, password, host, port and database, and no URL options. */
  readonly connectionString: string
  /** Plain TCP, to 127.0.0.1 or localhost only (this showcase runs locally): any other value or host is refused. */
  readonly ssl: false
  /** 1 to 100. */
  readonly max: number
  /** 1 to 120000 ms. Required. */
  readonly connectionTimeoutMillis: number
  /** 1 to 3600000 ms; pg-pool's default (10 s) when absent. */
  readonly idleTimeoutMillis?: number
  /** 1 to 3600000 ms; DEFAULT_STATEMENT_TIMEOUT_MS when absent. */
  readonly statement_timeout?: number
  /** 1 to 3600000 ms; DEFAULT_IDLE_IN_TRANSACTION_TIMEOUT_MS when absent. */
  readonly idle_in_transaction_session_timeout?: number
  /** Client-side bound per statement, 1 to 3600000 ms; none when absent. */
  readonly query_timeout?: number
  /** 1 to 86400 s; DEFAULT_MAX_LIFETIME_SECONDS when absent. */
  readonly maxLifetimeSeconds?: number
  /** TCP keepalive; on when absent. */
  readonly keepAlive?: boolean
  /** 1 to 3600000 ms before the first keepalive probe; DEFAULT_KEEPALIVE_INITIAL_DELAY_MS when absent. */
  readonly keepAliveInitialDelayMillis?: number
  /**
   * Transaction-pooling safety (see the header): no server-side timeout in the startup packet
   * (`statement_timeout` and `idle_in_transaction_session_timeout` are then refused), SESSION_GUARD_PROLOGUE in every
   * transaction, `query()` inside a transaction. False when absent.
   */
  readonly sessionGuard?: boolean
}

export interface NativeConnectionProvider extends ConnectionProvider, Queryable {
  connect(): Promise<DedicatedConnection>
  /**
   * One statement, in extended mode, on a lent connection released after it
   * (discarded if the statement failed), like pg's Pool#query. A statement
   * `refusedStatement` refuses is rejected before any connection is used.
   */
  query(text: string, values?: unknown[]): Promise<QueryResultLike>
  close(): Promise<void>
}

/** `Client`: a test seam only (unit tests inject a scripted pg Client class; runtime callers never pass it). */
export type NativePoolDriver = { readonly Client?: PoolConfig['Client'] }

type OnConnect = (client: ClientBase) => Promise<void>

const SETTINGS_KEYS = new Set([
  'connectionString', 'ssl', 'max', 'connectionTimeoutMillis', 'idleTimeoutMillis', 'statement_timeout', 'idle_in_transaction_session_timeout',
  'query_timeout', 'maxLifetimeSeconds', 'keepAlive', 'keepAliveInitialDelayMillis', 'sessionGuard',
])
// As database-profile.ts: connections only to these two names, in plain TCP.
const LOOPBACK = new Set(['127.0.0.1', 'localhost'])

function refusedSettings(): NativeOperationError {
  return new NativeOperationError(PROVIDER_OPERATION, 'unavailable', null, R['pool-settings'])
}

function closedProvider(): NativeOperationError {
  return new NativeOperationError(CONNECT_OPERATION, 'unavailable', null, R['provider-closed'])
}

function integerIn(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum
}

function optionalIn(value: unknown, minimum: number, maximum: number): boolean {
  return value === undefined || integerIn(value, minimum, maximum)
}

/** The pool configuration, built only from known keys; throws a sanitized error naming no value. */
function poolConfigOf(settings: NativePoolSettings, policy: CheckedIdentityPolicy, driver: NativePoolDriver): PoolConfig & { onConnect: OnConnect } {
  if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) throw refusedSettings()
  if (Object.keys(settings).some((key) => !SETTINGS_KEYS.has(key))) throw refusedSettings()
  const {
    connectionString, ssl, max, connectionTimeoutMillis, idleTimeoutMillis, statement_timeout, idle_in_transaction_session_timeout, query_timeout,
    maxLifetimeSeconds, keepAlive, keepAliveInitialDelayMillis, sessionGuard,
  } = settings
  if (sessionGuard !== undefined && typeof sessionGuard !== 'boolean') throw refusedSettings()
  // A guarded provider takes its server-side timeouts from the role, never from the startup packet.
  if (sessionGuard === true && (statement_timeout !== undefined || idle_in_transaction_session_timeout !== undefined)) throw refusedSettings()

  if (typeof connectionString !== 'string') throw refusedSettings()
  let uri: URL
  try {
    uri = new URL(connectionString)
  } catch {
    throw refusedSettings()
  }
  // URL options (sslmode, options, application_name…) would override the settings below inside pg.
  if (!['postgres:', 'postgresql:'].includes(uri.protocol) || !uri.username || !uri.password || !uri.hostname || !uri.port || uri.pathname.length < 2 || uri.search || uri.hash) throw refusedSettings()

  if (ssl !== false || !LOOPBACK.has(uri.hostname)) throw refusedSettings()

  if (!integerIn(max, 1, 100) || !integerIn(connectionTimeoutMillis, 1, 120_000)) throw refusedSettings()
  for (const value of [idleTimeoutMillis, statement_timeout, idle_in_transaction_session_timeout, query_timeout, keepAliveInitialDelayMillis]) {
    if (!optionalIn(value, 1, 3_600_000)) throw refusedSettings()
  }
  if (!optionalIn(maxLifetimeSeconds, 1, 86_400)) throw refusedSettings()
  if (keepAlive !== undefined && typeof keepAlive !== 'boolean') throw refusedSettings()

  return {
    connectionString,
    ssl: false,
    max,
    connectionTimeoutMillis,
    ...(idleTimeoutMillis === undefined ? {} : { idleTimeoutMillis }),
    ...(sessionGuard === true ? {} : {
      statement_timeout: statement_timeout ?? DEFAULT_STATEMENT_TIMEOUT_MS,
      idle_in_transaction_session_timeout: idle_in_transaction_session_timeout ?? DEFAULT_IDLE_IN_TRANSACTION_TIMEOUT_MS,
    }),
    ...(query_timeout === undefined ? {} : { query_timeout }),
    maxLifetimeSeconds: maxLifetimeSeconds ?? DEFAULT_MAX_LIFETIME_SECONDS,
    keepAlive: keepAlive ?? true,
    keepAliveInitialDelayMillis: keepAliveInitialDelayMillis ?? DEFAULT_KEEPALIVE_INITIAL_DELAY_MS,
    application_name: NATIVE_APPLICATION_NAME,
    onConnect: identityHook(policy, connectionTimeoutMillis),
    ...(driver.Client ? { Client: driver.Client } : {}),
  }
}

/** Never removed: a connection lost at any moment of its life is handled, never an uncaught 'error'. */
const absorbForLifetime = (): void => undefined

/** pg-pool's `onConnect`: once per new physical connection, before it is lent or pooled. */
function identityHook(policy: CheckedIdentityPolicy, timeout: number): OnConnect {
  return async (client) => {
    client.on('error', absorbForLifetime)
    const checking: Queryable = {
      query: (text, values) => client.query({ text, values, query_timeout: timeout } as QueryConfig),
    }
    try {
      await assertConnectionIdentity(checking, policy)
    } catch (error) {
      throw error instanceof NativeOperationError ? error : new NativeOperationError(CONNECT_OPERATION, 'unavailable', null, IDENTITY_REASONS['identity-check-failed'])
    }
  }
}

/** A failure below the SQL level, or one after which PostgreSQL closes the session. */
function connectionLost(error: unknown): boolean {
  if (!isServerError(error)) return true
  const sqlState = sqlStateOf(error) ?? ''
  const severity = Object.getOwnPropertyDescriptor(error, 'severity')?.value
  return severity === 'FATAL' || severity === 'PANIC' || ['08', '58', 'XX'].includes(sqlState.slice(0, 2)) || /^57P0[1-5]$/.test(sqlState) || sqlState === '25P03'
}

/** Wraps a pool client for one lease (see the header); a guarded provider's lease enforces the session guard. */
function lease(client: PoolClient, guarded: boolean): DedicatedConnection {
  let released = false
  let broken = false
  // Whether a BEGIN this lease completed with the guard is still open.
  let inTransaction = false
  const guard = (): void => { broken = true }
  const listeners = new Set<(error: Error) => void>()
  client.on('error', guard)

  function query(text: string, values?: unknown[]): Promise<QueryResultLike>
  function query(config: ExtendedQuery): Promise<QueryResultLike>
  function query(textOrConfig: string | ExtendedQuery, values?: unknown[]): Promise<QueryResultLike> {
    if (released) return Promise.reject(new NativeOperationError(CONNECT_OPERATION, 'unavailable', null, R['connection-released']))
    if (guarded && !inTransaction) {
      const simple = typeof textOrConfig === 'string' && values === undefined ? textOrConfig : null
      if (simple !== null && TRANSACTION_START.test(simple)) {
        // The guard in BEGIN's own round trip; the caller sees BEGIN's result. A failure leaves the session's state unknown:
        // the connection is discarded at release.
        return client.query(`${simple}; ${SESSION_GUARD_PROLOGUE}`).then((results: unknown) => {
          inTransaction = true
          return (Array.isArray(results) ? results[0] : results) as QueryResultLike
        }, (error: unknown) => {
          broken = true
          inTransaction = true
          throw error
        })
      }
      if (simple === null || !TRANSACTION_END.test(simple)) return Promise.reject(new NativeOperationError(CONNECT_OPERATION, 'unavailable', null, R['outside-transaction']))
    }
    const ends = guarded && typeof textOrConfig === 'string' && values === undefined && TRANSACTION_END.test(textOrConfig)
    const sent = typeof textOrConfig === 'string'
      ? client.query(textOrConfig, values)
      : client.query({ text: textOrConfig.text, values: textOrConfig.values, queryMode: 'extended' } as QueryConfig)
    return sent.then((result: QueryResultLike) => {
      if (ends) inTransaction = false
      return result
    }, (error: unknown) => {
      if (ends) inTransaction = false
      if (connectionLost(error)) broken = true
      throw error
    })
  }

  const connection: DedicatedConnection = Object.freeze({
    query,
    release(discard?: boolean): void {
      if (released) return
      released = true
      try {
        for (const listener of listeners) client.off('error', listener)
        listeners.clear()
        client.release(discard === true || broken ? true : undefined)
      } finally {
        client.off('error', guard)
      }
    },
    on(event: 'error', listener: (error: Error) => void): DedicatedConnection {
      if (event === 'error' && !released && !listeners.has(listener)) {
        listeners.add(listener)
        client.on('error', listener)
      }
      return connection
    },
    off(event: 'error', listener: (error: Error) => void): DedicatedConnection {
      if (event === 'error' && listeners.delete(listener)) client.off('error', listener)
      return connection
    },
  })
  return connection
}

/** Any connect failure as a sanitized error; an identity refusal keeps its reason. */
function connectFailure(error: unknown): NativeOperationError {
  if (error instanceof NativeOperationError) return new NativeOperationError(CONNECT_OPERATION, error.category, error.sqlState, error.reason)
  return new NativeOperationError(CONNECT_OPERATION, 'unavailable', sqlStateOf(error))
}

/**
 * Builds the provider. Settings and policy are checked here, synchronously;
 * the pool itself is created on first use. Throws only `NativeOperationError`
 * (operation `db.provider`, reason 'pool-settings' or 'identity-policy').
 */
export function createNativeConnectionProvider(settings: NativePoolSettings, policy: ConnectionIdentityPolicy, driver: NativePoolDriver = {}): NativeConnectionProvider {
  const config = poolConfigOf(settings, checkIdentityPolicy(policy), driver)
  const guarded = settings.sessionGuard === true
  let pool: Pool | undefined
  let closed = false
  let closing: Promise<void> | undefined
  const waiting = new Set<() => void>()

  function opened(): Pool {
    if (!pool) {
      const created = new Pool(config)
      // pg-pool has already removed and ended the idle client when it emits this.
      created.on('error', () => undefined)
      pool = created
    }
    return pool
  }

  function connect(): Promise<DedicatedConnection> {
    if (closed) return Promise.reject(closedProvider())
    const current = opened()
    return new Promise<DedicatedConnection>((resolve, reject) => {
      let settled = false
      const abandon = (): void => {
        if (settled) return
        settled = true
        waiting.delete(abandon)
        reject(closedProvider())
      }
      waiting.add(abandon)
      const fail = (error: unknown): void => {
        if (settled) return
        settled = true
        waiting.delete(abandon)
        reject(connectFailure(error))
      }
      const handOut = (client: PoolClient): void => {
        if (settled) {
          // Answered after close(): never lent, discarded so the pool can end.
          client.release(true)
          return
        }
        settled = true
        waiting.delete(abandon)
        try {
          resolve(lease(client, guarded))
        } catch (error) {
          client.release(true)
          reject(connectFailure(error))
        }
      }
      let pending: Promise<PoolClient>
      try {
        pending = current.connect()
      } catch (error) {
        fail(error)
        return
      }
      pending.then(handOut, fail)
    })
  }

  async function query(text: string, values?: unknown[]): Promise<QueryResultLike> {
    if (refusedStatement(text) || (values !== undefined && !Array.isArray(values))) {
      throw new NativeOperationError(QUERY_OPERATION, 'unavailable', null, TRANSACTION_REASONS['statement-refused'])
    }
    const connection = await connect()
    let failed = false
    if (!guarded) {
      try {
        return await connection.query({ text, values, queryMode: 'extended' })
      } catch (error) {
        failed = true
        throw error
      } finally {
        connection.release(failed)
      }
    }
    // The statement inside its own guarded transaction (the lease adds the guard to BEGIN; see the header). The
    // statement's own failure is rethrown unchanged, as unguarded; a failure of BEGIN, the guard or COMMIT is sanitized
    // and the connection discarded.
    try {
      try {
        await connection.query(GUARDED_QUERY_BEGIN)
      } catch (error) {
        failed = true
        throw new NativeOperationError(QUERY_OPERATION, 'unavailable', sqlStateOf(error))
      }
      let result: QueryResultLike
      try {
        result = await connection.query({ text, values, queryMode: 'extended' })
      } catch (error) {
        try { await connection.query('ROLLBACK') } catch { /* discarded below */ }
        failed = true
        throw error
      }
      let committed: QueryResultLike
      try {
        committed = await connection.query('COMMIT')
      } catch (error) {
        failed = true
        throw new NativeOperationError(QUERY_OPERATION, 'unavailable', sqlStateOf(error), TRANSACTION_REASONS['outcome-unknown'])
      }
      if (committed.command !== 'COMMIT') {
        failed = true
        throw new NativeOperationError(QUERY_OPERATION, 'unavailable', null, TRANSACTION_REASONS['rolled-back'])
      }
      return result
    } finally {
      connection.release(failed)
    }
  }

  function close(): Promise<void> {
    if (closing) return closing
    closed = true
    for (const abandon of [...waiting]) abandon()
    closing = pool ? pool.end() : Promise.resolve()
    return closing
  }

  return Object.freeze({ connect, query, close })
}
