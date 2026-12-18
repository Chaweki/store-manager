// The V3 Store Manager browser lane. TEST HARNESS ONLY: nothing here is a production role, grant,
// credential or start-up procedure, and it never touches the persistent V3 development database or any V2 resource.
//
//   npm run test:e2e -- [--lane-db-port=<port>] [--lane-port=<port>] [--lane-currency=USD|EUR]
//                       [--lane-image=postgres:17-alpine|postgres:16-alpine] [--lane-skip-startup-probe]
//                       [--lane-manager-production]
//                       [--lane-storefront] [--lane-storefront-port=<port>] [--lane-store-mode=demonstration|live]
//                       [Playwright arguments]
//
// --lane-manager-production, the Manager as a production build instead of `next dev`, as `npm run start:manager` runs it
// (scripts/dev-v3.ts --production): the package's own `npm run build` as the Manager identity (DJS_RUNTIME_IDENTITY=manager,
// DJS_DATABASE_AUTHORITY=v3, NODE_ENV=production; .next-manager), then `npm start` (scripts/start.mjs, then `next start` on
// 127.0.0.1) on the lane's port with NODE_ENV=production and the loopback-only DJS_LOCAL_PRODUCTION_WRITES=1, every
// trusted origin a loopback HTTP origin (src/cms/runtime-boundary.ts). The same djs_v3_manager login, readiness rule and
// start-up refusal probes (step 6) as `next dev`; no warm-up (the build compiled every route). The build replaces the
// checkout's .next-manager output, so the lane refuses while 127.0.0.1:3430 answers (the development Manager, maybe a
// production one serving that output). The specs receive DJS_V3_E2E_MANAGER_PRODUCTION=1 (e2e/v3/30 then expects the
// production security headers). Without it the Manager is `next dev`, as before.
//
// --lane-storefront, the integrated Manager-to-storefront mode. Without it the lane is the Manager-only lane,
// unchanged. With it, on the same
// disposable database: the storefront identity is built with the package's own `npm run build` (DJS_DATABASE_AUTHORITY=v3,
// djs_v3_storefront; .next-storefront) before the Manager starts; the startup refusal probe (step 6) also runs the real
// `npm start` with the database paused, which must refuse before Next starts; after the warm-up, `npm start` (the
// start-up preflight, then `next start`) serves the storefront on its own port, as djs_v3_storefront only, ready when /fr
// and /ar answer 200 (scripts/v3-storefront-process.ts); the logins connected to the database are recorded; the specs
// receive its origin, so the shared native specs run their storefront steps and e2e/v3/25 runs; at the end the
// storefront is stopped first and its login must hold no connection.
//
// --lane-store-mode=live (with --lane-storefront): both store modes are tested locally, including the negative
// start-up checks. The storefront is built once, as always (the store mode is the
// deployment's, read when it runs, never the build's). Then, with the database running and still holding the default,
// fictional store: `npm start` in live mode must refuse before Next starts for an unknown mode, a missing public origin,
// the fixture catalogue source, the closed catalogue and the fictional store's name (each printing its refusal's codes);
// `next start` itself, without the start-up script, must answer 500 to every request (src/instrumentation.ts). Then, as
// the superuser and outside the application, the fixture setup gives the store a test name that is not the fictional
// store's and test contact values (reserved .example addresses, a number of the French fiction range); the storefront
// then starts in live mode with the public origin https://boutique.example (never resolved: every request goes to the
// lane's loopback port). Only e2e/v3/29 runs unless Playwright arguments name other specs: the shared specs publish
// demonstration pieces, which a live store refuses as a whole. Default: demonstration, the lane as before.
//
// One run, from nothing back to nothing:
//  1. refuses to start when its container name exists, a port is taken, Next would load an env file into the Manager,
//     or another `next dev` of the Manager holds this checkout's lock (with --lane-manager-production, also when
//     127.0.0.1:3430 answers); it reports (never removes) a lane container or temporary folder left by a run that was
//     killed without its cleanup;
//  2. creates a NEW PostgreSQL container for this run only (loopback port, tmpfs data, labels djs.disposable=v3-e2e and
//     djs.v3-e2e-run=<run>), checks the server is empty and marks its djs_test database disposable
//     (scripts/mark-test-database.ts), which the specs' read-only checks require (src/cms/test-database.ts);
//  3. as the server's superuser, creates the V3 installer (CREATEROLE, not a superuser) and its database djs_v3_e2e
//     (commented with this run's id), then installs the V3 profile with the profile's own installer (`installV3Local`, the
//     code of `npm run v3:install`), into a credentials home in the OS temporary folder (outside every checkout);
//  4. as the installer: the disposable owner (`createFirstOwner`) and the native catalogue seed (`seedCatalog`); as the
//     superuser, fixture setup only: the store currency (USD by default: calculated prices need it) and a library
//     of generated fictional photos in the run's own media folder;
//  5. as the installer, read-only: the target's state, the runtime credentials bound to it and the whole V3 verifier,
//     which must pass; then the database-vs-host clock skew, measured again before teardown (over 1 s: a warning);
//  6. the start-up refusal probes, each with the Manager as the lane runs it (`next dev`, or the production build): with
//     the database paused (docker pause), the Manager must never become ready; then with a wrong database identity it
//     must never become ready either and must log « Manager start-up refused » (src/cms/manager-startup.ts): the
//     storefront's login on the lane's database, the Manager's login on another database (djs_test), and the Manager's
//     login on a new, empty djs_v3_* database the superuser creates for the probe and drops after it;
//  7. starts the Manager
//     exactly as `npm run dev` does (scripts/v3-manager-process.ts: `next dev`, the djs_v3_manager login only, no
//     installer, superuser, writer or issuer setting), or as `npm run start:manager` does with --lane-manager-production,
//     on its own port and media folder, and waits for the same readiness rule (login page 200 and sign-in probe 401);
//  8. under `next dev` only: compiles every Manager route once with an anonymous request (refused before any write; a
//     business-data and authentication snapshot taken before and after must be identical), so that `next dev`
//     compiles nothing for the first time while a spec has a page open (DJS_E2E_KEEP_DEV_ROUTES makes next.config.ts keep
//     every compiled route in this `next dev`, so none is dropped and compiled again mid-spec); then runs Playwright with playwright.v3.config.ts
//     (the shared e2e/native specs and the V3 specs in e2e/v3);
//  9. stops what it started, removes its container (after checking its run label), its temporary folder (credentials,
//     media) and puts back the checkout files `next dev` and `next build` rewrite (next-env.d.ts among them), then proves
//     they are byte for byte as before the run; deletes any log that holds a secret of the run, and prints what it
//     checked. The exit code is Playwright's (2 for a refusal before anything was created, 1 for a failure).
//     Ctrl+C (SIGINT), SIGTERM and SIGBREAK stop the run at the next step and still run this cleanup; a process killed
//     outright cannot clean up, and the next run reports what it left (step 1).
//
// Secrets (superuser, installer, runtime and owner passwords, session signing secret, marker) are generated per run,
// kept in memory, in the run's temporary credentials home (removed at the end) and in the child processes' environments.
// The Manager receives only djs_v3_manager's credentials. The Playwright process receives the superuser's, for read-only
// verification queries and fixture steps outside the application (e2e/native/support.ts, e2e/v3/fixture.ts).
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { Client } from 'pg'
import sharp from 'sharp'

import { V3Refusal } from '../database/v3/credentials'
import { inspectTarget, installV3Local, localTarget, readRuntimeCredentials } from '../database/v3/local'
import { formatV3Report, verifyV3Database } from '../database/v3/verify'
import { createFirstOwner } from './bootstrap-owner'
import { exportDiagnostics, groupMembers, processState, sanitizeDiagnostics, type DiagnosticsContext, type DiagnosticsSource } from './e2e-diagnostics'
import { seedCatalog } from './seed-catalog'
import { NEXT_BIN, operatingSystemEnvironment, v3ManagerEnvironment, waitForV3Manager } from './v3-manager-process'
import { STOREFRONT_CONNECTIONS_SQL, STOREFRONT_ENV_FILES, npmCli, storefrontCommand, v3StorefrontEnvironment, waitForV3Storefront } from './v3-storefront-process'

