// The storefront's database pool and its start-up checks, apart from the catalogue reader.
//
// `npm start` and `npm run preflight:storefront` load this module before Next starts, through
// scripts/storefront-preflight.mjs under `node --experimental-strip-types`: Node's own TypeScript loader, which resolves
// no extensionless relative path and no `@/` alias. So this module depends on `pg` only (storefront-pool.test.ts keeps
// it so). Its code moved here unchanged from storefront-reader.ts, which re-exports these four functions: Next, the
// media delivery and the tests reach this same module, so a process holds one pool.
//
// The explicit V3 storefront (DJS_DATABASE_AUTHORITY=v3): the djs_v3_storefront login on a loopback djs_v3_* database
// in local mode, whose every connection passes the read-only check and the V3 authority check before use; the V2 rules
// refuse a V3 login or database and the V3 installer's URI.
//
// Database-level storefront confidentiality confines djs_v3_storefront to the public views of the
// contract (database/v3/profile/14-storefront-confidentiality.sql and the later profile files): it keeps no privilege on any base table. The public
// statements are unchanged: under V3, `storefrontQueryable` names each table's view in their place
// (V3_STOREFRONT_VIEWS, same column names), and every new connection must show that boundary before use (`public_views`
// of V3_STOREFRONT_AUTHORITY_SQL). The V2 storefront and its statements are unchanged.
//
// That per-connection check counts a relation only when this login may USAGE its schema; the verifier validates every
// other access path (database/v3/provider-checks.ts). Locally only public exists.
//
// The pool lives in one globalThis slot (Next compiles the instrumentation hook and the routes apart), bounded, with an
// idle timeout and an error listener; under V3 every public statement runs inside a guarded read-only transaction
// (RESET ALL, SET LOCAL ROLE NONE and the pinned search_path, as the Manager's pool.ts), so a reused connection's
// leftover session state cannot change what the storefront reads.
//
// Local only: the V3 storefront runs in local development, the V2 rules in disposable testing, both on a loopback
// database. Every setting of the retired hosted profiles (UNSUPPORTED_DATABASE_SETTINGS, which database-profile.ts
// shares) is refused.
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg'

// The public reader uses only the published parent rows, never Payload's
// versions or Local API. The role must be provisioned separately.
//
// Every catalogue relation and function is pg_catalog-qualified, so a temporary object or a session search_path left on
// a reused connection cannot stand in for them. TEMPORARY on the database is refused, whether it reaches the login
// through PUBLIC or through a grant: a temporary object could shadow an unqualified name.
export async function assertStorefrontReadOnly(client: Pick<PoolClient, 'query'>, expectedUser: string, expectedDatabase: string): Promise<void> {
  const result = await client.query<{ forbidden: boolean }>(`
    SELECT current_user <> $1 OR pg_catalog.current_database() <> $2 OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls
      OR EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members WHERE member = r.oid)
      OR EXISTS (SELECT 1 FROM pg_catalog.pg_database d WHERE d.datname=pg_catalog.current_database() AND (d.datdba=r.oid OR pg_catalog.has_database_privilege(current_user,d.oid,'CREATE')
        OR pg_catalog.has_database_privilege(current_user,d.oid,'TEMPORARY')))
      OR EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname <> 'information_schema' AND (n.nspowner = r.oid OR pg_catalog.has_schema_privilege(current_user,n.oid,'CREATE')))
      OR EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname <> 'information_schema' AND (c.relowner=r.oid OR (c.relkind IN ('r','p','v','m','f') AND (pg_catalog.has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND pg_catalog.has_column_privilege(current_user,c.oid,a.attnum,'INSERT,UPDATE,REFERENCES')))) OR (c.relkind='S' AND pg_catalog.has_sequence_privilege(current_user,c.oid,'USAGE,UPDATE'))))
      OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname <> 'information_schema' AND (p.proowner=r.oid OR (p.prosecdef AND pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE')))) AS forbidden
    FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`, [expectedUser, expectedDatabase])
  if (result.rows.length !== 1 || result.rows[0].forbidden) throw new Error('Storefront database role is not read-only')
}

/** The V3 storefront's only login (database/v3/profile/00-roles.sql). */
export const V3_STOREFRONT_LOGIN = 'djs_v3_storefront'

