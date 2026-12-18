// V3 database verifier. Read-only checks of an installed V3 profile, run as the installer (the login that
// owns the database: it alone can read the install ledger). `npm run db:verify`, and the last step of every install by
// `scripts/v3-install.ts` / `npm run setup` (database/v3/local.ts), which cannot report success unless every check passes.
//
// The checks fall into four kinds, which prove different things and are reported apart:
// - local files: the committed profile (database/v3/profile/) matches its manifest's sha256 and a fresh build. This says
//   nothing about the database;
// - the install ledger: positions and file names, exactly the manifest's. The ledger records no file hash, so a
//   complete ledger proves that every file ran once in order, not that every installed object is still what it wrote;
// - installed function definitions: pg_get_functiondef of every function the profile installs, against the V2 pins
//   (database/v205-native-writes/090, 095, 096: 87 equal; 6 different: the 4 rewritten helpers and the 2 functions profile
//   file 19 replaces; 4 retired) and against the
//   V3 pins of expected-contract.json for the functions V2 does not pin or pins differently, and for the migrations'
//   own SECURITY DEFINER functions;
// - database privileges: role attributes and settings, memberships both ways, object creation (CREATE, TEMPORARY,
//   ownership), definer owners, PUBLIC's EXECUTE on definers, the Manager's read-only access to the holds and the gate,
//   and the two runtime logins' effective privileges (has_*_privilege: what reaches them directly, through PUBLIC or
//   through an inherited membership) against the snapshot in expected-contract.json. A membership that needs SET ROLE
//   is not an effective privilege; the membership check refuses every membership of a runtime login instead. No
//   privilege of a runtime login may be held WITH GRANT OPTION, even one the contract authorizes.
//
// The storefront's confidentiality boundary (`storefront-views`): the public views of the contract (`views` in
// expected-contract.json: eight from database/v3/profile/14-storefront-confidentiality.sql, two from 20-homepage.sql,
// one of them redefined by 21-public-collections.sql), each with its owner, its options (security_barrier, never
// security_invoker) and its pg_get_viewdef pin; no other view; and no privilege of djs_v3_storefront on any base table or
// column. A profile installed before that file (ledger positions 0 to 13 only) fails it, and the ledger check names it
// as such.
//
// `search-path`: every function of public carries exactly search_path = pg_catalog, pg_temp
// (database/v3/profile/15-search-path-hardening.sql pins the 21 migration trigger functions that had none; their
// definitions are V3 pins); a ledger of positions 0 to 14 is named as predating that hardening. PUBLIC must hold no
// TEMPORARY on the database (the local installer revokes it).
//
// The ledger must be exactly the manifest's (manifest.json). The runtime logins' contract counts privileges on objects in
// schemas they can USAGE (locally: public only, so nothing changes); privileges elsewhere must pass the access-path
// validation of database/v3/provider-checks.ts, which also adds provider-inventory, public-objects, runtime-reach,
// access-paths, api-roles and default-privileges. Definer and view scans cover the DJS objects (public, or owned by a
// profile role); provider objects are classified by the provider checks. They also cover the sequence and pg_stats
// paths that ignore schema USAGE, schema-level and partition publication coverage, API-identity
// escalation and grant options, full event-trigger identities (provider-checks.ts), more object
// classes in public (captureObjects) and grant options on types and languages (grant-options).
//
// Profile file 16 adds the draft nonce table and its two djs_v3_authority definers. Their owners, settings and
// definitions are V3 pins, the
// Manager's EXECUTE on them is in its contract, and `holds-gate-ledger` requires that no runtime login holds any privilege
// on public.djs_v3_draft_nonces; a ledger of positions 0 to 15 is named « predates the shared draft nonce ».
//
// Profile file 17 adds schema djs_storage, the NOLOGIN role djs_v3_media_gate (in V3_PROFILE_ROLES: attributes,
// memberships and the
// installer's membership are checked like every profile role's), the storage identity table and the gate's two definers
// (V3 pins). `media-storage-gate` checks that schema, table, policy and every direct grant to the gate; `storefront-views`
// accepts exactly one column grant (SELECT on filename of the public media view, to the gate); a ledger of positions 0 to 16
// is named « predates the media storage gate ».
//
// `function-pins` also refuses every function of public and djs_storage that neither a V2 pin it must equal nor a V3
// pin of expected-contract.json covers (checkFunctionPins), so a removed contract
// pin entry fails as an altered one does. napi09c's four invoker trigger functions, which had neither, gain V3 pins.
//
// The explicit option `logins: 'closed'` expects both runtime logins NOLOGIN, everything else unchanged. Only an upgrade
// passes it, to verify the upgraded database while traffic is still closed; the default is 'open'.
//
// Every query runs in one REPEATABLE READ, READ ONLY transaction that is rolled back. The report names roles, objects and
// privileges only: never a credential.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Client } from 'pg'

import { DRAFT_NONCE_FILE, HOMEPAGE_FILE, MEDIA_DELETE_GATE_FILE, MEDIA_GATE_FILE, PUBLIC_COLLECTIONS_FILE, R29_FILE, SEARCH_PATH_FILE, STOREFRONT_FILE, V3_PROFILE_ROLES } from './profile-manifest'
import { readV3Profile } from './install'
import { providerChecks } from './provider-checks'
import { storageChecks } from './storage'

export const RUNTIME_LOGINS = ['djs_v3_manager', 'djs_v3_storefront'] as const
export type RuntimeLogin = (typeof RUNTIME_LOGINS)[number]
const OWNER_ROLES = V3_PROFILE_ROLES.filter((role) => !(RUNTIME_LOGINS as readonly string[]).includes(role))

type Attributes = {
  rolcanlogin: boolean; rolsuper: boolean; rolcreatedb: boolean; rolcreaterole: boolean; rolinherit: boolean
  rolreplication: boolean; rolbypassrls: boolean; rolconnlimit: number; rolvaliduntil: null
}
const NOLOGIN: Attributes = {
  rolcanlogin: false, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolinherit: false, rolreplication: false, rolbypassrls: false,
  rolconnlimit: -1, rolvaliduntil: null,
}
/** database/v3/profile/00-roles.sql: the runtime logins' attributes and role-level settings (all databases). */
const RUNTIME_ROLES: Record<RuntimeLogin, { attributes: Attributes; settings: string[] }> = {
  djs_v3_manager: {
    attributes: { ...NOLOGIN, rolcanlogin: true },
    settings: ['idle_in_transaction_session_timeout=60s', 'lock_timeout=5s', 'statement_timeout=30s'],
  },
  djs_v3_storefront: {
    attributes: { ...NOLOGIN, rolcanlogin: true, rolconnlimit: 20 },
    settings: ['default_transaction_read_only=on', 'idle_in_transaction_session_timeout=30s', 'statement_timeout=10s'],
  },
}

/**
 * The V2 pins V3 does not keep byte for byte (the helpers name the hold table; the issuer is retired).
 * Profile file 19 replaces djs_grant_kind and 070's activation (pinned in the contract); 080, which replaces them on V2, is
 * not installable on a V2 stack yet, so 090 keeps their V2 pins.
 */
