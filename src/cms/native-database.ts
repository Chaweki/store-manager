// The Manager runtime's single native PostgreSQL connection provider.
//
// Built from `databaseProfile()`'s pool settings and the native identity policy
// (src/server/db/identity.ts), with no new setting, variable or credential:
// - the expected user and database are those of DJS_DATABASE_URI;
// - every new physical connection must then pass the policy before its first
//   use: no SUPERUSER-like attribute, no role membership, no CREATE or TEMPORARY
//   on the database (PUBLIC's default grant included), no CREATE on a schema,
//   no owned relation, function or type. A superuser test login, or a database
//   where PUBLIC still holds TEMPORARY, is refused at its first connect: every
//   native write then fails closed with nothing sent (the identity policy's
//   TEMPORARY rule; the Manager login `djs_v205_runtime` passes it once PUBLIC's
//   TEMPORARY is revoked on the disposable database).
//
// Since the Payload runtime's retirement it is the Manager's only pool (`managerDatabase` below), for the
// reads and the session as well as the writes.
//
// Active where native writes run (nativeWriteMode, src/cms/runtime-boundary.ts): local development with the
// djs_v3_manager login, or test mode on the marked disposable database (`assertDisposableTestDatabase`). Anywhere else
// there is no provider, and the routes answer a fixed 503.
//
// Lifetime: created on first use, one per process (a globalThis slot, because
// Next compiles each route into its own bundle), and never closed while the
// process runs. A failed marker check is not cached: the next request checks
// again. `closeManagerNativeProvider` exists for tests only.
import { createNativeConnectionProvider, type NativeConnectionProvider, type NativePoolSettings } from '../server/db/pool'
import type { ConnectionIdentityPolicy } from '../server/db/identity'
import { V3_MANAGER_LOGIN, databaseProfile } from './database-profile'
import { runtimeSettings } from './credential-store'
import { databaseAuthority, nativeWriteMode } from './runtime-boundary'
import { assertDisposableTestDatabase } from './test-database'

type Environment = Record<string, string | undefined>

export type ManagerNativeConfiguration = { readonly settings: NativePoolSettings; readonly policy: ConnectionIdentityPolicy }

type Slot = { key?: string; provider?: Promise<NativeConnectionProvider> }

const SLOT = Symbol.for('maison-ondaine.manager-native-provider')

function slot(): Slot {
  const holder = globalThis as unknown as Record<symbol, Slot | undefined>
  let current = holder[SLOT]
  if (!current) {
    current = {}
    holder[SLOT] = current
  }
  return current
}

/** The provider's settings and identity policy; null where native writes are not active. Never throws. */
export function managerNativeConfiguration(env: Environment = runtimeSettings()): ManagerNativeConfiguration | null {
  const mode = nativeWriteMode(env)
  if (!mode) return null
  let profile: ReturnType<typeof databaseProfile>
  try {
    profile = databaseProfile(env)
  } catch {
    return null
  }
  if (profile.mode !== mode) return null
  const { connectionString, max, connectionTimeoutMillis } = profile.pool
  let uri: URL
  try {
    uri = new URL(connectionString)
  } catch {
    return null
  }
  const policy = { user: decodeURIComponent(uri.username), database: decodeURIComponent(uri.pathname.slice(1)) }
  if (databaseAuthority(env) === 'v3') {
    if (env.DJS_RUNTIME_IDENTITY !== 'manager') return null
    // Local development (nativeWriteMode), exactly the djs_v3_manager login (databaseProfile checked it too); the identity
    // policy then refuses, on every connection, any login that is not a restricted one, and any TEMPORARY. Every
    // transaction runs behind the session guard (pool.ts sessionGuard), which refuses a backend with leftover session state.
    return mode === 'local' && policy.user === V3_MANAGER_LOGIN ? { settings: { connectionString, ssl: false, max, connectionTimeoutMillis, sessionGuard: true }, policy } : null
  }
  // Test mode is loopback only (databaseProfile), hence plain TCP.
  if (mode === 'test') return { settings: { connectionString, ssl: false, max, connectionTimeoutMillis }, policy }
  // Local development: loopback djs_local only (databaseProfile), plain TCP, the Manager identity only; the identity
  // policy still refuses any login but a restricted one on every connection.
  if (mode === 'local') return env.DJS_RUNTIME_IDENTITY === 'manager' ? { settings: { connectionString, ssl: false, max, connectionTimeoutMillis }, policy } : null
  return null
}

/**
 * The V3 authority the Manager's requests rely on, read on the Manager's own connection: the write gate, the
 * product hold and the runtime hold exist and this login may execute both holds, and no V2 authority table is there (a V2
 * database is never a V3 target). One row of booleans; a schema-qualified, read-only statement.
 */