const tool = 'test:e2e'
const root = fileURLToPath(new URL('../', import.meta.url))
const DATABASE = 'djs_v3_e2e'
const INSTALLER = 'djs_v3_installer'
// The shared native specs use about 16 library photos; the V3 specs use more (the storefront steps and e2e/v3/25 too).
const LIBRARY_SIZE = 48
/** What `next dev` and `next build` may rewrite in the checkout (put back, then proved unchanged, at the end). */
const DEV_WATCHED_FILES = ['next-env.d.ts', 'tsconfig.json', 'AGENTS.md', 'CLAUDE.md']
const IMAGES = new Set(['postgres:17-alpine', 'postgres:16-alpine'])
/** The development Manager's port (scripts/dev-v3.ts); its production server serves the checkout's .next-manager. */
const DEVELOPMENT_MANAGER_PORT = 3430
/** The new, empty database of the wrong-identity start-up probe (a djs_v3_* name, so only the database check refuses it). */
const EMPTY_DATABASE = 'djs_v3_e2e_empty'
const log = (line: string) => console.log(`${tool}: ${line}`)
/**
 * The live store of --lane-store-mode=live: the public origin (a reserved name, never resolved) and the test store
 * settings the superuser writes, outside the application. The name is visibly a test (« essai », « تجربة ») without being
 * the fictional store's or carrying a demonstration word; the addresses are reserved (.example) and the number is in the
 * French fiction range (+33 6 39 98).
 */
export const LIVE_ORIGIN = 'https://boutique.example'
const LIVE_STORE = { nameFr: 'Boutique essai Nord', nameAr: 'متجر تجربة الشمال', whatsapp: '+33639980017', enquiryEmail: 'contact@boutique.example', appointmentUrl: 'https://rendez-vous.example/nord' }
const LIVE_ENVIRONMENT = { DJS_STORE_MODE: 'live', DJS_PUBLIC_ORIGIN: LIVE_ORIGIN }

type StoreMode = 'demonstration' | 'live'
type Options = { dbPort: number; port: number; currency: 'USD' | 'EUR'; image: string; startupProbe: boolean; managerProduction: boolean; storefront: boolean; storefrontPort: number; storeMode: StoreMode; playwright: string[] }

function parseOptions(argv: string[]): Options {
  const options: Options = { dbPort: 54680, port: 3450, currency: 'USD', image: 'postgres:17-alpine', startupProbe: true, managerProduction: false, storefront: false, storefrontPort: 3451, storeMode: 'demonstration', playwright: [] }
  const port = (value: string, name: string) => {
    const n = Number(value)
    if (!/^\d+$/.test(value) || n < 1024 || n > 65535) throw new V3Refusal(`${name} must be a port number from 1024 to 65535`)
    return n
  }
  for (const argument of argv) {
    if (!argument.startsWith('--lane-')) { options.playwright.push(argument); continue }
    const [name, value = ''] = argument.split(/=(.*)/s)
    if (name === '--lane-db-port') options.dbPort = port(value, name)
    else if (name === '--lane-port') options.port = port(value, name)
    else if (name === '--lane-currency' && (value === 'USD' || value === 'EUR')) options.currency = value
    else if (name === '--lane-image' && IMAGES.has(value)) options.image = value
    else if (name === '--lane-skip-startup-probe' && value === '') options.startupProbe = false
    else if (name === '--lane-manager-production' && value === '') options.managerProduction = true
    else if (name === '--lane-storefront' && value === '') options.storefront = true
    else if (name === '--lane-storefront-port') options.storefrontPort = port(value, name)
    else if (name === '--lane-store-mode' && (value === 'demonstration' || value === 'live')) options.storeMode = value
    else throw new V3Refusal(`unknown or invalid lane option ${name}`)
  }
  if (options.storeMode === 'live' && !options.storefront) throw new V3Refusal('--lane-store-mode=live needs --lane-storefront')
  // In live mode only the live store's spec runs, unless the arguments name specs themselves.
  if (options.storeMode === 'live' && !options.playwright.some((argument) => !argument.startsWith('-'))) options.playwright.unshift('v3/29-live-store')
  if (new Set([options.dbPort, options.port, ...(options.storefront ? [options.storefrontPort] : [])]).size !== (options.storefront ? 3 : 2)) throw new V3Refusal('the database, the Manager and the storefront need their own ports')
  if (options.managerProduction && options.port === DEVELOPMENT_MANAGER_PORT) throw new V3Refusal(`--lane-manager-production needs a Manager port other than the development Manager's ${DEVELOPMENT_MANAGER_PORT}`)
  return options
}

const options = parseOptions(process.argv.slice(2))
const run = `v3e${Date.now().toString(36)}${randomBytes(2).toString('hex')}`
const container = `djs-v3-e2e-${run}`
const base = `http://127.0.0.1:${options.port}`
const storefrontBase = `http://127.0.0.1:${options.storefrontPort}`
const ownerEmail = `demo-owner-${run}@example.invalid`
const secrets = {
  superuser: randomBytes(18).toString('hex'), installer: randomBytes(18).toString('hex'), owner: randomBytes(15).toString('base64url'),
  session: randomBytes(32).toString('hex'), marker: randomBytes(16).toString('hex').toUpperCase(),
}
const logDirectory = path.join(root, 'artifacts', 'v3-e2e', run)
const uri = (user: string, password: string, database: string) => `postgresql://${user}:${encodeURIComponent(password)}@127.0.0.1:${options.dbPort}/${database}`
const superuserUri = (database: string) => uri('postgres', secrets.superuser, database)

const state: {
  containerCreated: boolean; paused: boolean; work: string | null; manager: ChildProcess | null; storefront: ChildProcess | null; playwright: ChildProcess | null; interrupted: boolean
  watched: Map<string, Buffer | null>; runtimeSecrets: string[]
} = { containerCreated: false, paused: false, work: null, manager: null, storefront: null, playwright: null, interrupted: false, watched: new Map(), runtimeSecrets: [] }
const proof: string[] = []

