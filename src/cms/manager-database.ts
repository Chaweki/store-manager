// The Manager's database as its modules take it, and the one cast its pg-typed writes need.
//
// At runtime it is the native provider (`managerDatabase`, native-database.ts), with no Payload instance. Tests may
// pass a `pg` Pool, which satisfies the same two faces (a type-level test checked it until Payload's pool was
// removed). A leaf module: types and one function, no import with side effects.
import type { PoolClient } from 'pg'

import type { ConnectionProvider, DedicatedConnection } from '../server/db/connection'
import type { Queryable } from '../server/db/queryable'

/**
 * A provider of dedicated connections (transactions) and a Queryable (one statement): the native API's connection
 * contract (src/server/db/connection.ts).
 */
export type ManagerDatabase = ConnectionProvider & Queryable

/** The query face the pricing writes' runners are typed with (pg's), on a dedicated connection. */
export type PgQueryClient = Pick<PoolClient, 'query'>

/**
 * A dedicated connection as the pricing writes' runners take it. They only call `query(text, values?)` and read
 * `rows`, `rowCount` and `command`; the native provider's connection passes those calls to its pg client unchanged
 * (src/server/db/pool.ts, `lease`), and in tests the connection is a pg PoolClient. Only the type differs: pg's
 * `query` has overloads (streams, array rows) these runners never use.
 */
export function pgQueryClient(connection: DedicatedConnection): PgQueryClient {
  return connection as unknown as PgQueryClient
}
