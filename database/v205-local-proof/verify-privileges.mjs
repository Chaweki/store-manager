import { comparePrivileges } from './privilege-baseline.mjs'
import { verifySchemaSecurity } from './schema-security.mjs'

// Application SECURITY DEFINER functions are refused, except the reviewed ones below: the five trigger-only
// functions of migration 20261113_180000_napi09c_revisions_receipts that advance a product's revision. They run with the
// rights of the product tables' owner, so no writer needs a privilege on the revision table. Each is
// pinned as reviewed on PostgreSQL 16: the sha256 of pg_get_functiondef (the definition the
// catalogue test of that migration also pins), a trigger function, owned by the owner of
// public.jewelry_products, `search_path=pg_catalog, pg_temp`, and no ACL entry for any role but that
// owner (a NULL ACL, the default that lets PUBLIC execute, is refused). The ACL check does not see
// members of the owner role: the privilege comparison below refuses any proof-role membership, and the
// owner's own attributes are an activation blocker. Any other definer, a missing reviewed one, or any change to them is
// refused. Changing this list changes a security boundary: it needs a security review.
export const REVIEWED_DEFINER_SERVER_MAJOR = 16
export const reviewedDefiners = Object.freeze({
  'public.djs_product_revision_from_product_rows()': '056da55233bbafba4bdfe8b5e91431e4c2257ead27b57916db055d1aec7a1fcd',
  'public.djs_product_revision_from_products()': 'dff41f7a4e8afb69e87b3c01949d2144566d11fdffb23a52a96a6c9a2dc664f4',
  'public.djs_product_revision_from_version_rows()': '421553f46b6b3be02829f244dd15e8d5f9ca592bd702ea4efd8aade1d608d2e1',
  'public.djs_product_revision_from_versions()': '6789408718c1e559840cc83b344c19b5bbb3a609128a23b9f07257cd688aaad7',
  'public.djs_product_revision_truncated()': '6020d878c61047b869a492519764cc2e028823f7963d2d21cf742c4cea3f38a5',
})
const REVIEWED_DEFINER_CONFIG = JSON.stringify(['search_path=pg_catalog, pg_temp'])

// Names are built from the schema, the function name and its identity arguments, so they do not
// depend on the session's search_path (regprocedure text does).
const DEFINERS_SQL = `SELECT n.nspname || '.' || p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')' AS name,
  p.prorettype = 'pg_catalog.trigger'::pg_catalog.regtype AS trigger,
  p.proconfig AS config,
  COALESCE(p.proowner = (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = pg_catalog.to_regclass('public.jewelry_products')), false) AS table_owner,
  (p.proacl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_catalog.aclexplode(p.proacl) a WHERE a.grantee <> p.proowner)) AS owner_only,
  pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.pg_get_functiondef(p.oid), 'UTF8')), 'hex') AS sha256
FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname <> 'information_schema' AND p.prosecdef ORDER BY 1`

/** Every way the application SECURITY DEFINER functions differ from the reviewed set, as readable lines; empty when they match. */
export function definerProblems(rows, serverMajor) {
  const problems = []
  const found = new Set()
  for (const row of rows) {
    const name = String(row.name)
    if (!Object.hasOwn(reviewedDefiners, name)) {
      problems.push(`unexpected SECURITY DEFINER: ${name}`)
      continue
    }
    found.add(name)
    const refuse = (why) => problems.push(`reviewed SECURITY DEFINER ${name}: ${why}`)
    if (serverMajor !== REVIEWED_DEFINER_SERVER_MAJOR) refuse(`pinned on PostgreSQL ${REVIEWED_DEFINER_SERVER_MAJOR}, server is ${serverMajor}`)
    if (row.sha256 !== reviewedDefiners[name]) refuse('definition changed')
    if (row.trigger !== true) refuse('not a trigger function')
    if (row.table_owner !== true) refuse('not owned by the owner of public.jewelry_products')
    if (JSON.stringify(row.config ?? null) !== REVIEWED_DEFINER_CONFIG) refuse('search_path is not pg_catalog, pg_temp')
    if (row.owner_only !== true) refuse('EXECUTE held by a role other than its owner')
  }
  for (const name of Object.keys(reviewedDefiners)) if (!found.has(name)) problems.push(`reviewed SECURITY DEFINER missing: ${name}`)
  return problems
}