export const V3_AUTHORITY_SQL = `SELECT pg_catalog.to_regclass('public.djs_v3_write_gate') IS NOT NULL AS gate,
  coalesce(pg_catalog.has_function_privilege(pg_catalog.to_regprocedure('public.djs_v3_authority_hold(integer,pg_catalog.text,pg_catalog.text,pg_catalog.uuid,integer,pg_catalog.text,pg_catalog.jsonb)'), 'EXECUTE'), false) AS hold,
  coalesce(pg_catalog.has_function_privilege(pg_catalog.to_regprocedure('public.djs_runtime_authority_hold(integer,pg_catalog.text)'), 'EXECUTE'), false) AS runtime_hold,
  pg_catalog.to_regprocedure('public.djs_runtime_authority_hold(integer,pg_catalog.text,bigint)') IS NULL
    AND pg_catalog.to_regclass('public.djs_v205_fence') IS NULL AND pg_catalog.to_regclass('public.djs_v205_grants') IS NULL AS no_v2`

/** Throws (a fixed message) unless the provider's database holds the V3 authority V3_AUTHORITY_SQL describes. */
export async function assertV3Authority(db: { query(text: string): Promise<{ readonly rows: readonly unknown[] }> }): Promise<void> {
  let row: Record<string, unknown> | undefined
  try {
    const rows = (await db.query(V3_AUTHORITY_SQL)).rows
    row = rows.length === 1 && typeof rows[0] === 'object' && rows[0] !== null ? rows[0] as Record<string, unknown> : undefined
  } catch {
    row = undefined
  }
  if (!row || row.gate !== true || row.hold !== true || row.runtime_hold !== true || row.no_v2 !== true) throw new Error('The Manager database does not hold the V3 authority')
}

async function open(configuration: ManagerNativeConfiguration, mode: 'test' | 'local', authority: 'v2' | 'v3'): Promise<NativeConnectionProvider> {
  // Test mode: the marked disposable database first. Local: the identity policy on every connection (the persistent
  // development database carries no disposable marker).
  if (mode === 'test') await assertDisposableTestDatabase()
  const provider = createNativeConnectionProvider(configuration.settings, configuration.policy)
  if (authority !== 'v3') return provider
  // Before any request uses it, the V3 authority (an incompatible database fails closed); a failed check closes
  // this provider, is not cached, and the next request checks again.
  try {
    await assertV3Authority(provider)
  } catch (error) {
    await provider.close().catch(() => undefined)
    throw error
  }
  return provider
}

/**
 * The Manager's native provider, or null where native writes are not active or
 * the disposable database cannot be confirmed. Never throws; logs a static
 * event only.
 */
export async function managerNativeProvider(): Promise<NativeConnectionProvider | null> {
  const configuration = managerNativeConfiguration()
  const mode = nativeWriteMode()
  const authority = databaseAuthority()
  if (!configuration || !mode || !authority) return null
  const state = slot()
  if (state.provider && state.key !== configuration.settings.connectionString) {
    // The process's database settings changed under it: refuse rather than reuse or replace a live pool.
    console.error('Manager native database settings changed')
    return null
  }
  if (!state.provider) {
    const opening = open(configuration, mode, authority)
    state.key = configuration.settings.connectionString
    state.provider = opening
    opening.catch(() => {
      if (state.provider === opening) {
        state.provider = undefined
        state.key = undefined
      }
    })
  }
  try {
    return await state.provider
  } catch {
    console.error('Manager native database unavailable')
    return null
  }
}

/**
 * The Manager's one database: the provider above, for sign-in,
 * sign-out, re-authentication, every request's owner session, the reads, private photo delivery and the in-process
 * writes. There is no other pool and no Payload instance. Where the provider does not exist or cannot open, it throws
 * a fixed error: the Manager fails closed and never falls back.
 */
export async function managerDatabase(): Promise<NativeConnectionProvider> {
  const provider = await managerNativeProvider()
  if (!provider) throw new Error('Manager database unavailable')
  return provider
}

/**
 * The V3 Manager's database readiness, before it serves (src/cms/manager-startup.ts,
 * assertManagerDatabaseStartup): the process's own provider (managerDatabase), opened now instead of at the first
 * request, so a connection as djs_v3_manager has passed the identity policy and the V3 authority check (`open`); then the
 * V3 authority once more on a live connection, since the provider may have been opened earlier. Throws a fixed error
 * when the database is unavailable, refuses the credentials, fails the identity policy or holds no V3 authority, or when
 * the configuration names another login (no provider). Nothing is checked under the V2 authority: V2 keeps its lazy
 * provider unchanged.
 */
export async function assertManagerDatabaseReady(): Promise<void> {
  if (databaseAuthority(runtimeSettings()) !== 'v3') return
  await assertV3Authority(await managerDatabase())
}

/** Tests only: closes and forgets the process's provider. The Manager never calls it. */
export async function closeManagerNativeProvider(): Promise<void> {
  const state = slot()
  const current = state.provider
  state.provider = undefined
  state.key = undefined
  if (current) await current.then((provider) => provider.close(), () => undefined)
}