export const V2_PINS_DIFFERENT = [
  'public.djs_grant_applied(bigint,text,text,uuid,integer,text,text)', 'public.djs_grant_held(bigint,text)',
  'public.djs_grant_moved(bigint,text)', 'public.djs_grant_reads(bigint,text,uuid,integer,text,text[])',
  'public.djs_grant_kind(text)',
  'public.djs_product_activate_calculated_price(integer,text,uuid,integer,text,integer,integer,integer,text,integer,integer,text,text,text,numeric,numeric,numeric,text,text,text,text)',
] as const
export const V2_PINS_ABSENT = [
  'public.djs_grant_consume(text,bigint,text,uuid)', 'public.djs_grant_issue(integer,text,bigint,bigint,text,uuid,integer,text,bytea,jsonb)',
  'public.djs_grant_lock_authority(integer,text,bigint)', 'public.djs_runtime_authority_hold(integer,text,bigint)',
] as const
/** 84 − 2 (djs_grant_kind and 070's activation, replaced by file 19) + 5 (080's definers, the same text in file 19). */
export const V2_PINS_EQUAL = 87
/** The recorded pins, derived once from the reviewed definer files (database/v3/inherited-function-pins.json). */
const V2_PIN_FILE = join('database', 'v3', 'inherited-function-pins.json')
/** The owner of a V3-pinned function that the installer owns (its name differs from one installation to another). */
export const DATABASE_OWNER = '(database owner)'

export type V2Pin = { owner: string | null; sha256: string }
export type ContractFunction = { source: 'profile' | 'migration'; owner: string; securityDefiner: boolean; sha256: string }
/** The objects of schema public (captureObjects lines) that the migrations create, and those the profile adds. */
export type ContractObjects = { migrations: string[]; profile: string[] }
/** One public view of the storefront: its owner, its reloptions and the sha256 of pg_get_viewdef. */
export type ContractView = { owner: string; options: string[]; sha256: string }
export type V3Contract = { functions: Record<string, ContractFunction>; views: Record<string, ContractView>; privileges: Record<RuntimeLogin, string[]>; objects: ContractObjects }

/** The V2 pins: signature → owner (null for the helpers) and sha256 of PostgreSQL's pg_get_functiondef text. */
export function readV2Pins(root: string): Map<string, V2Pin> {
  const pins = new Map<string, V2Pin>()
  const recorded = JSON.parse(readFileSync(join(root, V2_PIN_FILE), 'utf8')) as { pins: Record<string, V2Pin> }
  for (const [signature, pin] of Object.entries(recorded.pins)) {
    if (!/^public\.[a-z_0-9]+\([^)]*\)$/.test(signature) || !/^[0-9a-f]{64}$/.test(pin.sha256) || (pin.owner !== null && !/^[a-z_0-9]+$/.test(pin.owner))) throw new Error(`${V2_PIN_FILE}: invalid pin ${signature}`)
    pins.set(signature, { owner: pin.owner, sha256: pin.sha256 })
  }
  return pins
}

export function readV3Contract(root: string): V3Contract {
  return parseV3Contract(readFileSync(join(root, 'database', 'v3', 'expected-contract.json'), 'utf8'), 'database/v3/expected-contract.json')
}

/**
 * A V3 contract's text, checked for its shape (`name`: where it was read, for the error). Exported so that a frozen
 * baseline contract (files 00–19) can be read through it too.
 */
export function parseV3Contract(text: string, name: string): V3Contract {
  const contract = JSON.parse(text) as V3Contract & Record<string, unknown>
  if (typeof contract.functions !== 'object' || RUNTIME_LOGINS.some((login) => !Array.isArray(contract.privileges?.[login]))
    || !Array.isArray(contract.objects?.migrations) || !Array.isArray(contract.objects?.profile)
    || typeof contract.views !== 'object' || contract.views === null || Object.keys(contract.views).length === 0
    || Object.values(contract.views).some((v) => typeof v?.owner !== 'string' || !Array.isArray(v.options) || !/^[0-9a-f]{64}$/.test(String(v.sha256)))) {
    throw new Error(`${name} is not a V3 contract`)
  }
  return { functions: contract.functions, views: contract.views, privileges: contract.privileges, objects: contract.objects }
}

type Queryable = Pick<Client, 'query'>
const NON_SYSTEM = "n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'"

/**
 * The application objects of schema public, as sorted lines: `TABLE`, `VIEW`, `MATERIALIZED VIEW`, `FOREIGN TABLE`,
 * `SEQUENCE` and composite `TYPE` relations, `FUNCTION`/`PROCEDURE`/`AGGREGATE` signatures, enum, domain and range
 * `TYPE`s, and every `EXTENSION` but plpgsql. For `public-objects`, also
 * base and shell `TYPE`s (not the implicit array types), `OPERATOR`s, `OPERATOR CLASS`es and `FAMILY`s, `COLLATION`s,
 * `CONVERSION`s, `TEXT SEARCH` configurations, dictionaries, parsers and templates, `STATISTICS` objects, `CAST`s that
 * involve a type or function of public, `POLICY`s, `ROW LEVEL SECURITY` on a relation, `RULE`s other than a view's own,
 * and `TRIGGER`s that execute a function outside public (DJS has none of these; any present is unexpected). Indexes,
 * constraints, defaults and the triggers that execute a function of public belong to their table and are not listed.
 * Call inside a transaction with search_path = pg_catalog, pg_temp (qualified names).
 */
export async function captureObjects(client: Queryable): Promise<string[]> {
  const pub = "'public'::pg_catalog.regnamespace"
  const rows = (await client.query(`SELECT CASE c.relkind WHEN 'r' THEN 'TABLE' WHEN 'p' THEN 'TABLE' WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW'
        WHEN 'f' THEN 'FOREIGN TABLE' WHEN 'S' THEN 'SEQUENCE' ELSE 'TYPE' END || ' ' || c.oid::pg_catalog.regclass::pg_catalog.text AS line
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S', 'c')
    UNION ALL SELECT CASE p.prokind WHEN 'p' THEN 'PROCEDURE' WHEN 'a' THEN 'AGGREGATE' ELSE 'FUNCTION' END || ' ' || p.oid::pg_catalog.regprocedure::pg_catalog.text
      FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'
    UNION ALL SELECT 'TYPE ' || t.oid::pg_catalog.regtype::pg_catalog.text
      FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = 'public' AND t.typtype IN ('e', 'd', 'r', 'm', 'b', 'p')
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type e WHERE e.typarray = t.oid)
    UNION ALL SELECT 'OPERATOR ' || o.oid::pg_catalog.regoperator::pg_catalog.text FROM pg_catalog.pg_operator o WHERE o.oprnamespace = ${pub}
    UNION ALL SELECT 'OPERATOR CLASS public.' || pg_catalog.quote_ident(c.opcname) || ' USING ' || a.amname FROM pg_catalog.pg_opclass c JOIN pg_catalog.pg_am a ON a.oid = c.opcmethod WHERE c.opcnamespace = ${pub}
    UNION ALL SELECT 'OPERATOR FAMILY public.' || pg_catalog.quote_ident(f.opfname) || ' USING ' || a.amname FROM pg_catalog.pg_opfamily f JOIN pg_catalog.pg_am a ON a.oid = f.opfmethod WHERE f.opfnamespace = ${pub}
    UNION ALL SELECT 'COLLATION ' || c.oid::pg_catalog.regcollation::pg_catalog.text FROM pg_catalog.pg_collation c WHERE c.collnamespace = ${pub}
    UNION ALL SELECT 'CONVERSION public.' || pg_catalog.quote_ident(v.conname) FROM pg_catalog.pg_conversion v WHERE v.connamespace = ${pub}
    UNION ALL SELECT 'TEXT SEARCH CONFIGURATION ' || c.oid::pg_catalog.regconfig::pg_catalog.text FROM pg_catalog.pg_ts_config c WHERE c.cfgnamespace = ${pub}
    UNION ALL SELECT 'TEXT SEARCH DICTIONARY ' || d.oid::pg_catalog.regdictionary::pg_catalog.text FROM pg_catalog.pg_ts_dict d WHERE d.dictnamespace = ${pub}
    UNION ALL SELECT 'TEXT SEARCH PARSER public.' || pg_catalog.quote_ident(p.prsname) FROM pg_catalog.pg_ts_parser p WHERE p.prsnamespace = ${pub}
    UNION ALL SELECT 'TEXT SEARCH TEMPLATE public.' || pg_catalog.quote_ident(t.tmplname) FROM pg_catalog.pg_ts_template t WHERE t.tmplnamespace = ${pub}
    UNION ALL SELECT 'STATISTICS public.' || pg_catalog.quote_ident(s.stxname) FROM pg_catalog.pg_statistic_ext s WHERE s.stxnamespace = ${pub}
    UNION ALL SELECT 'CAST (' || pg_catalog.format_type(c.castsource, NULL) || ' AS ' || pg_catalog.format_type(c.casttarget, NULL) || ')' FROM pg_catalog.pg_cast c
      LEFT JOIN pg_catalog.pg_type s ON s.oid = c.castsource LEFT JOIN pg_catalog.pg_type t ON t.oid = c.casttarget LEFT JOIN pg_catalog.pg_proc f ON f.oid = c.castfunc
      WHERE s.typnamespace = ${pub} OR t.typnamespace = ${pub} OR f.pronamespace = ${pub}
    UNION ALL SELECT 'POLICY ' || pg_catalog.quote_ident(p.polname) || ' ON ' || c.oid::pg_catalog.regclass::pg_catalog.text FROM pg_catalog.pg_policy p
      JOIN pg_catalog.pg_class c ON c.oid = p.polrelid WHERE c.relnamespace = ${pub}
    UNION ALL SELECT 'ROW LEVEL SECURITY ' || c.oid::pg_catalog.regclass::pg_catalog.text FROM pg_catalog.pg_class c WHERE c.relnamespace = ${pub} AND (c.relrowsecurity OR c.relforcerowsecurity)
    UNION ALL SELECT 'RULE ' || pg_catalog.quote_ident(r.rulename) || ' ON ' || c.oid::pg_catalog.regclass::pg_catalog.text FROM pg_catalog.pg_rewrite r
      JOIN pg_catalog.pg_class c ON c.oid = r.ev_class WHERE c.relnamespace = ${pub} AND r.rulename <> '_RETURN'
    UNION ALL SELECT 'TRIGGER ' || pg_catalog.quote_ident(t.tgname) || ' ON ' || c.oid::pg_catalog.regclass::pg_catalog.text || ' EXECUTES ' || t.tgfoid::pg_catalog.regprocedure::pg_catalog.text
      FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid JOIN pg_catalog.pg_proc f ON f.oid = t.tgfoid
      WHERE c.relnamespace = ${pub} AND NOT t.tgisinternal AND f.pronamespace <> ${pub}
    UNION ALL SELECT 'EXTENSION ' || e.extname::pg_catalog.text FROM pg_catalog.pg_extension e WHERE e.extname <> 'plpgsql'`)).rows as Array<{ line: string }>
  return rows.map((r) => r.line).sort()
}

