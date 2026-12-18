// The local operator installation of the V3 profile (`scripts/v3-install.ts`, and `npm run setup`, which
// calls it). LOCAL ONLY: a loopback PostgreSQL 16 or 17 server, never a remote or hosted one.
//
// Run as the installer: a CREATEROLE login that is not a superuser and owns the target database
// (docs/database-and-authorization.md). The target is confirmed by name (--confirm-database), which must name the
// connection's database and start with djs_v3_.
//
// Everything below is checked BEFORE any change (a refusal, exit 2): the confirmation and the URI (loopback only, no
// URL options); PostgreSQL 16 or 17; the installer's attributes and ownership; no Supabase-shaped (hosted) roles or
// schemas; no V2 authority (djs_v205_* roles or tables, V2's owner roles); no disposable-test marker; nothing unrelated
// (another non-system schema, relations without the migration ledger, migrations this checkout does not know, and
// any application object of public that the migrations, or the installed profile, do not create:
// expected-contract.json's inventory); no default privileges of the installer that grant new objects to other roles; a
// runtime credentials file written for another target (database, host, port and cluster identifier); and the
// install state:
// - fresh (no V3 role in the cluster, no ledger): the runtime credentials (new, or an earlier attempt's file for this same
//   cluster), then the pending migrations, the profile (database/v3/install.ts), PUBLIC's TEMPORARY revoked on the
//   database and the two runtime passwords set as SCRAM verifiers, then the verifier (database/v3/verify.ts) and a
//   sign-in of each runtime login;
// - installed (the complete ledger, every V3 role, no pending migration): nothing is changed; the credentials file must
//   exist and name this target (it is never regenerated: no silent rotation), then the verifier and the sign-ins run again;
// - anything else (a ledger that stops early, V3 roles without this database's ledger, an installed profile older than
//   a migration) cannot be resumed safely: refused, with the operator action. Nothing here ever drops or resets data.
//   A complete install of the profile before the storefront's public views (ledger positions 0 to 13) is refused by
//   name: not compliant with the corrected storefront boundary; upgrading it is a separate procedure. Likewise a
//   complete install of positions 0 to 14, without the search_path hardening of the migrations' trigger functions, a
//   complete install of positions 0 to 15, without the shared draft nonce, and a complete install of positions 0 to 16,
//   without the media storage gate (and so on for each later profile file, below). An installed profile holds file 17's
//   schema djs_storage beside public (the only other schema it accepts).
// Success is reported only when the verifier passes and both runtime logins sign in with the stored credentials.
import { randomBytes } from 'node:crypto'
import path from 'node:path'

import { Client, type ClientConfig } from 'pg'

import { scramVerifier } from '../../scripts/scram-verifier'
import { DATABASE_NAME, LOOPBACK_HOSTS, OperatorRefusal, adminConnection } from '../../scripts/native-admin'
import { migrations } from '../../src/migrations'
import { migrationStatus, runMigrations } from '../../src/server/db/migrations'
import { DRAFT_NONCE_FILE, HOMEPAGE_FILE, MEDIA_DELETE_GATE_FILE, MEDIA_GATE_FILE, PUBLIC_COLLECTIONS_FILE, R29_FILE, SEARCH_PATH_FILE, STOREFRONT_FILE, V3_PROFILE_ROLES, V3_ROLES } from './profile-manifest'
import { V3Refusal, ensurePrivateDirectory, envText, readPrivateEnvFile, writePrivateFile } from './credentials'
import { installV3Profile, readV3Profile } from './install'
import { RUNTIME_LOGINS, captureObjects, formatV3Report, isProfileBeforeDraftNonces, isProfileBeforeHomepage, isProfileBeforeMediaDeleteGate, isProfileBeforePublicCollections, isProfileBeforeMediaGate, isProfileBeforeR29, isProfileBeforeSearchPathHardening, isProfileBeforeStorefrontConfidentiality, readV3Contract, verifyV3Database, type V3Report } from './verify'

