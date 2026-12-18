// The verifier's provider, access-path and API-identity checks. Called by verifyV3Database (database/v3/verify.ts)
// inside its REPEATABLE READ, READ ONLY transaction,
// with search_path = pg_catalog, pg_temp. Read-only.
//
// Classes of identities and objects:
// - PostgreSQL system: pg_catalog, information_schema, pg_toast, pg_temp_N / pg_toast_temp_N; predefined pg_* roles;
// - DJS application: schema public and everything in it (exactly expected-contract.json's inventory) and the profile roles;
//   also profile file 17's schema djs_storage (checked by database/v3/storage.ts `media-storage-gate`).
//   An API identity may reach nothing in it;
// - nothing else: this showcase runs on a local PostgreSQL only, whose expected provider inventory is empty but for
//   plpgsql in pg_catalog. Any other schema, extension, event trigger, publication, foreign-data wrapper or server fails
//   provider-inventory;
// - API identities (anon, authenticated, service_role, authenticator; a local cluster has none) and EVERY role each can
//   reach (inherit or SET ROLE, transitively, predefined roles included): untrusted wherever they exist; runtime
//   identities (djs_v3_manager, djs_v3_storefront).
//
// The boundary of API access: an API identity, or a role it reaches, may hold no SUPERUSER, CREATEROLE, CREATEDB,
// REPLICATION or BYPASSRLS; no reach into the installer or a predefined pg_* role; no ADMIN OPTION on any role; no CREATE
// on the database or on public; no ownership of the database, of public or of anything in it; nothing on a DJS object
// beyond PUBLIC's; no grant option on a DJS relation, column, sequence, function, type, on public or on the database; no
// membership with a DJS role. Its privileges on objects outside public and djs_storage are not checked.
//
// A runtime login's privilege on an object in a schema it cannot USAGE is reported as « unreachable » only after every
// access path below is closed; otherwise it is a problem:
//   (a) no USAGE on the object's schema (directly, through PUBLIC or inherited) — given by the caller's selection;
//   (b) no membership of the login (so no SET ROLE path) and no ownership — checked by role-memberships and here;
//   (c) no DJS object depends on it (pg_depend, from every relation, view rule, function, trigger, default, constraint,
//       policy or type of public);
//   (d) no DJS function body names it, or names its schema at all (plpgsql and string-bodied SQL functions record no
//       dependency; a literal schema name may feed dynamic SQL);
//   (e) for a function: not implicitly callable — not the function of a cast or a default conversion, not a type's
//       I/O or support function, not an operator's or aggregate's function in a schema the login can use; an event-trigger
//       function is reported as platform-trusted provider code (it runs on any DDL, temporary objects included);
//   (f) not SECURITY DEFINER: an executable definer outside the profile fails wherever it is;
//   (g) no path that ignores schema USAGE (shown on PostgreSQL 16 and 17): a privilege on a SEQUENCE is always
//       reachable (nextval, currval, setval and pg_sequence_last_value accept its OID and check only the sequence's own
//       privileges), and SELECT on a table, partitioned table, materialized view or foreign table, or on one of its
//       columns, is always reachable through pg_catalog.pg_stats (column statistics: most common values, histograms).
// Limits of this static analysis (recorded, not hidden): pg_depend and the body scan (a regular expression over prosrc) do
// not see a name built at run time from data inside dynamic SQL; C-language internals of extensions are not analysed; a
// provider's own SECURITY DEFINER chains are provider code. The DJS function bodies are pinned (function-pins) and every
// one pins search_path = pg_catalog, pg_temp (search-path), so an unqualified name in them never resolves into a provider
// schema.

import type { Client } from 'pg'

import { V3_PROFILE_ROLES } from './profile-manifest'

type Queryable = Pick<Client, 'query'>
export type ProviderCheck = { id: string; kind: 'provider and access paths'; summary: string; problems: string[]; notes: string[] }

/** Attributes that give a role more than its grants: never held by a role an API identity reaches. */
const ESCALATION_ATTRIBUTES = ['rolsuper', 'rolcreaterole', 'rolcreatedb', 'rolreplication', 'rolbypassrls'] as const
const ATTRIBUTE_LABEL: Record<(typeof ESCALATION_ATTRIBUTES)[number], string> = {
  rolsuper: 'SUPERUSER', rolcreaterole: 'CREATEROLE', rolcreatedb: 'CREATEDB', rolreplication: 'REPLICATION', rolbypassrls: 'BYPASSRLS',
}

/** The API identities checked by api-roles whenever they exist (local clusters have none). */
export const API_ROLES = ['anon', 'authenticated', 'service_role', 'authenticator'] as const
const SYSTEM_SCHEMA = "(n.nspname IN ('pg_catalog', 'information_schema', 'pg_toast') OR n.nspname ~ '^pg_(toast_)?temp_[0-9]+$')"
/** Objects of schema public, by catalogue: the « DJS object » side of every dependency question. */
const IN_PUBLIC_DEPENDENT = `(
     (d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND EXISTS (SELECT 1 FROM pg_catalog.pg_class x WHERE x.oid = d.objid AND x.relnamespace = 'public'::pg_catalog.regnamespace))
  OR (d.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass AND EXISTS (SELECT 1 FROM pg_catalog.pg_proc x WHERE x.oid = d.objid AND x.pronamespace = 'public'::pg_catalog.regnamespace))
  OR (d.classid = 'pg_catalog.pg_type'::pg_catalog.regclass AND EXISTS (SELECT 1 FROM pg_catalog.pg_type x WHERE x.oid = d.objid AND x.typnamespace = 'public'::pg_catalog.regnamespace))
  OR (d.classid = 'pg_catalog.pg_rewrite'::pg_catalog.regclass AND EXISTS (SELECT 1 FROM pg_catalog.pg_rewrite x JOIN pg_catalog.pg_class c ON c.oid = x.ev_class WHERE x.oid = d.objid AND c.relnamespace = 'public'::pg_catalog.regnamespace))
  OR (d.classid = 'pg_catalog.pg_trigger'::pg_catalog.regclass AND EXISTS (SELECT 1 FROM pg_catalog.pg_trigger x JOIN pg_catalog.pg_class c ON c.oid = x.tgrelid WHERE x.oid = d.objid AND c.relnamespace = 'public'::pg_catalog.regnamespace))
  OR (d.classid = 'pg_catalog.pg_attrdef'::pg_catalog.regclass AND EXISTS (SELECT 1 FROM pg_catalog.pg_attrdef x JOIN pg_catalog.pg_class c ON c.oid = x.adrelid WHERE x.oid = d.objid AND c.relnamespace = 'public'::pg_catalog.regnamespace))
  OR (d.classid = 'pg_catalog.pg_constraint'::pg_catalog.regclass AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint x LEFT JOIN pg_catalog.pg_class c ON c.oid = x.conrelid
        LEFT JOIN pg_catalog.pg_type t ON t.oid = x.contypid WHERE x.oid = d.objid AND (c.relnamespace = 'public'::pg_catalog.regnamespace OR t.typnamespace = 'public'::pg_catalog.regnamespace)))
  OR (d.classid = 'pg_catalog.pg_policy'::pg_catalog.regclass AND EXISTS (SELECT 1 FROM pg_catalog.pg_policy x JOIN pg_catalog.pg_class c ON c.oid = x.polrelid WHERE x.oid = d.objid AND c.relnamespace = 'public'::pg_catalog.regnamespace))
)`

