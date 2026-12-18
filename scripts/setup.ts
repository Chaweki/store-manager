// `npm run setup [-- --db-port=<port>]`: the local development database, ready for `npm run dev`. DEVELOPMENT ONLY.
//
// What it does, in order (re-running it is safe: it starts a stopped database and checks everything again):
// 1. the data home (DJS_V3_HOME, or the per-user default of database/v3/credentials.ts), outside the repository, and
//    in it the development settings file `v3-dev.env` (owner-only, written once): the database port, the container's
//    superuser password, the installer's password and the development owner account;
// 2. `docker compose up -d --wait db` (docker-compose.yml): PostgreSQL 17 on 127.0.0.1 only (port 5433 by default),
//    with a named volume; the superuser password comes from the settings file through this process's environment;
// 3. as the superuser, only: the installer login (LOGIN CREATEROLE, not a superuser) and the database it owns;
// 4. as the installer: the migrations, the 22 hash-checked SQL profile files, PUBLIC's TEMPORARY revoked, the runtime
//    logins' passwords (SCRAM verifiers; the plain values in `<database>.runtime.env`, owner-only, written once), the
//    verifier and a sign-in check for each runtime login (database/v3/local.ts installV3Local);
// 5. the development owner account (only when no account exists) and the synthetic catalogue frame (collections and
//    windows; what exists is kept), then the verifier once more.
// It never resets, drops or deletes the database, the volume or the files, and never generates new credentials for an
// existing installation. To start again from nothing: `docker compose down -v` and remove the data home.
// Exit status: 0 ready and verified; 1 failed; 2 refused before any change to the database.
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { Client } from 'pg'

import { V3Refusal, ensurePrivateDirectory, envText, v3Home, writePrivateFile } from '../database/v3/credentials'
import {
  V3InstallFailure, devInstallerUri, devSettingsFile, installV3Local, localTarget, readDevSettings, runtimeCredentialsFile, type DevSettings,
} from '../database/v3/local'
import { formatV3Report, verifyV3Database } from '../database/v3/verify'
import { createFirstOwner } from './bootstrap-owner'
import { scramVerifier } from './scram-verifier'
import { seedCatalog } from './seed-catalog'

const tool = 'setup'
const root = fileURLToPath(new URL('../', import.meta.url))
const COMPOSE_FILE = path.join(root, 'docker-compose.yml')
const CONTAINER = 'store-manager-db'
const VOLUME = 'store-manager-db-data'
const DATABASE = 'djs_v3_dev'
const DEFAULT_PORT = 5433
const ADMIN = 'djs_v3_admin'
const LABEL = 'djs.persistent=v3-dev'
const OWNER_EMAIL = 'owner@store-manager.invalid'
const log = (line: string) => console.log(`${tool}: ${line}`)

function run(command: string, args: string[], options: { env?: NodeJS.ProcessEnv; input?: string; timeout?: number } = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: options.timeout ?? 120_000, env: options.env, input: options.input })
  return { status: result.status, stdout: (result.stdout ?? '').trim(), stderr: (result.stderr ?? '').trim() }
}

function parsePort(argv: string[]): number | undefined {
  let port: number | undefined
  for (const argument of argv) {
    const match = /^--db-port=([0-9]{4,5})$/.exec(argument)
    if (!match) throw new V3Refusal(`Unknown option ${argument} (setup takes only --db-port=<port>)`)
    port = Number(match[1])
  }
  if (port !== undefined && (port < 1024 || port > 65535 || port === 5432)) throw new V3Refusal('--db-port must be a port from 1024 to 65535, other than 5432')
  return port
}

function preconditions(): void {
  let name: string | undefined
  try { name = (JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { name?: string }).name } catch { name = undefined }
  if (name !== 'store-manager') throw new V3Refusal('Run this from the store-manager checkout')
  if (Number(process.versions.node.split('.')[0]) < 24) throw new V3Refusal('Node 24 is required (package.json engines)')
  if (run('docker', ['version', '--format', '{{.Server.Version}}']).status !== 0) throw new V3Refusal('Docker is not running')
  if (run('docker', ['compose', 'version']).status !== 0) throw new V3Refusal('Docker Compose v2 is required (docker compose)')
}

