// `npm run test:integration [-- <suite> ...] [--pg=17|16] [--keep-going]`: each integration suite
// (tests/integration/<suite>.test.ts) on a NEW, empty PostgreSQL server of its own, which this script creates and
// always removes. The suites create cluster-wide roles, so two suites never share a server, and none ever runs against
// the development database of `npm run setup`.
//
// For each suite, in order:
// 1. `docker run` of postgres:<major>-alpine on 127.0.0.1:<free port>, its data on tmpfs (nothing persists), labelled
//    store-manager.disposable=test, with a random superuser password;
// 2. readiness: the server log says "ready to accept connections" twice (after the init restart);
// 3. emptiness: no relation in public, no role but postgres, no database but postgres and djs_test; postgres is a
//    superuser. Anything else refuses the run;
// 4. the test settings, passed to the child processes' environment only (never written to disk): test mode, the
//    server's URI, a random signing secret and a random 32-hex marker;
// 5. the marker (scripts/mark-test-database.ts, DJS_ALLOW_MARK_NEW_TEST_DB=1), the migrations (scripts/migrate.ts),
//    and a check that the migrated database holds no fixture row;
// 6. `vitest run --project integration tests/integration/<suite>.test.ts` with DJS_V3_FRESH_SERVER_VERIFIED=1;
// 7. `docker rm -f` of the container, whatever happened.
// Exit status: 0 when every suite passed; 1 when one failed; 2 when the run was refused.
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readdirSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const log = (line: string) => console.log(`test:integration: ${line}`)

class Refusal extends Error {}

function run(command: string, args: string[], options: { env?: NodeJS.ProcessEnv; inherit?: boolean; timeout?: number } = {}) {
  const result = spawnSync(command, args, {
    cwd: root, encoding: 'utf8', windowsHide: true, env: options.env ?? process.env, timeout: options.timeout ?? 120_000,
    stdio: options.inherit ? 'inherit' : 'pipe',
  })
  return { status: result.status, stdout: (result.stdout ?? '').trim(), stderr: (result.stderr ?? '').trim() }
}

function parse(argv: string[]): { suites: string[]; major: '16' | '17'; keepGoing: boolean } {
  const available = readdirSync(path.join(root, 'tests', 'integration')).filter((f) => f.endsWith('.test.ts')).map((f) => f.slice(0, -'.test.ts'.length)).sort()
  let major: '16' | '17' = '17'
  let keepGoing = false
  const suites: string[] = []
  for (const argument of argv) {
    if (argument === '--pg=16' || argument === '--pg=17') { major = argument.slice(5) as '16' | '17'; continue }
    if (argument === '--keep-going') { keepGoing = true; continue }
    if (!available.includes(argument)) throw new Refusal(`unknown suite ${argument} (available: ${available.join(', ')})`)
    suites.push(argument)
  }
  return { suites: suites.length ? suites : available, major, keepGoing }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => (address && typeof address !== 'string' ? resolve(address.port) : reject(new Error('no port'))))
    })
  })
}

async function waitReady(name: string): Promise<void> {
  for (let i = 0; i < 120; i++) {
    const logs = spawnSync('docker', ['logs', name], { encoding: 'utf8', windowsHide: true })
    const text = `${logs.stdout ?? ''}${logs.stderr ?? ''}`
    if ((text.match(/database system is ready to accept connections/g) ?? []).length >= 2) return
    await delay(1000)
  }
  throw new Refusal(`PostgreSQL in ${name} did not become ready`)
}

function sql(name: string, statement: string): string {
  const result = run('docker', ['exec', name, 'psql', '-U', 'postgres', '-d', 'djs_test', '-v', 'ON_ERROR_STOP=1', '-tAc', statement])
  if (result.status !== 0) throw new Refusal(`psql in ${name} failed: ${result.stderr}`)
  return result.stdout
}