export type CapturedFunction = { owner: string; securityDefiner: boolean; publicExecute: boolean; sha256: string }

/** Every function and procedure outside the system schemas, by signature (call inside the verifier's transaction). */
export async function captureFunctions(client: Queryable): Promise<Map<string, CapturedFunction>> {
  const rows = (await client.query(`SELECT p.oid::pg_catalog.regprocedure::pg_catalog.text AS signature, p.proowner::pg_catalog.regrole::pg_catalog.text AS owner,
      p.prosecdef AS definer,
      (p.proacl IS NULL OR EXISTS (SELECT 1 FROM pg_catalog.aclexplode(p.proacl) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')) AS public_execute,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.pg_get_functiondef(p.oid), 'UTF8')), 'hex') AS sha256
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE ${NON_SYSTEM} AND p.prokind IN ('f', 'p')`)).rows as Array<{ signature: string; owner: string; definer: boolean; public_execute: boolean; sha256: string }>
  return new Map(rows.map((r) => [r.signature, { owner: r.owner, securityDefiner: r.definer, publicExecute: r.public_execute, sha256: r.sha256 }]))
}

/**
 * The effective privileges of each login, as sorted lines: `DATABASE <privilege>`, `SCHEMA <schema> <privilege>`,
 * `TABLE <relation> <privilege>`, `COLUMN <relation> <privilege> (<columns>)` (only where the table-level privilege is
 * missing), `SEQUENCE <sequence> <privilege>`, `FUNCTION <signature> EXECUTE`. Call inside the verifier's transaction.
 * With `grantOption`, the same lines for the privileges each login holds WITH GRANT OPTION.
 */
export async function capturePrivileges(client: Queryable, logins: readonly string[], options: { grantOption?: boolean; scope?: 'reachable' | 'all' } = {}): Promise<Record<string, string[]>> {
  const suffix = options.grantOption ? ' WITH GRANT OPTION' : ''
  // By default, objects in schemas the login can USAGE only (provider-checks.ts validates the rest).
  const reachable = options.scope === 'all' ? '' : 'AND pg_catalog.has_schema_privilege(l.login, n.oid, \'USAGE\')'
  const result: Record<string, string[]> = Object.fromEntries(logins.map((login) => [login, []]))
  const add = (login: string, line: string) => result[login].push(line)
  const version = Number((await client.query("SELECT pg_catalog.current_setting('server_version_num') AS v")).rows[0].v)
  const tablePrivileges = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', ...(version >= 170000 ? ['MAINTAIN'] : [])]
  for (const r of (await client.query(`SELECT l.login, p.priv FROM unnest($1::pg_catalog.text[]) l(login) CROSS JOIN unnest(ARRAY['CONNECT', 'CREATE', 'TEMPORARY']) p(priv)
      WHERE pg_catalog.has_database_privilege(l.login, pg_catalog.current_database(), p.priv || $2)`, [logins, suffix])).rows) add(r.login, `DATABASE ${r.priv}`)
  for (const r of (await client.query(`SELECT l.login, n.nspname::pg_catalog.text AS object, p.priv
      FROM unnest($1::pg_catalog.text[]) l(login) CROSS JOIN pg_catalog.pg_namespace n CROSS JOIN unnest(ARRAY['USAGE', 'CREATE']) p(priv)
      WHERE ${NON_SYSTEM} AND pg_catalog.has_schema_privilege(l.login, n.oid, p.priv || $2)`, [logins, suffix])).rows) add(r.login, `SCHEMA ${r.object} ${r.priv}`)
  for (const r of (await client.query(`SELECT l.login, c.oid::pg_catalog.regclass::pg_catalog.text AS object, p.priv,
        pg_catalog.has_table_privilege(l.login, c.oid, p.priv || $3) AS whole,
        CASE WHEN p.priv = ANY (ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) THEN ARRAY(SELECT a.attname::pg_catalog.text FROM pg_catalog.pg_attribute a
          WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND pg_catalog.has_column_privilege(l.login, c.oid, a.attnum, p.priv || $3)) END AS columns
      FROM unnest($1::pg_catalog.text[]) l(login) CROSS JOIN pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        CROSS JOIN unnest($2::pg_catalog.text[]) p(priv)
      WHERE ${NON_SYSTEM} ${reachable} AND c.relkind IN ('r', 'p', 'v', 'm', 'f')`, [logins, tablePrivileges, suffix])).rows) {
    if (r.whole) add(r.login, `TABLE ${r.object} ${r.priv}`)
    else if (r.columns?.length) add(r.login, `COLUMN ${r.object} ${r.priv} (${[...(r.columns as string[])].sort().join(', ')})`)
  }
  for (const r of (await client.query(`SELECT l.login, c.oid::pg_catalog.regclass::pg_catalog.text AS object, p.priv
      FROM unnest($1::pg_catalog.text[]) l(login) CROSS JOIN pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        CROSS JOIN unnest(ARRAY['USAGE', 'SELECT', 'UPDATE']) p(priv)
      WHERE ${NON_SYSTEM} ${reachable} AND c.relkind = 'S' AND pg_catalog.has_sequence_privilege(l.login, c.oid, p.priv || $2)`, [logins, suffix])).rows) add(r.login, `SEQUENCE ${r.object} ${r.priv}`)
  for (const r of (await client.query(`SELECT l.login, p.oid::pg_catalog.regprocedure::pg_catalog.text AS object
      FROM unnest($1::pg_catalog.text[]) l(login) CROSS JOIN pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE ${NON_SYSTEM} ${reachable} AND p.prokind IN ('f', 'p') AND pg_catalog.has_function_privilege(l.login, p.oid, 'EXECUTE' || $2)`, [logins, suffix])).rows) add(r.login, `FUNCTION ${r.object} EXECUTE`)
  if (options.grantOption) {
    // Grant options on types and languages too (USAGE on both is PUBLIC's by
    // default, so the contract lists neither; only a grant option is a finding).
    for (const r of (await client.query(`SELECT l.login, t.oid::pg_catalog.regtype::pg_catalog.text AS object
        FROM unnest($1::pg_catalog.text[]) l(login) CROSS JOIN pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
        WHERE ${NON_SYSTEM} ${reachable} AND pg_catalog.has_type_privilege(l.login, t.oid, 'USAGE WITH GRANT OPTION')`, [logins])).rows) add(r.login, `TYPE ${r.object} USAGE`)
    for (const r of (await client.query(`SELECT l.login, g.lanname::pg_catalog.text AS object FROM unnest($1::pg_catalog.text[]) l(login) CROSS JOIN pg_catalog.pg_language g
        WHERE pg_catalog.has_language_privilege(l.login, g.oid, 'USAGE WITH GRANT OPTION')`, [logins])).rows) add(r.login, `LANGUAGE ${r.object} USAGE`)
  }
  for (const login of logins) result[login].sort()
  return result
}