/**
 * Each base relation the public statements name (storefront-reader.ts readPublicCatalog, the public media
 * statement of jewelry-media/eligibility.ts, store/settings.ts STORE_SETTINGS_SQL) and the V3 view that stands for it,
 * with the same column names (database/v3/profile/14-storefront-confidentiality.sql; expected-contract.json `views`).
 */
export const V3_STOREFRONT_VIEWS: Readonly<Record<string, string>> = Object.freeze({
  'public.jewelry_products': 'public.djs_v3_storefront_products',
  'public.jewelry_products_locales': 'public.djs_v3_storefront_product_locales',
  'public.jewelry_products_images': 'public.djs_v3_storefront_product_images',
  'public.jewelry_media': 'public.djs_v3_storefront_media',
  'public.jewelry_scenes': 'public.djs_v3_storefront_scenes',
  'public.jewelry_collections': 'public.djs_v3_storefront_collections',
  'public.store_currency': 'public.djs_v3_storefront_currency',
  'public.store_settings': 'public.djs_v3_storefront_settings',
})
const BASE_RELATION = /\bpublic\.(jewelry_products_locales|jewelry_products_images|jewelry_products|jewelry_media|jewelry_scenes|jewelry_collections|store_currency|store_settings)\b/g

/**
 * A public statement as the V3 storefront sends it: each base relation replaced by its view. Throws, before
 * anything is sent, when the result still names any other relation of public (the database would refuse it: the login
 * reads its views only). The statement's text is otherwise unchanged.
 */
export function v3StorefrontStatement(text: string): string {
  const statement = text.replace(BASE_RELATION, (name) => V3_STOREFRONT_VIEWS[name])
  if (/\bpublic\.(?!djs_v3_storefront_)/.test(statement)) throw new Error('The V3 storefront reads its public views only')
  return statement
}

const VIEW_NAMES_SQL = `ARRAY[${Object.values(V3_STOREFRONT_VIEWS).map((name) => `'${name.slice('public.'.length)}'`).join(', ')}]::pg_catalog.text[]`

/**
 * The storefront's two homepage views (profile file 20, database/v3/profile/20-homepage.sql), read by their own names
 * (no base relation stands for them). A database installed before file 20 has neither: the storefront then shows
 * today's homepage, unchanged. Where they exist, both must be security barriers owned by the database's owner and
 * readable by this login, like the eight views.
 */
export const V3_STOREFRONT_HOMEPAGE_VIEWS: readonly string[] = Object.freeze(['public.djs_v3_storefront_homepage', 'public.djs_v3_storefront_first_publications'])
const HOMEPAGE_VIEW_NAMES_SQL = `ARRAY[${V3_STOREFRONT_HOMEPAGE_VIEWS.map((name) => `'${name.slice('public.'.length)}'`).join(', ')}]::pg_catalog.text[]`

/**
 * The V3 authority as the storefront sees it, on each of its connections: the profile's write gate and both holds
 * exist, this login may execute neither hold, and no V2 authority object is there. The storefront's side of the
 * Manager's V3_AUTHORITY_SQL (src/cms/native-database.ts, which this module cannot import); catalogue lookups only, one
 * row of booleans.
 */
