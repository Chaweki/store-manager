import { runtimeSettings } from './credential-store'
import { UNSUPPORTED_DATABASE_SETTINGS } from './storefront-pool'

/** The two database modes of this showcase. Any other value of DJS_DATABASE_MODE, `hosted` included, is refused. */
export type DatabaseMode = 'local' | 'test'
type Environment = Record<string, string | undefined>

/** The V3 Manager's only login (database/v3/profile/00-roles.sql). */
export const V3_MANAGER_LOGIN = 'djs_v3_manager'

/**
 * The database connection of this process: local development or disposable testing, on a loopback PostgreSQL only.
 * Fails closed, with a fixed message, on any other DJS_DATABASE_MODE (`hosted` included), on any setting of the retired
 * hosted profiles (UNSUPPORTED_DATABASE_SETTINGS), on a URI without explicit credentials, host, port and database or with
 * URL options, and on any host or database but the mode's own.
 */
// By default this process's settings with its file-loaded credentials, never process.env alone.
export function databaseProfile(env: Environment = runtimeSettings()) {
  const mode = env.DJS_DATABASE_MODE
  if (mode !== 'local' && mode !== 'test') throw new Error('DJS_DATABASE_MODE must be local or test (this showcase runs locally only)')
  if (UNSUPPORTED_DATABASE_SETTINGS.some((name) => env[name] !== undefined)) throw new Error('Hosted database settings cannot be used in local or test mode')
  const raw = env.DJS_DATABASE_URI
  if (!raw) throw new Error('DJS_DATABASE_URI is required')
  let uri: URL
  try { uri = new URL(raw) } catch { throw new Error('DJS_DATABASE_URI must be a PostgreSQL URI') }
  if (!['postgres:', 'postgresql:'].includes(uri.protocol) || !uri.username || !uri.password || !uri.hostname || !uri.port || !uri.pathname || uri.pathname === '/' || uri.search || uri.hash) {
    throw new Error('DJS_DATABASE_URI requires explicit credentials, host, port and database, without URL options')
  }
  const database = decodeURIComponent(uri.pathname.slice(1))
  const loopback = uri.hostname === '127.0.0.1' || uri.hostname === 'localhost'
  const pool = { connectionString: raw, ssl: false as const, max: 5, connectionTimeoutMillis: 5000 }
  if (env.DJS_DATABASE_AUTHORITY !== undefined) {
    // The V3 profile (database/v3), local development only. Exactly the restricted Manager login djs_v3_manager on a loopback
    // djs_v3_* database: never the installer, the container's superuser, the storefront login or a V2 login, and never a
    // V2, test or system database (database/v3/local.ts names them).
    if (env.DJS_DATABASE_AUTHORITY !== 'v3') throw new Error('DJS_DATABASE_AUTHORITY must be v3 when set')
    if (mode !== 'local') throw new Error('The V3 authority runs in local development only (DJS_DATABASE_MODE=local)')
    if (!loopback || !/^djs_v3_[a-z0-9_]{1,56}$/.test(database)) throw new Error('The V3 authority requires a loopback djs_v3_* database')
    if (decodeURIComponent(uri.username) !== V3_MANAGER_LOGIN) throw new Error(`The V3 authority requires the ${V3_MANAGER_LOGIN} login`)
    return { mode, pool }
  }
  // Local development uses djs_local. The native authority's installer
  // and its SQL guards refuse djs_dev, the former developer database name.
  if (!loopback || database !== `djs_${mode === 'local' ? 'local' : 'test'}`) throw new Error(`${mode} requires its dedicated loopback database`)
  return { mode, pool }
}
