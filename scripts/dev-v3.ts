// `npm run dev`: the existing Store Manager (next dev, http://127.0.0.1:3430) on the persistent V3 development
// database of `npm run setup`. DEVELOPMENT ONLY: nothing here is a hosted or production procedure.
//
// What it does, in order, and refuses (exit 2) before starting anything when a step fails:
// 1. the V3 data home and the development database's settings (database/v3/credentials.ts, database/v3/local.ts), written
//    by `npm run setup`; the container must be running, with its djs.persistent=v3-dev label;
// 2. as the installer, read-only: the target's state (inspectTarget: an installed V3 profile, no pending migration, no
//    unexpected object), the runtime credentials file bound to this database, host, port and cluster
//    (readRuntimeCredentials), and the whole V3 verifier (verifyV3Database), which must pass;
// 3. the session signing secret: a new owner-only file `<database>.manager.env` in the data home, written once and never
//    rotated by this tool;
// 4. then `next dev` as the Manager identity, with DJS_DATABASE_AUTHORITY=v3 and the djs_v3_manager login only: no
//    installer, superuser or storefront credential, and none of the V2 writer, issuer or generation settings (the
//    Manager's start-up refuses them under V3: src/cms/manager-startup.ts), and it reaches its database before it serves;
// 5. readiness: announced only when the login page renders AND the running Manager answers a
//    sign-in probe for an address without an account with 401, which needs its database as djs_v3_manager; any other
//    answer (an unavailable database, refused credentials, an incompatible database) stops it, exit 2.
// Photos go to `media` in the V3 data home. It never resets, drops or changes the database. The Manager's environment
// and the readiness rule are shared with the V3 browser lane (scripts/v3-manager-process.ts).
//
// `npm run dev:catalogue` (this file with --storefront): steps 1 and 2 unchanged, then the existing storefront
// instead of the Manager, on http://127.0.0.1:3431, as djs_v3_storefront only (DJS_DATABASE_AUTHORITY=v3, local mode; no
// Manager secret, owner password, installer or superuser setting), reading the Manager's photos from `media`. With
// --production it runs the package's own `npm run build` (the storefront identity, .next-storefront), then `npm start`
// (scripts/start.mjs: the start-up preflight, then `next start`); without it, `next dev`. Ready only when /fr and /ar answer
// 200, which needs the catalogue read as djs_v3_storefront (scripts/v3-storefront-process.ts); it then reports how many
// connections that login holds. It writes nothing to the database.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { connect } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { Client } from 'pg'

import { V3Refusal, envText, readPrivateEnvFile, v3Home, writePrivateFile } from '../database/v3/credentials'
import { devInstallerUri, inspectTarget, localTarget, readDevSettings, readRuntimeCredentials } from '../database/v3/local'
import { formatV3Report, verifyV3Database } from '../database/v3/verify'
import { NEXT_BIN, PROBE_EMAIL, v3ManagerEnvironment, waitForV3Manager } from './v3-manager-process'
import { STOREFRONT_CONNECTIONS_SQL, STOREFRONT_ENV_FILES, npmCli, storefrontCommand, v3StorefrontEnvironment, waitForV3Storefront } from './v3-storefront-process'

/**
 * What this launcher starts: the Manager (`npm run dev`, or `npm run start:manager` for a production build), or the
 * catalogue (`npm run dev:catalogue`, or `npm run start:catalogue`). A production build is built with `npm run build`
 * and served by `npm start` (scripts/start.mjs: its preflight, then `next start` on 127.0.0.1).
 */
type Target = { readonly kind: 'manager' | 'storefront'; readonly production: boolean }
function parseTarget(argv: string[]): Target {
  if (argv.length === 0) return { kind: 'manager', production: false }
  if (argv[0] === '--production' && argv.length === 1) return { kind: 'manager', production: true }
  if (argv[0] === '--storefront' && argv.length === 1) return { kind: 'storefront', production: false }
  if (argv[0] === '--storefront' && argv[1] === '--production' && argv.length === 2) return { kind: 'storefront', production: true }
  throw new V3Refusal('npm run dev and npm run dev:catalogue take no option; use npm run start:manager or npm run start:catalogue for a production build')
}
const target: Target = (() => { try { return parseTarget(process.argv.slice(2)) } catch { return { kind: 'manager', production: false } } })()
const tool = `${target.production ? 'start' : 'dev'}${target.kind === 'storefront' ? ':catalogue' : target.production ? ':manager' : ''}`
const root = fileURLToPath(new URL('../', import.meta.url))
const PORT = target.kind === 'storefront' ? 3431 : 3430
const BASE = `http://127.0.0.1:${PORT}`
const ORIGINS = `${BASE},http://localhost:${PORT}`
const LABEL = 'djs.persistent=v3-dev'
const log = (line: string) => console.log(`${tool}: ${line}`)