export const V3_STOREFRONT_AUTHORITY_SQL = `SELECT pg_catalog.to_regclass('public.djs_v3_write_gate') IS NOT NULL AS gate,
  pg_catalog.to_regprocedure('public.djs_v3_authority_hold(integer,pg_catalog.text,pg_catalog.text,pg_catalog.uuid,integer,pg_catalog.text,pg_catalog.jsonb)') IS NOT NULL
    AND pg_catalog.to_regprocedure('public.djs_runtime_authority_hold(integer,pg_catalog.text)') IS NOT NULL AS holds,
  NOT coalesce(pg_catalog.has_function_privilege(pg_catalog.to_regprocedure('public.djs_v3_authority_hold(integer,pg_catalog.text,pg_catalog.text,pg_catalog.uuid,integer,pg_catalog.text,pg_catalog.jsonb)'), 'EXECUTE'), false)
    AND NOT coalesce(pg_catalog.has_function_privilege(pg_catalog.to_regprocedure('public.djs_runtime_authority_hold(integer,pg_catalog.text)'), 'EXECUTE'), false) AS no_hold,
  pg_catalog.to_regprocedure('public.djs_runtime_authority_hold(integer,pg_catalog.text,bigint)') IS NULL
    AND pg_catalog.to_regclass('public.djs_v205_fence') IS NULL AND pg_catalog.to_regclass('public.djs_v205_grants') IS NULL AS no_v2,
  (SELECT pg_catalog.count(*) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'v' AND c.relname = ANY (${VIEW_NAMES_SQL})
      AND c.reloptions = ARRAY['security_barrier=true']::pg_catalog.text[]
      AND c.relowner = (SELECT d.datdba FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database())
      AND pg_catalog.has_table_privilege(c.oid, 'SELECT')) = pg_catalog.cardinality(${VIEW_NAMES_SQL})
  AND (SELECT pg_catalog.count(*) IN (0, pg_catalog.cardinality(${HOMEPAGE_VIEW_NAMES_SQL}))
        AND pg_catalog.bool_and(c.relkind = 'v' AND c.reloptions = ARRAY['security_barrier=true']::pg_catalog.text[]
          AND c.relowner = (SELECT d.datdba FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database())
          AND pg_catalog.has_table_privilege(c.oid, 'SELECT')) IS NOT FALSE
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ANY (${HOMEPAGE_VIEW_NAMES_SQL}))
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND c.relkind IN ('r', 'p', 'f', 'm', 'v')
      AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')
      AND NOT (n.nspname = 'public' AND c.relkind = 'v' AND (c.relname = ANY (${VIEW_NAMES_SQL}) OR c.relname = ANY (${HOMEPAGE_VIEW_NAMES_SQL})))
      AND (pg_catalog.has_table_privilege(c.oid, 'SELECT') OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND pg_catalog.has_column_privilege(c.oid, a.attnum, 'SELECT')))) AS public_views`

/**
 * Throws a fixed error unless the connection's database holds the V3 authority that V3_STOREFRONT_AUTHORITY_SQL
 * describes, and unless this login reads exactly its public views: each a security barrier owned by the database's
 * owner, and no other relation or column. A profile installed without those views fails here, on every new connection.
 * The views' definitions are the verifier's to check (npm run db:verify), not this per-connection test.
 */
export async function assertV3StorefrontAuthority(client: Pick<PoolClient, 'query'>): Promise<void> {
  let row: Record<string, unknown> | undefined
  try {
    const rows = (await client.query(V3_STOREFRONT_AUTHORITY_SQL)).rows
    row = rows.length === 1 ? rows[0] as Record<string, unknown> : undefined
  } catch {
    row = undefined
  }
  if (!row || row.gate !== true || row.holds !== true || row.no_hold !== true || row.no_v2 !== true) throw new Error('Storefront database does not hold the V3 authority')
  if (row.public_views !== true) throw new Error('Storefront database does not confine its login to the public views')
}

/**
 * The settings of the retired hosted profiles (Supabase, the native hosted topology, the hosted rehearsal): this showcase
 * runs locally only, so each is refused when present, even empty, by the storefront (below) and by the Manager's and the
 * scripts' database profile (src/cms/database-profile.ts, which imports this list: this module may import nothing but pg).
 */
export const UNSUPPORTED_DATABASE_SETTINGS: readonly string[] = Object.freeze(['DJS_DATABASE_TLS', 'DJS_DATABASE_EXPECTED_HOST', 'DJS_DATABASE_EXPECTED_PORT', 'DJS_DATABASE_EXPECTED_NAME', 'DJS_DATABASE_EXPECTED_USER', 'DJS_DATABASE_ID', 'DJS_DATABASE_CA_CERT', 'DJS_HOSTED_REHEARSAL', 'DJS_SUPABASE_PROJECT_REF', 'DJS_DATABASE_CONNECTION_ROLE', 'DJS_DATABASE_PROVIDER', 'DJS_DATABASE_POOL_MAX', 'DJS_DATABASE_CONNECT_TIMEOUT_MS', 'DJS_DATABASE_IDLE_TIMEOUT_MS', 'DJS_DATABASE_QUERY_TIMEOUT_MS'])

/** The guarded transaction of every V3 public statement (pool.ts's prologue, read-only). */
export const V3_STOREFRONT_GUARD = 'BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY; RESET ALL; SET LOCAL ROLE NONE; SET LOCAL search_path = pg_catalog, public, pg_temp'