export const INSTALLER_URI_VARIABLE = 'DJS_V3_INSTALLER_DATABASE_URI'
/** V2's development and test databases, and the system ones: never a V3 target. */
const V2_OR_SYSTEM = new Set(['djs_local', 'djs_test', 'djs_dev', 'postgres', 'template0', 'template1'])
/** Hosted (Supabase-shaped) roles and schemas: their presence refuses a local target. */
export const SUPABASE_ROLES = ['anon', 'authenticated', 'service_role', 'authenticator', 'supabase_admin', 'supabase_auth_admin', 'supabase_storage_admin']
export const SUPABASE_SCHEMAS = ['auth', 'storage', 'extensions', 'graphql', 'graphql_public', 'realtime', 'supabase_functions', 'vault', 'pgsodium']
const V2_ROLES = ['djs_grant_issuer', 'djs_grant_verifier', 'djs_local_admin']
const V2_TABLES = ['public.djs_v205_fence', 'public.djs_v205_grants', 'public.djs_v205_reviewed_definers']

/** A failure after the installation began (exit 1); the report, when the verifier ran. */
export class V3InstallFailure extends Error {
  constructor(message: string, readonly report?: V3Report) { super(message) }
}

export type LocalTarget = { readonly config: ClientConfig; readonly database: string }

/** The static checks: the confirmation and the installer URI (no connection is made). */
export function localTarget(raw: string | undefined, confirm: string | undefined, variable = INSTALLER_URI_VARIABLE): LocalTarget {
  if (!confirm) throw new V3Refusal('--confirm-database=<the target database name> is required')
  if (!DATABASE_NAME.test(confirm)) throw new V3Refusal('--confirm-database must be a database name of lowercase identifier characters')
  if (V2_OR_SYSTEM.has(confirm)) throw new V3Refusal(`${confirm} is a V2 or system database; a V3 profile is installed only into a database of its own`)
  if (!confirm.startsWith('djs_v3_')) throw new V3Refusal(`${confirm} is not a V3 target: a V3 database name starts with djs_v3_`)
  if (!raw) throw new V3Refusal(`${variable} is required (the installer's URI: postgresql://<installer>:<password>@127.0.0.1:<port>/<database>)`)
  let host: string
  try { host = new URL(raw).hostname } catch { throw new V3Refusal(`${variable} must be a PostgreSQL URI`) }
  if (!LOOPBACK_HOSTS.has(host)) throw new V3Refusal('The V3 installation is local only: the host must be loopback (127.0.0.1, localhost or ::1). Remote and hosted targets are refused')
  let connection
  try { connection = adminConnection(raw, undefined, variable) } catch (error) {
    throw new V3Refusal(error instanceof OperatorRefusal ? error.message : `${variable} must be a PostgreSQL URI`)
  }
  if (connection.database !== confirm) throw new V3Refusal(`--confirm-database (${confirm}) does not name the database of ${variable}`)
  return { config: { ...connection.config, application_name: 'djs-v3-installer' }, database: confirm }
}

async function connectTo(config: ClientConfig): Promise<Client> {
  const client = new Client(config)
  client.on('error', () => undefined)
  try {
    await client.connect()
  } catch (error) {
    await client.end().catch(() => undefined)
    throw new Error(`connection to ${config.database} as ${config.user} failed${error instanceof Error && 'code' in error ? ` (${String((error as { code: unknown }).code)})` : ''}`)
  }
  return client
}

/** `systemIdentifier`: the cluster's pg_control_system() identifier, null when this login may not read it. */
export type TargetState = { readonly kind: 'fresh' | 'installed'; readonly pending: readonly string[]; readonly installer: string; readonly systemIdentifier: string | null }

/** The roles of profile files 00 to 18 (file 19 adds djs_runtime_pricing). */
const ROLES_BEFORE_R29 = V3_PROFILE_ROLES.filter((role) => role !== 'djs_runtime_pricing').length
const PARTIAL_ACTION = 'A failed or partial V3 installation cannot be resumed (the ledger refuses a repetition, and the roles are cluster-wide). '
  + 'Operator action: discard this database and the V3 roles (for npm run setup: its container and volume, after keeping whatever you need), then install again; this tool never drops anything'