function preconditions(): void {
  let name: string | undefined
  try { name = (JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { name?: string }).name } catch { name = undefined }
  if (name !== 'store-manager') throw new V3Refusal('Run this from the store-manager checkout')
  if (Number(process.versions.node.split('.')[0]) < 24) throw new V3Refusal('Node 24 is required (package.json engines)')
  const files = target.kind === 'storefront' ? STOREFRONT_ENV_FILES
    : ['.env', '.env.local', ...(target.production ? ['.env.production', '.env.production.local'] : ['.env.development', '.env.development.local'])]
  const stray = files.filter((file) => existsSync(path.join(root, file)))
  if (stray.length) throw new V3Refusal(`Next would load ${stray.join(', ')} into the ${target.kind === 'storefront' ? 'storefront' : 'Manager'}; move them away (the V3 settings live in the V3 data home)`)
}

function containerRunning(name: string): void {
  const inspected = spawnSync('docker', ['inspect', '--type', 'container', '--format', '{{.State.Running}} {{index .Config.Labels "djs.persistent"}}', name], { encoding: 'utf8', windowsHide: true, timeout: 60_000 })
  if (inspected.status !== 0) throw new V3Refusal(`the V3 development container ${name} does not exist or Docker is not running: run npm run setup`)
  const [running, label] = (inspected.stdout ?? '').trim().split(' ')
  if (`djs.persistent=${label}` !== LABEL) throw new V3Refusal(`the container ${name} is not the V3 development database (no ${LABEL} label)`)
  if (running !== 'true') throw new V3Refusal(`the V3 development container ${name} is stopped: run npm run setup (it starts and checks it)`)
}

function portOccupied(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port })
    const done = (occupied: boolean) => { socket.destroy(); resolve(occupied) }
    socket.setTimeout(2000, () => done(true))
    socket.once('connect', () => done(true))
    socket.once('error', (error: NodeJS.ErrnoException) => done(error.code !== 'ECONNREFUSED'))
  })
}

/** The session signing secret of this database's Manager: written once (owner-only), then read; never rotated here. */
function managerSecret(home: string, database: string): string {
  const file = path.join(home, `${database}.manager.env`)
  const label = 'The V3 Manager settings file'
  const existing = readPrivateEnvFile(file, ['DJS_PAYLOAD_SECRET'], label)
  if (existing) return existing.DJS_PAYLOAD_SECRET
  const secret = randomBytes(32).toString('hex')
  writePrivateFile(file, envText([
    'DJS V3: the local development Manager\'s session signing secret, written once by npm run dev. DEVELOPMENT ONLY.',
    'Never commit, print or reuse it for a hosted installation. Removing it signs every owner out at the next start.',
  ], { DJS_PAYLOAD_SECRET: secret }), label)
  log(`wrote a new session signing secret (owner-only) to ${file}`)
  return secret
}

let child: ChildProcess | null = null
let stopping = false

function stop(code: number): never {
  if (!stopping) {
    stopping = true
    if (child && child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
      // Windows has no signal that reaches a process tree (next dev starts workers): end this child's tree.
      if (process.platform !== 'win32' || spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).status !== 0) child.kill('SIGTERM')
    }
    log(`stopped the ${target.kind === 'storefront' ? 'storefront' : 'Manager'} (the V3 database keeps running, with its data)`)
  }
  process.exit(code)
}

function prefixed(stream: NodeJS.ReadableStream, output: NodeJS.WriteStream): void {
  let pending = ''
  stream.setEncoding('utf8')
  stream.on('data', (chunk: string) => {
    pending += chunk
    const lines = pending.split(/\r?\n/)
    pending = lines.pop() ?? ''
    for (const line of lines) output.write(`[${target.kind}] ${line}\n`)
  })
}

