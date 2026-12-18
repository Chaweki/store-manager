// The identity policy every new physical connection of a native pool must pass.
//
// `pool.ts` runs `assertConnectionIdentity` once per physical connection, on
// that connection, before its first use (pg-pool's `onConnect` hook). A refused
// connection is ended and the connect fails with a sanitized
// `NativeOperationError` whose reason names the check, never a value. There is
// no re-check during a connection's lifetime; the provider's
// `maxLifetimeSeconds` bounds how long one lives.
//
// The checks, one constant statement with bound values (after a first one that
// reads the server version, to pick the variant the server can parse):
// - identity: `current_user` and `session_user` are the expected role (a role
//   default or a startup option such as `-c role=…` cannot change them
//   unnoticed), and `current_database()` is the expected database;
// - `session_replication_role` is 'origin': a role or database default of
//   'replica' would silently disable the database guards' triggers; and, on
//   PostgreSQL 15 and later, no reachable role holds SET on that parameter;
// - memberships: no role the login is a member of, directly or not, other than
//   those the policy lists (default none);
// - every check below holds for the login and for every role it is a member
//   of (it can `SET ROLE` into a NOINHERIT membership), each with its own
//   privileges:
//   - role attributes: no SUPERUSER, CREATEDB, CREATEROLE, REPLICATION or BYPASSRLS;
//   - database: not owned, neither CREATE nor TEMPORARY on it (TEMPORARY includes
//     PUBLIC's default grant: a temporary table can shadow an unqualified name);
//   - schemas outside `pg_*` and `information_schema`: not owned, no CREATE;
//   - objects there: no relation, function or type owned (an owner can disable
//     the database guards' triggers or alter an enum). Other object kinds
//     (large objects, operators, collations…) are not checked;
//   - read-only mode, as `assertStorefrontReadOnly` (src/cms/storefront-reader.ts):
//     no table or column write privilege, no sequence USAGE or UPDATE, no
//     executable SECURITY DEFINER function. Large objects are not covered.
//
// Functions, catalogs and type names are schema-qualified, so a search_path
// set by the environment, or a temporary object, cannot replace them. The
// policy is checked when the provider is built; an unknown key is refused (a
// misspelt `readOnly` must not silently turn the read-only rule off).

import type { Queryable } from './queryable'
import { nativeReasons, NativeOperationError, sqlStateOf } from '../security/native-error'

/** The operation named by every connect failure. */
export const CONNECT_OPERATION = 'db.connect'
/** The operation named when a provider's settings or policy are refused. */
export const PROVIDER_OPERATION = 'db.provider'

export const IDENTITY_REASONS = nativeReasons(
  'identity-policy',
  'identity-mismatch',
  'session-replication-role',
  'role-attributes',
  'role-membership',
  'database-privileges',
  'schema-privileges',
  'object-ownership',
  'not-read-only',
  'identity-check-failed',
)
const R = IDENTITY_REASONS

export type ConnectionIdentityPolicy = {
  /** Expected `current_user` and `session_user`. */
  readonly user: string
  /** Expected `current_database()`. */
  readonly database: string
  /** Roles the login may be a member of, directly or not. Default: none. */
  readonly memberOf?: readonly string[]
  /** Also refuse every write privilege (the storefront rule). Default false. */
  readonly readOnly?: boolean
}

/** A policy that passed `checkIdentityPolicy`: frozen, defaults filled in. */
export type CheckedIdentityPolicy = {
  readonly user: string
  readonly database: string
  readonly memberOf: readonly string[]
  readonly readOnly: boolean
}

const POLICY_KEYS = new Set(['user', 'database', 'memberOf', 'readOnly'])
const encoder = new TextEncoder()

/** A PostgreSQL role or database name: 1 to 63 bytes, no NUL. */
function isName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !value.includes('\0') && encoder.encode(value).length <= 63
}

function refusedPolicy(): NativeOperationError {
  return new NativeOperationError(PROVIDER_OPERATION, 'unavailable', null, R['identity-policy'])
}

