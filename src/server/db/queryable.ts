// The only database surface a native module receives.
//
// Native modules never open their own pool or read connection settings. The
// caller injects a connection that already runs under the role it is entitled
// to (today: the Manager runtime role that Payload uses), so introducing a
// native module adds no credential, environment variable or privilege.
// A `pg` Pool, PoolClient or Client satisfies this interface.

export interface QueryResultLike {
  readonly rows: readonly unknown[]
  /** The command tag (pg's `command`). `withTransaction` checks it on COMMIT; reads ignore it. */
  readonly command?: string | null
}

export interface Queryable {
  query(text: string, values?: unknown[]): Promise<QueryResultLike>
}