/** The storefront, once the database passed the checks of main(): built and started as `npm start` does, or `next dev`. */
async function startStorefront(settings: NonNullable<ReturnType<typeof readDevSettings>>, home: string, password: string, production: boolean): Promise<void> {
  const storefrontUri = new URL(devInstallerUri(settings))
  storefrontUri.username = 'djs_v3_storefront'
  storefrontUri.password = password
  const media = path.join(home, 'media')
  mkdirSync(media, { recursive: true })
  const environment = v3StorefrontEnvironment({ storefrontUri: storefrontUri.toString(), media, production })
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) process.on(signal, () => stop(0))
  let command: string[]
  if (production) {
    const cli = npmCli()
    if (!cli) throw new V3Refusal('run it through npm: npm run dev:catalogue -- --production')
    log('building the storefront identity with npm run build (.next-storefront) …')
    const built = spawnSync(process.execPath, storefrontCommand(cli, 'build', PORT), { cwd: root, env: environment, stdio: 'inherit', windowsHide: true, timeout: 1_800_000 })
    if (built.status !== 0) throw new V3Refusal(`npm run build failed (${built.status ?? built.signal}); the storefront was not started`)
    command = storefrontCommand(cli, 'start', PORT)
  } else command = storefrontCommand('', 'dev', PORT)
  const storefront = spawn(process.execPath, command, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: environment })
  child = storefront
  prefixed(storefront.stdout, process.stdout)
  prefixed(storefront.stderr, process.stderr)
  storefront.once('error', () => undefined)
  storefront.once('exit', (code, signal) => {
    if (stopping) return
    console.error(`${tool}: the storefront exited (${code ?? signal})`)
    stop(1)
  })
  const readiness = await waitForV3Storefront(BASE, { limitMs: 900_000, stopped: () => stopping || storefront.exitCode !== null })
  if (readiness.kind === 'stopped') return
  if (readiness.kind === 'refused') throw new V3Refusal(`the storefront does not serve its V3 catalogue (/fr ${readiness.fr ?? 'no answer'}, /ar ${readiness.ar ?? 'no answer'}); it was stopped and is not ready`)
  if (readiness.kind === 'timeout') throw new V3Refusal('the storefront did not become ready in 15 minutes')
  const installer = new Client(localTarget(devInstallerUri(settings), settings.DJS_V3_DEV_DATABASE).config)
  installer.on('error', () => undefined)
  let connections = 'not measured'
  try {
    await installer.connect()
    connections = String((await installer.query<{ n: number }>(STOREFRONT_CONNECTIONS_SQL, [settings.DJS_V3_DEV_DATABASE])).rows[0].n)
  } catch { /* the count is a report only */ } finally { await installer.end().catch(() => undefined) }
  log(`storefront on V3 ready (${production ? 'npm run build + npm start' : 'next dev'}): ${BASE}/fr and ${BASE}/ar, catalogue read as djs_v3_storefront (${connections} connection(s) of that login on ${settings.DJS_V3_DEV_DATABASE}); Ctrl+C stops it`)
}

