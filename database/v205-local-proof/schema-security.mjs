import { readFile } from 'node:fs/promises'

// Snapshot every application FK, trigger and attached function, including
// disabled triggers and validation state. The checked-in snapshot comes from
// the ten pinned migrations on a fresh PostgreSQL 16 disposable database.
export async function schemaSecurityEntries(db) {
  const result = await db.query(`
    SELECT 'foreign key|' || n.nspname || '.' || c.relname || '|' || k.conname || '|' || pg_get_constraintdef(k.oid, true) || '|validated=' || k.convalidated::text AS entry
    FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE k.contype='f' AND n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname <> 'information_schema'
    UNION ALL
    SELECT 'trigger|' || n.nspname || '.' || c.relname || '|' || t.tgname || '|' || pg_get_triggerdef(t.oid, true) || '|enabled=' || t.tgenabled::text || '|' || pg_get_functiondef(t.tgfoid)
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE NOT t.tgisinternal AND n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname <> 'information_schema'
    UNION ALL
    SELECT 'function|' || n.nspname || '|' || p.oid::regprocedure::text || '|' || pg_get_functiondef(p.oid)
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE p.prokind IN ('f','p') AND n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname <> 'information_schema'
    ORDER BY 1`)
  return result.rows.map((row) => row.entry)
}

export async function verifySchemaSecurity(db) {
  const baseline = JSON.parse(await readFile(new URL('./schema-security-baseline.json', import.meta.url), 'utf8'))
  if (!Array.isArray(baseline) || !baseline.length || baseline.some((entry) => typeof entry !== 'string')) throw new Error('schema-security baseline invalid')
  const actual = await schemaSecurityEntries(db)
  const expected = new Set(baseline)
  const found = new Set(actual)
  const differences = [
    ...actual.filter((entry) => !expected.has(entry)).map((entry) => `unexpected: ${entry}`),
    ...baseline.filter((entry) => !found.has(entry)).map((entry) => `missing: ${entry}`),
  ]
  if (differences.length) throw new Error(`schema-security drift:\n${differences.join('\n')}`)
}