export type CheckKind = 'local files' | 'install ledger' | 'installed function definitions' | 'database privileges' | 'provider and access paths'
/** `notes`: informational lines (unreachable privileges, provider objects), printed but never a failure. */
export type V3Check = { id: string; kind: CheckKind; summary: string; problems: string[]; notes?: string[] }
export type V3Report = { ok: boolean; checks: V3Check[] }

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i])

/**
 * True when an install ledger is exactly the profile before the storefront's public views: every position
 * before STOREFRONT_FILE, with the manifest's file names, and nothing else. Such a database was a complete install of the
 * earlier profile; it is not compliant with this profile (its storefront login reads whole tables) and is never mistaken
 * for a partial installation.
 */
export function isProfileBeforeStorefrontConfidentiality(rows: ReadonlyArray<{ position: number; file: string }>, manifest: ReadonlyArray<{ position: number; file: string }>): boolean {
  return isProfileBefore(STOREFRONT_FILE, rows, manifest)
}

/**
 * True when an install ledger is exactly the profile before the search_path hardening: every position
 * before SEARCH_PATH_FILE (the profile up to the storefront's public views), with the manifest's file names, and nothing else.
 */
export function isProfileBeforeSearchPathHardening(rows: ReadonlyArray<{ position: number; file: string }>, manifest: ReadonlyArray<{ position: number; file: string }>): boolean {
  return isProfileBefore(SEARCH_PATH_FILE, rows, manifest)
}

/**
 * True when an install ledger is exactly the profile before the shared draft nonce: every position
 * before DRAFT_NONCE_FILE (the profile up to the search_path hardening), with the manifest's file names, and nothing else.
 */
export function isProfileBeforeDraftNonces(rows: ReadonlyArray<{ position: number; file: string }>, manifest: ReadonlyArray<{ position: number; file: string }>): boolean {
  return isProfileBefore(DRAFT_NONCE_FILE, rows, manifest)
}

/**
 * True when an install ledger is exactly the profile before the media storage gate: every position
 * before MEDIA_GATE_FILE (the profile up to the shared draft nonce), with the manifest's file names, and nothing else.
 */
export function isProfileBeforeMediaGate(rows: ReadonlyArray<{ position: number; file: string }>, manifest: ReadonlyArray<{ position: number; file: string }>): boolean {
  return isProfileBefore(MEDIA_GATE_FILE, rows, manifest)
}

/**
 * True when an install ledger is exactly the profile before the media delete gate: every position
 * before MEDIA_DELETE_GATE_FILE (the profile up to the media storage gate), with the manifest's file names, and nothing else.
 */
export function isProfileBeforeMediaDeleteGate(rows: ReadonlyArray<{ position: number; file: string }>, manifest: ReadonlyArray<{ position: number; file: string }>): boolean {
  return isProfileBefore(MEDIA_DELETE_GATE_FILE, rows, manifest)
}

/**
 * True when an install ledger is exactly the profile before multi-currency gold pricing: every position before
 * R29_FILE (the profile up to the media delete gate), with the manifest's file names, and nothing else.
 */
export function isProfileBeforeR29(rows: ReadonlyArray<{ position: number; file: string }>, manifest: ReadonlyArray<{ position: number; file: string }>): boolean {
  return isProfileBefore(R29_FILE, rows, manifest)
}

/**
 * True when an install ledger is exactly the profile before the homepage builder: every position before
 * HOMEPAGE_FILE (the profile up to multi-currency gold pricing), with the manifest's
 * file names, and nothing else.
 */
export function isProfileBeforeHomepage(rows: ReadonlyArray<{ position: number; file: string }>, manifest: ReadonlyArray<{ position: number; file: string }>): boolean {
  return isProfileBefore(HOMEPAGE_FILE, rows, manifest)
}

/**
 * True when an install ledger is exactly the profile before public collections: every position before
 * PUBLIC_COLLECTIONS_FILE (the profile up to the homepage builder, files 00 to 20), with the manifest's file names, and
 * nothing else.
 */
export function isProfileBeforePublicCollections(rows: ReadonlyArray<{ position: number; file: string }>, manifest: ReadonlyArray<{ position: number; file: string }>): boolean {
  return isProfileBefore(PUBLIC_COLLECTIONS_FILE, rows, manifest)
}

function isProfileBefore(file: string, rows: ReadonlyArray<{ position: number; file: string }>, manifest: ReadonlyArray<{ position: number; file: string }>): boolean {
  const boundary = manifest.findIndex((entry) => entry.file === file)
  return boundary > 0 && rows.length === boundary && rows.every((row, i) => row.position === manifest[i].position && row.file === manifest[i].file)
}

/** The one setting every function of schema public carries (database/v3/profile/15-search-path-hardening.sql). */
export const PINNED_SEARCH_PATH = 'search_path=pg_catalog, pg_temp'

const listed = (items: readonly string[], limit = 12) => items.length > limit ? `${items.slice(0, limit).join('; ')}; … (${items.length - limit} more)` : items.join('; ')

/** The schemas whose every function needs a pin, a V2 pin it must equal or a V3 pin of the contract. */
export const PINNED_FUNCTION_SCHEMAS = ['public', 'djs_storage'] as const

/**
 * `function-pins`: the V2 pins (87 equal; 6 different, the 4 rewritten helpers and the 2 functions profile file 19
 * replaces; the 4 retired absent) and every V3 pin of the
 * contract, against the live definitions (captureFunctions). Also every function of
 * public and djs_storage that neither a V2 pin it must equal nor a V3 pin covers, named by its signature only, so a removed
 * contract pin entry fails as an altered one does. A rewritten helper's or a retired function's V2 pin covers nothing.
 */
