// The media storage gate's verifier check (profile files 17 and 18): schema djs_storage, its table, policy and three
// functions, every direct grant to djs_v3_media_gate, and no runtime login reaching it. Called by verifyV3Database inside
// its REPEATABLE READ, READ ONLY transaction (search_path pg_catalog, pg_temp).
//
// The gate decides which stored objects each storage identity may read or delete. Photos are stored on the local disk in
// this repository (src/cms/media-storage.ts), so no identity is mapped; the gate is installed and verified all the same,
// because the later profile files and the contract depend on it.
import type { Client } from 'pg'

type Queryable = Pick<Client, 'query'>
const normalized = (text: string | null) => (text === null ? null : text.replace(/\s+/g, ' ').trim())

export type StorageCheck = { id: string; kind: 'database privileges'; summary: string; problems: string[]; notes: string[] }
export const GATE_ROLE = 'djs_v3_media_gate'
/** Files 17 (manager_may_access, storefront_may_read) and 18 (manager_may_delete, the DELETE policy's function). */
export const GATE_FUNCTIONS = ['djs_storage.manager_may_access()', 'djs_storage.manager_may_delete(text)', 'djs_storage.storefront_may_read(text)'] as const

/** The media storage gate (profile files 17 and 18). Never throws for a failed check. */
export async function storageChecks(client: Queryable, options: { installer: string }): Promise<StorageCheck[]> {
  return [await gateCheck(client, options.installer)]
}