/** The live checks, all read-only, before any change; refuses (V3Refusal) anything that is not a fresh or an installed target. */
export async function inspectTarget(client: Client, target: LocalTarget, root: string): Promise<TargetState> {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  try {
    await client.query('SET LOCAL search_path = pg_catalog, pg_temp') // qualified names in the object inventory
    const f = (await client.query(`SELECT pg_catalog.current_setting('server_version_num')::int AS version, pg_catalog.current_database()::text AS database,
        CASE WHEN pg_catalog.has_function_privilege('pg_catalog.pg_control_system()', 'EXECUTE')
          THEN (SELECT s.system_identifier::text FROM pg_catalog.pg_control_system() s) END AS system_identifier,
        session_user::text AS login, current_user::text AS current_login, r.rolsuper AS superuser, r.rolcreaterole AS createrole,
        (SELECT d.datdba = r.oid FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database()) AS owns,
        (SELECT pg_catalog.array_agg(x.rolname::text ORDER BY x.rolname) FROM pg_catalog.pg_roles x WHERE x.rolname = ANY ($1::text[])) AS supabase_roles,
        (SELECT pg_catalog.array_agg(n.nspname::text ORDER BY n.nspname) FROM pg_catalog.pg_namespace n WHERE n.nspname = ANY ($2::text[])) AS supabase_schemas,
        (SELECT pg_catalog.array_agg(x.rolname::text ORDER BY x.rolname) FROM pg_catalog.pg_roles x WHERE x.rolname ~ '^djs_v205_' OR x.rolname = ANY ($3::text[])) AS v2_roles,
        (SELECT pg_catalog.array_agg(t ORDER BY t) FROM unnest($4::text[]) t WHERE pg_catalog.to_regclass(t) IS NOT NULL) AS v2_tables,
        pg_catalog.to_regclass('public.djs_test_marker') IS NOT NULL AS test_marker,
        (SELECT pg_catalog.array_agg(n.nspname::text ORDER BY n.nspname) FROM pg_catalog.pg_namespace n
          WHERE n.nspname NOT IN ('public', 'information_schema') AND n.nspname !~ '^pg_'
            AND NOT (n.nspname = 'djs_storage' AND pg_catalog.to_regclass('public.djs_v3_install_ledger') IS NOT NULL)) AS other_schemas,
        (SELECT pg_catalog.count(*)::int FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public') AS relations,
        pg_catalog.to_regclass('public.payload_migrations') IS NOT NULL AS migration_ledger,
        EXISTS (SELECT 1 FROM pg_catalog.pg_default_acl d CROSS JOIN LATERAL pg_catalog.aclexplode(d.defaclacl) a
          WHERE d.defaclrole = r.oid AND (d.defaclnamespace = 0 OR d.defaclnamespace = (SELECT n.oid FROM pg_catalog.pg_namespace n WHERE n.nspname = 'public'))
            AND a.grantee <> d.defaclrole) AS default_grants,
        pg_catalog.to_regclass('public.djs_v3_install_ledger') IS NOT NULL AS ledger,
        (SELECT pg_catalog.array_agg(x.rolname::text ORDER BY x.rolname) FROM pg_catalog.pg_roles x WHERE x.rolname = ANY ($5::text[])) AS v3_roles
      FROM pg_catalog.pg_roles r WHERE r.rolname = session_user`, [SUPABASE_ROLES, SUPABASE_SCHEMAS, V2_ROLES, V2_TABLES, [...V3_PROFILE_ROLES]])).rows[0]
    if (f.version < 160000 || f.version >= 180000) throw new V3Refusal(`PostgreSQL 16 or 17 is required (server_version_num ${f.version}); PostgreSQL 17 is the V3 target`)
    if (f.database !== target.database) throw new V3Refusal(`connected to ${f.database}, not the confirmed ${target.database}`)
    if (f.login !== f.current_login) throw new V3Refusal('run as the installer login itself, not through SET ROLE')
    if (f.superuser) throw new V3Refusal(`${f.login} is a superuser: the V3 profile is installed by a CREATEROLE login that is not a superuser`)
    if (!f.createrole) throw new V3Refusal(`${f.login} lacks CREATEROLE: the installer must have CREATEROLE`)
    if (!f.owns) throw new V3Refusal(`${f.login} does not own ${target.database}: the installer must own the target database`)
    if (f.supabase_roles || f.supabase_schemas) {
      throw new V3Refusal(`this is a hosted (Supabase-shaped) cluster (${[...(f.supabase_roles ?? []), ...(f.supabase_schemas ?? []).map((s: string) => `schema ${s}`)].join(', ')}); hosted targets are out of scope and refused`)
    }
    if (f.v2_roles || f.v2_tables) throw new V3Refusal(`this cluster or database holds the V2 authority (${[...(f.v2_roles ?? []), ...(f.v2_tables ?? [])].join(', ')}); V3 is installed beside V2, never into a V2 cluster or database`)
    if (f.test_marker) throw new V3Refusal('this is a marked disposable test database (public.djs_test_marker); refused')
    if (f.other_schemas) throw new V3Refusal(`${target.database} holds other schemas (${f.other_schemas.join(', ')}): not a DJS V3 database; refused`)
    if (f.relations > 0 && !f.migration_ledger) throw new V3Refusal(`${target.database} holds ${f.relations} relations but no DJS migration ledger (payload_migrations): an unrelated database; refused`)
    const status = await migrationStatus(client, migrations)
    if (status.problem !== null) throw new V3Refusal(`${target.database}'s migration ledger is not this checkout's: ${status.problem}`)
    if (f.default_grants) throw new V3Refusal(`${f.login}'s default privileges grant new objects in public to other roles; the V3 profile refuses such a target (database/v3/README.md)`)
    const pending = status.migrations.filter((m) => m.batch === null).map((m) => m.name)
    const v3Roles: string[] = f.v3_roles ?? []
    let kind: TargetState['kind'] = 'fresh'
    if (f.ledger || v3Roles.length > 0) {
      if (!f.ledger) throw new V3Refusal(`the cluster already holds V3 roles (${v3Roles.join(', ')}) but ${target.database} has no V3 install ledger (roles are cluster-wide: another database holds the profile, or an install failed at its first file). ${PARTIAL_ACTION}`)
      const rows = (await client.query('SELECT position, file FROM public.djs_v3_install_ledger ORDER BY position')).rows as Array<{ position: number; file: string }>
      const expected = readV3Profile(root).map((s, position) => ({ position, file: s.file }))
      const complete = rows.length === expected.length && rows.every((r, i) => r.position === expected[i].position && r.file === expected[i].file)
      if (!complete && v3Roles.length === V3_ROLES.length && isProfileBeforeStorefrontConfidentiality(rows, expected)) {
        // A complete install of the profile before the storefront's public views (positions 0 to 13). Named as what it
        // is, never as a partial installation, and never accepted: its storefront login still reads whole tables.
        throw new V3Refusal(`${target.database} holds the V3 profile as installed before its storefront views (ledger ${rows.length}/${expected.length} files, without ${STOREFRONT_FILE}): `
          + 'djs_v3_storefront still reads whole tables, so this database does not meet the storefront boundary. '
          + 'Upgrading an installed profile is not part of this tool; the database is left unchanged')
      }
      if (!complete && v3Roles.length === V3_ROLES.length && isProfileBeforeSearchPathHardening(rows, expected)) {
        // The profile up to the storefront's public views (positions 0 to 14), without the search_path hardening of its
        // trigger functions.
        throw new V3Refusal(`${target.database} holds the V3 profile as installed before its search_path hardening (ledger ${rows.length}/${expected.length} files, without ${SEARCH_PATH_FILE}): `
          + 'the migrations\' trigger functions do not pin their search_path, so this database does not meet the corrected profile. '
          + 'Upgrading an installed profile is not part of this tool; the database is left unchanged')
      }
      if (!complete && v3Roles.length === V3_ROLES.length && isProfileBeforeDraftNonces(rows, expected)) {
        // The profile up to the search_path hardening (positions 0 to 15), without the shared draft nonce.
        throw new V3Refusal(`${target.database} holds the V3 profile as installed before the shared draft nonce (ledger ${rows.length}/${expected.length} files, without ${DRAFT_NONCE_FILE}): `
          + 'a Manager on it cannot accept a draft nonce, so this database does not meet the current profile. '
          + 'Upgrading an installed profile is not part of this tool; the database is left unchanged')
      }
      if (!complete && v3Roles.length === V3_ROLES.length && isProfileBeforeMediaGate(rows, expected)) {
        // The profile up to the shared draft nonce (positions 0 to 16), without the media storage gate (file 17).
        throw new V3Refusal(`${target.database} holds the V3 profile as installed before the media storage gate (ledger ${rows.length}/${expected.length} files, without ${MEDIA_GATE_FILE}): `
          + 'the storage identities of the Manager and the storefront and the gate\'s definers are absent from it, so this database does not meet the current profile. '
          + 'Upgrading an installed profile is not part of this tool; the database is left unchanged')
      }
      if (!complete && v3Roles.length === ROLES_BEFORE_R29 && isProfileBeforeMediaDeleteGate(rows, expected)) {
        // The profile up to the media storage gate (files 00 to 17), without the Manager storage deletion gate (file 18).
        throw new V3Refusal(`${target.database} holds the V3 profile as installed before the media delete gate (ledger ${rows.length}/${expected.length} files, without ${MEDIA_DELETE_GATE_FILE}): `
          + 'the DELETE policy of the media bucket cannot restrict the Manager storage identity to unrecorded objects on it, so this database does not meet the current profile. '
          + 'Upgrading an installed profile is not part of this tool; the database is left unchanged')
      }
      if (!complete && v3Roles.length === ROLES_BEFORE_R29 && isProfileBeforeR29(rows, expected)) {
        // The profile up to the media delete gate (files 00 to 18), without multi-currency gold pricing (file 19).
        throw new V3Refusal(`${target.database} holds the V3 profile as installed before multi-currency pricing (ledger ${rows.length}/${expected.length} files, without ${R29_FILE}): `
          + 'its pricing guards and definers predate the pricing-chain migration and file 19, so this database does not meet the current profile. '
          + 'Upgrading an installed profile is not part of this tool; the database is left unchanged')
      }
      if (!complete && v3Roles.length === V3_PROFILE_ROLES.length && isProfileBeforeHomepage(rows, expected)) {
        // The profile up to multi-currency gold pricing (files 00 to 19), without
        // the homepage builder (file 20).
        throw new V3Refusal(`${target.database} holds the V3 profile as installed before the homepage builder (ledger ${rows.length}/${expected.length} files, without ${HOMEPAGE_FILE}): `
          + 'the storefront cannot read a published homepage and the Manager cannot save one on it, so this database does not meet the current profile. '
          + 'Upgrading an installed profile is not part of this tool; the database is left unchanged')
      }
      if (!complete && v3Roles.length === V3_PROFILE_ROLES.length && isProfileBeforePublicCollections(rows, expected)) {
        // The profile up to the homepage builder (files 00 to 20), without public collections (file 21).
        throw new V3Refusal(`${target.database} holds the V3 profile as installed before public collections (ledger ${rows.length}/${expected.length} files, without ${PUBLIC_COLLECTIONS_FILE}): `
          + 'the storefront cannot name a published collection on it, so this database does not meet the current profile. '
          + 'Upgrading an installed profile is not part of this tool; the database is left unchanged')
      }
      if (!complete || v3Roles.length !== V3_PROFILE_ROLES.length) {
        throw new V3Refusal(`a partial V3 installation is present (ledger ${rows.length}/${expected.length} files, ${v3Roles.length}/${V3_PROFILE_ROLES.length} roles). ${PARTIAL_ACTION}`)
      }
      if (pending.length) {
        throw new V3Refusal(`the V3 profile in ${target.database} was installed before migration(s) ${pending.join(', ')}; upgrading an installed V3 profile is not part of this tool. Operator action: install into a new cluster (the installed database is left unchanged)`)
      }
      kind = 'installed'
    }
    // A recognized migration ledger does not make the other relations DJS's. Every application object of
    // public must be one the migrations create (a fresh target, whatever migrations are applied so far), or one the profile
    // adds (an installed target): expected-contract.json's inventory, captured from a fresh install.
    const inventory = readV3Contract(root).objects
    const allowed = new Set([...inventory.migrations, ...(kind === 'installed' ? inventory.profile : [])])
    const unexpected = (await captureObjects(client)).filter((line) => !allowed.has(line))
    if (unexpected.length) {
      const shown = unexpected.length > 12 ? `${unexpected.slice(0, 12).join('; ')}; … (${unexpected.length - 12} more)` : unexpected.join('; ')
      throw new V3Refusal(`${target.database} holds ${unexpected.length} object(s) that the DJS migrations${kind === 'installed' ? ' and the V3 profile' : ''} do not create: ${shown}. `
        + 'A V3 target holds DJS objects only; refused before any change (remove them, or install into a new database)')
    }
    return { kind, pending, installer: f.login, systemIdentifier: f.system_identifier ?? null }
  } finally {
    await client.query('ROLLBACK').catch(() => undefined)
  }
}