function docker(args: string[], timeout = 120_000) {
  return spawnSync('docker', args, { encoding: 'utf8', windowsHide: true, timeout })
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

async function preconditions(): Promise<void> {
  let name: string | undefined
  try { name = (JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { name?: string }).name } catch { name = undefined }
  if (name !== 'store-manager') throw new V3Refusal('Run this from the store-manager checkout')
  if (Number(process.versions.node.split('.')[0]) < 24) throw new V3Refusal('Node 24 is required (package.json engines)')
  const managerFiles = options.managerProduction ? ['.env', '.env.local', '.env.production', '.env.production.local'] : ['.env', '.env.local', '.env.development', '.env.development.local']
  const stray = [...new Set([...managerFiles, ...(options.storefront ? STOREFRONT_ENV_FILES : [])])].filter((file) => existsSync(path.join(root, file)))
  if (stray.length) throw new V3Refusal(`Next would load ${stray.join(', ')} into the ${options.storefront ? 'Manager or the storefront' : 'Manager'}; use a checkout without them`)
  if ((options.storefront || options.managerProduction) && !npmCli()) throw new V3Refusal(`${options.storefront ? '--lane-storefront' : '--lane-manager-production'} runs the package's npm scripts: run the lane through npm run test:e2e`)
  if (existsSync(path.join(root, '.next-manager', 'dev', 'lock'))) throw new V3Refusal('.next-manager/dev holds a lock: another `next dev` of the Manager may be running in this checkout')
  // The production build replaces .next-manager, which a production Manager of the development setup may be serving.
  if (options.managerProduction && await portOccupied(DEVELOPMENT_MANAGER_PORT)) throw new V3Refusal(`127.0.0.1:${DEVELOPMENT_MANAGER_PORT} answers (the development Manager): --lane-manager-production rebuilds the checkout's .next-manager; stop it first`)
  if (docker(['version', '--format', '{{.Server.Version}}'], 60_000).status !== 0) throw new V3Refusal('Docker is not reachable')
  // A run stopped without its cleanup (a killed process) leaves its container and its temporary folder, which holds that
  // run's credentials. They are reported, never removed here: another lane run may be using them.
  const orphans = (docker(['ps', '-a', '--filter', 'label=djs.disposable=v3-e2e', '--format', '{{.Names}}']).stdout ?? '').split(/\r?\n/).filter(Boolean)
  for (const name of orphans) log(`WARNING: lane container ${name} is still present (a run without cleanup, or a run in progress); once no lane runs: docker rm -fv ${name}`)
  for (const entry of readdirSync(os.tmpdir()).filter((name) => /^djs-v3-e2e-v3e[a-z0-9]+-/.test(name))) {
    log(`WARNING: lane temporary folder ${path.join(os.tmpdir(), entry)} is still present (it may hold that run's disposable credentials); once no lane runs, remove it`)
  }
  if (docker(['inspect', '--type', 'container', container]).status === 0) throw new V3Refusal(`container ${container} already exists`)
  for (const port of [options.dbPort, options.port, ...(options.storefront ? [options.storefrontPort] : [])]) if (await portOccupied(port)) throw new V3Refusal(`127.0.0.1:${port} is already in use`)
}

const interrupted = () => { if (state.interrupted) throw new Error('interrupted') }

/**
 * The database's clock against this host's (where the Manager runs), in milliseconds (median of 5, round trip halved).
 * The approval and activation freshness rule compares a sign-in time written by the database with the Manager's clock
 * (src/cms/calculated-price-approvals.ts, `sessionFreshness`): a database clock ahead of the host's by more than the time
 * between a re-authentication and the next request makes that request look unfresh. Docker Desktop's VM and Windows keep
 * separate clocks; a Windows time sync can move the host's by seconds during a run.
 */
async function clockSkew(): Promise<number | null> {
  try {
    const admin = await open(superuserUri(DATABASE))
    try {
      const samples: number[] = []
      for (let i = 0; i < 5; i++) {
        const before = Date.now()
        const db = Number((await admin.query('SELECT extract(epoch FROM clock_timestamp()) * 1000 AS ms')).rows[0].ms)
        samples.push(db - (before + Date.now()) / 2)
      }
      return Math.round(samples.sort((a, b) => a - b)[2])
    } finally { await admin.end() }
  } catch { return null }
}
const SKEW_WARNING_MS = 1000
function recordSkew(label: string, skew: number | null): void {
  proof.push(`clock skew ${label}: database − host = ${skew ?? 'not measured'} ms`)
  if (skew !== null && Math.abs(skew) > SKEW_WARNING_MS) log(`WARNING: clock skew ${label} is ${skew} ms: approvals and activations right after a re-authentication may be refused as unfresh; such results are environment-dependent`)
}

/** What the warm-up must leave unchanged: every business table the Manager writes, and the authentication state. */
async function businessSnapshot(): Promise<string> {
  const admin = await open(superuserUri(DATABASE))
  try {
    const row = (await admin.query(`SELECT
      (SELECT count(*) FROM public.jewelry_products) AS products, (SELECT count(*) FROM public._jewelry_products_v) AS versions,
      (SELECT count(*) FROM public.jewelry_collections) AS collections, (SELECT count(*) FROM public._jewelry_collections_v) AS collection_versions,
      (SELECT count(*) FROM public.jewelry_media) AS photos, (SELECT count(*) FROM public.gold_quotes) AS quotes,
      (SELECT count(*) FROM public.calculated_price_drafts) AS calculated_drafts, (SELECT count(*) FROM public.calculated_price_approvals) AS approvals,
      (SELECT count(*) FROM public.calculated_price_activations) AS activations, (SELECT count(*) FROM public.djs_product_operation_receipts) AS receipts,
      (SELECT count(*) FROM public.djs_creation_receipts) AS creation_receipts, (SELECT count(*) FROM public.djs_v3_holds) AS holds,
      (SELECT string_agg(revision::text, ',') FROM public.store_settings) AS settings_revision, (SELECT string_agg(currency::text, ',') FROM public.store_currency) AS currency,
      (SELECT count(*) FROM public.users) AS users, (SELECT count(*) FROM public.users_sessions) AS sessions,
      (SELECT string_agg(coalesce(login_attempts, 0)::text, ',') FROM public.users) AS login_attempts`)).rows[0]
    return JSON.stringify(row)
  } finally { await admin.end() }
}

async function open(connectionString: string): Promise<Client> {
  const client = new Client({ connectionString })
  client.on('error', () => undefined)
  await client.connect()
  return client
}

async function createServer(): Promise<void> {
  const created = spawnSync('docker', ['run', '-d', '--name', container, '--label', 'djs.disposable=v3-e2e', '--label', `djs.v3-e2e-run=${run}`,
    '-p', `127.0.0.1:${options.dbPort}:5432`, '--tmpfs', '/var/lib/postgresql/data:rw', '-e', 'POSTGRES_USER=postgres', '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_DB=djs_test', options.image],
  { encoding: 'utf8', windowsHide: true, timeout: 300_000, env: { ...process.env, POSTGRES_PASSWORD: secrets.superuser } })
  if (created.status !== 0) throw new Error(`docker run failed: ${(created.stderr ?? '').trim().split('\n').slice(-1)[0]}`)
  state.containerCreated = true
  for (let waited = 0; ; waited++) {
    // The entrypoint starts a temporary server first; the second "ready" line is the real one.
    const logs = docker(['logs', container])
    if (((logs.stdout ?? '') + (logs.stderr ?? '')).split('database system is ready to accept connections').length - 1 >= 2) break
    if (waited > 120) throw new Error('PostgreSQL did not become ready')
    await delay(1000)
  }
  const superuser = await open(superuserUri('djs_test'))
  try {
    const counts = (await superuser.query(`SELECT current_setting('server_version') AS version,
      (SELECT count(*)::int FROM pg_roles WHERE rolname <> 'postgres' AND rolname NOT LIKE 'pg\\_%') AS roles,
      (SELECT count(*)::int FROM pg_database WHERE datname NOT IN ('postgres', 'djs_test', 'template0', 'template1')) AS databases,
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public') AS relations`)).rows[0]
    if (counts.roles || counts.databases || counts.relations) throw new Error('the new server is not empty; refusing')
    proof.push(`server: ${container}, PostgreSQL ${counts.version} (${options.image}), 127.0.0.1:${options.dbPort}, tmpfs, empty when created`)
    log(`created ${container} (PostgreSQL ${counts.version}) on 127.0.0.1:${options.dbPort}`)
  } finally { await superuser.end() }
  const marked = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/mark-test-database.ts'], {
    cwd: root, encoding: 'utf8', windowsHide: true, timeout: 120_000,
    env: { ...operatingSystemEnvironment(), NODE_ENV: 'test', DJS_DATABASE_MODE: 'test', DJS_DATABASE_URI: superuserUri('djs_test'), DJS_TEST_DATABASE_MARKER: secrets.marker, DJS_ALLOW_MARK_NEW_TEST_DB: '1' },
  })
  if (marked.status !== 0 || !(marked.stdout ?? '').includes('Disposable test database marked')) throw new Error('marking djs_test failed')
}

