// The shared contract: one transaction on one dedicated connection.
//
// Every native write runs through `withTransaction`. It owns the
// whole lifecycle:
//
// - BEGIN with an explicit isolation level and access mode, from a fixed list;
// - `work` receives a query-only handle. The handle sends each statement with
//   pg's extended protocol (one statement per call, never a `;`-joined batch),
//   runs statements one at a time in call order, refuses use after the end,
//   and refuses statements that would end the transaction or change session
//   state that outlives it (see `refusedStatement`). Use `SET LOCAL lock_timeout`,
//   `SET CONSTRAINTS`, `pg_advisory_xact_lock`, row locks and savepoints; no other
//   SET is accepted (the provider's statement and idle timeouts, and BEGIN's
//   isolation level and access mode, must hold); await each statement;
// - COMMIT is checked: PostgreSQL answers a COMMIT of an aborted transaction
//   with the command tag ROLLBACK and no error. Payload's commit hid that
//   (shown by a since-retired gold-quote test); here it is a failure;
// - any failure rolls back; a connection whose BEGIN, ROLLBACK or COMMIT
//   failed, or that emitted 'error', is discarded instead of reused;
// - errors leave as `NativeOperationError` only. A module that needs a finer
//   category (for example a unique violation as 'conflict') catches the
//   driver error inside `work` and throws its own `NativeOperationError`,
//   which is rethrown unchanged after the rollback.
//
// Not allowed: nesting `withTransaction` calls on the same provider (a small
// pool can deadlock). Statement and idle-in-transaction timeouts are the
// provider's settings (`pool.ts`).
//
// Reasons set here:
// - 'rolled-back': the transaction is known to have ended without effect;
// - 'outcome-unknown': COMMIT was sent and no trustworthy answer came back —
//   the change may or may not be saved, so a caller must not retry blindly;
// - 'transaction-closed', 'statement-refused', 'transaction-options':
//   programming errors in the calling module (never the user's input).

import type { ConnectionProvider, DedicatedConnection } from './connection'
import type { Queryable, QueryResultLike } from './queryable'
import { isServerError, nativeReasons, NativeOperationError, sqlStateOf, unavailable } from '../security/native-error'

export type IsolationLevel = 'read committed' | 'repeatable read' | 'serializable'

export type TransactionOptions = {
  /** Default 'read committed', PostgreSQL's default, stated explicitly. */
  readonly isolation?: IsolationLevel
  /** Default false. A read-only transaction refuses every write in the database itself. */
  readonly readOnly?: boolean
}

export const TRANSACTION_REASONS = nativeReasons('rolled-back', 'outcome-unknown', 'transaction-closed', 'statement-refused', 'transaction-options')
const R = TRANSACTION_REASONS

const ISOLATION: Readonly<Record<IsolationLevel, string>> = Object.freeze({
  'read committed': 'READ COMMITTED',
  'repeatable read': 'REPEATABLE READ',
  serializable: 'SERIALIZABLE',
})

/**
 * SQLSTATE classes after which a COMMIT's outcome cannot be known: connection
 * exception, operator intervention (termination, shutdown, cancel), system
 * error, internal error (including PANIC after the commit record).
 */
const OUTCOME_UNKNOWN_CLASSES = new Set(['08', '57', '58', 'XX'])