export function checkFunctionPins(functions: ReadonlyMap<string, Pick<CapturedFunction, 'sha256'>>, v2Pins: ReadonlyMap<string, V2Pin>, contract: Pick<V3Contract, 'functions'>): V3Check {
  const pins: V3Check = { id: 'function-pins', kind: 'installed function definitions', summary: '', problems: [] }
  const classify = (signature: string) => { const f = functions.get(signature); return !f ? 'ABSENT' : f.sha256 === v2Pins.get(signature)!.sha256 ? 'MATCH' : 'DIFFERENT' }
  const byResult = (result: string) => [...v2Pins.keys()].filter((s) => classify(s) === result).sort()
  const equal = byResult('MATCH'); const different = byResult('DIFFERENT'); const absent = byResult('ABSENT')
  if (v2Pins.size !== V2_PINS_EQUAL + V2_PINS_DIFFERENT.length + V2_PINS_ABSENT.length) pins.problems.push(`the V2 pin files hold ${v2Pins.size} pins, expected ${V2_PINS_EQUAL + V2_PINS_DIFFERENT.length + V2_PINS_ABSENT.length}`)
  if (equal.length !== V2_PINS_EQUAL) pins.problems.push(`${equal.length} functions equal their V2 pin, expected ${V2_PINS_EQUAL}`)
  if (!same(different, [...V2_PINS_DIFFERENT].sort())) pins.problems.push(`differ from their V2 pin: ${listed(different)} (expected only the 4 rewritten helpers and the 2 functions profile file 19 replaces)`)
  if (!same(absent, [...V2_PINS_ABSENT].sort())) pins.problems.push(`absent V2-pinned functions: ${listed(absent)} (expected only the 4 retired ones)`)
  for (const [signature, expected] of Object.entries(contract.functions)) {
    const live = functions.get(signature)
    if (!live) pins.problems.push(`${signature} (${expected.source}) is missing`)
    else if (live.sha256 !== expected.sha256) pins.problems.push(`${signature} (${expected.source}) differs from its V3 pin`)
  }
  const notEqual: readonly string[] = [...V2_PINS_DIFFERENT, ...V2_PINS_ABSENT]
  const covered = new Set([...[...v2Pins.keys()].filter((s) => !notEqual.includes(s)), ...Object.keys(contract.functions)])
  const scope = [...functions.keys()].filter((s) => PINNED_FUNCTION_SCHEMAS.some((schema) => s.startsWith(`${schema}.`))).sort()
  for (const signature of scope) if (!covered.has(signature)) pins.problems.push(`${signature} has no pin: neither a V2 pin it must equal nor a V3 pin (expected-contract.json)`)
  pins.summary = `${equal.length} equal to their V2 pin, ${different.length} rewritten helpers different, ${absent.length} retired; ${Object.keys(contract.functions).length} functions equal to their V3 pin (pg_get_functiondef sha256); `
    + `each of the ${scope.length} functions of ${PINNED_FUNCTION_SCHEMAS.join(' and ')} has a V2 or a V3 pin`
  return pins
}

/** Local files only: every committed profile file matches its sha256 in manifest.json. */
function checkProfileFiles(root: string): V3Check {
  const check: V3Check = { id: 'profile-files', kind: 'local files', summary: '', problems: [] }
  try {
    const steps = readV3Profile(root)
    check.summary = `${steps.length} committed profile files match manifest.json's sha256 (local files; this proves nothing about the database)`
  } catch (error) {
    check.problems.push(error instanceof Error ? error.message : String(error))
  }
  return check
}

/** The runtime logins' expected LOGIN attribute: 'open' (the default) or 'closed' (NOLOGIN, during an upgrade). */
export type RuntimeLoginState = 'open' | 'closed'