/** The process's one storefront pool (a globalThis slot: Next compiles the instrumentation hook and the routes apart). */
type PoolSlot = { pool?: Pool; v3?: boolean }
const POOL_SLOT = Symbol.for('maison-ondaine.storefront-pool')
function poolSlot(): PoolSlot {
  const holder = globalThis as unknown as Record<symbol, PoolSlot | undefined>
  return holder[POOL_SLOT] ?? (holder[POOL_SLOT] = {})
}

export function storefrontPool(): Pool {
  const slot = poolSlot()
  if (slot.pool) return slot.pool
  const env = process.env
  // The V3 installer's URI is privileged too (database/v3/local.ts, INSTALLER_URI_VARIABLE); so is the retired Supabase
  // installer's (DJS_V3_SUPABASE_INSTALLER_URI), refused by name in every storefront mode.
  if (env.DJS_PAYLOAD_SECRET || env.DJS_OWNER_PASSWORD || env.DJS_V205_MANAGER_URI || env.DJS_V3_INSTALLER_DATABASE_URI || env.DJS_V3_SUPABASE_INSTALLER_URI || Object.keys(env).some((key) => (key.startsWith('DJS_WRITER_') || key.startsWith('DJS_ISSUER_')) && env[key]) || env.DJS_DATABASE_CONNECTION_ROLE === 'migration') throw new Error('Privileged configuration is forbidden in storefront mode')
  const authority = env.DJS_DATABASE_AUTHORITY
  if (authority !== undefined && authority !== 'v3') throw new Error('DJS_DATABASE_AUTHORITY must be v3 when set')
  const raw = env.DJS_DATABASE_URI
  const expected = env.DJS_STOREFRONT_DATABASE_USER
  if (!raw || !expected) throw new Error('Storefront database identity is required')
  const url = new URL(raw)
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || decodeURIComponent(url.username) !== expected || !url.password || !url.hostname || !url.port || url.pathname === '/' || url.search || url.hash) throw new Error('Invalid storefront database identity')
  const database = decodeURIComponent(url.pathname.slice(1))
  const loopback = ['127.0.0.1', 'localhost'].includes(url.hostname)
  const unsupported = UNSUPPORTED_DATABASE_SETTINGS.some((name) => env[name] !== undefined)
  if (authority === 'v3') {
    // Explicit, local only. Exactly djs_v3_storefront on a loopback djs_v3_* database, in local mode, without a
    // hosted setting, serving the database catalogue: never a V2 login or database, never the fixture catalogue. Each
    // connection must then pass the read-only check (strict: no TEMPORARY at all) and the V3 authority check (`verify`).
    // tests/integration/v3-storefront.test.ts matches these refusals' exact text.
    if (expected !== V3_STOREFRONT_LOGIN) throw new Error(`The V3 storefront requires the ${V3_STOREFRONT_LOGIN} login`)
    if (env.DJS_DATABASE_MODE !== 'local' || !loopback || !/^djs_v3_[a-z0-9_]{1,56}$/.test(database)) throw new Error('The V3 storefront runs on a loopback djs_v3_* database in local mode')
    if (unsupported) throw new Error('Hosted database settings cannot be used by the local V3 storefront')
    if (env.DJS_CATALOG_SOURCE !== undefined && env.DJS_CATALOG_SOURCE !== 'cms') throw new Error('The V3 storefront serves its database catalogue only')
  } else {
    // A V3 login or database is never reached through the V2 storefront rules.
    if (expected.startsWith('djs_v3_') || database.startsWith('djs_v3_')) throw new Error('A V3 login or database requires DJS_DATABASE_AUTHORITY=v3')
    // The V2 rules: disposable testing only, on a loopback database.
    if (env.DJS_DATABASE_MODE !== 'test' || !loopback) throw new Error('The V2 storefront runs on a loopback database in test mode only')
    if (unsupported) throw new Error('Hosted database settings cannot be used by the test-mode storefront')
  }
  const verify = async (client: PoolClient) => {
    try { await assertStorefrontReadOnly(client, expected, database) } catch { throw new Error('Storefront database identity or role check failed') }
    if (authority === 'v3') await assertV3StorefrontAuthority(client)
  }
  const options = { connectionString: raw, ssl: false, max: 5, connectionTimeoutMillis: 5000,
    // Idle connections do not linger.
    ...(authority === 'v3' ? { idleTimeoutMillis: 5000 } : {}),
    verify: (client: PoolClient, done: (error?: Error) => void) => { void verify(client).then(() => done(), (error: Error) => done(error)) },
  } as ConstructorParameters<typeof Pool>[0] & object
  const created = new Pool(options)
  // An idle connection lost (a server restart, a terminated backend) is already removed by pg-pool when it emits this;
  // without a listener the 'error' event would end the process. The next query opens and checks a new connection.
  created.on('error', () => undefined)
  slot.pool = created
  slot.v3 = authority === 'v3'
  return created
}