async function installProfile(home: string, media: string): Promise<{ library: { id: number; filename: string }[]; managerPassword: string; storefrontPassword: string }> {
  const superuser = await open(superuserUri('djs_test'))
  try {
    await superuser.query(`CREATE ROLE ${INSTALLER} LOGIN CREATEROLE NOSUPERUSER NOCREATEDB NOREPLICATION NOBYPASSRLS PASSWORD '${secrets.installer}'`)
    await superuser.query(`CREATE DATABASE ${DATABASE} OWNER ${INSTALLER}`)
    await superuser.query(`COMMENT ON DATABASE ${DATABASE} IS 'djs-v3-e2e-run:${run}'`)
  } finally { await superuser.end() }
  const target = localTarget(uri(INSTALLER, secrets.installer, DATABASE), DATABASE)
  const installed = await installV3Local(target, { root, home, log: (line) => log(`v3:install: ${line}`) })
  if (installed.state !== 'installed') throw new Error(`the V3 installer answered ${installed.state}`)
  const installer = await open(uri(INSTALLER, secrets.installer, DATABASE))
  let managerPassword = ''
  let storefrontPassword = ''
  try {
    if (!(await createFirstOwner(installer, ownerEmail, secrets.owner))) throw new Error('the disposable owner was not created')
    const seeded = await seedCatalog(installer)
    proof.push(`installer: djs_v3_installer (CREATEROLE, not a superuser) installed the V3 profile into ${DATABASE}; owner ${ownerEmail} (disposable); seed ${seeded.collections.length} collections, ${seeded.scenes.length} scenes`)
    const inspected = await inspectTarget(installer, target, root)
    if (inspected.kind !== 'installed') throw new Error(`${DATABASE} is ${inspected.kind} after the install`)
    const passwords = readRuntimeCredentials(home, target, inspected)
    if (!passwords) throw new Error('the runtime credentials file is missing')
    managerPassword = passwords.djs_v3_manager
    storefrontPassword = passwords.djs_v3_storefront
    state.runtimeSecrets.push(passwords.djs_v3_manager, passwords.djs_v3_storefront)
  } finally { await installer.end() }
  // Fixture setup, as the superuser and before any price exists: the store currency and the photo library.
  const admin = await open(superuserUri(DATABASE))
  const library: { id: number; filename: string }[] = []
  try {
    await admin.query('UPDATE public.store_currency SET currency = $1 WHERE id = 1', [options.currency])
    for (let index = 1; index <= LIBRARY_SIZE; index++) {
      const filename = `v3-e2e-${run}-${String(index).padStart(2, '0')}.jpg`
      const hue = (index * 47) % 360
      const [r, g, b] = [Math.round(200 + 50 * Math.cos(hue)), Math.round(170 + 60 * Math.sin(hue)), 150]
      const bytes = await sharp({ create: { width: 1200, height: 1200, channels: 3, background: { r, g, b } } }).jpeg({ quality: 70 }).toBuffer()
      writeFileSync(path.join(media, filename), bytes, { flag: 'wx' })
      const id = (await admin.query(`INSERT INTO public.jewelry_media (filename, mime_type, filesize, width, height, prefix) VALUES ($1, 'image/jpeg', $2, 1200, 1200, '') RETURNING id`,
        [filename, bytes.length])).rows[0].id as number
      library.push({ id, filename })
    }
  } finally { await admin.end() }
  proof.push(`fixtures (superuser, outside the application): store currency ${options.currency}; ${library.length} generated fictional photos in the run's media folder`)
  // The whole V3 verifier, as the installer: it must pass before the Manager starts.
  const verifier = await open(uri(INSTALLER, secrets.installer, DATABASE))
  try {
    const report = await verifyV3Database(verifier, { root, database: DATABASE })
    const summary = formatV3Report(report).slice(-1)[0]
    if (!report.ok) {
      for (const line of formatV3Report(report)) log(line)
      throw new Error(`${DATABASE} FAILED the V3 verification`)
    }
    proof.push(`verifier: ${summary}`)
    recordSkew('at the start', await clockSkew())
    log(`verifier: ${summary}`)
  } finally { await verifier.end() }
  return { library, managerPassword, storefrontPassword }
}

// ---- The integrated storefront (--lane-storefront) ----