/** The V3 development database's settings (npm run setup), written once in the V3 data home. */
export const devSettingsFile = (home: string) => path.join(home, 'v3-dev.env')
export const DEV_SETTINGS_KEYS = ['DJS_V3_DEV_CONTAINER', 'DJS_V3_DEV_VOLUME', 'DJS_V3_DEV_DATABASE_PORT', 'DJS_V3_DEV_DATABASE', 'DJS_V3_DEV_ADMIN_PASSWORD',
  'DJS_V3_DEV_INSTALLER', 'DJS_V3_DEV_INSTALLER_PASSWORD', 'DJS_OWNER_EMAIL', 'DJS_OWNER_PASSWORD'] as const
export type DevSettings = Record<(typeof DEV_SETTINGS_KEYS)[number], string>
export const readDevSettings = (home: string) => readPrivateEnvFile(devSettingsFile(home), DEV_SETTINGS_KEYS, 'The V3 development settings file') as DevSettings | null
export const devInstallerUri = (s: DevSettings) => `postgresql://${s.DJS_V3_DEV_INSTALLER}:${s.DJS_V3_DEV_INSTALLER_PASSWORD}@127.0.0.1:${s.DJS_V3_DEV_DATABASE_PORT}/${s.DJS_V3_DEV_DATABASE}`