async function runSuite(suite: string, major: string): Promise<boolean> {
  const image = `postgres:${major}-alpine`
  const name = `store-manager-it-${suite}-${randomBytes(3).toString('hex')}`
  const port = await freePort()
  const password = randomBytes(18).toString('hex')
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'test',
    DJS_DATABASE_MODE: 'test',
    DJS_DATABASE_URI: `postgresql://postgres:${password}@127.0.0.1:${port}/djs_test`,
    DJS_PAYLOAD_SECRET: randomBytes(32).toString('hex'),
    DJS_TRUSTED_ORIGINS: 'http://127.0.0.1:3420,http://127.0.0.1:3421',
    DJS_CATALOG_SOURCE: 'cms',
    DJS_MEDIA_STORAGE: 'local',
    DJS_PUBLIC_CATALOG_ENABLED: 'true',
    DJS_TEST_DATABASE_MARKER: randomBytes(16).toString('hex').toUpperCase(),
  }
  for (const key of ['DJS_DATABASE_AUTHORITY', 'DJS_RUNTIME_IDENTITY', 'DJS_V3_HOME', 'DJS_ALLOW_MARK_NEW_TEST_DB', 'DJS_V3_FRESH_SERVER_VERIFIED']) delete env[key]
  log(`${suite}: ${image} as ${name} on 127.0.0.1:${port}`)
  const started = run('docker', ['run', '-d', '--name', name, '--label', 'store-manager.disposable=test', '-p', `127.0.0.1:${port}:5432`,
    '--tmpfs', '/var/lib/postgresql/data:rw', '-e', 'POSTGRES_USER=postgres', '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_DB=djs_test', image],
  { env: { ...process.env, POSTGRES_PASSWORD: password } })
  if (started.status !== 0) {
    // `docker run` can create the container and then fail to start it (a port taken or reserved by the host meanwhile):
    // remove what it left under this run's unique name, as step 7 does.
    run('docker', ['rm', '-f', '-v', name])
    throw new Refusal(`docker run failed: ${started.stderr}`)
  }
  try {
    await waitReady(name)
    const relations = sql(name, "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'")
    const roles = sql(name, "SELECT count(*) FROM pg_roles WHERE rolname <> 'postgres' AND rolname NOT LIKE 'pg\\_%'")
    const databases = sql(name, "SELECT count(*) FROM pg_database WHERE datname NOT IN ('postgres', 'djs_test', 'template0', 'template1')")
    if (relations !== '0' || roles !== '0' || databases !== '0') throw new Refusal(`the new server is not empty (${relations} relations, ${roles} roles, ${databases} databases)`)
    if (sql(name, "SELECT rolsuper FROM pg_roles WHERE rolname = 'postgres'") !== 't') throw new Refusal('the postgres role is not a superuser')
    const tsx = ['--import', 'tsx']
    if (run(process.execPath, [...tsx, 'scripts/mark-test-database.ts'], { env: { ...env, DJS_ALLOW_MARK_NEW_TEST_DB: '1' } }).status !== 0) throw new Refusal('marking the test database failed')
    const migrated = run(process.execPath, [...tsx, 'scripts/migrate.ts'], { env, timeout: 600_000 })
    if (migrated.status !== 0) throw new Refusal(`the migrations failed: ${migrated.stderr.split('\n').slice(-5).join(' ')}`)
    const fixtures = sql(name, 'SELECT (SELECT count(*) FROM users) + (SELECT count(*) FROM jewelry_products) + (SELECT count(*) FROM jewelry_collections) + (SELECT count(*) FROM jewelry_media)')
    if (fixtures !== '0') throw new Refusal('the migrated database has fixture rows')
    const vitest = path.join(root, 'node_modules', 'vitest', 'vitest.mjs')
    const tested = run(process.execPath, [vitest, 'run', '--project', 'integration', `tests/integration/${suite}.test.ts`],
      { env: { ...env, DJS_V3_FRESH_SERVER_VERIFIED: '1' }, inherit: true, timeout: 3_600_000 })
    log(`${suite}: ${tested.status === 0 ? 'PASSED' : `FAILED (exit ${tested.status})`}`)
    return tested.status === 0
  } finally {
    run('docker', ['rm', '-f', '-v', name])
  }
}

let code = 0
try {
  const { suites, major, keepGoing } = parse(process.argv.slice(2))
  if (run('docker', ['version', '--format', '{{.Server.Version}}']).status !== 0) throw new Refusal('Docker is not running')
  if (run('docker', ['image', 'inspect', `postgres:${major}-alpine`, '--format', '{{.Id}}']).status !== 0) throw new Refusal(`the image postgres:${major}-alpine is not present: run docker pull postgres:${major}-alpine`)
  const results: [string, boolean][] = []
  for (const suite of suites) {
    const passed = await runSuite(suite, major)
    results.push([suite, passed])
    if (!passed && !keepGoing) break
  }
  for (const [suite, passed] of results) log(`${passed ? 'PASS' : 'FAIL'} ${suite} (PostgreSQL ${major})`)
  if (results.some(([, passed]) => !passed) || results.length < suites.length) code = 1
} catch (error) {
  console.error(`test:integration: ${error instanceof Refusal ? 'REFUSED' : 'FAILED'}: ${error instanceof Error ? error.message : String(error)}`)
  code = error instanceof Refusal ? 2 : 1
}
process.exit(code)