// Query every non-system schema. has_*_privilege includes PUBLIC and inherited
// authority. Column entries exclude permissions already provided by a table.
export async function verifyPrivileges(db) {
  const roles = await db.query("SELECT rolname FROM pg_roles WHERE rolname IN ('djs_proof_manager', 'djs_proof_storefront') ORDER BY rolname")
  if (roles.rows.map((row) => row.rolname).join(',') !== 'djs_proof_manager,djs_proof_storefront') throw new Error('proof roles missing')
  const server = await db.query("SELECT pg_catalog.current_setting('server_version_num')::int / 10000 AS major")
  const definers = await db.query(DEFINERS_SQL)
  const problems = definerProblems(definers.rows, Number(server.rows[0]?.major))
  if (problems.length) throw new Error(`SECURITY DEFINER refused:\n${problems.join('\n')}`)
  const result = await db.query(`
    WITH roles AS (SELECT * FROM pg_roles WHERE rolname IN ('djs_proof_manager', 'djs_proof_storefront')),
    objects AS (SELECT c.oid, c.relname, c.relkind, n.nspname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname <> 'information_schema'),
    permissions AS (
      SELECT r.rolname, 'table' AS kind, o.nspname || '.' || o.relname AS object, p.privilege
      FROM roles r CROSS JOIN objects o CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) p(privilege)
      WHERE o.relkind IN ('r','p','v','m','f') AND has_table_privilege(r.oid,o.oid,p.privilege)
      UNION ALL
      SELECT r.rolname, 'column', o.nspname || '.' || o.relname || '.' || a.attname, p.privilege
      FROM roles r CROSS JOIN objects o JOIN pg_attribute a ON a.attrelid=o.oid AND a.attnum>0 AND NOT a.attisdropped CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) p(privilege)
      WHERE o.relkind IN ('r','p','v','m','f') AND has_column_privilege(r.oid,o.oid,a.attnum,p.privilege) AND NOT has_table_privilege(r.oid,o.oid,p.privilege)
      UNION ALL
      SELECT r.rolname, 'sequence', o.nspname || '.' || o.relname, p.privilege
      FROM roles r CROSS JOIN objects o CROSS JOIN (VALUES ('USAGE'),('SELECT'),('UPDATE')) p(privilege)
      WHERE o.relkind='S' AND has_sequence_privilege(r.oid,o.oid,p.privilege)
      UNION ALL
      SELECT r.rolname, 'schema', n.nspname, p.privilege FROM roles r CROSS JOIN pg_namespace n CROSS JOIN (VALUES ('USAGE'),('CREATE')) p(privilege)
      WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname <> 'information_schema' AND has_schema_privilege(r.oid,n.oid,p.privilege)
      UNION ALL
      SELECT r.rolname, 'function', n.nspname || '.' || p.oid::regprocedure::text, 'EXECUTE' FROM roles r CROSS JOIN pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname <> 'information_schema' AND has_function_privilege(r.oid,p.oid,'EXECUTE')
      UNION ALL
      SELECT r.rolname, 'grant option', o.nspname || '.' || o.relname, p.privilege
      FROM roles r CROSS JOIN objects o CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) p(privilege)
      WHERE o.relkind IN ('r','p','v','m','f') AND has_table_privilege(r.oid,o.oid,p.privilege || ' WITH GRANT OPTION')
      UNION ALL
      SELECT r.rolname, 'grant option', o.nspname || '.' || o.relname || '.' || a.attname, p.privilege
      FROM roles r CROSS JOIN objects o JOIN pg_attribute a ON a.attrelid=o.oid AND a.attnum>0 AND NOT a.attisdropped CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) p(privilege)
      WHERE o.relkind IN ('r','p','v','m','f') AND has_column_privilege(r.oid,o.oid,a.attnum,p.privilege || ' WITH GRANT OPTION')
      UNION ALL
      SELECT r.rolname, 'grant option', o.nspname || '.' || o.relname, p.privilege
      FROM roles r CROSS JOIN objects o CROSS JOIN (VALUES ('USAGE'),('SELECT'),('UPDATE')) p(privilege)
      WHERE o.relkind='S' AND has_sequence_privilege(r.oid,o.oid,p.privilege || ' WITH GRANT OPTION')
      UNION ALL
      SELECT r.rolname, 'grant option', n.nspname, p.privilege FROM roles r CROSS JOIN pg_namespace n CROSS JOIN (VALUES ('USAGE'),('CREATE')) p(privilege)
      WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname <> 'information_schema' AND has_schema_privilege(r.oid,n.oid,p.privilege || ' WITH GRANT OPTION')
      UNION ALL
      SELECT r.rolname, 'grant option', n.nspname || '.' || p.oid::regprocedure::text, 'EXECUTE' FROM roles r CROSS JOIN pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname <> 'information_schema' AND has_function_privilege(r.oid,p.oid,'EXECUTE WITH GRANT OPTION')
      UNION ALL
      SELECT r.rolname, 'membership', parent.rolname, 'MEMBER' FROM roles r JOIN pg_auth_members m ON m.member=r.oid JOIN pg_roles parent ON parent.oid=m.roleid
      UNION ALL
      SELECT r.rolname, 'role', r.rolname, flag.name FROM roles r CROSS JOIN LATERAL (VALUES ('SUPERUSER',r.rolsuper),('CREATEDB',r.rolcreatedb),('CREATEROLE',r.rolcreaterole),('REPLICATION',r.rolreplication),('BYPASSRLS',r.rolbypassrls),('INHERIT',r.rolinherit),('NOLOGIN',NOT r.rolcanlogin)) flag(name,enabled) WHERE flag.enabled
      UNION ALL
      SELECT r.rolname, 'owner', o.nspname || '.' || o.relname, 'OWNER' FROM roles r JOIN pg_class c ON c.relowner=r.oid JOIN objects o ON o.oid=c.oid
      UNION ALL
      SELECT r.rolname, 'owner', n.nspname, 'SCHEMA' FROM roles r JOIN pg_namespace n ON n.nspowner=r.oid
      UNION ALL
      SELECT r.rolname, 'owner', n.nspname || '.' || p.oid::regprocedure::text, 'FUNCTION' FROM roles r JOIN pg_proc p ON p.proowner=r.oid JOIN pg_namespace n ON n.oid=p.pronamespace
    ) SELECT rolname || '|' || kind || '|' || object || '|' || privilege AS entry FROM permissions ORDER BY 1`)
  const differences = comparePrivileges(result.rows.map((row) => row.entry))
  if (differences.length) throw new Error(`privilege drift:\n${differences.join('\n')}`)
  await verifySchemaSecurity(db)
}