function storefrontEnvironment(storefrontPassword: string, media: string, extra: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv {
  return { ...v3StorefrontEnvironment({ storefrontUri: uri('djs_v3_storefront', storefrontPassword, DATABASE), media, production: true }), ...extra }
}

/** The package's own `npm run build`, as the storefront identity on V3 (into .next-storefront, rebuilt from nothing). */
function buildStorefront(storefrontPassword: string, media: string): void {
  rmSync(path.join(root, '.next-storefront'), { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
  mkdirSync(logDirectory, { recursive: true })
  const out = openSync(path.join(logDirectory, 'storefront-build.log'), 'w')
  log('building the storefront identity (npm run build, DJS_DATABASE_AUTHORITY=v3) …')
  const built = spawnSync(process.execPath, storefrontCommand(npmCli()!, 'build', options.storefrontPort), { cwd: root, env: storefrontEnvironment(storefrontPassword, media), stdio: ['ignore', out, out], windowsHide: true, timeout: 1_800_000 })
  closeSync(out)
  if (built.status !== 0) throw new Error(`npm run build of the storefront failed (${built.status ?? built.signal}); see ${path.relative(root, logDirectory)}`)
  proof.push(`storefront build: npm run build as DJS_RUNTIME_IDENTITY=storefront, DJS_DATABASE_AUTHORITY=v3 (BUILD_ID ${readFileSync(path.join(root, '.next-storefront', 'BUILD_ID'), 'utf8').trim()}), exit 0`)
}

/** `npm start` of the storefront (scripts/start.mjs: its preflight, then `next start`), on the lane's storefront port. */
function startStorefront(storefrontPassword: string, media: string, logName: string, extra: Readonly<Record<string, string>> = {}, command = storefrontCommand(npmCli()!, 'start', options.storefrontPort)): Promise<ChildProcess> {
  return startServer(command, storefrontEnvironment(storefrontPassword, media, extra), logName, options.storefrontPort, 'the storefront')
}

/** The logins holding a session on the lane's V3 database (the verification superuser's own connection excluded). */
async function connectedLogins(): Promise<string> {
  const admin = await open(superuserUri(DATABASE))
  try {
    const rows = (await admin.query(`SELECT usename::text AS login, count(*)::int AS n FROM pg_catalog.pg_stat_activity
      WHERE datname = $1 AND pid <> pg_backend_pid() AND usename IS NOT NULL GROUP BY usename ORDER BY usename`, [DATABASE])).rows as { login: string; n: number }[]
    return rows.map((row) => `${row.login}=${row.n}`).join(', ') || 'none'
  } finally { await admin.end() }
}

async function storefrontConnections(): Promise<number> {
  const admin = await open(superuserUri(DATABASE))
  try { return (await admin.query(STOREFRONT_CONNECTIONS_SQL, [DATABASE])).rows[0].n as number } finally { await admin.end() }
}

/** Step 6, storefront: with the database paused, the real `npm start` must refuse before Next starts, and never listen. */
async function storefrontStartupProbe(storefrontPassword: string, media: string): Promise<void> {
  const child = await startStorefront(storefrontPassword, media, 'storefront-startup-probe.log')
  try {
    const exited = once(child, 'exit').then(([code, signal]) => ({ code: code as number | null, signal: signal as NodeJS.Signals | null }))
    const outcome = await Promise.race([exited, delay(120_000).then(() => null)])
    if (!outcome) throw new Error('npm start of the storefront did not exit while its database was paused')
    const output = readFileSync(path.join(logDirectory, 'storefront-startup-probe.log'), 'utf8')
    if (outcome.code === 0 || !output.includes('Runtime preflight failed; Next was not started') || await portOccupied(options.storefrontPort)) throw new Error('the storefront did not refuse to start while its database was paused')
    proof.push(`storefront startup refusal: database paused → npm start exited ${outcome.code ?? outcome.signal} with « Runtime preflight failed; Next was not started »; never listened`)
    log('storefront startup refusal probe: refused before Next started')
  } finally { await stopServer(child, options.storefrontPort, 'the storefront start-up probe') }
}

/**
 * Live mode refuses to start while a demonstration condition remains (the database running, its store still the
 * default, fictional one): each `npm start` must exit before Next starts, printing its refusal's codes, and never listen;
 * then `next start` without the start-up script must answer 500 to every request (src/instrumentation.ts fails closed).
 */
async function liveStartupProbes(storefrontPassword: string, media: string): Promise<void> {
  const refusals: { name: string; env: Readonly<Record<string, string>>; message: string }[] = [
    { name: 'unknown-mode', env: { DJS_STORE_MODE: 'Live' }, message: 'Invalid DJS_STORE_MODE: demonstration or live' },
    { name: 'no-origin', env: { ...LIVE_ENVIRONMENT, DJS_PUBLIC_ORIGIN: '' }, message: 'Live store mode refused: origin' },
    { name: 'http-origin', env: { ...LIVE_ENVIRONMENT, DJS_PUBLIC_ORIGIN: 'http://boutique.example' }, message: 'Live store mode refused: origin' },
    { name: 'fixture-source', env: { ...LIVE_ENVIRONMENT, DJS_CATALOG_SOURCE: 'fixture' }, message: 'Live store mode refused: catalog-source' },
    { name: 'closed-catalogue', env: { ...LIVE_ENVIRONMENT, DJS_PUBLIC_CATALOG_ENABLED: '' }, message: 'Live store mode refused: public-catalog' },
    { name: 'homepage-fixture', env: { ...LIVE_ENVIRONMENT, DJS_HOMEPAGE_FIXTURE: 'default' }, message: 'Live store mode refused: homepage-fixture' },
    { name: 'fictional-store', env: LIVE_ENVIRONMENT, message: 'Live store mode refused: store-name' },
  ]
  for (const refusal of refusals) {
    const logName = `storefront-live-probe-${refusal.name}.log`
    const child = await startStorefront(storefrontPassword, media, logName, refusal.env)
    try {
      const exited = once(child, 'exit').then(([code, signal]) => ({ code: code as number | null, signal: signal as NodeJS.Signals | null }))
      const outcome = await Promise.race([exited, delay(120_000).then(() => null)])
      const output = readFileSync(path.join(logDirectory, logName), 'utf8')
      if (!outcome || outcome.code === 0 || !output.includes(refusal.message) || !output.includes('Runtime preflight failed; Next was not started') || await portOccupied(options.storefrontPort)) {
        throw new Error(`live mode did not refuse to start (${refusal.name}); see ${path.relative(root, logDirectory)}`)
      }
      proof.push(`live start-up refusal (${refusal.name}): npm start exited ${outcome.code ?? outcome.signal} with « ${refusal.message} » and « Runtime preflight failed; Next was not started »; never listened`)
    } finally { await stopServer(child, options.storefrontPort, `the live start-up probe (${refusal.name})`) }
  }
  // Without scripts/start.mjs: Next's own start runs src/instrumentation.ts, which refuses the fictional store.
  const child = await startStorefront(storefrontPassword, media, 'storefront-live-probe-next-start.log', LIVE_ENVIRONMENT, [NEXT_BIN, 'start', '-H', '127.0.0.1', '-p', String(options.storefrontPort)])
  try {
    let answers: number[] = []
    for (let waited = 0; waited < 120_000 && !answers.length; waited += 500) {
      if (child.exitCode !== null) break
      if (await portOccupied(options.storefrontPort)) {
        answers = []
        for (const route of ['/fr', '/ar', '/robots.txt', '/sitemap.xml']) answers.push((await fetch(`${storefrontBase}${route}`, { redirect: 'manual' })).status)
      } else await delay(500)
    }
    if (answers.length !== 4 || answers.some((status) => status !== 500)) throw new Error(`next start in live mode with the fictional store answered ${answers.join(', ') || 'nothing'}`)
    proof.push(`live start-up refusal (next start, no start-up script): /fr, /ar, /robots.txt and /sitemap.xml answered ${answers.join(', ')}`)
  } finally { await stopServer(child, options.storefrontPort, 'the live start-up probe (next start)') }
  log('live start-up refusal probes: every one refused')
}

/** Fixture setup for live mode, as the superuser and outside the application: the test store's settings. */
async function liveStoreFixture(): Promise<void> {
  const admin = await open(superuserUri(DATABASE))
  try {
    const updated = await admin.query(`UPDATE public.store_settings SET name_fr = $1, name_ar = $2, whatsapp = $3, enquiry_email = $4, appointment_url = $5, revision = revision + 1, updated_at = now() WHERE id = 1`,
      [LIVE_STORE.nameFr, LIVE_STORE.nameAr, LIVE_STORE.whatsapp, LIVE_STORE.enquiryEmail, LIVE_STORE.appointmentUrl])
    if (updated.rowCount !== 1) throw new Error('the store settings row is missing')
  } finally { await admin.end() }
  proof.push(`fixtures (superuser, outside the application): live test store « ${LIVE_STORE.nameFr} » / « ${LIVE_STORE.nameAr} », test contacts`)
}

/**
 * The Manager's environment, as `npm run dev` or `npm run start:manager` give it (scripts/dev-v3.ts). `next dev`:
 * DJS_E2E_KEEP_DEV_ROUTES, so next.config.ts keeps every compiled route (the warm-up stays compiled). Production build:
 * NODE_ENV=production and the loopback-only DJS_LOCAL_PRODUCTION_WRITES=1 (every trusted origin below is a loopback
 * HTTP origin), never the `next dev` setting (a live store refuses it, src/cms/store-mode.ts). With the integrated
 * storefront, DJS_CATALOGUE_ORIGIN names it, so the Manager's « View storefront » links reach it (src/cms/catalogue-origin.ts).
 */
function managerEnvironment(managerPassword: string, media: string): NodeJS.ProcessEnv {
  const environment = v3ManagerEnvironment({ managerUri: uri('djs_v3_manager', managerPassword, DATABASE), secret: secrets.session, origins: `${base},http://localhost:${options.port}`, media, ...(options.storefront && { catalogue: storefrontBase }) })
  return options.managerProduction ? { ...environment, NODE_ENV: 'production', DJS_LOCAL_PRODUCTION_WRITES: '1' } : { ...environment, DJS_E2E_KEEP_DEV_ROUTES: '1' }
}

/** How the Manager is served: `npm start` of the production build (scripts/start.mjs, then `next start`), or `next dev`. */
const managerServer = () => options.managerProduction ? 'npm start' : 'next dev'

function startManager(env: NodeJS.ProcessEnv, logName: string): Promise<ChildProcess> {
  // scripts/start.mjs passes its own arguments to `next start` after its default `-p 3421`; the last -p wins.
  const command = options.managerProduction ? [npmCli()!, 'start', '--', '-p', String(options.port)] : [NEXT_BIN, 'dev', '--webpack', '-H', '127.0.0.1', '-p', String(options.port)]
  return startServer(command, env, logName, options.port, 'the Manager')
}

/** --lane-manager-production: the package's own `npm run build` as the Manager identity (into .next-manager). */
function buildManager(managerPassword: string, media: string): void {
  mkdirSync(logDirectory, { recursive: true })
  const out = openSync(path.join(logDirectory, 'manager-build.log'), 'w')
  log('building the Manager identity (npm run build, DJS_DATABASE_AUTHORITY=v3, NODE_ENV=production) …')
  const built = spawnSync(process.execPath, [npmCli()!, 'run', 'build'], { cwd: root, env: managerEnvironment(managerPassword, media), stdio: ['ignore', out, out], windowsHide: true, timeout: 1_800_000 })
  closeSync(out)
  if (built.status !== 0) throw new Error(`npm run build of the Manager failed (${built.status ?? built.signal}); see ${path.relative(root, logDirectory)}`)
  proof.push(`Manager build: npm run build as DJS_RUNTIME_IDENTITY=manager, DJS_DATABASE_AUTHORITY=v3, NODE_ENV=production (BUILD_ID ${readFileSync(path.join(root, '.next-manager', 'BUILD_ID'), 'utf8').trim()}), exit 0`)
}

async function stopProcess(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return
  const gone = once(child, 'exit')
  // Windows has no signal that reaches a process tree (next dev starts workers): end this child's tree.
  if (process.platform !== 'win32' || spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).status !== 0) child.kill('SIGTERM')
  if (await Promise.race([gone.then(() => true), delay(10_000).then(() => false)])) return
  child.kill('SIGKILL')
  await Promise.race([gone, delay(5_000)])
}

/**
 * The servers' process groups (POSIX). `npm start` runs sh, which runs scripts/start.mjs, which runs `next start`, and
 * `next dev` starts workers. A signal to npm alone ends npm and sh, but never reaches scripts/start.mjs or Next, which
 * keep listening. On Linux, the paused-database probe's Manager kept answering 500 on the lane's port after it was
 * "stopped". The next probe's readiness wait then took that answer for its own Manager's refusal, and stopped its own
 * Manager before it had logged anything. Each server therefore starts in a process group of its own (detached), and
 * stopping it signals the whole group. Windows ends the process tree with taskkill /T.
 */
const serverGroups = new Set<number>()

/** Starts a server, refusing while its port still accepts connections: another server would answer its probes. */
async function startServer(command: string[], env: NodeJS.ProcessEnv, logName: string, port: number, what: string): Promise<ChildProcess> {
  if (await portOccupied(port)) throw new Error(`127.0.0.1:${port} already accepts connections before ${what} starts; refusing, so that no other server answers its probes\n${laneState().join('\n')}`)
  mkdirSync(logDirectory, { recursive: true })
  const out = openSync(path.join(logDirectory, logName), 'w')
  const child = spawn(process.execPath, command, { cwd: root, env, stdio: ['ignore', out, out], windowsHide: true, detached: process.platform !== 'win32' })
  closeSync(out)
  child.once('error', () => undefined)
  if (process.platform !== 'win32' && child.pid !== undefined) serverGroups.add(child.pid)
  return child
}

/** Whether a process group still has a live member (on Linux, a zombie, ended but not yet reaped, does not count). */
function groupAlive(pgid: number): boolean {
  try { process.kill(-pgid, 0) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false }
  const members = groupMembers(pgid)
  return members === null || members.length > 0
}

function signalGroup(pgid: number, signal: NodeJS.Signals): void {
  try { process.kill(-pgid, signal) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
}

async function waitUntil(condition: () => boolean | Promise<boolean>, limitMs: number): Promise<boolean> {
  for (let waited = 0; ; waited += 100) {
    if (await condition()) return true
    if (waited >= limitMs) return false
    await delay(100)
  }
}

/**
 * Stops a server, then proves it stopped before anything else starts. Every process of its group (POSIX) or its tree
 * (Windows) must have ended: SIGTERM, then SIGKILL after 10 s, then 5 s more. Its port must no longer accept
 * connections within 10 s. If either cannot be proved, the run fails, and the error shows the lane's processes and the
 * port's holder.
 */
async function stopServer(child: ChildProcess | null, port: number, what: string): Promise<void> {
  if (!child || child.pid === undefined) return
  const pgid = child.pid
  if (serverGroups.has(pgid)) {
    // Even when the group's leader (npm or next) has exited: its descendants may not have.
    signalGroup(pgid, 'SIGTERM')
    if (!await waitUntil(() => !groupAlive(pgid), 10_000)) {
      signalGroup(pgid, 'SIGKILL')
      if (!await waitUntil(() => !groupAlive(pgid), 5_000)) throw new Error(`${what} did not stop: its process group ${pgid} survived SIGTERM and SIGKILL\n${laneState().join('\n')}`)
    }
    serverGroups.delete(pgid)
  } else await stopProcess(child)
  if (!await waitUntil(() => child.exitCode !== null || child.signalCode !== null, 5_000)) throw new Error(`${what} did not exit (process ${pgid})\n${laneState().join('\n')}`)
  if (!await waitUntil(async () => !await portOccupied(port), 10_000)) throw new Error(`${what} stopped, but 127.0.0.1:${port} still accepts connections\n${laneState().join('\n')}`)
  proof.push(`${what} stopped: ${process.platform === 'win32' ? 'it exited (taskkill /T /F on its process tree)' : `every process of its group ${pgid} ended`}, 127.0.0.1:${port} closed`)
}

/** What the run's logs and diagnostics must never show: its secrets and its local folders (scripts/e2e-diagnostics.ts). */
function diagnosticsContext(): DiagnosticsContext {
  return {
    secrets: [...Object.values(secrets), ...state.runtimeSecrets].filter(Boolean),
    folders: [
      { path: root, label: '<checkout>' },
      ...(state.work ? [{ path: state.work, label: '<run folder>' }] : []),
      { path: os.tmpdir(), label: '<tmp>' },
      { path: os.homedir(), label: '<home>' },
    ],
  }
}

/** The lane's processes and the holders of its ports, sanitized (Linux; elsewhere one line says the table was not read). */
function laneState(): string[] {
  return processState({ self: process.pid, groups: [...serverGroups], ports: [options.port, options.storefrontPort] }).map((line) => sanitizeDiagnostics(line, diagnosticsContext()))
}

/** Step 6: with its database paused, the Manager must not become ready (src/instrumentation.ts, the readiness rule). */
async function startupProbe(managerPassword: string, media: string, storefrontPassword: string): Promise<void> {
  if (docker(['pause', container]).status !== 0) throw new Error('docker pause failed')
  state.paused = true
  if (options.storefront) {
    try { await storefrontStartupProbe(storefrontPassword, media) } catch (error) {
      docker(['unpause', container])
      state.paused = false
      throw error
    }
  }
  let started: ChildProcess | null = null
  try {
    const child = await startManager(managerEnvironment(managerPassword, media), 'manager-startup-probe.log')
    started = child
    const exited = once(child, 'exit').then(([code, signal]) => ({ code, signal }))
    const readiness = waitForV3Manager(base, { limitMs: 240_000, stopped: () => child.exitCode !== null || state.interrupted })
    const outcome = await readiness
    const exit = child.exitCode !== null ? await exited : null
    if (outcome.kind === 'ready') throw new Error('the Manager became ready while its database was paused')
    const described = exit ? `${managerServer()} exited (${exit.code ?? exit.signal})` : outcome.kind === 'refused' ? `not ready: login page ${outcome.page}, sign-in probe ${outcome.probe ?? 'no answer'}` : `not ready (${outcome.kind})`
    proof.push(`startup refusal (${managerServer()}): database paused → ${described}; never ready`)
    log(`startup refusal probe: ${described}`)
  } finally {
    try { await stopServer(started, options.port, 'the start-up probe\'s Manager') } finally {
      if (docker(['unpause', container]).status !== 0) throw new Error('docker unpause failed')
      state.paused = false
    }
  }
  // The server answers again before the real start.
  for (let tries = 0; ; tries++) {
    try { const client = await open(superuserUri(DATABASE)); await client.end(); break } catch { if (tries > 30) throw new Error('the database did not answer after the probe'); await delay(1000) }
  }
}

/**
 * Step 6, the database identity: a Manager configured with any other login or database than djs_v3_manager on the lane's
 * djs_v3_* database must never become ready (login page 200 and sign-in probe 401) and must log its start-up refusal
 * (src/cms/manager-startup.ts): the storefront's login on the lane's database and the Manager's login on djs_test are
 * refused by the configuration rule (src/cms/database-profile.ts); the Manager's login on a new, empty djs_v3_* database
 * passes that rule and is refused by the database check (no V3 profile there). The empty database is created by the
 * superuser for the probe and dropped after it.
 */
async function identityProbes(managerPassword: string, storefrontPassword: string, media: string): Promise<void> {
  const probes = [
    { name: 'storefront-login', uri: uri('djs_v3_storefront', storefrontPassword, DATABASE), what: `djs_v3_storefront on ${DATABASE}` },
    { name: 'other-database', uri: uri('djs_v3_manager', managerPassword, 'djs_test'), what: 'djs_v3_manager on djs_test' },
    { name: 'empty-database', uri: uri('djs_v3_manager', managerPassword, EMPTY_DATABASE), what: `djs_v3_manager on the new, empty ${EMPTY_DATABASE}` },
  ]
  const creator = await open(superuserUri('djs_test'))
  try { await creator.query(`CREATE DATABASE ${EMPTY_DATABASE}`) } finally { await creator.end() }
  try {
    for (const probe of probes) {
      interrupted()
      const logName = `manager-identity-probe-${probe.name}.log`
      const child = await startManager({ ...managerEnvironment(managerPassword, media), DJS_DATABASE_URI: probe.uri }, logName)
      let described: string
      try {
        const outcome = await waitForV3Manager(base, { limitMs: 240_000, stopped: () => child.exitCode !== null || state.interrupted })
        interrupted()
        if (outcome.kind === 'ready') throw new Error(`the Manager became ready as ${probe.what}`)
        described = outcome.kind === 'refused' ? `not ready: login page ${outcome.page}, sign-in probe ${outcome.probe ?? 'no answer'}` : child.exitCode !== null ? `${managerServer()} exited (${child.exitCode})` : `not ready (${outcome.kind})`
      } finally { await stopServer(child, options.port, `the identity probe's Manager (${probe.name})`) }
      if (!readFileSync(path.join(logDirectory, logName), 'utf8').includes('Manager start-up refused')) throw new Error(`the Manager did not log its start-up refusal as ${probe.what}; see ${path.relative(root, logDirectory)}`)
      proof.push(`startup refusal (${managerServer()}): ${probe.what} → ${described}, « Manager start-up refused » logged; never ready`)
      log(`identity probe (${probe.name}): refused`)
    }
  } finally {
    const dropper = await open(superuserUri('djs_test'))
    try { await dropper.query(`DROP DATABASE IF EXISTS ${EMPTY_DATABASE} WITH (FORCE)`) } finally { await dropper.end() }
  }
  proof.push(`startup refusal: ${EMPTY_DATABASE} created for the probe and dropped`)
}

/**
 * Step 7b: `next dev` compiles a route on its first request, and a first compile while a page is open can make it reload
 * that page ("Fast Refresh had to perform a full reload"), which loses a client navigation or a status message in
 * flight. Every Manager route is therefore requested once, anonymously, before the specs: pages with GET, API routes with
 * an empty POST, which each answers with a refusal before any write. An anonymous write answered 2xx stops the run.
 * An API route that answers GET only (a POST would be refused by the proxy before the route is compiled) is
 * requested with GET; an anonymous read answered 2xx stops the run too.
 */
async function warmUp(): Promise<void> {
  const routes: { url: string; api: boolean; post: boolean }[] = []
  const walk = (directory: string, segments: string[]) => {
    if (!existsSync(directory)) return
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(directory, entry.name), [...segments, entry.name])
      else if (entry.name === 'page.tsx' || entry.name === 'route.ts') {
        const url = `/${segments.filter((segment) => !/^\(.*\)$/.test(segment) && !segment.startsWith('[[')).map((segment) => segment === '[locale]' ? 'fr' : segment.startsWith('[') ? '1' : segment).join('/')}`
        const api = entry.name === 'route.ts' && url.startsWith('/manager/api/')
        const methods = api ? [...readFileSync(path.join(directory, entry.name), 'utf8').matchAll(/export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g)].map((match) => match[1]) : []
        const post = api && !(methods.length > 0 && methods.every((method) => method === 'GET'))
        routes.push({ url, api, post })
      }
    }
  }
  walk(path.join(root, 'src', 'app', '(manager)'), ['(manager)'])
  walk(path.join(root, 'src', 'app', 'jewelry-media'), ['jewelry-media'])
  const answers = new Map<number, number>()
  const before = await businessSnapshot()
  for (const route of routes) {
    if (state.interrupted) throw new Error('interrupted')
    const response = await fetch(`${base}${route.url}`, route.post
      ? { method: 'POST', redirect: 'manual', headers: { origin: base, 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(180_000) }
      : { redirect: 'manual', signal: AbortSignal.timeout(180_000) })
    await response.arrayBuffer().catch(() => undefined)
    // The sign-out answers a request without a session cookie 200: there is nothing to revoke (src/cms/native-auth.ts).
    if (route.api && response.status < 300 && route.url !== '/manager/api/auth/logout') throw new Error(`the anonymous warm-up request to ${route.url} answered ${response.status}`)
    answers.set(response.status, (answers.get(response.status) ?? 0) + 1)
  }
  // No business data and no authentication state changed (counts, settings revision, currency, sessions, attempts).
  if (await businessSnapshot() !== before) throw new Error('the anonymous warm-up changed business data or authentication state')
  const summary = [...answers].sort(([a], [b]) => a - b).map(([status, count]) => `${count}×${status}`).join(', ')
  proof.push(`warm-up: ${routes.length} Manager routes compiled anonymously (${summary}); no anonymous write answered 2xx; business data and authentication state unchanged`)
  log(`warm-up: ${routes.length} routes (${summary})`)
}

function definers(): string {
  const manifest = JSON.parse(readFileSync(path.join(root, 'database', 'v3', 'profile', 'manifest.json'), 'utf8')) as { files: { file: string }[] }
  return manifest.files.map((each) => /^\d+-(\d{3})-/.exec(each.file)?.[1]).filter(Boolean).join(',')
}

async function runPlaywright(library: { id: number; filename: string }[], media: string): Promise<number> {
  const env: NodeJS.ProcessEnv = {
    ...operatingSystemEnvironment(), NODE_ENV: 'test', DJS_V3_E2E_LANE: '1', DJS_NATIVE_E2E_RUN: run, DJS_NATIVE_E2E_TOPOLOGY: 'v3', DJS_NATIVE_E2E_MANAGER_ORIGIN: base,
    DJS_NATIVE_E2E_CURRENCY: options.currency, DJS_NATIVE_E2E_LIBRARY: JSON.stringify(library), DJS_NATIVE_E2E_DEFINERS: definers(),
    // Read-only verification queries and the disposable-database check of the specs (the marker on djs_test of this
    // run's server), and the V3 database itself, checked by its comment; fixture steps outside the application.
    DJS_DATABASE_MODE: 'test', DJS_DATABASE_URI: superuserUri('djs_test'), DJS_TEST_DATABASE_MARKER: secrets.marker, DJS_V3_E2E_VERIFY_URI: superuserUri(DATABASE),
    DJS_V3_E2E_CONTAINER: container, DJS_V3_E2E_MEDIA: media, DJS_OWNER_EMAIL: ownerEmail, DJS_OWNER_PASSWORD: secrets.owner,
    // --lane-manager-production: the Manager is a production build (e2e/v3/30 expects its production headers).
    ...(options.managerProduction && { DJS_V3_E2E_MANAGER_PRODUCTION: '1' }),
    // --lane-storefront: the storefront's origin (e2e/native/support.ts then runs the storefront steps).
    ...(options.storefront && { DJS_NATIVE_E2E_STOREFRONT_ORIGIN: storefrontBase }),
    // The storefront's store mode, and the live store's public origin and test settings (e2e/v3/29).
    DJS_NATIVE_E2E_STORE_MODE: options.storeMode,
    ...(options.storeMode === 'live' && { DJS_NATIVE_E2E_PUBLIC_ORIGIN: LIVE_ORIGIN, DJS_NATIVE_E2E_LIVE_STORE: JSON.stringify(LIVE_STORE) }),
  }
  state.playwright = spawn(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', '--config', 'playwright.v3.config.ts', ...options.playwright], { cwd: root, env, stdio: 'inherit', windowsHide: true })
  const [code, signal] = await once(state.playwright, 'close') as [number | null, NodeJS.Signals | null]
  return code ?? (signal ? 1 : 1)
}

async function cleanup(): Promise<string[]> {
  const problems: string[] = []
  await stopProcess(state.playwright).catch(() => problems.push('Playwright did not stop'))
  if (state.containerCreated && !state.paused) recordSkew('at the end', await clockSkew())
  if (state.storefront) {
    // The storefront first; its login must then hold no connection (the shutdown released them).
    await stopServer(state.storefront, options.storefrontPort, 'the storefront').catch((error: unknown) => problems.push(error instanceof Error ? error.message : 'the storefront did not stop'))
    if (state.containerCreated && !state.paused) {
      let left = -1
      for (let tries = 0; tries < 50; tries++) { left = await storefrontConnections().catch(() => -1); if (left === 0) break; await delay(200) }
      if (left === 0) proof.push('storefront stopped: djs_v3_storefront holds no connection')
      else problems.push(`djs_v3_storefront still holds ${left} connection(s) after the storefront stopped`)
    }
  }
  await stopServer(state.manager, options.port, 'the Manager').catch((error: unknown) => problems.push(error instanceof Error ? error.message : 'the Manager did not stop'))
  // A server whose stop failed during a probe: its group is still recorded. It is killed here and reported.
  for (const pgid of [...serverGroups]) {
    signalGroup(pgid, 'SIGKILL')
    const gone = await waitUntil(() => !groupAlive(pgid), 5_000)
    if (gone) serverGroups.delete(pgid)
    problems.push(`a server's process group (${pgid}) was still running at the end; ${gone ? 'killed' : 'it survived SIGKILL'}`)
  }
  if (state.containerCreated) {
    const label = docker(['inspect', '--type', 'container', '--format', '{{index .Config.Labels "djs.v3-e2e-run"}}', container])
    if (label.status === 0 && (label.stdout ?? '').trim() === run) {
      if (docker(['rm', '-fv', container]).status === 0) proof.push(`removed ${container} and its anonymous volumes`)
      else problems.push(`docker rm -fv ${container} failed`)
    } else if (label.status === 0) problems.push(`${container} does not carry this run's label; not removed`)
  }
  if (state.work) {
    try { rmSync(state.work, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }); proof.push('removed the run\'s temporary folder (credentials home, media)') } catch { problems.push(`could not remove ${state.work}`) }
  }
  const restored: string[] = []
  for (const [file, before] of state.watched) {
    const full = path.join(root, file)
    const now = existsSync(full) ? readFileSync(full) : null
    if (before === null && now !== null) { rmSync(full, { force: true }); restored.push(`removed ${file}`) } else if (before !== null && (now === null || !now.equals(before))) { writeFileSync(full, before); restored.push(`restored ${file}`) }
  }
  proof.push(`checkout (${managerServer()}${options.storefront ? ' and the storefront build' : ''}${options.managerProduction ? ' and the Manager build' : ''}): ${restored.length ? restored.join(', ') : 'no watched checkout file changed'}`)
  // The proof: every watched file is byte for byte as before the run (or still absent).
  const changed = [...state.watched].filter(([file, before]) => {
    const full = path.join(root, file)
    const now = existsSync(full) ? readFileSync(full) : null
    return before === null ? now !== null : now === null || !now.equals(before)
  }).map(([file]) => file)
  if (changed.length) problems.push(`the checkout differs from the start: ${changed.join(', ')}`)
  else if (state.watched.size) proof.push(`checkout unchanged: ${[...state.watched.keys()].join(', ')} as before the run`)
  // A log that holds a secret of the run is deleted.
  const values = [...Object.values(secrets), ...state.runtimeSecrets].filter(Boolean)
  if (existsSync(logDirectory)) {
    for (const file of readdirSync(logDirectory)) {
      const full = path.join(logDirectory, file)
      if (values.some((value) => readFileSync(full, 'utf8').includes(value))) { rmSync(full, { force: true }); problems.push(`deleted ${file}: it held a secret of the run`) }
    }
  }
  return problems
}

/**
 * After a failed run, these go to artifacts/v3-e2e-diagnostics/<run>/, sanitized and checked
 * (scripts/e2e-diagnostics.ts):
 * - the logs the cleanup kept;
 * - the lane's state at the failure;
 * - when Playwright ran, its JSON results and the failed tests' error contexts.
 * CI checks that folder again before it uploads it (scripts/check-e2e-diagnostics.ts). The end of each exported log is
 * printed too, so that the job log keeps it if the upload is refused.
 */
function writeDiagnostics(atFailure: readonly string[]): void {
  const sources: DiagnosticsSource[] = [{ name: 'lane-state-at-failure.txt', text: `${atFailure.join('\n')}\n` }]
  if (existsSync(logDirectory)) for (const file of readdirSync(logDirectory).sort()) sources.push({ name: file, file: path.join(logDirectory, file) })
  const results = path.join(root, 'test-results', 'v3-e2e')
  // Only this run's results: Playwright empties its output folder when it starts.
  if (state.playwright && existsSync(results)) {
    for (const entry of readdirSync(results, { withFileTypes: true })) {
      if (entry.isFile() && entry.name === 'results.json') sources.push({ name: 'playwright-results.json', file: path.join(results, entry.name) })
      else if (entry.isDirectory() && existsSync(path.join(results, entry.name, 'error-context.md'))) {
        sources.push({ name: `playwright-${entry.name.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100)}-error-context.md`, file: path.join(results, entry.name, 'error-context.md') })
      }
    }
  }
  const destination = path.join(root, 'artifacts', 'v3-e2e-diagnostics', run)
  const result = exportDiagnostics(sources, destination, diagnosticsContext())
  const withheld = result.withheld.map((entry) => `${entry.name} (${entry.reasons.join(', ')})`)
  log(`diagnostics: ${path.relative(root, destination)}: ${result.exported.length} file(s) exported${withheld.length ? `; withheld: ${withheld.join('; ')}` : ''}`)
  for (const name of result.exported.filter((each) => each.endsWith('.log'))) {
    const lines = readFileSync(path.join(destination, name), 'utf8').trimEnd().split('\n').slice(-15)
    log(`end of ${name} (sanitized):`)
    for (const line of lines) console.log(`  | ${line}`)
  }
}

let exitCode = 1
for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) process.on(signal, () => { state.interrupted = true })
try {
  await preconditions()
  for (const file of DEV_WATCHED_FILES) { const full = path.join(root, file); state.watched.set(file, existsSync(full) ? readFileSync(full) : null) }
  log(`run ${run}: Manager ${base}, database 127.0.0.1:${options.dbPort} (${options.image}), store ${options.currency}${options.storefront ? `, storefront ${storefrontBase} (${options.storeMode})` : ''}`)
  state.work = mkdtempSync(path.join(os.tmpdir(), `djs-v3-e2e-${run}-`))
  const home = path.join(state.work, 'home')
  const media = path.join(state.work, 'media')
  mkdirSync(media, { recursive: true })
  await createServer()
  interrupted()
  const { library, managerPassword, storefrontPassword } = await installProfile(home, media)
  interrupted()
  // The storefront is built before any `next dev` of the Manager runs in this checkout; then the Manager's production
  // build, with --lane-manager-production.
  if (options.storefront) buildStorefront(storefrontPassword, media)
  interrupted()
  if (options.managerProduction) buildManager(managerPassword, media)
  interrupted()
  if (options.startupProbe) {
    await startupProbe(managerPassword, media, storefrontPassword)
    interrupted()
    await identityProbes(managerPassword, storefrontPassword, media)
  } else proof.push('startup refusal: NOT RUN (--lane-skip-startup-probe)')
  interrupted()
  // Live mode's start-up refusals (always run in live mode), then its fixture store.
  if (options.storeMode === 'live') {
    await liveStartupProbes(storefrontPassword, media)
    await liveStoreFixture()
  }
  interrupted()
  state.manager = await startManager(managerEnvironment(managerPassword, media), 'manager.log')
  const readiness = await waitForV3Manager(base, { limitMs: 900_000, stopped: () => state.manager?.exitCode !== null || state.interrupted })
  if (readiness.kind !== 'ready') throw new Error(`the Manager is not ready (${readiness.kind === 'refused' ? `login page ${readiness.page}, sign-in probe ${readiness.probe ?? 'no answer'}` : readiness.kind}); see ${path.relative(root, logDirectory)}`)
  proof.push(`Manager: ${options.managerProduction ? 'npm start (scripts/start.mjs, then next start) of the production build, NODE_ENV=production, DJS_LOCAL_PRODUCTION_WRITES=1,' : 'next dev'} on ${base} as djs_v3_manager (DJS_DATABASE_AUTHORITY=v3), ready (login 200, sign-in probe 401); no writer, issuer, installer or superuser setting`)
  log(`Manager ready on ${base}`)
  if (options.managerProduction) proof.push('warm-up: not needed (npm run build compiled every route)')
  else await warmUp()
  interrupted()
  if (options.storefront) {
    // `npm start` of the storefront, as djs_v3_storefront only; ready when /fr and /ar serve the V3 catalogue.
    const before = await storefrontConnections()
    state.storefront = await startStorefront(storefrontPassword, media, 'storefront.log', options.storeMode === 'live' ? LIVE_ENVIRONMENT : {})
    const ready = await waitForV3Storefront(storefrontBase, { limitMs: 300_000, stopped: () => state.storefront?.exitCode !== null || state.interrupted })
    if (ready.kind !== 'ready') throw new Error(`the storefront is not ready (${ready.kind === 'refused' ? `/fr ${ready.fr ?? 'no answer'}, /ar ${ready.ar ?? 'no answer'}` : ready.kind}); see ${path.relative(root, logDirectory)}`)
    const startLog = readFileSync(path.join(logDirectory, 'storefront.log'), 'utf8')
    if (!startLog.includes(`http://127.0.0.1:${options.storefrontPort}`)) throw new Error('npm start did not serve on the lane\'s storefront port')
    proof.push(`storefront: npm start (preflight, then next start) on ${storefrontBase} as djs_v3_storefront (DJS_DATABASE_AUTHORITY=v3, local mode, store mode ${options.storeMode}${options.storeMode === 'live' ? `, public origin ${LIVE_ORIGIN}` : ''}), ready (/fr and /ar 200); djs_v3_storefront connections ${before} before start; logins on ${DATABASE} once ready: ${await connectedLogins()}`)
    log(`storefront ready on ${storefrontBase}`)
  }
  interrupted()
  exitCode = await runPlaywright(library, media)
  if (options.storefront) proof.push(`logins on ${DATABASE} after the specs: ${await connectedLogins().catch(() => 'not measured')}`)
} catch (error) {
  exitCode = error instanceof V3Refusal && !state.containerCreated ? 2 : 1
  console.error(`${tool}: ${error instanceof V3Refusal ? 'REFUSED' : 'FAILED'}: ${error instanceof Error ? error.message : 'unexpected error'}`)
} finally {
  // The lane's processes and ports when the run failed, before the cleanup ends them.
  const atFailure = exitCode !== 0 ? laneState() : []
  for (const line of atFailure) console.error(`${tool}: at the failure: ${line}`)
  const problems = await cleanup()
  for (const line of proof) log(`checked: ${line}`)
  for (const line of problems) log(`PROBLEM: ${line}`)
  if (problems.length && exitCode === 0) exitCode = 1
  if (exitCode !== 0) writeDiagnostics(atFailure)
  log(`logs: ${existsSync(logDirectory) ? path.relative(root, logDirectory) : 'none'}; exit ${exitCode}`)
}
process.exit(exitCode)