/**
 * The installer URI for the CLIs: DJS_V3_INSTALLER_DATABASE_URI, or, when it is unset and the confirmed database is the
 * development database of npm run setup, that database's settings file (so no password is ever typed).
 */
export function installerUri(env: Record<string, string | undefined>, home: string, confirm: string | undefined): string | undefined {
  if (env[INSTALLER_URI_VARIABLE]) return env[INSTALLER_URI_VARIABLE]
  const settings = readDevSettings(home)
  return settings && confirm === settings.DJS_V3_DEV_DATABASE ? devInstallerUri(settings) : undefined
}

/** The runtime credentials file of a database, in the V3 data home. */
export const runtimeCredentialsFile = (home: string, database: string) => path.join(home, `${database}.runtime.env`)
const CREDENTIAL_KEYS = { djs_v3_manager: 'DJS_V3_MANAGER_PASSWORD', djs_v3_storefront: 'DJS_V3_STOREFRONT_PASSWORD' } as const

type RuntimePasswords = Record<(typeof RUNTIME_LOGINS)[number], string>
const TARGET_KEYS = ['DJS_V3_DATABASE', 'DJS_V3_HOST', 'DJS_V3_PORT'] as const

/**
 * The stored runtime credentials of `target` (null when the file is absent). The file names the target
 * it was written for, and it is used only for that target: the same database, host and port, and, when the file records
 * it, the same cluster (pg_control_system's identifier). A fresh target never takes a file that cannot prove it belongs
 * to the same cluster (no reuse across clusters that share a database name and port). Every refusal comes before any
 * change; nothing is rotated.
 */
