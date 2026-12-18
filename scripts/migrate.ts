// `npm run migrate` and `npm run migrate:status` (CI's database setup, the fresh-server suites and the native lanes call
// it too). The engine is the native runner
// (src/server/db/migrations.ts) on the same ledger, `payload_migrations`, in place of Payload's (payload/bin.js). The
// profile is local or test on a loopback database only (databaseProfile refuses every other mode, `hosted` included,
// and every hosted setting); then the disposable-database check and the post-migration privilege verification.
import { Client, Pool, type PoolClient } from 'pg'

import { verifyPrivileges } from '../database/v205-local-proof/verify-privileges.mjs'

import { databaseProfile } from '../src/cms/database-profile'
import { refuseV3Authority } from '../src/cms/v2-operator-guard'
import { assertDisposableTestDatabase } from '../src/cms/test-database'
import { migrations } from '../src/migrations'
import { MigrationFailure, MigrationRefusal, migrationStatus, runMigrations } from '../src/server/db/migrations'

refuseV3Authority('scripts/migrate.ts') // a V2 script: refused under V3, before anything else
const command = process.argv[2] === 'status' ? 'status' : 'migrate'
if (process.argv.length > 3 || (process.argv[2] && process.argv[2] !== 'status')) throw new Error('Use migrate or migrate status')
if (process.env.PAYLOAD_DROP_DATABASE === 'true') throw new Error('PAYLOAD_DROP_DATABASE is forbidden')
const profile = databaseProfile()
const verifyProof = process.env.DJS_V205_VERIFY_AFTER_MIGRATION === '1'
if (verifyProof && (profile.mode !== 'test' || process.env.DJS_V205_FRESH_SERVER_VERIFIED !== '1')) throw new Error('Migration verification requires a verified disposable test server')
if (profile.mode === 'test') await assertDisposableTestDatabase()

/**
 * The failure as an operator reads it: the migration, the SQLSTATE and the first line of the server's message, never
 * its detail (the message itself can echo an input literal, as PostgreSQL's do).
 */
function describe(error: unknown): string {
  if (error instanceof MigrationRefusal) return error.message
  const driver = (error instanceof MigrationFailure ? error.cause : error) as { code?: unknown; message?: unknown } | undefined
  const code = typeof driver?.code === 'string' && /^[0-9A-Z]{5}$/.test(driver.code) ? ` (SQLSTATE ${driver.code})` : ''
  if (error instanceof MigrationFailure) {
    const message = typeof driver?.message === 'string' ? `: ${driver.message.split('\n')[0]}` : ''
    return `${error.message}${code}${message}`
  }
  return `The migration run failed${code}`
}

// One connection of the profile's pool.
const pool = new Pool({ ...profile.pool, max: 1 })
let exitCode = 0
try {
  const client: PoolClient = await pool.connect().catch(() => {
    throw new Error('Database connection failed')
  })
  try {
    if (command === 'status') {
      const status = await migrationStatus(client, migrations)
      console.log('Name | Batch | Ran')
      for (const state of status.migrations) console.log(`${state.name} | ${state.batch ?? '-'} | ${state.batch === null ? 'No' : 'Yes'}`)
      // As Payload's status, it lists and refuses nothing; it also names the rows that are not this checkout's.
      for (const other of status.others) console.log(`${other.name ?? '(unreadable)'} | ${other.batch ?? '-'} | not an applied migration of this checkout`)
      if (status.problem !== null) console.log(`migrate would refuse: ${status.problem}`)
    } else {
      await runMigrations(client, migrations, (line) => console.log(line))
    }
  } catch (error) {
    console.error(describe(error))
    exitCode = 1
  } finally {
    client.release()
  }
} finally {
  await pool.end()
}
if (exitCode !== 0) process.exit(exitCode)
if (verifyProof && command === 'migrate') {
  const client = new Client(profile.pool)
  await client.connect()
  try { await verifyPrivileges(client); console.log('PASS disposable post-migration privilege and schema verification') } finally { await client.end() }
}
process.exit(0)