type Unreachable = { login: string; kind: 'relation' | 'column' | 'sequence' | 'function'; relkind: string; classid: 'pg_class' | 'pg_proc'; oid: number; schema: string; name: string; privilege: string; definer: boolean }

/** Privileges a login holds (directly, through PUBLIC or inherited) on objects in schemas it cannot USAGE. */
async function captureUnreachable(client: Queryable, logins: readonly string[], version: number): Promise<Unreachable[]> {
  const tablePrivileges = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', ...(version >= 170000 ? ['MAINTAIN'] : [])]
  const rows = (await client.query(`
    SELECT l.login, 'relation' AS kind, c.relkind::pg_catalog.text AS relkind, 'pg_class' AS classid, c.oid::pg_catalog.int8 AS oid,
      n.nspname::pg_catalog.text AS schema, c.oid::pg_catalog.regclass::pg_catalog.text AS name, p.priv AS privilege, false AS definer
    FROM unnest($1::pg_catalog.text[]) l(login) CROSS JOIN pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN unnest($2::pg_catalog.text[]) p(priv)
    WHERE NOT ${SYSTEM_SCHEMA} AND NOT pg_catalog.has_schema_privilege(l.login, n.oid, 'USAGE')
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND pg_catalog.has_table_privilege(l.login, c.oid, p.priv)
    UNION ALL
    -- A sequence's three privileges (USAGE included).
    SELECT l.login, 'sequence', 'S', 'pg_class', c.oid::pg_catalog.int8, n.nspname::pg_catalog.text, c.oid::pg_catalog.regclass::pg_catalog.text, p.priv, false
    FROM unnest($1::pg_catalog.text[]) l(login) CROSS JOIN pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN unnest(ARRAY['USAGE', 'SELECT', 'UPDATE']) p(priv)
    WHERE NOT ${SYSTEM_SCHEMA} AND NOT pg_catalog.has_schema_privilege(l.login, n.oid, 'USAGE')
      AND c.relkind = 'S' AND pg_catalog.has_sequence_privilege(l.login, c.oid, p.priv)
    UNION ALL
    SELECT l.login, 'column', c.relkind::pg_catalog.text, 'pg_class', c.oid::pg_catalog.int8, n.nspname::pg_catalog.text, c.oid::pg_catalog.regclass::pg_catalog.text || '.' || a.attname::pg_catalog.text,
      p.priv, false
    FROM unnest($1::pg_catalog.text[]) l(login) CROSS JOIN pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) p(priv)
    WHERE NOT ${SYSTEM_SCHEMA} AND NOT pg_catalog.has_schema_privilege(l.login, n.oid, 'USAGE') AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND NOT pg_catalog.has_table_privilege(l.login, c.oid, p.priv) AND pg_catalog.has_column_privilege(l.login, c.oid, a.attnum, p.priv)
    UNION ALL
    SELECT l.login, 'function', '', 'pg_proc', f.oid::pg_catalog.int8, n.nspname::pg_catalog.text, f.oid::pg_catalog.regprocedure::pg_catalog.text, 'EXECUTE', f.prosecdef
    FROM unnest($1::pg_catalog.text[]) l(login) CROSS JOIN pg_catalog.pg_proc f JOIN pg_catalog.pg_namespace n ON n.oid = f.pronamespace
    WHERE NOT ${SYSTEM_SCHEMA} AND NOT pg_catalog.has_schema_privilege(l.login, n.oid, 'USAGE') AND f.prokind IN ('f', 'p', 'a', 'w')
      AND pg_catalog.has_function_privilege(l.login, f.oid, 'EXECUTE')`, [logins, tablePrivileges])).rows as Array<Omit<Unreachable, 'oid'> & { oid: string }>
  return rows.map((r) => ({ ...r, oid: Number(r.oid) }))
}

/** Relation kinds with column statistics that pg_catalog.pg_stats shows to a role with SELECT on the column. */
const STATISTICS_RELKINDS = ['r', 'p', 'm', 'f']
/** (g) Paths that never check schema USAGE (shown on PostgreSQL 16 and 17). */
function usageIndependentPath(o: Unreachable): string | null {
  if (o.kind === 'sequence') return 'by OID: nextval, currval, setval and pg_sequence_last_value accept the sequence\'s OID and check only its own privileges, never USAGE on its schema'
  if ((o.kind === 'relation' || o.kind === 'column') && o.privilege === 'SELECT' && STATISTICS_RELKINDS.includes(o.relkind)) {
    return 'pg_catalog.pg_stats shows its column statistics (most common values, histogram bounds) to a role with SELECT on the column, without USAGE on its schema'
  }
  return null
}

