/** Production-oriented boundary. Unset preserves the existing local application. */
export type RuntimeIdentity = 'storefront' | 'manager' | 'legacy'

/**
 * The process's identity. This showcase runs locally only: a DJS_DATABASE_MODE other than local or test (the retired
 * `hosted` included) is refused here, at start-up (scripts/start.mjs, the instrumentation hook, the proxy), whatever the
 * identity; a hosting platform's environment (VERCEL) without an explicit identity too.
 */
export function runtimeIdentity(env: Record<string, string | undefined> = process.env): RuntimeIdentity {
  const mode = env.DJS_DATABASE_MODE
  if (mode !== undefined && mode !== 'local' && mode !== 'test') throw new Error('DJS_DATABASE_MODE must be local or test (this showcase runs locally only)')
  const identity = env.DJS_RUNTIME_IDENTITY
  if (!identity) {
    if (env.VERCEL) throw new Error('A hosting platform (VERCEL) requires DJS_RUNTIME_IDENTITY')
    return 'legacy'
  }
  if (identity !== 'storefront' && identity !== 'manager') throw new Error('Invalid DJS_RUNTIME_IDENTITY')
  return identity
}

/**
 * The database authority the Manager runs on:
 * - 'v2' (DJS_DATABASE_AUTHORITY unset): the V2 native authority (djs_v205_* logins, issuer, writer, fence);
 * - 'v3' (DJS_DATABASE_AUTHORITY=v3): the local database profile (database/v3/), local development only: the
 *   djs_v3_manager login on a loopback djs_v3_* database, the V3 session authority and write gate, no issuer, writer or
 *   generation file.
 * Null for any other value: refused (nativeWriteMode answers null, and the Manager does not start).
 */
export type DatabaseAuthority = 'v2' | 'v3'

export function databaseAuthority(env: Record<string, string | undefined> = process.env): DatabaseAuthority | null {
  const authority = env.DJS_DATABASE_AUTHORITY
  if (authority === undefined) return 'v2'
  return authority === 'v3' ? 'v3' : null
}

/**
 * Where the Manager's native writes run:
 * - 'test': the isolated testing; each consumer still confirms the marked disposable
 *   database before it writes (src/cms/native-database.ts, native-runtime-writes.ts);
 * - 'local': local development on the dedicated loopback djs_local database (databaseProfile refuses any other host or
 *   name, and every hosted setting), never with VERCEL set. Under NODE_ENV=production (a production build served by
 *   `next start`) only with the explicit loopback opt-in, `localProductionWrites` below, and only on the V3 authority.
 *   The same restricted logins, writer, issuer and grants as the other modes; only the disposable-marker check is not
 *   made.
 * Null anywhere else: the native writes answer their fixed 503 and write nothing, never a Payload fallback. Reads the
 * environment only (the request gate calls it on every request); never throws.
 *
 * An unknown DJS_DATABASE_AUTHORITY, or the V3 authority outside local development, is null too.
 */
export function nativeWriteMode(env: Record<string, string | undefined> = process.env): 'test' | 'local' | null {
  const authority = databaseAuthority(env)
  if (authority === null || env.VERCEL) return null
  // The V3 authority runs locally only: in development, or in a production build with the explicit loopback opt-in.
  if (authority === 'v3') return env.DJS_DATABASE_MODE === 'local' && (env.NODE_ENV !== 'production' || localProductionWrites(env)) ? 'local' : null
  if (env.DJS_DATABASE_MODE === 'test') return 'test'
  if (env.DJS_DATABASE_MODE === 'local' && env.NODE_ENV !== 'production') return 'local'
  return null
}

/** A plain-HTTP loopback origin with an explicit port: http://127.0.0.1:<port> or http://localhost:<port>. */
export const LOOPBACK_HTTP_ORIGIN = /^http:\/\/(?:127\.0\.0\.1|localhost):[1-9]\d{0,4}$/

/**
 * The explicit opt-in that lets a local production build (`next start`) write: DJS_LOCAL_PRODUCTION_WRITES=1, which
 * `npm run start:manager` (scripts/dev-v3.ts --production) sets after binding Next to 127.0.0.1. It counts only when
 * every trusted browser origin (DJS_TRUSTED_ORIGINS) is a plain-HTTP loopback origin, so a build served under any other
 * origin never writes through it; the database profile already refuses a database that is not on loopback. It
 * changes nothing else: the same logins, definers, sessions, re-authentication and origin checks apply. Exactly '1';
 * any other value, a missing or empty origin list, or one non-loopback origin: false.
 */
export function localProductionWrites(env: Record<string, string | undefined> = process.env): boolean {
  if (env.DJS_LOCAL_PRODUCTION_WRITES !== '1' || !env.DJS_TRUSTED_ORIGINS) return false
  const origins = env.DJS_TRUSTED_ORIGINS.split(',').map((entry) => entry.trim())
  return origins.every((origin) => LOOPBACK_HTTP_ORIGIN.test(origin) && Number(origin.slice(origin.lastIndexOf(':') + 1)) <= 65535)
}

/**
 * Native sign-in and sign-out, admitted in this identity in every mode.
 */
export const MANAGER_AUTHENTICATION: readonly string[] = ['/manager/api/auth/login', '/manager/api/auth/logout']