/** Runs every check against the connected database (as its owner, the installer). Never throws for a failed check. */
export async function verifyV3Database(client: Client, options: { root: string; database: string; logins?: RuntimeLoginState }): Promise<V3Report> {
  const { root, database } = options
  const logins: RuntimeLoginState = options.logins ?? 'open'
  if (logins !== 'open' && logins !== 'closed') throw new Error(`unknown runtime login state ${String(logins)}`)
  const checks: V3Check[] = [checkProfileFiles(root)]
  const v2Pins = readV2Pins(root)
  const contract = readV3Contract(root)
  let manifest: Array<{ position: number; file: string }> = []
  try { manifest = readV3Profile(root).map((s, position) => ({ position, file: s.file })) } catch { /* reported by profile-files */ }

  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  try {
    await client.query('SET LOCAL search_path = pg_catalog, pg_temp')
    await client.query('SET LOCAL quote_all_identifiers = off')
    const facts = (await client.query(`SELECT pg_catalog.current_database()::pg_catalog.text AS database, session_user::pg_catalog.text AS login,
        (SELECT pg_catalog.pg_get_userbyid(d.datdba)::pg_catalog.text FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database()) AS installer,
        pg_catalog.to_regclass('public.djs_v3_install_ledger') IS NOT NULL AS ledger`)).rows[0] as { database: string; login: string; installer: string; ledger: boolean }
    if (facts.database !== database) throw new Error(`connected to ${facts.database}, not ${database}`)
    const installer = facts.installer

    // The install ledger.
    const ledger: V3Check = { id: 'install-ledger', kind: 'install ledger', summary: '', problems: [] }
    if (!facts.ledger) ledger.problems.push('public.djs_v3_install_ledger does not exist: no V3 profile is installed here')
    else if (!(await client.query("SELECT pg_catalog.has_table_privilege(session_user, 'public.djs_v3_install_ledger', 'SELECT') AS ok")).rows[0].ok) {
      ledger.problems.push(`the login ${facts.login} cannot read the install ledger: run the verifier as the installer (${installer})`)
    } else {
      const rows = (await client.query('SELECT position, file FROM public.djs_v3_install_ledger ORDER BY position')).rows as Array<{ position: number; file: string }>
      const found = new Map(rows.map((r) => [r.position, r.file]))
      for (const entry of manifest) {
        if (!found.has(entry.position)) ledger.problems.push(`missing entry ${entry.position} (${entry.file})`)
        else if (found.get(entry.position) !== entry.file) ledger.problems.push(`entry ${entry.position} is ${found.get(entry.position)}, expected ${entry.file}`)
      }
      for (const r of rows) if (!manifest.some((m) => m.position === r.position)) ledger.problems.push(`unexpected entry ${r.position} (${r.file})`)
      if (isProfileBeforeStorefrontConfidentiality(rows, manifest)) {
        ledger.problems.push(`the installed profile predates its storefront views (positions 0 to ${rows.length - 1} only, no ${STOREFRONT_FILE}): djs_v3_storefront is not confined to its public views. `
          + 'This database is not compliant with the corrected profile; upgrading it is not part of this tool')
      }
      if (isProfileBeforeSearchPathHardening(rows, manifest)) {
        ledger.problems.push(`the installed profile predates its search_path hardening (positions 0 to ${rows.length - 1} only, no ${SEARCH_PATH_FILE}): the migrations' trigger functions do not pin their search_path. `
          + 'This database is not compliant with the corrected profile; upgrading it is not part of this tool')
      }
      if (isProfileBeforeDraftNonces(rows, manifest)) {
        ledger.problems.push(`the installed profile predates the shared draft nonce (positions 0 to ${rows.length - 1} only, no ${DRAFT_NONCE_FILE}): a Manager on this database cannot accept a draft nonce. `
          + 'Upgrading it is not part of this tool')
      }
      if (isProfileBeforeMediaGate(rows, manifest)) {
        ledger.problems.push(`the installed profile predates the media storage gate (positions 0 to ${rows.length - 1} only, no ${MEDIA_GATE_FILE}): the storage identities and the gate's definers are absent from it. `
          + 'Upgrading it is not part of this tool')
      }
      if (isProfileBeforeMediaDeleteGate(rows, manifest)) {
        ledger.problems.push(`the installed profile predates the media delete gate (positions 0 to ${rows.length - 1} only, no ${MEDIA_DELETE_GATE_FILE}): the Manager storage identity's deletions cannot be restricted to unrecorded objects on it. `
          + 'Upgrading it is not part of this tool')
      }
      if (isProfileBeforeHomepage(rows, manifest)) {
        ledger.problems.push(`the installed profile predates the homepage builder (positions 0 to ${rows.length - 1} only, no ${HOMEPAGE_FILE}): the storefront cannot read a published homepage and the Manager cannot save one on it. `
          + 'Upgrading it is not part of this tool')
      }
      if (isProfileBeforePublicCollections(rows, manifest)) {
        ledger.problems.push(`the installed profile predates public collections (positions 0 to ${rows.length - 1} only, no ${PUBLIC_COLLECTIONS_FILE}): the storefront cannot name a published collection, and it still reads the key of a draft collection that a published piece names. `
          + 'Upgrading it is not part of this tool')
      }
      ledger.summary = `${rows.length}/${manifest.length} entries, positions and file names as in manifest.json (the ledger holds no file hash)`
    }
    checks.push(ledger)

    // Roles: attributes, settings, memberships.
    const roles = new Map(((await client.query(`SELECT rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolinherit, rolreplication, rolbypassrls, rolconnlimit,
        rolvaliduntil FROM pg_catalog.pg_roles WHERE rolname = ANY ($1::pg_catalog.text[])`, [[...V3_PROFILE_ROLES]])).rows as Array<Attributes & { rolname: string }>).map((r) => [r.rolname, r]))
    const settings = (await client.query(`SELECT r.rolname, s.setdatabase <> 0 AS one_database, s.setconfig FROM pg_catalog.pg_db_role_setting s
        JOIN pg_catalog.pg_roles r ON r.oid = s.setrole WHERE r.rolname = ANY ($1::pg_catalog.text[])`, [[...V3_PROFILE_ROLES]])).rows as Array<{ rolname: string; one_database: boolean; setconfig: string[] }>
    const attributes: V3Check = { id: 'role-attributes', kind: 'database privileges', summary: '', problems: [] }
    for (const role of V3_PROFILE_ROLES) {
      const live = roles.get(role)
      const runtime = (RUNTIME_ROLES as Record<string, { attributes: Attributes; settings: string[] }>)[role]
      const expected = runtime ? { ...runtime, attributes: { ...runtime.attributes, rolcanlogin: logins === 'open' } } : { attributes: NOLOGIN, settings: [] }
      if (!live) { attributes.problems.push(`role ${role} does not exist`); continue }
      for (const [key, value] of Object.entries(expected.attributes)) {
        const actual = (live as unknown as Record<string, unknown>)[key]
        if (actual !== value) attributes.problems.push(`${role}: ${key} is ${String(actual)}, expected ${String(value)}`)
      }
      const own = settings.filter((s) => s.rolname === role)
      for (const s of own.filter((x) => x.one_database)) attributes.problems.push(`${role}: unexpected database-specific settings ${s.setconfig.join(', ')}`)
      const general = [...(own.find((s) => !s.one_database)?.setconfig ?? [])].sort()
      if (!same(general, expected.settings)) attributes.problems.push(`${role}: settings are [${general.join(', ')}], expected [${expected.settings.join(', ')}]`)
    }
    attributes.summary = `${RUNTIME_LOGINS.length} runtime logins${logins === 'closed' ? ' (expected NOLOGIN: closed for an upgrade)' : ''} and ${OWNER_ROLES.length} NOLOGIN owner roles have exactly their attributes and settings`
    checks.push(attributes)

    const memberships = (await client.query(`SELECT r.rolname AS role, m.rolname AS member, am.admin_option AS admin, am.inherit_option AS inherit, am.set_option AS set,
        pg_catalog.pg_get_userbyid(am.grantor)::pg_catalog.text AS grantor
      FROM pg_catalog.pg_auth_members am JOIN pg_catalog.pg_roles r ON r.oid = am.roleid JOIN pg_catalog.pg_roles m ON m.oid = am.member
      WHERE r.rolname = ANY ($1::pg_catalog.text[]) OR m.rolname = ANY ($1::pg_catalog.text[])`, [[...V3_PROFILE_ROLES]])).rows as Array<{ role: string; member: string; admin: boolean; inherit: boolean; set: boolean; grantor: string }>
    const isV3 = (role: string) => (V3_PROFILE_ROLES as readonly string[]).includes(role)
    const installerCheck: V3Check = { id: 'installer-memberships', kind: 'database privileges', summary: '', problems: [] }
    for (const role of V3_PROFILE_ROLES) {
      const own = memberships.filter((m) => m.role === role && m.member === installer)
      if (own.length !== 1) installerCheck.problems.push(`the installer ${installer} has ${own.length} memberships in ${role}, expected exactly one (ADMIN only)`)
      for (const m of own) if (!m.admin || m.inherit || m.set) installerCheck.problems.push(`the installer's membership in ${role} has ADMIN ${m.admin}, INHERIT ${m.inherit}, SET ${m.set}; expected ADMIN only`)
    }
    installerCheck.summary = `the installer ${installer} holds exactly one ADMIN-only membership (no SET, no INHERIT) in each of the ${V3_PROFILE_ROLES.length} profile roles`
    checks.push(installerCheck)
    const membershipCheck: V3Check = { id: 'role-memberships', kind: 'database privileges', summary: '', problems: [] }
    for (const m of memberships) {
      if (isV3(m.member)) membershipCheck.problems.push(`${m.member} is a member of ${m.role} (granted by ${m.grantor})`)
      else if (m.member !== installer) membershipCheck.problems.push(`${m.member} is a member of ${m.role} (granted by ${m.grantor})`)
    }
    membershipCheck.summary = 'no profile role (runtime login or owner role) is a member of any role, and only the installer is a member of one'
    checks.push(membershipCheck)

    // Object creation: CREATE and TEMPORARY on the database, CREATE on its schemas, ownership.
    const creation: V3Check = { id: 'object-creation', kind: 'database privileges', summary: '', problems: [] }
    // The profile roles that exist (a database installed before file 17 has no djs_v3_media_gate;
    // role-attributes names the missing role).
    const grantees = [...V3_PROFILE_ROLES.filter((role) => roles.has(role)), 'public']
    // CREATE and TEMPORARY on the database are never accepted, for any profile role or PUBLIC.
    for (const r of (await client.query(`SELECT g.grantee, p.priv FROM unnest($1::pg_catalog.text[]) g(grantee) CROSS JOIN unnest(ARRAY['CREATE', 'TEMPORARY']) p(priv)
        WHERE pg_catalog.has_database_privilege(g.grantee, pg_catalog.current_database(), p.priv)`, [grantees])).rows) {
      creation.problems.push(`${r.grantee === 'public' ? 'PUBLIC' : r.grantee} has ${r.priv} on the database`)
    }
    for (const r of (await client.query(`SELECT g.grantee, n.nspname::pg_catalog.text AS schema FROM unnest($1::pg_catalog.text[]) g(grantee) CROSS JOIN pg_catalog.pg_namespace n
        WHERE ${NON_SYSTEM} AND pg_catalog.has_schema_privilege(g.grantee, n.oid, 'CREATE')`, [grantees])).rows) {
      creation.problems.push(`${r.grantee === 'public' ? 'PUBLIC' : r.grantee} has CREATE on schema ${r.schema}`)
    }
    for (const r of (await client.query(`SELECT 'database' AS kind, d.datname::pg_catalog.text AS object, pg_catalog.pg_get_userbyid(d.datdba)::pg_catalog.text AS owner FROM pg_catalog.pg_database d
        WHERE pg_catalog.pg_get_userbyid(d.datdba) = ANY ($1::pg_catalog.text[])
      UNION ALL SELECT 'schema', n.nspname::pg_catalog.text, pg_catalog.pg_get_userbyid(n.nspowner)::pg_catalog.text FROM pg_catalog.pg_namespace n WHERE pg_catalog.pg_get_userbyid(n.nspowner) = ANY ($1::pg_catalog.text[])
      UNION ALL SELECT 'relation', c.oid::pg_catalog.regclass::pg_catalog.text, pg_catalog.pg_get_userbyid(c.relowner)::pg_catalog.text FROM pg_catalog.pg_class c WHERE pg_catalog.pg_get_userbyid(c.relowner) = ANY ($1::pg_catalog.text[])
      UNION ALL SELECT 'function', p.oid::pg_catalog.regprocedure::pg_catalog.text, pg_catalog.pg_get_userbyid(p.proowner)::pg_catalog.text FROM pg_catalog.pg_proc p WHERE pg_catalog.pg_get_userbyid(p.proowner) = ANY ($1::pg_catalog.text[])`,
    [[...RUNTIME_LOGINS]])).rows) creation.problems.push(`${r.owner} owns the ${r.kind} ${r.object}`)
    creation.summary = 'no profile role and not PUBLIC has CREATE or TEMPORARY on the database or CREATE on a schema; the runtime logins own nothing'
    checks.push(creation)

    // Every function of public pins search_path = pg_catalog, pg_temp, and carries no other setting
    // (database/v3/profile/15-search-path-hardening.sql). Without it, a function resolves relation and type names in the
    // caller's temporary schema first.
    const searchPath: V3Check = { id: 'search-path', kind: 'installed function definitions', summary: '', problems: [] }
    const configs = (await client.query(`SELECT p.oid::pg_catalog.regprocedure::pg_catalog.text AS signature, p.proconfig AS config
        FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p')`)).rows as Array<{ signature: string; config: string[] | null }>
    for (const f of configs) {
      if (!f.config || f.config.length !== 1 || f.config[0] !== PINNED_SEARCH_PATH) searchPath.problems.push(`${f.signature} has settings [${(f.config ?? []).join('; ')}], expected [${PINNED_SEARCH_PATH}]`)
    }
    searchPath.summary = `all ${configs.length} functions of public pin ${PINNED_SEARCH_PATH} and nothing else`
    checks.push(searchPath)

    // Functions: definer owners, PUBLIC's EXECUTE, pins.
    const functions = await captureFunctions(client)
    const expectedDefiners = new Map<string, string>()
    for (const [signature, pin] of v2Pins) {
      if (pin.owner && !(V2_PINS_ABSENT as readonly string[]).includes(signature) && !(V2_PINS_DIFFERENT as readonly string[]).includes(signature)) expectedDefiners.set(signature, pin.owner)
    }
    for (const [signature, f] of Object.entries(contract.functions)) if (f.securityDefiner) expectedDefiners.set(signature, f.owner === DATABASE_OWNER ? installer : f.owner)
    // The DJS definers: in public, or owned by a profile role. A provider's definers are provider code,
    // checked by provider-checks.ts (no runtime login or API identity may execute one).
    const definers = [...functions].filter(([signature, f]) => f.securityDefiner && (signature.startsWith('public.') || (V3_PROFILE_ROLES as readonly string[]).includes(f.owner)))
    const owners: V3Check = { id: 'definer-owners', kind: 'database privileges', summary: '', problems: [] }
    for (const [signature, f] of definers) {
      const owner = expectedDefiners.get(signature)
      if (owner === undefined) owners.problems.push(`unexpected SECURITY DEFINER function ${signature} (owner ${f.owner})`)
      else if (owner !== f.owner) owners.problems.push(`${signature} is owned by ${f.owner}, expected ${owner}`)
    }
    for (const signature of expectedDefiners.keys()) if (!functions.get(signature)?.securityDefiner) owners.problems.push(`expected SECURITY DEFINER function ${signature} is missing or not SECURITY DEFINER`)
    owners.summary = `${definers.length} SECURITY DEFINER functions, each with its expected owner, none unexpected`
    checks.push(owners)
    const publicExecute: V3Check = { id: 'definer-public-execute', kind: 'database privileges', summary: '', problems: [] }
    for (const [signature, f] of definers) if (f.publicExecute) publicExecute.problems.push(`PUBLIC can execute ${signature}`)
    publicExecute.summary = `PUBLIC can execute none of the ${definers.length} SECURITY DEFINER functions`
    checks.push(publicExecute)

    checks.push(checkFunctionPins(functions, v2Pins, contract))

    // The runtime logins' effective privileges, and the holds, the gate and the ledger in particular.
    const privileges = await capturePrivileges(client, RUNTIME_LOGINS)
    const holds: V3Check = { id: 'holds-gate-ledger', kind: 'database privileges', summary: '', problems: [] }
    const on = (login: RuntimeLogin, relation: string) => privileges[login].filter((line) => line.startsWith(`TABLE ${relation} `) || line.startsWith(`COLUMN ${relation} `))
    for (const relation of ['public.djs_v3_holds', 'public.djs_v3_write_gate']) {
      if (!(await client.query('SELECT pg_catalog.to_regclass($1) IS NOT NULL AS present', [relation])).rows[0].present) { holds.problems.push(`${relation} does not exist`); continue }
      const manager = on('djs_v3_manager', relation)
      if (!same(manager, [`TABLE ${relation} SELECT`])) holds.problems.push(`djs_v3_manager on ${relation}: [${manager.join('; ')}], expected SELECT only`)
      const storefront = on('djs_v3_storefront', relation)
      if (storefront.length) holds.problems.push(`djs_v3_storefront on ${relation}: [${storefront.join('; ')}], expected nothing`)
    }
    for (const login of RUNTIME_LOGINS) {
      const ledgerAccess = on(login, 'public.djs_v3_install_ledger')
      if (ledgerAccess.length) holds.problems.push(`${login} on public.djs_v3_install_ledger: [${ledgerAccess.join('; ')}], expected nothing`)
    }
    // The draft nonces are reached through their two definers only.
    if (!(await client.query("SELECT pg_catalog.to_regclass('public.djs_v3_draft_nonces') IS NOT NULL AS present")).rows[0].present) holds.problems.push('public.djs_v3_draft_nonces does not exist')
    for (const login of RUNTIME_LOGINS) {
      const nonceAccess = on(login, 'public.djs_v3_draft_nonces')
      if (nonceAccess.length) holds.problems.push(`${login} on public.djs_v3_draft_nonces: [${nonceAccess.join('; ')}], expected nothing`)
    }
    holds.summary = 'djs_v3_manager can only read the holds and the write gate; djs_v3_storefront cannot touch them; neither can read the install ledger or touch the draft nonces'
    checks.push(holds)
    const effective: V3Check = { id: 'effective-privileges', kind: 'database privileges', summary: '', problems: [] }
    for (const login of RUNTIME_LOGINS) {
      const contracted = contract.privileges[login]
      const expected = new Set(contracted)
      const actual = new Set(privileges[login])
      const unexpected = privileges[login].filter((line) => !expected.has(line))
      const missing = contracted.filter((line) => !actual.has(line))
      if (unexpected.length) effective.problems.push(`${login} has unexpected privileges: ${listed(unexpected)}`)
      if (missing.length) effective.problems.push(`${login} lacks expected privileges: ${listed(missing)}`)
    }
    effective.summary = RUNTIME_LOGINS.map((login) => `${login} ${privileges[login].length}`).join(', ') + ' effective privileges (direct, through PUBLIC or inherited), exactly the contract\'s'
    checks.push(effective)

    // The storefront reads its public views only. Each view is the reviewed projection (its owner, options and
    // definition); no other view exists; the login holds no privilege on a base table or column, and only SELECT
    // on the views. effective-privileges already compares every line; this check names the boundary itself.
    const boundary: V3Check = { id: 'storefront-views', kind: 'database privileges', summary: '', problems: [] }
    const liveViews = new Map(((await client.query(`SELECT c.oid::pg_catalog.regclass::pg_catalog.text AS name, c.relkind::pg_catalog.text AS kind,
        pg_catalog.pg_get_userbyid(c.relowner)::pg_catalog.text AS owner, coalesce(c.reloptions, '{}')::pg_catalog.text[] AS options,
        pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.pg_get_viewdef(c.oid), 'UTF8')), 'hex') AS sha256
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE ${NON_SYSTEM} AND c.relkind IN ('v', 'm')
        AND (n.nspname = 'public' OR pg_catalog.pg_get_userbyid(c.relowner) = ANY ($1::pg_catalog.text[]))`, [[...V3_PROFILE_ROLES]])).rows as Array<{ name: string; kind: string; owner: string; options: string[]; sha256: string }>)
      .map((v) => [v.name, v]))
    for (const [name, expected] of Object.entries(contract.views)) {
      const live = liveViews.get(name)
      const owner = expected.owner === DATABASE_OWNER ? installer : expected.owner
      if (!live) { boundary.problems.push(`the public view ${name} is missing`); continue }
      if (live.kind !== 'v') boundary.problems.push(`${name} is not a plain view (relkind ${live.kind})`)
      if (live.owner !== owner) boundary.problems.push(`${name} is owned by ${live.owner}, expected ${owner}`)
      if (!same([...live.options].sort(), [...expected.options].sort())) boundary.problems.push(`${name} has options [${live.options.join(', ')}], expected [${expected.options.join(', ')}] (a security barrier, never security_invoker)`)
      if (live.sha256 !== expected.sha256) boundary.problems.push(`${name} differs from its reviewed definition (pg_get_viewdef sha256)`)
    }
    for (const name of liveViews.keys()) if (!(name in contract.views)) boundary.problems.push(`unexpected view ${name}`)
    // A view runs with its owner's rights, so any privilege on it reaches the base tables as the owner (an
    // UPDATE through an updatable view writes the table). Only the owner and SELECT for djs_v3_storefront may be in a view's
    // access list: no other role, not PUBLIC.
    for (const r of (await client.query(`SELECT c.oid::pg_catalog.regclass::pg_catalog.text AS view, CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee)::pg_catalog.text END AS grantee,
        a.privilege_type AS privilege, a.is_grantable AS grantable
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace CROSS JOIN LATERAL pg_catalog.aclexplode(c.relacl) a
      WHERE c.oid::pg_catalog.regclass::pg_catalog.text = ANY ($1::pg_catalog.text[]) AND a.grantee <> c.relowner`, [Object.keys(contract.views)])).rows as Array<{ view: string; grantee: string; privilege: string; grantable: boolean }>) {
      if (r.grantee !== 'djs_v3_storefront' || r.privilege !== 'SELECT' || r.grantable) boundary.problems.push(`${r.view} grants ${r.privilege}${r.grantable ? ' WITH GRANT OPTION' : ''} to ${r.grantee} (only SELECT for djs_v3_storefront is allowed)`)
    }
    // A column grant is another access path to the view; exactly one is allowed, file 17's.
    for (const r of (await client.query(`SELECT c.oid::pg_catalog.regclass::pg_catalog.text AS view, a.attname::pg_catalog.text AS column_name,
        CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(x.grantee)::pg_catalog.text END AS grantee, x.privilege_type AS privilege, x.is_grantable AS grantable
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        CROSS JOIN LATERAL pg_catalog.aclexplode(a.attacl) x
      WHERE c.oid::pg_catalog.regclass::pg_catalog.text = ANY ($1::pg_catalog.text[])`, [Object.keys(contract.views)])).rows as Array<{ view: string; column_name: string; grantee: string; privilege: string; grantable: boolean }>) {
      if (r.view !== 'public.djs_v3_storefront_media' || r.column_name !== 'filename' || r.grantee !== 'djs_v3_media_gate' || r.privilege !== 'SELECT' || r.grantable) {
        boundary.problems.push(`${r.view} grants ${r.privilege}${r.grantable ? ' WITH GRANT OPTION' : ''} on its column ${r.column_name} to ${r.grantee} (only SELECT on filename of public.djs_v3_storefront_media, for djs_v3_media_gate, is allowed)`)
      }
    }
    for (const line of privileges.djs_v3_storefront) {
      const relation = /^(?:TABLE|COLUMN) (\S+) /.exec(line)?.[1]
      if (!relation) continue
      if (!(relation in contract.views)) boundary.problems.push(`djs_v3_storefront can reach a base relation: ${line}`)
      else if (line !== `TABLE ${relation} SELECT`) boundary.problems.push(`djs_v3_storefront has more than SELECT on ${relation}: ${line}`)
    }
    for (const name of Object.keys(contract.views)) {
      if (!privileges.djs_v3_storefront.includes(`TABLE ${name} SELECT`)) boundary.problems.push(`djs_v3_storefront cannot read the public view ${name}`)
    }
    boundary.summary = `djs_v3_storefront reads only its ${Object.keys(contract.views).length} public views (security barriers owned by ${installer}, definitions as reviewed); no base table or column, no other view; the only column grant on a view is djs_v3_media_gate's SELECT on filename of public.djs_v3_storefront_media`
    checks.push(boundary)
    // An authorized privilege held WITH GRANT OPTION leaves the effective privileges unchanged, but the
    // login could hand it on. The contract authorizes no grant option to either runtime login.
    const grantable = await capturePrivileges(client, RUNTIME_LOGINS, { grantOption: true, scope: 'all' })
    const grantOptions: V3Check = { id: 'grant-options', kind: 'database privileges', summary: '', problems: [] }
    for (const login of RUNTIME_LOGINS) if (grantable[login].length) grantOptions.problems.push(`${login} holds WITH GRANT OPTION: ${listed(grantable[login])}`)
    grantOptions.summary = 'neither runtime login holds any privilege WITH GRANT OPTION (directly or inherited; database, schemas, relations, columns, sequences, functions, types, languages)'
    checks.push(grantOptions)

    // The media storage gate (file 17).
    for (const c of await storageChecks(client, { installer })) checks.push(c)

    // Provider inventory, public's objects, runtime reach and access paths, API identities, default privileges.
    for (const c of await providerChecks(client, { installer, root, logins: RUNTIME_LOGINS, objects: contract.objects, captureObjects })) checks.push(c)
  } finally {
    await client.query('ROLLBACK').catch(() => undefined)
  }
  return { ok: checks.every((c) => c.problems.length === 0), checks }
}

