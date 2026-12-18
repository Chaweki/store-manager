// The shared contract: how a native module obtains a dedicated connection.
//
// Modules never open a pool or read connection settings. A caller injects a
// provider whose connections already run under the role the operation is
// entitled to. A `pg` Pool satisfies `ConnectionProvider`, and its PoolClient
// satisfies `DedicatedConnection`; the concrete, role-checked provider is
// `pool.ts`.
//
// A dedicated connection is needed whenever statements must share one
// session: a transaction, a row or advisory lock, `SET LOCAL`. A single
// consistent read keeps taking a plain `Queryable`. Modules never receive a
// DedicatedConnection directly: `withTransaction` holds it and hands `work` a
// query-only handle.

import type { Queryable, QueryResultLike } from './queryable'

/** pg's extended protocol: exactly one statement per call, values always bound. */
export type ExtendedQuery = { readonly text: string; readonly values?: unknown[]; readonly queryMode: 'extended' }

export interface DedicatedConnection extends Queryable {
  query(text: string, values?: unknown[]): Promise<QueryResultLike>
  query(config: ExtendedQuery): Promise<QueryResultLike>
  /** Returns the connection to its pool; `true` discards it instead (pg semantics). */
  release(discard?: boolean): void
  /**
   * Required: pg-pool removes its own idle listener while a client is checked
   * out, so a connection lost mid-transaction with no listener is an uncaught
   * 'error' event that crashes the process.
   */
  on(event: 'error', listener: (error: Error) => void): unknown
  off(event: 'error', listener: (error: Error) => void): unknown
}

export interface ConnectionProvider {
  connect(): Promise<DedicatedConnection>
}