/** Validates and freezes a policy; throws a sanitized error naming no value. */
export function checkIdentityPolicy(policy: ConnectionIdentityPolicy): CheckedIdentityPolicy {
  if (typeof policy !== 'object' || policy === null || Array.isArray(policy)) throw refusedPolicy()
  if (Object.keys(policy).some((key) => !POLICY_KEYS.has(key))) throw refusedPolicy()
  const { user, database, memberOf = [], readOnly = false } = policy
  if (!isName(user) || !isName(database) || typeof readOnly !== 'boolean') throw refusedPolicy()
  if (!Array.isArray(memberOf) || memberOf.length > 16 || !memberOf.every(isName)) throw refusedPolicy()
  if (new Set(memberOf).size !== memberOf.length || memberOf.includes(user)) throw refusedPolicy()
  return Object.freeze({ user, database, memberOf: Object.freeze([...memberOf]), readOnly })
}

/**
 * $1 user, $2 database, $3 allowed memberships (text[]), $4 read-only mode. One row of booleans.
 *
 * `reach` is the login and every role it is a member of, directly or not, with or
 * without INHERIT (`pg_has_role … 'MEMBER'`): a NOINHERIT membership still allows
 * `SET ROLE`, after which that role's attributes and privileges apply. Every check
 * after the membership list therefore holds for each role in `reach`, each one
 * evaluated with its own privileges (PUBLIC's grants included).
 *
 * `replication_role_settable`: no role in `reach` holds SET on the parameter
 * `session_replication_role` (`GRANT SET ON PARAMETER`, PostgreSQL 15 and
 * later), with which `set_config('session_replication_role', 'replica', true)`
 * would turn the guard triggers off for a transaction. The function does not
 * exist before 15, where no such grant exists either: that variant states false.
 */
function identitySql(replicationRoleSettable: string): string {
  return `WITH me AS (
  SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname = current_user
), reach AS (
  SELECT g.oid, g.rolname, g.rolsuper, g.rolcreatedb, g.rolcreaterole, g.rolreplication, g.rolbypassrls
  FROM pg_catalog.pg_roles g, me WHERE pg_catalog.pg_has_role(me.oid, g.oid, 'MEMBER')
), spaces AS (
  SELECT n.oid, n.nspowner FROM pg_catalog.pg_namespace n
  WHERE pg_catalog.left(n.nspname, 3) <> 'pg_' AND n.nspname <> 'information_schema'
)
SELECT
  (current_user = $1::pg_catalog.text AND session_user = $1::pg_catalog.text AND pg_catalog.current_database() = $2::pg_catalog.text) AS identity,
  (pg_catalog.current_setting('session_replication_role') = 'origin') AS replication_role,
  ${replicationRoleSettable} AS replication_role_settable,
  EXISTS (SELECT 1 FROM reach WHERE reach.rolsuper OR reach.rolcreatedb OR reach.rolcreaterole OR reach.rolreplication OR reach.rolbypassrls) AS attributes,
  EXISTS (SELECT 1 FROM reach WHERE reach.oid <> me.oid AND reach.rolname <> ALL ($3::pg_catalog.text[])) AS membership,
  EXISTS (SELECT 1 FROM pg_catalog.pg_database d, reach WHERE d.datname = pg_catalog.current_database()
    AND (d.datdba = reach.oid OR pg_catalog.has_database_privilege(reach.oid, d.oid, 'CREATE')
      OR pg_catalog.has_database_privilege(reach.oid, d.oid, 'TEMPORARY'))) AS database_privileges,
  EXISTS (SELECT 1 FROM spaces n, reach WHERE n.nspowner = reach.oid OR pg_catalog.has_schema_privilege(reach.oid, n.oid, 'CREATE')) AS schema_privileges,
  (EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN spaces n ON n.oid = c.relnamespace WHERE c.relowner IN (SELECT oid FROM reach))
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN spaces n ON n.oid = p.pronamespace WHERE p.proowner IN (SELECT oid FROM reach))
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_type t JOIN spaces n ON n.oid = t.typnamespace WHERE t.typowner IN (SELECT oid FROM reach))) AS ownership,
  ($4::pg_catalog.bool AND EXISTS (SELECT 1 FROM reach WHERE
    EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN spaces n ON n.oid = c.relnamespace WHERE
      (c.relkind IN ('r', 'p', 'v', 'm', 'f') AND (pg_catalog.has_table_privilege(reach.oid, c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND pg_catalog.has_column_privilege(reach.oid, c.oid, a.attnum, 'INSERT,UPDATE,REFERENCES'))))
      OR (c.relkind = 'S' AND pg_catalog.has_sequence_privilege(reach.oid, c.oid, 'USAGE,UPDATE')))
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN spaces n ON n.oid = p.pronamespace
      WHERE p.prosecdef AND pg_catalog.has_function_privilege(reach.oid, p.oid, 'EXECUTE')))) AS writes
FROM me`
}