/** A statement and its values, as the public reads send them. */
export type StorefrontQueryable = { query<R extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<QueryResult<R>> }

/**
 * One V3 public statement inside its guarded read-only transaction, on one checked-out connection:
 * V3_STOREFRONT_GUARD (BEGIN READ ONLY, RESET ALL, the pinned search_path) in one round trip, the statement, COMMIT. A
 * failure rolls back and discards the connection; the statement's own error is rethrown unchanged.
 */
async function guardedStatement<R extends QueryResultRow>(db: Pool, text: string, values?: unknown[]): Promise<QueryResult<R>> {
  const client = await db.connect()
  let discard = false
  // pg reports a connection lost while a client is checked out on the client itself ('error'), besides failing the pending
  // query: without a listener that report is an uncaught exception, which ends the process (pg's own pool.query listens
  // the same way). The failure reaches the caller through the query; the client is discarded, never reused.
  const lost = (): void => { discard = true }
  client.on('error', lost)
  try {
    await client.query(V3_STOREFRONT_GUARD)
    let result: QueryResult<R>
    try {
      result = await client.query<R>(text, values)
    } catch (error) {
      discard = true
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    }
    const committed = await client.query('COMMIT')
    if (committed.command !== 'COMMIT') throw new Error('Storefront read transaction did not commit')
    return result
  } catch (error) {
    discard = true
    throw error
  } finally {
    client.removeListener('error', lost)
    client.release(discard ? true : undefined)
  }
}

/**
 * The storefront pool as the public reads use it. Under V3 each statement names the public views in place of their
 * tables (v3StorefrontStatement) and runs inside its guarded read-only transaction; under V2 it is sent unchanged.
 */
export function storefrontQueryable(): StorefrontQueryable {
  const db = storefrontPool()
  const v3 = poolSlot().v3 === true
  return { query: <R extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => (v3 ? guardedStatement<R>(db, v3StorefrontStatement(text), values) : db.query<R>(text, values)) }
}

/** Shared by the deployment preflight and Next's runtime instrumentation. */
export async function assertStorefrontReady(): Promise<void> {
  if (process.env.DJS_RUNTIME_IDENTITY !== 'storefront') throw new Error('Storefront identity is required')
  const client = await storefrontPool().connect()
  client.release()
}

/**
 * What live mode's start-up check reads (src/cms/store-mode.ts `liveDataProblems`, which this module cannot import):
 * the saved store names and every published product's reference and slug, shown or not, through the public statements'
 * own boundary (under V3, the public views). Read-only; a missing or doubled settings row throws.
 */
export async function readLiveStoreFacts(): Promise<{ nameFr: unknown; nameAr: unknown; products: { reference: unknown; slug: unknown }[] }> {
  const db = storefrontQueryable()
  const settings = await db.query<{ name_fr: unknown; name_ar: unknown }>('SELECT s.name_fr, s.name_ar FROM public.store_settings s ORDER BY s.id LIMIT 2')
  if (settings.rows.length !== 1) throw new Error('Store settings are unavailable')
  const products: { reference: unknown; slug: unknown }[] = []
  for (let offset = 0; ; offset += 100) {
    const page = await db.query<{ stable_id: unknown; slug: unknown }>('SELECT p.stable_id, p.slug FROM public.jewelry_products p WHERE p._status = $1 ORDER BY p.id LIMIT $2 OFFSET $3', ['published', 100, offset])
    products.push(...page.rows.map((row) => ({ reference: row.stable_id, slug: row.slug })))
    if (page.rows.length < 100) break
  }
  return { nameFr: settings.rows[0].name_fr, nameAr: settings.rows[0].name_ar, products }
}

/** Close only a pool that was actually created by this process. */
export async function closeStorefrontPool(): Promise<void> {
  const slot = poolSlot()
  const current = slot.pool
  slot.pool = undefined
  slot.v3 = undefined
  if (current) await current.end()
}