function settingsFor(home: string, port: number | undefined): DevSettings {
  const file = devSettingsFile(home)
  const existing = readDevSettings(home)
  if (existing) {
    if (existing.DJS_V3_DEV_CONTAINER !== CONTAINER || existing.DJS_V3_DEV_VOLUME !== VOLUME || existing.DJS_V3_DEV_DATABASE !== DATABASE) {
      throw new V3Refusal(`${file} names another database (${existing.DJS_V3_DEV_CONTAINER}); set DJS_V3_HOME to a data home of its own`)
    }
    if (port !== undefined && String(port) !== existing.DJS_V3_DEV_DATABASE_PORT) throw new V3Refusal(`the port is fixed in ${file} (${existing.DJS_V3_DEV_DATABASE_PORT}); --db-port applies to the first run only`)
    log(`using ${file}`)
    return existing
  }
  const hex = (bytes: number) => randomBytes(bytes).toString('hex')
  const settings: DevSettings = {
    DJS_V3_DEV_CONTAINER: CONTAINER, DJS_V3_DEV_VOLUME: VOLUME, DJS_V3_DEV_DATABASE_PORT: String(port ?? DEFAULT_PORT), DJS_V3_DEV_DATABASE: DATABASE,
    DJS_V3_DEV_ADMIN_PASSWORD: hex(24), DJS_V3_DEV_INSTALLER: 'djs_v3_installer', DJS_V3_DEV_INSTALLER_PASSWORD: hex(24),
    DJS_OWNER_EMAIL: OWNER_EMAIL, DJS_OWNER_PASSWORD: randomBytes(15).toString('base64url'),
  }
  ensurePrivateDirectory(home)
  writePrivateFile(file, envText([
    'Store Manager: the local development database\'s settings, written once by npm run setup. DEVELOPMENT ONLY.',
    'Never commit, print or reuse these elsewhere. Keep this file: it holds the passwords of the container\'s',
    'superuser, of the installer and of the development owner account.',
  ], settings), 'The development settings file')
  log(`wrote new development settings (owner-only) to ${file}`)
  return settings
}

function containerLabel(): string | null {
  const inspected = run('docker', ['inspect', '--type', 'container', '--format', '{{index .Config.Labels "djs.persistent"}}', CONTAINER])
  return inspected.status === 0 ? inspected.stdout : null
}

/** `docker compose up -d --wait db`, the password and port passed through this call's environment only. */
function startDatabase(s: DevSettings): void {
  const label = containerLabel()
  if (label !== null && `djs.persistent=${label}` !== LABEL) throw new V3Refusal(`a container named ${CONTAINER} exists without the ${LABEL} label; it was left untouched`)
  const env = { ...process.env, STORE_MANAGER_DB_ADMIN_PASSWORD: s.DJS_V3_DEV_ADMIN_PASSWORD, STORE_MANAGER_DB_PORT: s.DJS_V3_DEV_DATABASE_PORT }
  const up = run('docker', ['compose', '-f', COMPOSE_FILE, 'up', '-d', '--wait', 'db'], { env, timeout: 600_000 })
  if (up.status !== 0) {
    throw new V3Refusal(`docker compose up failed (exit ${up.status}): ${up.stderr.split('\n').slice(-3).join(' ')}; if 127.0.0.1:${s.DJS_V3_DEV_DATABASE_PORT} is taken (on Windows, also check netsh interface ipv4 show excludedportrange protocol=tcp), remove ${devSettingsFile(v3Home(process.env, root))} and run npm run setup -- --db-port=<free port>`)
  }
  log(`${CONTAINER} is running (postgres:17-alpine, volume ${VOLUME}, 127.0.0.1:${s.DJS_V3_DEV_DATABASE_PORT})`)
}

/** The superuser's password from the settings, over the container's own socket (a kept volume may hold another one). */
async function syncAdminPassword(s: DevSettings): Promise<void> {
  const sql = `ALTER ROLE ${ADMIN} PASSWORD '${scramVerifier(s.DJS_V3_DEV_ADMIN_PASSWORD)}';\n`
  for (let attempt = 0; attempt < 120; attempt++) {
    if (run('docker', ['exec', '-i', CONTAINER, 'psql', '-q', '-v', 'ON_ERROR_STOP=1', '-U', ADMIN, '-d', 'postgres'], { input: sql }).status === 0) return
    await delay(500)
  }
  throw new V3Refusal('the development database did not start')
}

async function asAdmin<T>(s: DevSettings, work: (client: Client) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const client = new Client({ host: '127.0.0.1', port: Number(s.DJS_V3_DEV_DATABASE_PORT), user: ADMIN, password: s.DJS_V3_DEV_ADMIN_PASSWORD, database: 'postgres', ssl: false, connectionTimeoutMillis: 5000 })
    client.on('error', () => undefined)
    try {
      await client.connect()
    } catch {
      await client.end().catch(() => undefined)
      if (attempt >= 120) throw new V3Refusal('the development database did not accept connections on its port')
      await delay(500)
      continue
    }
    try { return await work(client) } finally { await client.end().catch(() => undefined) }
  }
}