/** Sent first: which variant of the identity statement the server can parse. */
export const VERSION_SQL = "SELECT pg_catalog.current_setting('server_version_num')::pg_catalog.int4 AS version"
/** PostgreSQL 15 and later. */
export const IDENTITY_SQL = identitySql("EXISTS (SELECT 1 FROM reach WHERE pg_catalog.has_parameter_privilege(reach.oid, 'session_replication_role', 'SET'))")
/** Before PostgreSQL 15: no parameter privileges exist. */
export const IDENTITY_SQL_BEFORE_15 = identitySql('false')

/** Each column of IDENTITY_SQL, the value it must have, and the reason when it does not; in reporting order. */
const CHECKS = [
  ['identity', true, R['identity-mismatch']],
  ['replication_role', true, R['session-replication-role']],
  // After the attributes: a superuser holds every parameter privilege, and is reported as such.
  ['attributes', false, R['role-attributes']],
  ['replication_role_settable', false, R['session-replication-role']],
  ['membership', false, R['role-membership']],
  ['database_privileges', false, R['database-privileges']],
  ['schema_privileges', false, R['schema-privileges']],
  ['ownership', false, R['object-ownership']],
  ['writes', false, R['not-read-only']],
] as const

function refusedConnection(reason: (typeof R)[keyof typeof R], sqlState: string | null = null): NativeOperationError {
  return new NativeOperationError(CONNECT_OPERATION, 'unavailable', sqlState, reason)
}

function own(row: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(row, key)
  return descriptor && 'value' in descriptor ? descriptor.value : undefined
}

function singleRow(rows: unknown): object | null {
  if (!Array.isArray(rows) || rows.length !== 1) return null
  const row: unknown = rows[0]
  return typeof row === 'object' && row !== null ? row : null
}

/**
 * Resolves when the connection `db` satisfies the policy; otherwise throws a
 * `NativeOperationError` (operation `db.connect`, category `unavailable`)
 * whose reason names the first failed check. Never throws anything else.
 */
export async function assertConnectionIdentity(db: Queryable, policy: CheckedIdentityPolicy): Promise<void> {
  let rows: unknown
  try {
    const versionRow = singleRow((await db.query(VERSION_SQL)).rows)
    const version = versionRow ? own(versionRow, 'version') : undefined
    if (typeof version !== 'number' || !Number.isSafeInteger(version) || version <= 0) throw new Error('unreadable server version')
    const statement = version >= 150_000 ? IDENTITY_SQL : IDENTITY_SQL_BEFORE_15
    rows = (await db.query(statement, [policy.user, policy.database, [...policy.memberOf], policy.readOnly])).rows
  } catch (error) {
    throw refusedConnection(R['identity-check-failed'], sqlStateOf(error))
  }
  const row = singleRow(rows)
  if (!row) throw refusedConnection(R['identity-check-failed'])
  const values = CHECKS.map(([column]) => own(row, column))
  if (values.some((value) => typeof value !== 'boolean')) throw refusedConnection(R['identity-check-failed'])
  for (const [index, [, expected, reason]] of CHECKS.entries()) {
    if (values[index] !== expected) throw refusedConnection(reason)
  }

}
