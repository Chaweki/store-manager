// The V2 operator scripts that open their own pool from databaseProfile() — scripts/bootstrap-owner.ts (run as a script),
// scripts/migrate.ts and scripts/seed.ts — refuse the V3 authority before they read anything
// else or connect: given a V3 configuration they would connect as djs_v3_manager without the Manager's session guard or
// identity policy (src/server/db/pool.ts). V3 databases are installed, upgraded and verified by database/v3 only.
// Node built-ins only and no extensionless import, so that a plain Node script can load this file directly.

/** Why a V2 operator script must not run with this environment, or null when it may. Never names a value. */
export function v2OperatorRefusal(env: Record<string, string | undefined>): string | null {
  if (env.DJS_DATABASE_AUTHORITY !== undefined) return 'DJS_DATABASE_AUTHORITY is set'
  if (env.DJS_DATABASE_PROVIDER !== undefined) return 'DJS_DATABASE_PROVIDER is set'
  const raw = env.DJS_DATABASE_URI
  if (raw) {
    try {
      const uri = new URL(raw)
      // A Supabase pooler user is `<login>.<project ref>`; the login is what PostgreSQL authenticates.
      const login = decodeURIComponent(uri.username).split('.')[0]
      const database = decodeURIComponent(uri.pathname.slice(1))
      if (/^djs_v3_/i.test(login) || /^djs_v3_/i.test(database)) return 'DJS_DATABASE_URI names a V3 login or database'
    } catch { /* not a URI: databaseProfile() refuses it with its own message */ }
  }
  return null
}

/** Exits (code 2) before any connection when `env` is a V3 configuration; returns otherwise. */
export function refuseV3Authority(script: string, env: Record<string, string | undefined> = process.env): void {
  const reason = v2OperatorRefusal(env)
  if (reason === null) return
  process.stderr.write(`${script} is a V2 operator script and refuses the V3 authority (${reason}): nothing was connected or changed. V3 databases are installed and verified by database/v3.\n`)
  process.exit(2)
}