// A statement starts with a keyword or a parenthesis. Anything else could hide the
// keyword: PostgreSQL drops empty statements, so `;COMMIT` is one statement, and a
// leading comment is skipped the same way.
const STATEMENT_START = /^[A-Za-z(]/
// Leading keywords that end the transaction or change state outliving it.
const ENDS_OR_ESCAPES = /^(?:begin|start|commit|end|abort|prepare|reset|discard|listen|unlisten|load|deallocate)\b/i
const ROLLBACK_NOT_TO_SAVEPOINT = /^rollback\b(?!\s+(?:work\s+|transaction\s+)?to\b)/i
const ANY_SET = /^set\b/i
// The only SET forms allowed: the transaction's lock timeout and constraint timing. Not SET TRANSACTION:
// before the first snapshot it can turn a READ ONLY transaction read-write or lower its isolation level.
// `constraints` must be followed by ALL or a name, so `SET CONSTRAINTS .x = 1` (a custom setting) fails.
const ALLOWED_SET = /^set\s+(?:local\s+lock_timeout(?:\s*=|\s+to\s)|constraints\s+(?:all\b|[A-Za-z_"]))/i
const COMMENT_MARKER = /--|\/\*/
const DECLARE = /^declare\b/i
const HOLD = /\bhold\b/i
const WITHOUT_HOLD = /\bwithout\s+hold\b/gi
// Session advisory locks in any spelling the raw text can show; the transaction-scoped
// functions are spelled `advisory_xact_lock` and do not match.
const SESSION_ADVISORY_LOCK = /advisory_lock/i
// A Unicode-escaped identifier or string can spell any name: never needed by a module.
const UNICODE_ESCAPE = /\bu&["']/i
const COMMENTS = /\/\*[\s\S]*?\*\/|--[^\n\r]*/g

/** A cursor that outlives the transaction: HOLD anywhere, raw or with comments removed, other than `WITHOUT HOLD`. */
function heldCursor(text: string): boolean {
  return [text, text.replace(COMMENTS, ' ')].some((form) => HOLD.test(form.replace(WITHOUT_HOLD, ' ')))
}

/**
 * True for a statement the handle must not send. Best effort against mistakes,
 * not a sandbox: `set_config(…, false)`, a `DO` block's `EXECUTE`, a procedure
 * and string-built SQL are not detected. The text is not lexed: a string or a
 * quoted name containing a refused word is refused too. Refused:
 * - anything not starting with a letter or `(`;
 * - BEGIN, START, COMMIT, END, ABORT, PREPARE, RESET, DISCARD, LISTEN,
 *   UNLISTEN, LOAD, DEALLOCATE; ROLLBACK except TO SAVEPOINT;
 * - every SET except `SET LOCAL lock_timeout` and `SET CONSTRAINTS`, and any
 *   SET containing a comment marker;
 * - DECLARE whose text has HOLD anywhere other than `WITHOUT HOLD`;
 * - any text containing `advisory_lock` (session advisory locks; the
 *   `advisory_xact_lock` functions stay allowed) or a `U&` escape.
 */
export function refusedStatement(text: unknown): boolean {
  if (typeof text !== 'string') return true
  const head = text.trimStart()
  if (!STATEMENT_START.test(head)) return true
  if (ENDS_OR_ESCAPES.test(head) || ROLLBACK_NOT_TO_SAVEPOINT.test(head)) return true
  if (ANY_SET.test(head) && (!ALLOWED_SET.test(head) || COMMENT_MARKER.test(head))) return true
  if (DECLARE.test(head) && heldCursor(text)) return true
  return SESSION_ADVISORY_LOCK.test(text) || UNICODE_ESCAPE.test(text)
}

function beginStatement(operation: string, options: TransactionOptions): string {
  if (typeof options !== 'object' || options === null) throw new NativeOperationError(operation, 'unavailable', null, R['transaction-options'])
  const isolation = options.isolation ?? 'read committed'
  if (!Object.prototype.hasOwnProperty.call(ISOLATION, isolation)) throw new NativeOperationError(operation, 'unavailable', null, R['transaction-options'])
  if (options.readOnly !== undefined && typeof options.readOnly !== 'boolean') throw new NativeOperationError(operation, 'unavailable', null, R['transaction-options'])
  return `BEGIN ISOLATION LEVEL ${ISOLATION[isolation]} ${options.readOnly ? 'READ ONLY' : 'READ WRITE'}`
}

/** The server's severity, an own data property of pg's DatabaseError; undefined otherwise. */
function severityOf(error: unknown): unknown {
  if (typeof error !== 'object' || error === null) return undefined
  try {
    const descriptor = Object.getOwnPropertyDescriptor(error, 'severity')
    return descriptor && 'value' in descriptor ? descriptor.value : undefined
  } catch {
    return undefined
  }
}

function commandOf(result: unknown): unknown {
  if (typeof result !== 'object' || result === null) return undefined
  try {
    const descriptor = Object.getOwnPropertyDescriptor(result, 'command')
    return descriptor && 'value' in descriptor ? descriptor.value : undefined
  } catch {
    return undefined
  }
}

export async function withTransaction<T>(
  provider: ConnectionProvider,
  operation: string,
  work: (transaction: Queryable) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  const begin = beginStatement(operation, options)
  let connection: DedicatedConnection
  try {
    connection = await provider.connect()
  } catch (error) {
    // A provider's own sanitized refusal (pool.ts: identity policy, closed provider)
    // keeps its declared reason and SQLSTATE, under this operation's name; nothing else of it.
    if (error instanceof NativeOperationError) throw new NativeOperationError(operation, 'unavailable', error.sqlState, error.reason)
    throw unavailable(operation, error)
  }

  let broken = false
  const onError = () => { broken = true }
  let open = false
  let tail: Promise<unknown> = Promise.resolve()
  const handle: Queryable = Object.freeze({
    query(text: string, values?: unknown[]): Promise<QueryResultLike> {
      const run = tail.then(() => {
        if (!open) throw new NativeOperationError(operation, 'unavailable', null, R['transaction-closed'])
        if (refusedStatement(text) || (values !== undefined && !Array.isArray(values))) throw new NativeOperationError(operation, 'unavailable', null, R['statement-refused'])
        return connection.query({ text, values, queryMode: 'extended' })
      })
      tail = run.catch(() => undefined)
      return run
    },
  })

  try {
    connection.on('error', onError)
    try {
      // On a guarded provider's connection, the lease itself adds its session guard to this BEGIN
      // (pool.ts sessionGuard), in the same round trip.
      await connection.query(begin)
    } catch (error) {
      broken = true
      throw unavailable(operation, error)
    }
    open = true

    let result: T
    try {
      result = await work(handle)
    } catch (error) {
      open = false
      try {
        await connection.query('ROLLBACK')
      } catch {
        broken = true
      }
      // COMMIT was never sent, so nothing was saved, whether or not ROLLBACK succeeded.
      throw error instanceof NativeOperationError ? error : unavailable(operation, error, R['rolled-back'])
    }

    open = false
    let committed: QueryResultLike
    try {
      committed = await connection.query('COMMIT')
    } catch (error) {
      const sqlState = sqlStateOf(error)
      // Known only for a server refusal of severity ERROR on a connection that had not
      // failed, in a class that cannot follow the commit record. A failure inside the
      // commit critical section is promoted to PANIC but keeps its errcode (PANIC 53100
      // for ENOSPC), and FATAL ends the session: both are outcome unknown. Severity is
      // localized, which can only move a result to the safe side. pg rejects a FATAL
      // reply before the socket closes, so the connection is always discarded here.
      const known = !broken && isServerError(error) && severityOf(error) === 'ERROR' && sqlState !== null && !OUTCOME_UNKNOWN_CLASSES.has(sqlState.slice(0, 2))
      broken = true
      throw new NativeOperationError(operation, 'unavailable', sqlState, known ? R['rolled-back'] : R['outcome-unknown'])
    }
    const tag = commandOf(committed)
    if (tag === 'COMMIT') return result
    if (tag !== 'ROLLBACK') broken = true
    throw new NativeOperationError(operation, 'unavailable', null, tag === 'ROLLBACK' ? R['rolled-back'] : R['outcome-unknown'])
  } finally {
    open = false
    try {
      connection.off('error', onError)
    } catch {
      broken = true
    }
    try {
      // `true`, never the driver error: pg-pool passes it to 'release' listeners.
      connection.release(broken ? true : undefined)
    } catch {
      // The outcome above stands; the pool owns what happens to the connection.
    }
  }
}