async function main(argv: string[]): Promise<void> {
  const chosen = parseTarget(argv)
  preconditions()
  const home = v3Home(process.env, root)
  const settings = readDevSettings(home)
  if (!settings) throw new V3Refusal(`no V3 development settings in ${home}: run npm run setup first`)
  containerRunning(settings.DJS_V3_DEV_CONTAINER)
  if (await portOccupied(PORT)) throw new V3Refusal(`127.0.0.1:${PORT} is already in use`)
  const target = localTarget(devInstallerUri(settings), settings.DJS_V3_DEV_DATABASE)
  const installer = new Client(target.config)
  installer.on('error', () => undefined)
  try { await installer.connect() } catch { throw new V3Refusal(`the installer cannot connect to ${target.database}: run npm run setup`) }
  let passwords: ReturnType<typeof readRuntimeCredentials>
  try {
    const state = await inspectTarget(installer, target, root)
    if (state.kind !== 'installed') throw new V3Refusal(`${target.database} holds no installed V3 profile: run npm run setup`)
    passwords = readRuntimeCredentials(home, target, state)
    if (!passwords) throw new V3Refusal(`the runtime credentials of ${target.database} are missing from ${home}; new ones are never generated for an installed database`)
    const report = await verifyV3Database(installer, { root, database: target.database })
    if (!report.ok) {
      for (const line of formatV3Report(report)) log(line)
      throw new V3Refusal(`${target.database} FAILED the V3 verification; the Manager was not started`)
    }
    log(`${target.database}: ${formatV3Report(report).slice(-1)[0]}`)
  } finally {
    await installer.end().catch(() => undefined)
  }
  if (chosen.kind === 'storefront') return startStorefront(settings, home, passwords.djs_v3_storefront, chosen.production)
  const managerUri = new URL(devInstallerUri(settings))
  managerUri.username = 'djs_v3_manager'
  managerUri.password = passwords.djs_v3_manager
  const secret = managerSecret(home, target.database)
  const media = path.join(home, 'media')
  mkdirSync(media, { recursive: true })
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) process.on(signal, () => stop(0))
  const development = v3ManagerEnvironment({ managerUri: managerUri.toString(), secret, origins: ORIGINS, media, catalogue: 'http://127.0.0.1:3431' })
  // A production build writes only through the explicit loopback opt-in (src/cms/runtime-boundary.ts,
  // localProductionWrites): Next is bound to 127.0.0.1 here and every trusted origin is a loopback HTTP origin.
  const environment: NodeJS.ProcessEnv = chosen.production ? { ...development, NODE_ENV: 'production', DJS_LOCAL_PRODUCTION_WRITES: '1' } : development
  let command: string[]
  if (chosen.production) {
    const cli = npmCli()
    if (!cli) throw new V3Refusal('run it through npm: npm run start:manager')
    log('building the Manager identity with npm run build (.next-manager) …')
    const built = spawnSync(process.execPath, [cli, 'run', 'build'], { cwd: root, env: environment, stdio: 'inherit', windowsHide: true, timeout: 1_800_000 })
    if (built.status !== 0) throw new V3Refusal(`npm run build failed (${built.status ?? built.signal}); the Manager was not started`)
    command = [cli, 'start', '--', '-p', String(PORT)]
  } else command = [NEXT_BIN, 'dev', '--webpack', '-H', '127.0.0.1', '-p', String(PORT)]
  const manager = spawn(process.execPath, command, {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: environment,
  })
  child = manager
  prefixed(manager.stdout, process.stdout)
  prefixed(manager.stderr, process.stderr)
  manager.once('error', () => undefined)
  manager.once('exit', (code, signal) => {
    if (stopping) return
    console.error(`${tool}: the Manager exited (${code ?? signal})`)
    stop(1)
  })
  if (PROBE_EMAIL === settings.DJS_OWNER_EMAIL.trim().toLowerCase()) throw new V3Refusal('the readiness probe\'s address is the owner\'s; refused')
  // A rendered page proves nothing about the database. Ready only when the running Manager also
  // answers the sign-in probe with 401: it reached its database as djs_v3_manager through its provider (the identity
  // policy and the V3 authority) and the reviewed sign-in definers. Anything else stops it.
  const readiness = await waitForV3Manager(BASE, { limitMs: 900_000, stopped: () => stopping })
  if (readiness.kind === 'stopped') return
  if (readiness.kind === 'ready') {
    log(`Store Manager on V3 ready (${chosen.production ? 'npm run build + npm start' : 'next dev'}): ${BASE}/manager/login, database reached as djs_v3_manager (owner e-mail and password: the V3 development settings file in ${home}); Ctrl+C stops it`)
    return
  }
  if (readiness.kind === 'refused') throw new V3Refusal(`the Manager does not reach its V3 database (login page ${readiness.page}, sign-in probe ${readiness.probe ?? 'no answer'}); it was stopped and is not ready`)
  throw new V3Refusal('the Manager did not become ready in 15 minutes')
}

try {
  await main(process.argv.slice(2))
} catch (error) {
  console.error(`${tool}: ${error instanceof V3Refusal ? `REFUSED: ${error.message}` : `FAILED: ${error instanceof Error ? error.message : 'unexpected error'}`}`)
  if (child) stop(error instanceof V3Refusal ? 2 : 1)
  process.exit(error instanceof V3Refusal ? 2 : 1)
}
