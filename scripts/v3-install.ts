// `node --import tsx scripts/v3-install.ts --confirm-database=<name>`: installs the V3 profile on a LOCAL PostgreSQL 16/17
// database and verifies it (database/v3/local.ts has the rules). Run as the installer, a CREATEROLE login that is not a
// superuser and owns the database, given as DJS_V3_INSTALLER_DATABASE_URI (never on the command line); for the database
// of `npm run setup`, the URI comes from its settings file when that variable is unset.
//
// Exit status: 0 installed (or already installed) and verified; 1 failed after the installation began, or the
// verification or a runtime sign-in failed; 2 refused before any change. No credential is ever printed.
import { fileURLToPath } from 'node:url'

import { V3Refusal, v3Home } from '../database/v3/credentials'
import { V3InstallFailure, installV3Local, installerUri, localTarget, runtimeCredentialsFile } from '../database/v3/local'
import { OperatorRefusal, parseOptions } from './native-admin'

const tool = 'v3:install'
const root = fileURLToPath(new URL('../', import.meta.url))
const log = (line: string) => console.log(`${tool}: ${line}`)

let code = 0
try {
  const options = parseOptions(process.argv.slice(2), ['confirm-database'])
  const confirm = options.get('confirm-database')
  const home = v3Home(process.env, root)
  const target = localTarget(installerUri(process.env, home, confirm), confirm)
  const outcome = await installV3Local(target, { root, home, log })
  log(outcome.state === 'installed'
    ? `installed and verified ${target.database}; runtime credentials in ${runtimeCredentialsFile(home, target.database)}`
    : `${target.database} was already installed; verified again, nothing changed`)
} catch (error) {
  if (error instanceof V3Refusal || error instanceof OperatorRefusal) {
    console.error(`${tool}: REFUSED: ${error.message} (nothing was changed)`)
    code = 2
  } else {
    console.error(`${tool}: FAILED: ${error instanceof V3InstallFailure ? error.message : `unexpected error: ${error instanceof Error ? error.message : String(error)}`}`)
    code = 1
  }
}
process.exit(code)
