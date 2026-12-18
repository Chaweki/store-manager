// `npm run db:verify -- --confirm-database=<name>`: the read-only V3 verifier (database/v3/verify.ts) on
// a LOCAL database, as its installer (DJS_V3_INSTALLER_DATABASE_URI; for the database of `npm run setup`, its
// settings file when that variable is unset). It changes nothing.
//
// Exit status: 0 every check passed; 1 a check failed; 2 refused (arguments, a non-loopback target, no connection).
import { fileURLToPath } from 'node:url'

import { Client } from 'pg'

import { V3Refusal, v3Home } from '../database/v3/credentials'
import { installerUri, localTarget } from '../database/v3/local'
import { formatV3Report, verifyV3Database } from '../database/v3/verify'
import { OperatorRefusal, parseOptions } from './native-admin'

const tool = 'v3:verify'
const root = fileURLToPath(new URL('../', import.meta.url))

let code = 0
try {
  const options = parseOptions(process.argv.slice(2), ['confirm-database'])
  const confirm = options.get('confirm-database')
  const target = localTarget(installerUri(process.env, v3Home(process.env, root), confirm), confirm)
  const client = new Client(target.config)
  client.on('error', () => undefined)
  try { await client.connect() } catch { throw new V3Refusal(`the connection to ${target.database} as ${String(target.config.user)} failed`) }
  try {
    const report = await verifyV3Database(client, { root, database: target.database })
    for (const line of formatV3Report(report)) console.log(`${tool}: ${line}`)
    code = report.ok ? 0 : 1
  } finally {
    await client.end().catch(() => undefined)
  }
} catch (error) {
  if (error instanceof V3Refusal || error instanceof OperatorRefusal) {
    console.error(`${tool}: REFUSED: ${error.message}`)
    code = 2
  } else {
    console.error(`${tool}: FAILED: unexpected error: ${error instanceof Error ? error.message : String(error)}`)
    code = 1
  }
}
process.exit(code)