export function readRuntimeCredentials(home: string, target: LocalTarget, state: Pick<TargetState, 'kind' | 'systemIdentifier'>): RuntimePasswords | null {
  const file = runtimeCredentialsFile(home, target.database)
  const values = readPrivateEnvFile(file, [...Object.values(CREDENTIAL_KEYS), ...TARGET_KEYS], 'The runtime credentials file')
  if (!values) return null
  const recorded = `${values.DJS_V3_DATABASE} on ${values.DJS_V3_HOST}:${values.DJS_V3_PORT}`
  const actual = `${target.database} on ${String(target.config.host)}:${String(target.config.port)}`
  const action = 'Nothing was changed or rotated. Operator action: keep each target\'s credentials in its own data home (DJS_V3_HOME), or restore the file that belongs to this target'
  if (recorded !== actual) throw new V3Refusal(`${file} was written for ${recorded}, not ${actual}: it belongs to another target (another local cluster can use the same database name). ${action}`)
  const cluster = values.DJS_V3_SYSTEM_IDENTIFIER
  if (cluster && state.systemIdentifier && cluster !== state.systemIdentifier) {
    throw new V3Refusal(`${file} was written for another PostgreSQL cluster (system identifier ${cluster}; this one is ${state.systemIdentifier}). ${action}`)
  }
  if (state.kind === 'fresh' && (!cluster || !state.systemIdentifier)) {
    throw new V3Refusal(`${file} exists, but nothing proves it was written for this cluster (${cluster ? 'this server\'s identifier cannot be read' : 'the file records no cluster identifier'}); a fresh target never reuses it. ${action}, or move it away if no installation uses it`)
  }
  return { djs_v3_manager: values[CREDENTIAL_KEYS.djs_v3_manager], djs_v3_storefront: values[CREDENTIAL_KEYS.djs_v3_storefront] }
}