async function gateCheck(client: Queryable, installer: string): Promise<StorageCheck> {
  const check: StorageCheck = { id: 'media-storage-gate', kind: 'database privileges', summary: '', problems: [], notes: [] }
  const schema = (await client.query("SELECT pg_catalog.pg_get_userbyid(n.nspowner)::pg_catalog.text AS owner FROM pg_catalog.pg_namespace n WHERE n.nspname = 'djs_storage'")).rows[0] as { owner: string } | undefined
  if (!schema) {
    check.problems.push('schema djs_storage does not exist (profile file 17)')
    check.summary = 'schema djs_storage is missing'
    return check
  }
  if (!(await client.query('SELECT pg_catalog.to_regrole($1) IS NOT NULL AS present', [GATE_ROLE])).rows[0].present) {
    check.problems.push(`the role ${GATE_ROLE} does not exist (profile file 17)`)
    check.summary = `the role ${GATE_ROLE} is missing`
    return check
  }
  if (schema.owner !== installer) check.problems.push(`schema djs_storage is owned by ${schema.owner}, expected the installer ${installer}`)
  // Every access-list entry of the schema, its relations, columns and functions, except the owner's own.
  const entries = (await client.query(`SELECT 'SCHEMA djs_storage' AS object, n.nspowner AS owner, a.grantee, a.privilege_type AS privilege, a.is_grantable AS grantable
      FROM pg_catalog.pg_namespace n CROSS JOIN LATERAL pg_catalog.aclexplode(n.nspacl) a WHERE n.nspname = 'djs_storage'
    UNION ALL SELECT 'TABLE ' || c.oid::pg_catalog.regclass::pg_catalog.text, c.relowner, a.grantee, a.privilege_type, a.is_grantable
      FROM pg_catalog.pg_class c CROSS JOIN LATERAL pg_catalog.aclexplode(c.relacl) a WHERE c.relnamespace = 'djs_storage'::pg_catalog.regnamespace
    UNION ALL SELECT 'COLUMN ' || c.oid::pg_catalog.regclass::pg_catalog.text || '.' || t.attname::pg_catalog.text, c.relowner, a.grantee, a.privilege_type, a.is_grantable
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_attribute t ON t.attrelid = c.oid AND t.attnum > 0 AND NOT t.attisdropped CROSS JOIN LATERAL pg_catalog.aclexplode(t.attacl) a
      WHERE c.relnamespace = 'djs_storage'::pg_catalog.regnamespace
    UNION ALL SELECT 'FUNCTION ' || p.oid::pg_catalog.regprocedure::pg_catalog.text, p.proowner, a.grantee, a.privilege_type, a.is_grantable
      FROM pg_catalog.pg_proc p CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a WHERE p.pronamespace = 'djs_storage'::pg_catalog.regnamespace`)).rows as Array<{ object: string; owner: number; grantee: number; privilege: string; grantable: boolean }>
  const roleNames = new Map(((await client.query('SELECT r.oid, r.rolname::pg_catalog.text AS name FROM pg_catalog.pg_roles r')).rows as Array<{ oid: number; name: string }>).map((r) => [Number(r.oid), r.name]))
  const allowed = new Set([
    `SCHEMA djs_storage USAGE ${GATE_ROLE}`, `TABLE djs_storage.media_identities SELECT ${GATE_ROLE}`,
  ])
  for (const e of entries) {
    if (Number(e.grantee) === Number(e.owner)) continue
    const grantee = Number(e.grantee) === 0 ? 'PUBLIC' : roleNames.get(Number(e.grantee)) ?? String(e.grantee)
    const line = `${e.object} ${e.privilege} ${grantee}`
    if (!allowed.has(line) || e.grantable) check.problems.push(`${e.object}: ${e.privilege}${e.grantable ? ' WITH GRANT OPTION' : ''} granted to ${grantee}${allowed.has(line) ? '' : ' (not part of the media storage gate)'}`)
  }
  for (const line of [`SCHEMA djs_storage USAGE ${GATE_ROLE}`, `TABLE djs_storage.media_identities SELECT ${GATE_ROLE}`]) {
    if (!entries.some((e) => `${e.object} ${e.privilege} ${roleNames.get(Number(e.grantee))}` === line)) check.problems.push(`missing grant: ${line}`)
  }
  // The relations and functions of the schema, their owners, the table's row level security and policy.
  const relations = (await client.query(`SELECT c.oid::pg_catalog.regclass::pg_catalog.text AS name, c.relkind::pg_catalog.text AS kind, pg_catalog.pg_get_userbyid(c.relowner)::pg_catalog.text AS owner,
      c.relrowsecurity AS rls FROM pg_catalog.pg_class c WHERE c.relnamespace = 'djs_storage'::pg_catalog.regnamespace AND c.relkind <> 'i' ORDER BY 1`)).rows as Array<{ name: string; kind: string; owner: string; rls: boolean }>
  if (relations.length !== 1 || relations[0].name !== 'djs_storage.media_identities' || relations[0].kind !== 'r') {
    check.problems.push(`schema djs_storage holds [${relations.map((r) => `${r.name} (${r.kind})`).join(', ')}], expected exactly the table djs_storage.media_identities`)
  }
  for (const r of relations) {
    if (r.owner !== installer) check.problems.push(`${r.name} is owned by ${r.owner}, expected the installer ${installer}`)
    if (r.name === 'djs_storage.media_identities' && !r.rls) check.problems.push('row level security is disabled on djs_storage.media_identities')
  }
  const policies = (await client.query(`SELECT p.polname::pg_catalog.text AS name, p.polcmd::pg_catalog.text AS command, p.polpermissive AS permissive,
      ARRAY(SELECT pg_catalog.pg_get_userbyid(r)::pg_catalog.text FROM unnest(p.polroles) r ORDER BY 1) AS roles,
      pg_catalog.pg_get_expr(p.polqual, p.polrelid) AS using, pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid) AS check
    FROM pg_catalog.pg_policy p JOIN pg_catalog.pg_class c ON c.oid = p.polrelid WHERE c.relnamespace = 'djs_storage'::pg_catalog.regnamespace`)).rows as Array<{ name: string; command: string; permissive: boolean; roles: string[]; using: string | null; check: string | null }>
  if (policies.length !== 1 || policies[0].name !== 'media_identities_gate_read' || policies[0].command !== 'r' || !policies[0].permissive
    || policies[0].roles.join(',') !== GATE_ROLE || normalized(policies[0].using) !== 'true' || policies[0].check !== null) {
    check.problems.push(`the policies of schema djs_storage are not exactly media_identities_gate_read (SELECT for ${GATE_ROLE}, USING true): ${JSON.stringify(policies)}`)
  }
  const functions = (await client.query(`SELECT p.oid::pg_catalog.regprocedure::pg_catalog.text AS signature FROM pg_catalog.pg_proc p
    WHERE p.pronamespace = 'djs_storage'::pg_catalog.regnamespace ORDER BY 1`)).rows.map((r) => r.signature as string)
  if (functions.join(',') !== [...GATE_FUNCTIONS].sort().join(',')) check.problems.push(`schema djs_storage holds the functions [${functions.join(', ')}], expected exactly [${GATE_FUNCTIONS.join(', ')}]`)
  // What the gate owns, and every direct grant to it anywhere in this database.
  const owned = (await client.query(`SELECT 'relation ' || c.oid::pg_catalog.regclass::pg_catalog.text AS object FROM pg_catalog.pg_class c WHERE c.relowner = $1::pg_catalog.regrole
    UNION ALL SELECT 'function ' || p.oid::pg_catalog.regprocedure::pg_catalog.text FROM pg_catalog.pg_proc p WHERE p.proowner = $1::pg_catalog.regrole
    UNION ALL SELECT 'schema ' || n.nspname::pg_catalog.text FROM pg_catalog.pg_namespace n WHERE n.nspowner = $1::pg_catalog.regrole
    UNION ALL SELECT 'type ' || t.oid::pg_catalog.regtype::pg_catalog.text FROM pg_catalog.pg_type t WHERE t.typowner = $1::pg_catalog.regrole`, [GATE_ROLE])).rows.map((r) => r.object as string).sort()
  if (owned.join(',') !== GATE_FUNCTIONS.map((f) => `function ${f}`).sort().join(',')) check.problems.push(`${GATE_ROLE} owns [${owned.join(', ')}], expected exactly its ${GATE_FUNCTIONS.length} functions`)
  const grants = (await client.query(`SELECT 'DATABASE' AS object, a.privilege_type AS privilege FROM pg_catalog.pg_database d CROSS JOIN LATERAL pg_catalog.aclexplode(d.datacl) a
      WHERE d.datname = pg_catalog.current_database() AND a.grantee = $1::pg_catalog.regrole
    UNION ALL SELECT 'SCHEMA ' || n.nspname::pg_catalog.text, a.privilege_type FROM pg_catalog.pg_namespace n CROSS JOIN LATERAL pg_catalog.aclexplode(n.nspacl) a WHERE a.grantee = $1::pg_catalog.regrole AND n.nspowner <> a.grantee
    UNION ALL SELECT 'TABLE ' || c.oid::pg_catalog.regclass::pg_catalog.text, a.privilege_type FROM pg_catalog.pg_class c CROSS JOIN LATERAL pg_catalog.aclexplode(c.relacl) a WHERE a.grantee = $1::pg_catalog.regrole AND c.relowner <> a.grantee
    UNION ALL SELECT 'COLUMN ' || c.oid::pg_catalog.regclass::pg_catalog.text || '.' || t.attname::pg_catalog.text, a.privilege_type FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_attribute t ON t.attrelid = c.oid AND t.attnum > 0 AND NOT t.attisdropped CROSS JOIN LATERAL pg_catalog.aclexplode(t.attacl) a WHERE a.grantee = $1::pg_catalog.regrole
    UNION ALL SELECT 'FUNCTION ' || p.oid::pg_catalog.regprocedure::pg_catalog.text, a.privilege_type FROM pg_catalog.pg_proc p CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) a WHERE a.grantee = $1::pg_catalog.regrole AND p.proowner <> a.grantee
    UNION ALL SELECT 'TYPE ' || t.oid::pg_catalog.regtype::pg_catalog.text, a.privilege_type FROM pg_catalog.pg_type t CROSS JOIN LATERAL pg_catalog.aclexplode(t.typacl) a WHERE a.grantee = $1::pg_catalog.regrole AND t.typowner <> a.grantee
    UNION ALL SELECT 'LANGUAGE ' || l.lanname::pg_catalog.text, a.privilege_type FROM pg_catalog.pg_language l CROSS JOIN LATERAL pg_catalog.aclexplode(l.lanacl) a WHERE a.grantee = $1::pg_catalog.regrole
    UNION ALL SELECT 'DEFAULT PRIVILEGES', a.privilege_type FROM pg_catalog.pg_default_acl d CROSS JOIN LATERAL pg_catalog.aclexplode(d.defaclacl) a WHERE a.grantee = $1::pg_catalog.regrole`, [GATE_ROLE])).rows.map((r) => `${r.object as string} ${r.privilege as string}`).sort()
  const expectedGrants = ['COLUMN public.djs_v3_storefront_media.filename SELECT', 'COLUMN public.jewelry_media.filename SELECT', 'SCHEMA djs_storage USAGE', 'TABLE djs_storage.media_identities SELECT']
  if (grants.join(',') !== expectedGrants.join(',')) check.problems.push(`${GATE_ROLE}'s direct grants are [${grants.join('; ')}], expected exactly [${expectedGrants.join('; ')}]`)
  // No runtime login reaches the schema or its functions.
  for (const r of (await client.query(`SELECT l.login, x.what FROM unnest(ARRAY['djs_v3_manager', 'djs_v3_storefront']) l(login)
      CROSS JOIN LATERAL (SELECT 'USAGE on schema djs_storage' AS what WHERE pg_catalog.has_schema_privilege(l.login, 'djs_storage', 'USAGE')
        UNION ALL SELECT 'EXECUTE on ' || p.oid::pg_catalog.regprocedure::pg_catalog.text FROM pg_catalog.pg_proc p
          WHERE p.pronamespace = 'djs_storage'::pg_catalog.regnamespace AND pg_catalog.has_function_privilege(l.login, p.oid, 'EXECUTE')) x`)).rows as Array<{ login: string; what: string }>) {
    check.problems.push(`${r.login} holds ${r.what}`)
  }
  const identities = (await client.query("SELECT i.kind, pg_catalog.count(*) FILTER (WHERE i.disabled_at IS NULL)::int AS enabled, pg_catalog.count(*)::int AS total FROM djs_storage.media_identities i GROUP BY 1 ORDER BY 1")).rows as Array<{ kind: string; enabled: number; total: number }>
  check.notes.push(`storage identities: ${identities.map((i) => `${i.kind} ${i.enabled} enabled of ${i.total}`).join(', ') || 'none mapped'}`)
  check.summary = `schema djs_storage (owner ${installer}): exactly djs_storage.media_identities (row level security, one policy for ${GATE_ROLE}) and the ${GATE_FUNCTIONS.length} ${GATE_ROLE} functions; ${GATE_ROLE} holds exactly USAGE on the schema, SELECT on the table and SELECT on filename of public.djs_v3_storefront_media and of public.jewelry_media; no runtime login reaches the schema`
  return check
}