/** The report as lines: each kind of check under its own heading, then one RESULT line. Names only, never a credential. */
export function formatV3Report(report: V3Report): string[] {
  const lines: string[] = []
  const headings: Record<CheckKind, string> = {
    'local files': 'Local generated files (the committed profile; says nothing about the database)',
    'install ledger': 'Install ledger (positions and file names; no file hash is recorded)',
    'installed function definitions': 'Installed function definitions (pg_get_functiondef against the V2 and V3 pins)',
    'database privileges': 'Database roles and privileges (catalogue and has_*_privilege)',
    'provider and access paths': 'Provider inventory, access paths and API identities (a local cluster: no provider object is expected)',
  }
  for (const kind of Object.keys(headings) as CheckKind[]) {
    const own = report.checks.filter((c) => c.kind === kind)
    if (!own.length) continue
    lines.push(`${headings[kind]}:`)
    for (const check of own) {
      lines.push(`  ${check.problems.length ? 'FAIL' : 'PASS'}  ${check.id}${check.problems.length ? '' : ` — ${check.summary}`}`)
      for (const problem of check.problems) lines.push(`        - ${problem}`)
      for (const note of check.notes ?? []) lines.push(`        · ${note}`)
    }
  }
  const failed = report.checks.filter((c) => c.problems.length)
  lines.push(failed.length ? `RESULT: FAIL — ${failed.length} of ${report.checks.length} checks failed (${failed.map((c) => c.id).join(', ')})` : `RESULT: PASS — ${report.checks.length}/${report.checks.length} checks`)
  return lines
}