/** The access paths (c)–(f) for a set of objects: for each object id, the open paths found (empty: unreachable). */
async function openPaths(client: Queryable, objects: Unreachable[]): Promise<Map<number, string[]>> {
  const result = new Map<number, string[]>()
  const add = (oid: number, path: string) => { const list = result.get(oid) ?? []; if (!list.includes(path)) list.push(path); result.set(oid, list) }
  const relations = [...new Set(objects.filter((o) => o.classid === 'pg_class').map((o) => o.oid))]
  const functions = [...new Set(objects.filter((o) => o.classid === 'pg_proc').map((o) => o.oid))]
  for (const [classid, oids] of [['pg_class', relations], ['pg_proc', functions]] as const) {
    if (!oids.length) continue
    // (c) a DJS object depends on it.
    for (const r of (await client.query(`SELECT DISTINCT d.refobjid::pg_catalog.int8 AS oid FROM pg_catalog.pg_depend d
        WHERE d.refclassid = 'pg_catalog.${classid}'::pg_catalog.regclass AND d.refobjid = ANY ($1::pg_catalog.oid[]) AND ${IN_PUBLIC_DEPENDENT}`, [oids])).rows) {
      add(Number(r.oid), 'a DJS object depends on it (pg_depend)')
    }
  }
  // (d) a DJS function body names it (qualified), or names its schema at all.
  const bodies = (await client.query(`SELECT p.oid::pg_catalog.regprocedure::pg_catalog.text AS fn, pg_catalog.lower(p.prosrc) AS src FROM pg_catalog.pg_proc p
    WHERE p.pronamespace = 'public'::pg_catalog.regnamespace`)).rows as Array<{ fn: string; src: string }>
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  for (const o of objects) {
    const bare = o.classid === 'pg_proc' ? o.name.replace(/\(.*$/, '') : o.name.replace(/\.[^.]*$/, o.kind === 'column' ? '' : '$&')
    const objectName = bare.split('.').pop()!.replace(/"/g, '').toLowerCase()
    const schema = o.schema.toLowerCase()
    const qualified = new RegExp(`\\b"?${escape(schema)}"?\\s*\\.\\s*"?${escape(objectName)}"?\\b`)
    // Its schema named as a qualifier (`auth.` or `"auth".`) or as the exact literal 'auth' (which dynamic SQL could use);
    // not a mere word: error codes such as 'auth-input-invalid' do not name a schema.
    const schemaWord = new RegExp(`(^|[^a-z0-9_-])("?${escape(schema)}"?\\s*\\.|'${escape(schema)}')`)
    for (const b of bodies) {
      if (qualified.test(b.src)) add(o.oid, `the DJS function ${b.fn} names it`)
      else if (schemaWord.test(b.src)) add(o.oid, `the DJS function ${b.fn} names its schema ${o.schema} (possible dynamic SQL)`)
    }
  }
  // (e) implicitly callable functions.
  if (functions.length) {
    for (const r of (await client.query(`
      SELECT f.oid::pg_catalog.int8 AS oid, 'the function of a cast between ' || pg_catalog.format_type(c.castsource, NULL) || ' and ' || pg_catalog.format_type(c.casttarget, NULL) AS path
        FROM pg_catalog.pg_cast c JOIN pg_catalog.pg_proc f ON f.oid = c.castfunc WHERE f.oid = ANY ($1::pg_catalog.oid[])
      UNION ALL SELECT f.oid::pg_catalog.int8, 'the function of a default conversion' FROM pg_catalog.pg_conversion v JOIN pg_catalog.pg_proc f ON f.oid = v.conproc
        WHERE v.condefault AND f.oid = ANY ($1::pg_catalog.oid[])
      UNION ALL SELECT f.oid::pg_catalog.int8, 'an I/O or support function of the type ' || pg_catalog.format_type(t.oid, NULL) FROM pg_catalog.pg_type t
        JOIN pg_catalog.pg_proc f ON f.oid IN (t.typinput, t.typoutput, t.typreceive, t.typsend, t.typmodin, t.typmodout, t.typanalyze)
        WHERE f.oid = ANY ($1::pg_catalog.oid[])
      UNION ALL SELECT f.oid::pg_catalog.int8, 'the function of the operator ' || o.oid::pg_catalog.regoperator::pg_catalog.text FROM pg_catalog.pg_operator o
        JOIN pg_catalog.pg_proc f ON f.oid IN (o.oprcode, o.oprrest, o.oprjoin) JOIN pg_catalog.pg_namespace n ON n.oid = o.oprnamespace
        WHERE f.oid = ANY ($1::pg_catalog.oid[]) AND (n.nspname IN ('pg_catalog', 'public') OR EXISTS (SELECT 1 FROM unnest($2::pg_catalog.text[]) l(login) WHERE pg_catalog.has_schema_privilege(l.login, n.oid, 'USAGE')))
      UNION ALL SELECT f.oid::pg_catalog.int8, 'a support function of the aggregate ' || g.aggfnoid::pg_catalog.regprocedure::pg_catalog.text FROM pg_catalog.pg_aggregate g
        JOIN pg_catalog.pg_proc a ON a.oid = g.aggfnoid JOIN pg_catalog.pg_namespace n ON n.oid = a.pronamespace
        JOIN pg_catalog.pg_proc f ON f.oid IN (g.aggtransfn, g.aggfinalfn, g.aggcombinefn, g.aggserialfn, g.aggdeserialfn, g.aggmtransfn, g.aggminvtransfn, g.aggmfinalfn)
        WHERE f.oid = ANY ($1::pg_catalog.oid[]) AND (n.nspname IN ('pg_catalog', 'public') OR EXISTS (SELECT 1 FROM unnest($2::pg_catalog.text[]) l(login) WHERE pg_catalog.has_schema_privilege(l.login, n.oid, 'USAGE')))`,
    [functions, [...new Set(objects.map((o) => o.login))]])).rows) add(Number(r.oid), r.path as string)
  }
  return result
}

/** Each runtime login's reach beyond the schema-scoped contract, and the unreachable privileges it holds (with their paths validated). */
async function runtimeReach(client: Queryable, logins: readonly string[], version: number): Promise<ProviderCheck[]> {
  const reach: ProviderCheck = { id: 'runtime-reach', kind: 'provider and access paths', summary: '', problems: [], notes: [] }
  const paths: ProviderCheck = { id: 'access-paths', kind: 'provider and access paths', summary: '', problems: [], notes: [] }
  // Large objects (not schema-scoped): none readable or writable; lo_compat_privileges off.
  if ((await client.query("SELECT pg_catalog.current_setting('lo_compat_privileges') AS v")).rows[0].v !== 'off') reach.problems.push('lo_compat_privileges is on: every large object is readable by every role')
  for (const r of (await client.query(`SELECT l.login, m.oid::pg_catalog.int8 AS oid FROM unnest($1::pg_catalog.text[]) l(login) CROSS JOIN pg_catalog.pg_largeobject_metadata m
      WHERE m.lomowner = l.login::pg_catalog.regrole OR EXISTS (SELECT 1 FROM pg_catalog.aclexplode(m.lomacl) a WHERE a.grantee IN (0, l.login::pg_catalog.regrole))`, [logins])).rows) {
    reach.problems.push(`${r.login} can use the large object ${r.oid}`)
  }
  // Foreign-data wrappers, servers and user mappings.
  for (const r of (await client.query(`SELECT l.login, 'foreign-data wrapper ' || w.fdwname AS object FROM unnest($1::pg_catalog.text[]) l(login) CROSS JOIN pg_catalog.pg_foreign_data_wrapper w
      WHERE pg_catalog.has_foreign_data_wrapper_privilege(l.login, w.oid, 'USAGE')
    UNION ALL SELECT l.login, 'foreign server ' || s.srvname FROM unnest($1::pg_catalog.text[]) l(login) CROSS JOIN pg_catalog.pg_foreign_server s
      WHERE pg_catalog.has_server_privilege(l.login, s.oid, 'USAGE')
    UNION ALL SELECT l.login, 'user mapping on ' || u.srvname || ' for ' || coalesce(u.usename::pg_catalog.text, 'PUBLIC') FROM unnest($1::pg_catalog.text[]) l(login) CROSS JOIN pg_catalog.pg_user_mappings u
      WHERE u.umuser IN (0, l.login::pg_catalog.regrole)`, [logins])).rows) reach.problems.push(`${r.login} can use the ${r.object}`)
  // Parameter privileges (PostgreSQL 15 and later): SET or ALTER SYSTEM granted to a login or PUBLIC.
  if (version >= 150000) {
    for (const r of (await client.query(`SELECT l.login, p.parname, a.privilege_type FROM unnest($1::pg_catalog.text[]) l(login) CROSS JOIN pg_catalog.pg_parameter_acl p
        CROSS JOIN LATERAL pg_catalog.aclexplode(p.paracl) a WHERE a.grantee IN (0, l.login::pg_catalog.regrole)`, [logins])).rows) {
      reach.problems.push(`${r.login} holds ${r.privilege_type} on the parameter ${r.parname}`)
    }
  }
  // Tablespaces other than the defaults.
  for (const r of (await client.query(`SELECT l.login, t.spcname FROM unnest($1::pg_catalog.text[]) l(login) CROSS JOIN pg_catalog.pg_tablespace t
      WHERE t.spcname NOT IN ('pg_default', 'pg_global') AND pg_catalog.has_tablespace_privilege(l.login, t.oid, 'CREATE')`, [logins])).rows) {
    reach.problems.push(`${r.login} can create in the tablespace ${r.spcname}`)
  }
  // Other databases of the cluster: reported.
  for (const r of (await client.query(`SELECT l.login, pg_catalog.string_agg(d.datname::pg_catalog.text, ', ' ORDER BY d.datname) AS dbs FROM unnest($1::pg_catalog.text[]) l(login)
      CROSS JOIN pg_catalog.pg_database d WHERE d.datname <> pg_catalog.current_database() AND d.datallowconn AND pg_catalog.has_database_privilege(l.login, d.oid, 'CONNECT')
      GROUP BY l.login ORDER BY l.login`, [logins])).rows) reach.notes.push(`${r.login} may CONNECT to other databases of the cluster: ${r.dbs} (cross-database reach)`)
  reach.summary = 'no large object, foreign-data wrapper, server, user mapping, parameter privilege or extra tablespace reaches a runtime login'

  // Privileges on objects in schemas the login cannot use: definers fail; everything else needs every path closed.
  const unreachable = await captureUnreachable(client, logins, version)
  const open = await openPaths(client, unreachable)
  const pathsOf = (o: Unreachable) => { const independent = usageIndependentPath(o); return [...(independent ? [independent] : []), ...(open.get(o.oid) ?? [])] }
  for (const o of unreachable) {
    if (o.definer) { paths.problems.push(`${o.login} can EXECUTE the SECURITY DEFINER function ${o.name}, outside the profile (an executable definer fails wherever it is)`); continue }
    const found = pathsOf(o)
    if (found.length) paths.problems.push(`${o.login}: ${o.privilege} on ${o.kind} ${o.name} (schema ${o.schema}, no USAGE) is reachable: ${found.join('; ')}`)
  }
  const reported = unreachable.filter((o) => !o.definer && !pathsOf(o).length)
  const bySchema = new Map<string, Unreachable[]>()
  for (const o of reported) bySchema.set(`${o.login} ${o.schema}`, [...(bySchema.get(`${o.login} ${o.schema}`) ?? []), o])
  for (const [key, list] of [...bySchema].sort()) {
    const [login, schema] = key.split(' ')
    paths.notes.push(`${login}: ${list.length} unreachable privileges in schema ${schema} (no USAGE; no membership or ownership; no DJS dependency; named by no DJS function; not implicitly callable; no USAGE-independent path): ${[...new Set(list.map((o) => `${o.privilege} ${o.name}`))].slice(0, 8).join('; ')}${list.length > 8 ? '; …' : ''}`)
  }
  // Event-trigger functions are provider code that runs on DDL by any role, temporary objects included.
  for (const r of (await client.query(`SELECT e.evtname, e.evtfoid::pg_catalog.regprocedure::pg_catalog.text AS fn FROM pg_catalog.pg_event_trigger e ORDER BY 1`)).rows) {
    paths.notes.push(`event trigger ${r.evtname} runs ${r.fn} on DDL by any role (platform-trusted provider code; identity checked by provider-inventory)`)
  }
  paths.summary = `${reported.length} privileges of the runtime logins on objects they cannot use, each with every access path closed (sequences and statistics-bearing SELECT never qualify); no executable definer outside the profile`
  return [reach, paths]
}

type LiveTrigger = { name: string; event: string; owner: string; enabled: string; tags: string[]; function: string; signature: string; function_owner: string; definer: boolean; settings: string[] }
const describeTrigger = (t: LiveTrigger) => `${t.event}, ${t.signature} owned by ${t.function_owner}${t.definer ? ', SECURITY DEFINER' : ''}, trigger owner ${t.owner}, enabled ${t.enabled}`

/**
 * The provider's objects: a local cluster has none but plpgsql in pg_catalog. Any other schema (public and the profile's
 * djs_storage aside), extension, event trigger, publication, foreign-data wrapper or server fails; a publication that
 * covers DJS tables fails with its own reason.
 */
async function providerInventory(client: Queryable): Promise<ProviderCheck> {
  const check: ProviderCheck = { id: 'provider-inventory', kind: 'provider and access paths', summary: '', problems: [], notes: [] }

  const schemas = (await client.query(`SELECT n.nspname AS name, pg_catalog.pg_get_userbyid(n.nspowner)::pg_catalog.text AS owner FROM pg_catalog.pg_namespace n
    WHERE NOT ${SYSTEM_SCHEMA} AND n.nspname NOT IN ('public', 'djs_storage') ORDER BY 1`)).rows as Array<{ name: string; owner: string }>
  for (const s of schemas) check.problems.push(`unexpected schema ${s.name} (owner ${s.owner})`)

  const extensions = (await client.query(`SELECT e.extname AS name, n.nspname AS schema, e.extversion AS version FROM pg_catalog.pg_extension e
    JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace ORDER BY 1`)).rows as Array<{ name: string; schema: string; version: string }>
  for (const e of extensions) {
    if (e.name !== 'plpgsql') check.problems.push(`unexpected extension ${e.name} (schema ${e.schema})`)
    else if (e.schema !== 'pg_catalog') check.problems.push(`extension ${e.name} is in schema ${e.schema}, the baseline says pg_catalog`)
  }
  if (!extensions.some((x) => x.name === 'plpgsql')) check.problems.push('required baseline extension plpgsql is absent (a security-relevant entry of the named target)')

  // An event trigger is described by its own configuration and its function's schema-qualified signature, owner
  // and SECURITY DEFINER flag; never the function's unqualified name alone.
  const triggers = (await client.query(`SELECT e.evtname AS name, e.evtevent AS event, pg_catalog.pg_get_userbyid(e.evtowner)::pg_catalog.text AS owner,
      e.evtenabled::pg_catalog.text AS enabled, coalesce(e.evttags, '{}')::pg_catalog.text[] AS tags, p.proname::pg_catalog.text AS function,
      p.oid::pg_catalog.regprocedure::pg_catalog.text AS signature, pg_catalog.pg_get_userbyid(p.proowner)::pg_catalog.text AS function_owner,
      p.prosecdef AS definer, coalesce(p.proconfig, '{}')::pg_catalog.text[] AS settings
    FROM pg_catalog.pg_event_trigger e JOIN pg_catalog.pg_proc p ON p.oid = e.evtfoid ORDER BY 1`)).rows as LiveTrigger[]
  for (const t of triggers) check.problems.push(`unexpected event trigger ${t.name} (${describeTrigger(t)})`)

  // A publication may cover no DJS table, by ALL TABLES, by explicit membership, through FOR TABLES IN SCHEMA public
  // (pg_publication_namespace) or through a partition tree; pg_publication_tables expands the first three, pg_partition_tree
  // and pg_partition_ancestors the last (publish_via_partition_root lists the root only).
  const publications = (await client.query(`SELECT p.pubname AS name, pg_catalog.pg_get_userbyid(p.pubowner)::pg_catalog.text AS owner, p.puballtables AS all_tables,
      EXISTS (SELECT 1 FROM pg_catalog.pg_publication_namespace pn WHERE pn.pnpubid = p.oid AND pn.pnnspid = 'public'::pg_catalog.regnamespace) AS public_schema,
      (SELECT pg_catalog.string_agg(DISTINCT xc.oid::pg_catalog.regclass::pg_catalog.text, ', ' ORDER BY xc.oid::pg_catalog.regclass::pg_catalog.text)
         FROM pg_catalog.pg_publication_tables t JOIN pg_catalog.pg_namespace tn ON tn.nspname = t.schemaname
           JOIN pg_catalog.pg_class tc ON tc.relnamespace = tn.oid AND tc.relname = t.tablename
           CROSS JOIN LATERAL (SELECT tc.oid AS relid UNION SELECT pt.relid FROM pg_catalog.pg_partition_tree(tc.oid) pt
             UNION SELECT pa.relid FROM pg_catalog.pg_partition_ancestors(tc.oid) pa) x
           JOIN pg_catalog.pg_class xc ON xc.oid = x.relid
         WHERE t.pubname = p.pubname AND xc.relnamespace = 'public'::pg_catalog.regnamespace) AS djs_tables
    FROM pg_catalog.pg_publication p ORDER BY 1`)).rows as Array<{ name: string; owner: string; all_tables: boolean; public_schema: boolean; djs_tables: string | null }>
  for (const p of publications) {
    if (p.all_tables) check.problems.push(`publication ${p.name} publishes ALL TABLES, the DJS tables included`)
    if (p.public_schema) check.problems.push(`publication ${p.name} publishes the tables of schema public (FOR TABLES IN SCHEMA public): every DJS table, present and future`)
    if (p.djs_tables && !p.all_tables && !p.public_schema) check.problems.push(`publication ${p.name} publishes DJS tables (explicitly or through a partition tree): ${p.djs_tables}`)
    check.problems.push(`unexpected publication ${p.name} (owner ${p.owner})`)
  }

  for (const [label, sql] of [
    ['foreign-data wrapper', 'SELECT w.fdwname AS name, pg_catalog.pg_get_userbyid(w.fdwowner)::pg_catalog.text AS owner FROM pg_catalog.pg_foreign_data_wrapper w ORDER BY 1'],
    ['foreign server', 'SELECT s.srvname AS name, pg_catalog.pg_get_userbyid(s.srvowner)::pg_catalog.text AS owner FROM pg_catalog.pg_foreign_server s ORDER BY 1'],
  ] as const) {
    for (const o of (await client.query(sql)).rows as Array<{ name: string; owner: string }>) check.problems.push(`unexpected ${label} ${o.name} (owner ${o.owner})`)
  }
  check.summary = 'no schema but public and the profile\'s djs_storage, no extension but plpgsql, no event trigger, publication or foreign-data object'
  return check
}

/**
 * The API identities, each with every role it can reach: no escalation attribute; no installer or predefined
 * role; no ADMIN OPTION; nothing on DJS objects beyond PUBLIC's; no ownership, no grant option, no CREATE on the database
 * or public; no DJS membership; nothing in djs_storage.
 */
async function apiRoles(client: Queryable, version: number, installer: string): Promise<ProviderCheck> {
  const check: ProviderCheck = { id: 'api-roles', kind: 'provider and access paths', summary: '', problems: [], notes: [] }
  const names = [...API_ROLES]
  const present = (await client.query('SELECT r.rolname AS name FROM pg_catalog.pg_roles r WHERE r.rolname = ANY ($1::pg_catalog.text[]) ORDER BY 1', [names])).rows.map((r) => r.name as string)
  if (!present.length) { check.summary = `no API identity exists in this cluster (${names.join(', ')})`; return check }
  const tablePrivileges = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', ...(version >= 170000 ? ['MAINTAIN'] : [])]
  // Every role an API identity reaches (itself, what it inherits, what it may SET ROLE to, transitively), predefined roles
  // included. MEMBER counts every membership whatever its INHERIT and SET options (a superset: fail closed).
  const reached = (await client.query(`SELECT a.rolname AS api, g.rolname AS role FROM pg_catalog.pg_roles a CROSS JOIN pg_catalog.pg_roles g
    WHERE a.rolname = ANY ($1::pg_catalog.text[]) AND pg_catalog.pg_has_role(a.oid, g.oid, 'MEMBER') ORDER BY 1, 2`, [present])).rows as Array<{ api: string; role: string }>
  const roles = [...new Set(reached.map((r) => r.role))]
  const via = (role: string) => reached.filter((r) => r.role === role).map((r) => (r.api === role ? r.api : `${r.api} → ${role}`)).join(', ')

  // Attributes: no API identity, and no role one reaches, holds any escalation attribute.
  for (const r of (await client.query(`SELECT r.rolname, ${ESCALATION_ATTRIBUTES.map((a) => `r.${a}`).join(', ')} FROM pg_catalog.pg_roles r WHERE r.rolname = ANY ($1::pg_catalog.text[]) ORDER BY 1`, [roles])).rows as Array<{ rolname: string } & Record<(typeof ESCALATION_ATTRIBUTES)[number], boolean>>) {
    for (const a of ESCALATION_ATTRIBUTES) {
      if (!r[a]) continue
      check.problems.push(`${via(r.rolname)} has ${ATTRIBUTE_LABEL[a]} (${present.includes(r.rolname) ? 'an API identity may hold no escalation attribute' : 'no role an API identity reaches may hold it'})`)
    }
  }
  // The installer and predefined roles are outside an API identity's reach.
  for (const role of roles) {
    if (role === installer) check.problems.push(`${via(role)}: an API identity reaches the installer ${installer}, the owner of the database`)
    else if (role.startsWith('pg_')) check.problems.push(`${via(role)}: an API identity reaches the predefined role ${role}`)
  }
  for (const r of (await client.query(`SELECT m.rolname AS member, g.rolname AS role FROM pg_catalog.pg_auth_members am JOIN pg_catalog.pg_roles m ON m.oid = am.member
      JOIN pg_catalog.pg_roles g ON g.oid = am.roleid WHERE am.admin_option AND m.rolname = ANY ($1::pg_catalog.text[]) ORDER BY 1, 2`, [roles])).rows) {
    check.problems.push(`${via(r.member as string)} holds ADMIN OPTION on ${r.role} (it can grant that role)`)
  }
  // DJS objects: nothing beyond PUBLIC's; no CREATE on public or on the database.
  for (const r of (await client.query(`SELECT g.role, c.oid::pg_catalog.regclass::pg_catalog.text AS object, p.priv FROM unnest($1::pg_catalog.text[]) g(role)
      CROSS JOIN pg_catalog.pg_class c CROSS JOIN unnest($2::pg_catalog.text[]) p(priv)
      WHERE c.relnamespace = 'public'::pg_catalog.regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND pg_catalog.has_table_privilege(g.role, c.oid, p.priv) AND NOT pg_catalog.has_table_privilege('public', c.oid, p.priv)
    UNION ALL SELECT g.role, c.oid::pg_catalog.regclass::pg_catalog.text || '.' || a.attname::pg_catalog.text, p.priv FROM unnest($1::pg_catalog.text[]) g(role)
      CROSS JOIN pg_catalog.pg_class c JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) p(priv)
      WHERE c.relnamespace = 'public'::pg_catalog.regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND NOT pg_catalog.has_table_privilege(g.role, c.oid, p.priv)
        AND pg_catalog.has_column_privilege(g.role, c.oid, a.attnum, p.priv) AND NOT pg_catalog.has_column_privilege('public', c.oid, a.attnum, p.priv)
    UNION ALL SELECT g.role, c.oid::pg_catalog.regclass::pg_catalog.text, p.priv FROM unnest($1::pg_catalog.text[]) g(role) CROSS JOIN pg_catalog.pg_class c
      CROSS JOIN unnest(ARRAY['USAGE', 'SELECT', 'UPDATE']) p(priv) WHERE c.relnamespace = 'public'::pg_catalog.regnamespace AND c.relkind = 'S'
        AND pg_catalog.has_sequence_privilege(g.role, c.oid, p.priv) AND NOT pg_catalog.has_sequence_privilege('public', c.oid, p.priv)
    UNION ALL SELECT g.role, f.oid::pg_catalog.regprocedure::pg_catalog.text || CASE WHEN f.prosecdef THEN ' (SECURITY DEFINER)' ELSE '' END, 'EXECUTE'
      FROM unnest($1::pg_catalog.text[]) g(role) CROSS JOIN pg_catalog.pg_proc f WHERE f.pronamespace = 'public'::pg_catalog.regnamespace
        AND pg_catalog.has_function_privilege(g.role, f.oid, 'EXECUTE') AND (f.prosecdef OR NOT pg_catalog.has_function_privilege('public', f.oid, 'EXECUTE'))
    UNION ALL SELECT g.role, 'schema public', 'CREATE' FROM unnest($1::pg_catalog.text[]) g(role) WHERE pg_catalog.has_schema_privilege(g.role, 'public', 'CREATE')
    UNION ALL SELECT g.role, 'the database', 'CREATE' FROM unnest($1::pg_catalog.text[]) g(role)
      WHERE pg_catalog.has_database_privilege(g.role, pg_catalog.current_database(), 'CREATE')`,
  [roles, tablePrivileges])).rows as Array<{ role: string; object: string; priv: string }>) {
    check.problems.push(`${via(r.role)} holds ${r.priv} on ${r.object}, beyond PUBLIC's`)
  }
  // Ownership: the database, schema public, and every relation, function and type of public.
  for (const r of (await client.query(`SELECT 'the database ' || d.datname::pg_catalog.text AS object, pg_catalog.pg_get_userbyid(d.datdba)::pg_catalog.text AS owner FROM pg_catalog.pg_database d
      WHERE d.datname = pg_catalog.current_database()
    UNION ALL SELECT 'schema public', pg_catalog.pg_get_userbyid(n.nspowner)::pg_catalog.text FROM pg_catalog.pg_namespace n WHERE n.nspname = 'public'
    UNION ALL SELECT 'relation ' || c.oid::pg_catalog.regclass::pg_catalog.text, pg_catalog.pg_get_userbyid(c.relowner)::pg_catalog.text FROM pg_catalog.pg_class c
      WHERE c.relnamespace = 'public'::pg_catalog.regnamespace
    UNION ALL SELECT 'function ' || p.oid::pg_catalog.regprocedure::pg_catalog.text, pg_catalog.pg_get_userbyid(p.proowner)::pg_catalog.text FROM pg_catalog.pg_proc p
      WHERE p.pronamespace = 'public'::pg_catalog.regnamespace
    UNION ALL SELECT 'type ' || t.oid::pg_catalog.regtype::pg_catalog.text, pg_catalog.pg_get_userbyid(t.typowner)::pg_catalog.text FROM pg_catalog.pg_type t
      WHERE t.typnamespace = 'public'::pg_catalog.regnamespace AND t.typrelid = 0 AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type e WHERE e.typarray = t.oid)`)).rows as Array<{ object: string; owner: string }>) {
    if (roles.includes(r.owner)) check.problems.push(`${via(r.owner)} owns the ${r.object}`)
  }
  // Grant options (direct or inherited) on DJS objects, on public and on the database.
  for (const r of (await client.query(`SELECT g.role, 'relation ' || c.oid::pg_catalog.regclass::pg_catalog.text AS object, p.priv FROM unnest($1::pg_catalog.text[]) g(role)
      CROSS JOIN pg_catalog.pg_class c CROSS JOIN unnest($2::pg_catalog.text[]) p(priv)
      WHERE c.relnamespace = 'public'::pg_catalog.regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND pg_catalog.has_table_privilege(g.role, c.oid, p.priv || ' WITH GRANT OPTION')
    UNION ALL SELECT g.role, 'column ' || c.oid::pg_catalog.regclass::pg_catalog.text || '.' || a.attname::pg_catalog.text, p.priv FROM unnest($1::pg_catalog.text[]) g(role)
      CROSS JOIN pg_catalog.pg_class c JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) p(priv)
      WHERE c.relnamespace = 'public'::pg_catalog.regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND NOT pg_catalog.has_table_privilege(g.role, c.oid, p.priv || ' WITH GRANT OPTION') AND pg_catalog.has_column_privilege(g.role, c.oid, a.attnum, p.priv || ' WITH GRANT OPTION')
    UNION ALL SELECT g.role, 'sequence ' || c.oid::pg_catalog.regclass::pg_catalog.text, p.priv FROM unnest($1::pg_catalog.text[]) g(role) CROSS JOIN pg_catalog.pg_class c
      CROSS JOIN unnest(ARRAY['USAGE', 'SELECT', 'UPDATE']) p(priv) WHERE c.relnamespace = 'public'::pg_catalog.regnamespace AND c.relkind = 'S'
        AND pg_catalog.has_sequence_privilege(g.role, c.oid, p.priv || ' WITH GRANT OPTION')
    UNION ALL SELECT g.role, 'function ' || f.oid::pg_catalog.regprocedure::pg_catalog.text, 'EXECUTE' FROM unnest($1::pg_catalog.text[]) g(role) CROSS JOIN pg_catalog.pg_proc f
      WHERE f.pronamespace = 'public'::pg_catalog.regnamespace AND pg_catalog.has_function_privilege(g.role, f.oid, 'EXECUTE WITH GRANT OPTION')
    UNION ALL SELECT g.role, 'type ' || t.oid::pg_catalog.regtype::pg_catalog.text, 'USAGE' FROM unnest($1::pg_catalog.text[]) g(role) CROSS JOIN pg_catalog.pg_type t
      WHERE t.typnamespace = 'public'::pg_catalog.regnamespace AND pg_catalog.has_type_privilege(g.role, t.oid, 'USAGE WITH GRANT OPTION')
    UNION ALL SELECT g.role, 'schema public', p.priv FROM unnest($1::pg_catalog.text[]) g(role) CROSS JOIN unnest(ARRAY['USAGE', 'CREATE']) p(priv)
      WHERE pg_catalog.has_schema_privilege(g.role, 'public', p.priv || ' WITH GRANT OPTION')
    UNION ALL SELECT g.role, 'the database', p.priv FROM unnest($1::pg_catalog.text[]) g(role) CROSS JOIN unnest(ARRAY['CONNECT', 'CREATE', 'TEMPORARY']) p(priv)
      WHERE pg_catalog.has_database_privilege(g.role, pg_catalog.current_database(), p.priv || ' WITH GRANT OPTION')`, [roles, tablePrivileges])).rows as Array<{ role: string; object: string; priv: string }>) {
    check.problems.push(`${via(r.role)} may grant ${r.priv} on ${r.object} (grant option)`)
  }
  for (const r of (await client.query(`SELECT m.rolname AS member, g.rolname AS role FROM pg_catalog.pg_auth_members am JOIN pg_catalog.pg_roles m ON m.oid = am.member
      JOIN pg_catalog.pg_roles g ON g.oid = am.roleid WHERE (m.rolname = ANY ($1::pg_catalog.text[]) AND g.rolname = ANY ($2::pg_catalog.text[]))
        OR (g.rolname = ANY ($1::pg_catalog.text[]) AND m.rolname = ANY ($2::pg_catalog.text[]))`, [roles, [...V3_PROFILE_ROLES]])).rows) {
    check.problems.push(`membership between an API identity's reach and a DJS role: ${r.member} is a member of ${r.role}`)
  }
  // Schema djs_storage. None of its objects reaches an API identity: any privilege, ownership or grant
  // option there is a problem.
  if ((await client.query("SELECT pg_catalog.to_regnamespace('djs_storage') IS NOT NULL AS present")).rows[0].present) {
    for (const r of (await client.query(`SELECT g.role, 'schema djs_storage' AS object, p.priv, pg_catalog.has_schema_privilege(g.role, 'djs_storage', p.priv || ' WITH GRANT OPTION') AS grantable
        FROM unnest($1::pg_catalog.text[]) g(role) CROSS JOIN unnest(ARRAY['USAGE', 'CREATE']) p(priv) WHERE pg_catalog.has_schema_privilege(g.role, 'djs_storage', p.priv)
      UNION ALL SELECT g.role, 'relation ' || c.oid::pg_catalog.regclass::pg_catalog.text, p.priv, pg_catalog.has_table_privilege(g.role, c.oid, p.priv || ' WITH GRANT OPTION')
        FROM unnest($1::pg_catalog.text[]) g(role) CROSS JOIN pg_catalog.pg_class c CROSS JOIN unnest($2::pg_catalog.text[]) p(priv)
        WHERE c.relnamespace = 'djs_storage'::pg_catalog.regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND pg_catalog.has_table_privilege(g.role, c.oid, p.priv)
      UNION ALL SELECT g.role, 'column ' || c.oid::pg_catalog.regclass::pg_catalog.text || '.' || a.attname::pg_catalog.text, p.priv, false
        FROM unnest($1::pg_catalog.text[]) g(role) CROSS JOIN pg_catalog.pg_class c JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
          CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) p(priv)
        WHERE c.relnamespace = 'djs_storage'::pg_catalog.regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND NOT pg_catalog.has_table_privilege(g.role, c.oid, p.priv)
          AND pg_catalog.has_column_privilege(g.role, c.oid, a.attnum, p.priv)
      UNION ALL SELECT g.role, 'function ' || f.oid::pg_catalog.regprocedure::pg_catalog.text, 'EXECUTE', pg_catalog.has_function_privilege(g.role, f.oid, 'EXECUTE WITH GRANT OPTION')
        FROM unnest($1::pg_catalog.text[]) g(role) CROSS JOIN pg_catalog.pg_proc f
        WHERE f.pronamespace = 'djs_storage'::pg_catalog.regnamespace AND pg_catalog.has_function_privilege(g.role, f.oid, 'EXECUTE')
      UNION ALL SELECT pg_catalog.pg_get_userbyid(o.owner)::pg_catalog.text, o.object, 'OWNERSHIP', false FROM (
          SELECT n.nspowner AS owner, 'schema djs_storage' AS object FROM pg_catalog.pg_namespace n WHERE n.nspname = 'djs_storage'
          UNION ALL SELECT c.relowner, 'relation ' || c.oid::pg_catalog.regclass::pg_catalog.text FROM pg_catalog.pg_class c WHERE c.relnamespace = 'djs_storage'::pg_catalog.regnamespace
          UNION ALL SELECT f.proowner, 'function ' || f.oid::pg_catalog.regprocedure::pg_catalog.text FROM pg_catalog.pg_proc f WHERE f.pronamespace = 'djs_storage'::pg_catalog.regnamespace) o
        WHERE pg_catalog.pg_get_userbyid(o.owner)::pg_catalog.text = ANY ($1::pg_catalog.text[])`, [roles, tablePrivileges])).rows as Array<{ role: string; object: string; priv: string; grantable: boolean }>) {
      check.problems.push(`${via(r.role)} holds ${r.priv}${r.grantable ? ' WITH GRANT OPTION' : ''} on ${r.object} (the media storage gate grants an API identity nothing)`)
    }
  }
  check.notes.push(`API identities checked with their reach: ${present.map((api) => `${api} → ${reached.filter((r) => r.api === api).map((r) => r.role).join(', ')}`).join('; ')}`)
  check.summary = `${present.length} API identities and the ${roles.length} roles they reach: no escalation attribute, no installer or predefined role, no ADMIN OPTION, nothing on DJS objects beyond PUBLIC's, no ownership, no grant option, no DJS membership; in schema djs_storage nothing`
  return check
}

/** Default privileges: the installer's grant nothing to another role in public or in every schema; no other role has any in public. */
async function defaultPrivileges(client: Queryable, installer: string): Promise<ProviderCheck> {
  const check: ProviderCheck = { id: 'default-privileges', kind: 'provider and access paths', summary: '', problems: [], notes: [] }
  for (const r of (await client.query(`SELECT pg_catalog.pg_get_userbyid(d.defaclrole)::pg_catalog.text AS role, coalesce(n.nspname::pg_catalog.text, '(every schema)') AS schema,
      d.defaclobjtype::pg_catalog.text AS type, pg_catalog.string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee)::pg_catalog.text END || ':' || a.privilege_type, ', ') AS grants
    FROM pg_catalog.pg_default_acl d LEFT JOIN pg_catalog.pg_namespace n ON n.oid = d.defaclnamespace CROSS JOIN LATERAL pg_catalog.aclexplode(d.defaclacl) a
    WHERE a.grantee <> d.defaclrole AND (d.defaclnamespace = 0 OR n.nspname = 'public' OR d.defaclrole = $1::pg_catalog.regrole)
    GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`, [installer])).rows as Array<{ role: string; schema: string; type: string; grants: string }>) {
    const line = `default privileges of ${r.role} in ${r.schema} for type ${r.type} grant ${r.grants}`
    if (r.role === installer && (r.schema === 'public' || r.schema === '(every schema)')) check.problems.push(`${line}: new DJS objects would be granted to other roles`)
    else if (r.role === installer) check.notes.push(`${line} (another schema; DJS objects are created in public only)`)
    else check.problems.push(line)
  }
  check.summary = `the installer's default privileges grant nothing to another role in public or in every schema; no other role has default privileges in public`
  return check
}

/**
 * Schema public holds exactly the DJS inventory (migrations + profile), over the object classes captureObjects lists
 * (database/v3/verify.ts): a provider object there is unexpected. Not inventoried (documented): indexes,
 * constraints, column defaults and the triggers that execute a function of public (they belong to their table; creating
 * one needs the table's owner, a NOLOGIN profile role, or TRIGGER, which no runtime or API identity holds).
 */
async function publicObjects(client: Queryable, expected: { migrations: string[]; profile: string[] }, capture: (client: Queryable) => Promise<string[]>): Promise<ProviderCheck> {
  const check: ProviderCheck = { id: 'public-objects', kind: 'provider and access paths', summary: '', problems: [], notes: [] }
  const wanted = new Set([...expected.migrations, ...expected.profile].filter((line) => !line.startsWith('EXTENSION ')))
  const live = (await capture(client)).filter((line) => !line.startsWith('EXTENSION '))
  const liveSet = new Set(live)
  const unexpected = live.filter((line) => !wanted.has(line))
  const missing = [...wanted].filter((line) => !liveSet.has(line))
  if (unexpected.length) check.problems.push(`unexpected objects in public: ${unexpected.slice(0, 12).join('; ')}${unexpected.length > 12 ? `; … (${unexpected.length - 12} more)` : ''}`)
  if (missing.length) check.problems.push(`missing objects in public: ${missing.slice(0, 12).join('; ')}${missing.length > 12 ? `; … (${missing.length - 12} more)` : ''}`)
  check.summary = `public holds exactly the ${wanted.size} objects of the DJS inventory (relations, routines, types, operators, operator classes and families, collations, conversions, `
    + 'text search objects, statistics objects, casts, policies, row security, rules, triggers executing a non-public function; extensions are checked by provider-inventory)'
  return check
}

export async function providerChecks(client: Queryable, options: {
  installer: string; root: string; logins: readonly string[]
  objects: { migrations: string[]; profile: string[] }; captureObjects: (client: Queryable) => Promise<string[]>
}): Promise<ProviderCheck[]> {
  const version = Number((await client.query("SELECT pg_catalog.current_setting('server_version_num') AS v")).rows[0].v)
  return [
    await providerInventory(client),
    await publicObjects(client, options.objects, options.captureObjects),
    ...(await runtimeReach(client, options.logins, version)),
    await apiRoles(client, version, options.installer),
    await defaultPrivileges(client, options.installer),
  ]
}
