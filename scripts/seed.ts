// `npm run db:seed` (CI's database setup and the native lanes call it too): the demo collections and scenes.
// The rows Payload's Local API wrote, written without Payload
// (scripts/seed-catalog.ts says which rows and why). Callers and their environment are unchanged.
// - The connection is the profile's (local, test or hosted), as Payload's configuration took it; in test mode the
//   database must be the marked disposable one, as for scripts/migrate.ts.
// - One transaction for the whole seed (src/server/db/transaction.ts: COMMIT checked, rollback on any failure), after
//   the catalog write lock (207209) that native catalog writers take; Payload ran one transaction per call and took no
//   lock. A failure therefore saves nothing, and two runs at once run one after the other.
// - Idempotent: what exists is left as it is.
import { Pool } from 'pg'

import { databaseProfile } from '../src/cms/database-profile'
import { refuseV3Authority } from '../src/cms/v2-operator-guard'
import { assertDisposableTestDatabase } from '../src/cms/test-database'
import { withTransaction } from '../src/server/db/transaction'
import { CATALOG_WRITE_LOCK_SQL } from '../src/server/modules/catalog-writes/shared'
import { NativeOperationError } from '../src/server/security/native-error'
import { seedCatalog, type SeedResult } from './seed-catalog'

refuseV3Authority('scripts/seed.ts') // a V2 script: refused under V3, before anything else
if (process.argv.length > 2) throw new Error('The seed takes no argument')
const profile = databaseProfile()
if (profile.mode === 'test') await assertDisposableTestDatabase()

/** What an operator reads: the seed's own fixed message, or the SQLSTATE and the first line of the server's message. */
function describe(error: unknown): string {
  if (error instanceof NativeOperationError) return `The seed failed${error.sqlState ? ` (SQLSTATE ${error.sqlState})` : ''}`
  if (error instanceof Error && error.message.startsWith('The seed ')) return error.message
  const driver = error as { code?: unknown; message?: unknown } | undefined
  const code = typeof driver?.code === 'string' && /^[0-9A-Z]{5}$/.test(driver.code) ? ` (SQLSTATE ${driver.code})` : ''
  const message = code && typeof driver?.message === 'string' ? `: ${driver.message.split('\n')[0]}` : ''
  return `The seed failed${code}${message}`
}

const pool = new Pool({ ...profile.pool, max: 1 })
// Set inside the transaction: the reason withTransaction's own error does not carry.
const failure: { cause?: string } = {}
let result: SeedResult | null = null
try {
  result = await withTransaction(pool, 'seed.catalog', async (tx) => {
    try {
      await tx.query(CATALOG_WRITE_LOCK_SQL)
      return await seedCatalog(tx)
    } catch (error) {
      failure.cause = describe(error)
      throw error
    }
  })
} catch (error) {
  // withTransaction's error carries only the operation, its category, SQLSTATE and reason, never the driver's text.
  console.error(failure.cause ?? describe(error))
  const unknown = error instanceof NativeOperationError && error.reason === 'outcome-unknown'
  console.error(unknown ? 'The commit outcome is unknown; the seed is safe to run again' : 'Nothing was saved')
} finally {
  await pool.end()
}
if (result === null) process.exit(1)
console.log(`Created ${result.collections.length} collection(s) and ${result.scenes.length} scene(s)`)
console.log('Local CMS scene and collection seed complete (idempotent)')
process.exit(0)