function writeRuntimeCredentials(home: string, target: LocalTarget, state: Pick<TargetState, 'systemIdentifier'>): RuntimePasswords {
  const passwords = { djs_v3_manager: randomBytes(24).toString('hex'), djs_v3_storefront: randomBytes(24).toString('hex') }
  ensurePrivateDirectory(home)
  writePrivateFile(runtimeCredentialsFile(home, target.database), envText([
    'DJS V3: the runtime logins\' passwords, written once by scripts/v3-install.ts (or v3:dev-db). LOCAL DEVELOPMENT ONLY.',
    'Never commit, print or reuse these for a hosted installation. Removing this file does not change the database: a later',
    'install refuses to generate new passwords for an installed database. Used only for the target recorded below.',
  ], {
    DJS_V3_DATABASE: target.database, DJS_V3_HOST: String(target.config.host), DJS_V3_PORT: String(target.config.port),
    ...(state.systemIdentifier ? { DJS_V3_SYSTEM_IDENTIFIER: state.systemIdentifier } : {}),
    [CREDENTIAL_KEYS.djs_v3_manager]: passwords.djs_v3_manager, [CREDENTIAL_KEYS.djs_v3_storefront]: passwords.djs_v3_storefront,
  }), 'The runtime credentials file')
  return passwords
}

/** Each runtime login signs in with its stored password; the logins it reaches are named, never the passwords. */
async function checkRuntimeSignIns(target: LocalTarget, passwords: Record<(typeof RUNTIME_LOGINS)[number], string>): Promise<string[]> {
  const refused: string[] = []
  for (const login of RUNTIME_LOGINS) {
    try {
      const c = await connectTo({ ...target.config, user: login, password: passwords[login], application_name: 'djs-v3-installer-check' })
      try {
        const who = (await c.query('SELECT current_user::text AS u, pg_catalog.current_database()::text AS d')).rows[0]
        if (who.u !== login || who.d !== target.database) refused.push(`${login} (signed in as ${who.u} on ${who.d})`)
      } finally { await c.end().catch(() => undefined) }
    } catch {
      refused.push(login)
    }
  }
  return refused
}

export type InstallOutcome = { readonly state: 'installed' | 'already-installed'; readonly report: V3Report }

/**
 * Installs (or re-checks) the V3 profile on a local target. Throws V3Refusal before any change, V3InstallFailure after
 * the installation began or when an installed database fails its checks. Every line logged is free of credentials.
 */