/**
 * The calculated-price workflow, admitted in this identity where native writes run (nativeWriteMode: the isolated
 * testing, or local development): the fresh re-authentication its approval and activation dialogs require first, and the routes whose
 * writes are already native SQL on the runtime login's own grants (gold quotes, drafts, overlap reviews, basis
 * acknowledgements, approvals; database/v3/profile/00-roles.sql grants exactly those INSERTs and `superseded_at` updates; their product
 * and store-currency row locks go through 040's reviewed pricing hold, src/cms/pricing-row-hold.ts). The
 * activation goes through the writer. Found by the native E2E lane: the activation dialog's reauth was
 * refused with 403 here, so no owner could activate a calculated price in the intended topology.
 */
export const MANAGER_PRICING_WRITES: readonly RegExp[] = [
  /^\/manager\/api\/auth\/reauth$/,
  /^\/manager\/api\/gold-quotes$/,
  /^\/manager\/api\/products\/[1-9]\d*\/calculated-price-draft$/,
  /^\/manager\/api\/products\/[1-9]\d*\/calculated-price-draft\/(?:overlap-review|basis-acknowledgement|approval)$/,
  // The four reference-data writes, each through its bound V3 hold and pricing definer only, after a fresh
  // re-authentication and a single-use nonce (src/cms/pricing-reference-writes.ts).
  /^\/manager\/api\/pricing\/(?:rate-sources(?:\/deactivation)?|rates|store-rules)$/,
]

/**
 * The photo upload and the store-currency change, native through the reviewed runtime definers of 050 and 060
 * (database/v3/profile/09-050-media-create.sql, 10-060-store-currency.sql). Admitted in this identity where native writes
 * run (nativeWriteMode). The store-settings save, through the reviewed definer of 096, under the same rule; exact paths
 * only. The homepage builder is not part of this application: its definers (profile file 20) stay installed, but no
 * route calls them and their paths are refused like any other unlisted write.
 */
export const MANAGER_RUNTIME_DEFINER_WRITES: readonly string[] = ['/manager/api/photos', '/manager/api/store-currency', '/manager/api/store-settings']

/**
 * The owner's password change and the sign-out of the owner's other sessions, through the reviewed runtime definers of
 * 095 (database/v3/profile/12-095-owner-account.sql). Admitted in this identity where native writes run (nativeWriteMode).
 */
export const MANAGER_ACCOUNT_WRITES: readonly string[] = ['/manager/api/auth/password', '/manager/api/auth/sign-out-others']

/** Return an HTTP refusal for routes that must not reach the application. */
export function runtimeRouteRefusal(identity: RuntimeIdentity, method: string, path: string, env: Record<string, string | undefined> = process.env): number | null {
  const safe = method === 'GET' || method === 'HEAD'
  const under = (prefix: string) => path === prefix || path.startsWith(`${prefix}/`)
  if (identity === 'storefront' && (under('/manager') || under('/api') || under('/admin') || /^\/(?:fr|ar|en)\/preview(?:\/|$)/.test(path) || !safe)) return 404
  // Payload's admin, REST and GraphQL are retired in every identity.
  if (under('/api') || under('/admin')) return 404
  const productDraft = method === 'PUT' && /^\/manager\/api\/products\/[1-9]\d*$/.test(path)
  // Every native write below: test mode, or local development (nativeWriteMode).
  const native = nativeWriteMode(env) !== null
  // Creation follows nativeWriteMode too, so local mode never admits it in a production build.
  const createDraft = method === 'POST' && path === '/manager/api/products' && native
  // The product writes: the writer's product operations, run in the Manager's own process
  // (src/writer/v3-operations.ts).
  const nativeProductWrite = native && (
    (method === 'DELETE' && /^\/manager\/api\/products\/[1-9]\d*$/.test(path))
    || (method === 'POST' && /^\/manager\/api\/products\/[1-9]\d*\/(?:publish|restore)$/.test(path))
    || (method === 'POST' && /^\/manager\/api\/collections\/[1-9]\d*\/products$/.test(path))
    // The calculated-price activation, through the writer (product.activateCalculatedPrice).
    || (method === 'POST' && /^\/manager\/api\/products\/[1-9]\d*\/calculated-price-draft\/activation$/.test(path)))
  // The native collection writes (src/cms/native-database.ts).
  const collectionWrite = native
    && ((method === 'POST' && path === '/manager/api/collections') || ((method === 'PUT' || method === 'DELETE') && /^\/manager\/api\/collections\/[1-9]\d*$/.test(path)))
  // The photo upload, the store-currency change and the store settings, through the reviewed runtime definers.
  const runtimeDefinerWrite = method === 'POST' && MANAGER_RUNTIME_DEFINER_WRITES.includes(path) && native
  const pricingWrite = method === 'POST' && MANAGER_PRICING_WRITES.some((pattern) => pattern.test(path)) && native
  const accountWrite = method === 'POST' && MANAGER_ACCOUNT_WRITES.includes(path) && native
  if (identity === 'manager' && !safe && !(method === 'POST' && MANAGER_AUTHENTICATION.includes(path)) && !productDraft && !createDraft && !nativeProductWrite && !collectionWrite && !runtimeDefinerWrite && !pricingWrite && !accountWrite) return 403
  return null
}