/** The superuser's only work: the installer login and the database it owns (created when missing, checked otherwise). */
async function prepareIdentities(s: DevSettings): Promise<void> {
  await asAdmin(s, async (admin) => {
    const version = Number((await admin.query("SELECT current_setting('server_version_num') AS v")).rows[0].v)
    if (version < 170000 || version >= 180000) throw new V3Refusal(`the development database must be PostgreSQL 17 (server_version_num ${version})`)
    const installer = s.DJS_V3_DEV_INSTALLER
    const role = (await admin.query('SELECT rolsuper, rolcreaterole, rolcanlogin FROM pg_roles WHERE rolname = $1', [installer])).rows[0]
    const verifier = scramVerifier(s.DJS_V3_DEV_INSTALLER_PASSWORD)
    if (!role) {
      await admin.query(`CREATE ROLE ${admin.escapeIdentifier(installer)} LOGIN CREATEROLE NOSUPERUSER NOCREATEDB NOREPLICATION NOBYPASSRLS PASSWORD '${verifier}'`)
      log(`created the installer ${installer} (LOGIN CREATEROLE, not a superuser)`)
    } else {
      if (role.rolsuper || !role.rolcreaterole || !role.rolcanlogin) throw new V3Refusal(`${installer} exists but is not a CREATEROLE, non-superuser login; it was left untouched`)
      await admin.query(`ALTER ROLE ${admin.escapeIdentifier(installer)} PASSWORD '${verifier}'`)
    }
    const database = (await admin.query('SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = $1', [s.DJS_V3_DEV_DATABASE])).rows[0]
    if (!database) {
      await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(s.DJS_V3_DEV_DATABASE)} OWNER ${admin.escapeIdentifier(installer)}`)
      log(`created the database ${s.DJS_V3_DEV_DATABASE}, owned by ${installer}`)
    } else if (database.owner !== installer) {
      throw new V3Refusal(`${s.DJS_V3_DEV_DATABASE} exists but is owned by ${database.owner}, not ${installer}; it was left untouched`)
    }
  })
}

let code = 0
try {
  const port = parsePort(process.argv.slice(2))
  preconditions()
  const home = v3Home(process.env, root)
  const settings = settingsFor(home, port)
  startDatabase(settings)
  await syncAdminPassword(settings)
  await prepareIdentities(settings)
  const target = localTarget(devInstallerUri(settings), settings.DJS_V3_DEV_DATABASE)
  const outcome = await installV3Local(target, { root, home, log })
  const owner = new Client(target.config)
  owner.on('error', () => undefined)
  await owner.connect()
  try {
    const created = await createFirstOwner(owner, settings.DJS_OWNER_EMAIL, settings.DJS_OWNER_PASSWORD)
    log(created ? 'created the development owner account' : 'an account exists; kept as it is')
    const seeded = await seedCatalog(owner)
    log(`synthetic catalogue frame: ${seeded.collections.length} collection(s) and ${seeded.scenes.length} window(s) created; what existed is kept`)
    // The verifier once more, after the owner account: the whole report only when it fails (the install printed it).
    const report = await verifyV3Database(owner, { root, database: target.database })
    const lines = formatV3Report(report)
    for (const line of report.ok ? lines.slice(-1) : lines) log(`final verification: ${line}`)
    if (!report.ok) throw new V3InstallFailure(`${target.database} FAILED the final verification`, report)
  } finally {
    await owner.end().catch(() => undefined)
  }
  log(`ready (${outcome.state === 'installed' ? 'installed now' : 'existing installation kept'}): ${target.database} on 127.0.0.1:${settings.DJS_V3_DEV_DATABASE_PORT}`)
  log(`settings: ${devSettingsFile(home)}; runtime credentials: ${runtimeCredentialsFile(home, target.database)}. Start the Manager with npm run dev.`)
} catch (error) {
  if (error instanceof V3Refusal) {
    console.error(`${tool}: REFUSED: ${error.message}`)
    code = 2
  } else {
    console.error(`${tool}: FAILED: ${error instanceof V3InstallFailure ? error.message : `unexpected error: ${error instanceof Error ? error.message : String(error)}`}`)
    code = 1
  }
}
process.exit(code)