export async function installV3Local(target: LocalTarget, options: { root: string; home: string; log?: (line: string) => void }): Promise<InstallOutcome> {
  const { root, home } = options
  const log = options.log ?? (() => undefined)
  let probe: Client
  try { probe = await connectTo(target.config) } catch (error) { throw new V3Refusal(`The installer ${error instanceof Error ? error.message : 'connection failed'}`) }
  let state: TargetState
  try { state = await inspectTarget(probe, target, root) } finally { await probe.end().catch(() => undefined) }
  log(`target ${target.database} on ${String(target.config.host)}:${String(target.config.port)}, installer ${state.installer}: ${state.kind === 'fresh' ? `fresh (${state.pending.length} pending migrations)` : 'V3 profile already installed'}`)

  let passwords = readRuntimeCredentials(home, target, state)
  if (state.kind === 'installed') {
    if (!passwords) {
      throw new V3Refusal(`${target.database} holds an installed V3 profile, but ${runtimeCredentialsFile(home, target.database)} is missing. New runtime passwords are never generated for an existing installation (no silent rotation). `
        + 'Operator action: restore that file, or set new passwords yourself as the installer and record them there')
    }
    log('nothing to install; the stored runtime credentials are kept')
  } else {
    if (passwords) log(`using the existing runtime credentials file ${runtimeCredentialsFile(home, target.database)}`)
    else {
      passwords = writeRuntimeCredentials(home, target, state)
      log(`wrote new runtime credentials (owner-only) to ${runtimeCredentialsFile(home, target.database)}`)
    }
    const connect = () => connectTo(target.config)
    try {
      const migrator = await connect()
      try { await runMigrations(migrator, migrations, (line) => log(`migration: ${line}`)) } finally { await migrator.end().catch(() => undefined) }
      const files = await installV3Profile(connect, { database: target.database, root })
      log(`installed the V3 profile (${files.length} files)`)
      const setup = await connect()
      try {
        // The operator's steps after the profile: PUBLIC's TEMPORARY revoked (no login may create temporary objects) and
        // the runtime passwords as SCRAM verifiers, in one transaction.
        await setup.query('BEGIN')
        await setup.query(`REVOKE TEMPORARY ON DATABASE ${setup.escapeIdentifier(target.database)} FROM PUBLIC`)
        for (const login of RUNTIME_LOGINS) await setup.query(`ALTER ROLE ${login} PASSWORD '${scramVerifier(passwords[login])}'`)
        await setup.query('COMMIT')
      } catch (error) {
        await setup.query('ROLLBACK').catch(() => undefined)
        throw error
      } finally { await setup.end().catch(() => undefined) }
      log('revoked TEMPORARY from PUBLIC and set the runtime passwords (SCRAM verifiers)')
    } catch (error) {
      throw new V3InstallFailure(`the installation failed after it began: ${error instanceof Error ? error.message : String(error)}. ${PARTIAL_ACTION}`)
    }
  }

  const verifier = await connectTo(target.config).catch((error: unknown) => { throw new V3InstallFailure(`the verifier could not connect: ${error instanceof Error ? error.message : String(error)}`) })
  let report: V3Report
  try { report = await verifyV3Database(verifier, { root, database: target.database }) } finally { await verifier.end().catch(() => undefined) }
  for (const line of formatV3Report(report)) log(line)
  if (!report.ok) throw new V3InstallFailure(`${target.database} FAILED the V3 verification${state.kind === 'fresh' ? ' after its installation' : ''}; the installation is not usable`, report)
  const refused = await checkRuntimeSignIns(target, passwords)
  if (refused.length) {
    throw new V3InstallFailure(`the runtime login(s) ${refused.join(', ')} refuse the stored credentials of ${runtimeCredentialsFile(home, target.database)}. `
      + 'Operator action: if the installation was interrupted before the passwords were set, discard it and install again; otherwise restore the matching credentials file', report)
  }
  log(`both runtime logins sign in with the stored credentials (${RUNTIME_LOGINS.join(', ')})`)
  return { state: state.kind === 'fresh' ? 'installed' : 'already-installed', report }
}
