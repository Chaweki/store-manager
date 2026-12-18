// A complete V3 install on the run's disposable server, for the suites that need the Manager's own connection provider:
// the migrations and the 22 profile files applied by the installer role, the installer's post-install steps (its
// non-admin memberships revoked, PUBLIC's TEMPORARY revoked, the runtime logins' passwords), the first owner and the
// synthetic catalogue. The Manager reaches PostgreSQL through a plain TCP forwarder on loopback, so a suite can cut the
// database off (close the forwarder) and bring it back on the same port.
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Client } from 'pg'
import { expect } from 'vitest'

import { assertDisposableTestDatabase, testDatabaseSettings } from '@/cms/test-database'
import { migrations } from '@/migrations'
import { runMigrations } from '@/server/db/migrations'
import { PUBLIC_COLLECTIONS_FILE, V3_PROFILE_ROLES } from '../../database/v3/profile-manifest'
import { applyV3File, installerMemberships, readV3Profile } from '../../database/v3/install'
import { createFirstOwner } from '../../scripts/bootstrap-owner'
import { seedCatalog } from '../../scripts/seed-catalog'

export const INSTALLER = 'djs_v3_installer'
export const OWNER_EMAIL = 'owner@store-manager.invalid'
export const TRUSTED_ORIGIN = 'http://127.0.0.1:3420'
const hex = () => randomBytes(18).toString('hex') // hex only: safe inside a quoted literal

export type Forwarder = { readonly port: number; close(): Promise<void> }

/** A loopback TCP forwarder to the database server; `close` ends every forwarded connection and stops listening. */
export async function startForwarder(backend: { host: string; port: number }, port = 0): Promise<Forwarder> {
  const sockets = new Set<net.Socket>()
  const server = net.createServer((client) => {
    const upstream = net.connect(backend.port, backend.host)
    for (const socket of [client, upstream]) { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => undefined) }
    client.pipe(upstream).pipe(client)
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve()) })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('forwarder address')
  return {
    port: address.port,
    close: () => new Promise<void>((resolve) => { for (const socket of sockets) socket.destroy(); server.close(() => resolve()) }),
  }
}

export type LocalFixture = {
  readonly database: string
  readonly passwords: { readonly installer: string; readonly manager: string; readonly storefront: string; readonly owner: string }
  readonly secret: string
  readonly admin: Client
  readonly ownerId: number
  readonly media: string
  forwarder: Forwarder
  readonly backend: { readonly host: string; readonly port: number }
  uriFor(user: string, password: string, database?: string): string
  /** The Manager's environment in local development, through the forwarder on `port`. */
  managerEnv(port: number, change?: Record<string, string | undefined>): Record<string, string | undefined>
  close(): Promise<void>
}

const open = async (uri: string) => { const c = new Client({ connectionString: uri }); c.on('error', () => undefined); await c.connect(); return c }

export async function prepareLocalFixture(database: string): Promise<LocalFixture> {
  expect(process.env.DJS_V3_FRESH_SERVER_VERIFIED, 'run on a new server of its own (scripts/test-integration.ts)').toBe('1')
  expect(database, 'a djs_v3_* database (the V3 Manager refuses any other name)').toMatch(/^djs_v3_[a-z0-9_]{1,56}$/)
  await assertDisposableTestDatabase()
  const server = new URL(testDatabaseSettings().raw)
  const uriFor = (user: string, password: string, name = database) => {
    const u = new URL(server.toString())
    u.username = user
    u.password = password
    u.pathname = `/${name}`
    return u.toString()
  }
  const passwords = { installer: hex(), manager: hex(), storefront: hex(), owner: randomBytes(15).toString('base64url') }
  const secret = randomBytes(32).toString('hex')
  const superuser = await open(server.toString())
  try {
    expect((await superuser.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ANY ($1::text[])', [[...V3_PROFILE_ROLES]])).rows[0].n, 'no V3 role before the test').toBe(0)
    await superuser.query(`CREATE ROLE ${INSTALLER} LOGIN CREATEROLE NOSUPERUSER NOCREATEDB NOREPLICATION NOBYPASSRLS PASSWORD '${passwords.installer}'`)
    await superuser.query(`CREATE DATABASE ${database} OWNER ${INSTALLER}`)
  } finally { await superuser.end() }
  const media = mkdtempSync(path.join(os.tmpdir(), `${database}-media-`))
  const asInstaller = () => open(uriFor(INSTALLER, passwords.installer))
  const migrator = await asInstaller()
  try { await runMigrations(migrator, migrations) } finally { await migrator.end() }
  const steps = readV3Profile(process.cwd())
  expect([steps.length, steps.at(-1)!.file]).toEqual([22, PUBLIC_COLLECTIONS_FILE])
  for (const step of steps) await applyV3File(asInstaller, database, step)
  const setup = await asInstaller()
  try {
    for (const m of await installerMemberships(setup)) if (m.grantor === INSTALLER && !m.admin) await setup.query(`REVOKE ${m.role} FROM CURRENT_USER GRANTED BY CURRENT_USER`)
    await setup.query(`REVOKE TEMPORARY ON DATABASE ${database} FROM PUBLIC`)
    await setup.query(`ALTER ROLE djs_v3_manager PASSWORD '${passwords.manager}'`)
    await setup.query(`ALTER ROLE djs_v3_storefront PASSWORD '${passwords.storefront}'`)
    expect(await createFirstOwner(setup, OWNER_EMAIL, passwords.owner)).toBe(true)
    await seedCatalog(setup)
  } finally { await setup.end() }
  const admin = await open(uriFor(server.username, decodeURIComponent(server.password)))
  const ownerId = (await admin.query('SELECT id FROM public.users WHERE email = $1', [OWNER_EMAIL])).rows[0].id as number
  await admin.query("UPDATE public.store_currency SET currency = 'USD'")
  await admin.query('INSERT INTO public.gold_quotes (karat, revision, usd_per_gram, created_by_id) VALUES ($1, 1, $2, $3)', ['18', '70.0000', ownerId])
  const backend = { host: '127.0.0.1', port: Number(server.port) }
  const fixture: LocalFixture = {
    database, passwords, secret, admin, ownerId, media, backend,
    forwarder: await startForwarder(backend),
    uriFor,
    managerEnv(port, change = {}) {
      return {
        NODE_ENV: 'test', DJS_RUNTIME_IDENTITY: 'manager', DJS_DATABASE_AUTHORITY: 'v3', DJS_DATABASE_MODE: 'local',
        DJS_DATABASE_URI: `postgresql://djs_v3_manager:${passwords.manager}@127.0.0.1:${port}/${database}`,
        DJS_PAYLOAD_SECRET: secret, DJS_TRUSTED_ORIGINS: TRUSTED_ORIGIN, DJS_MEDIA_STORAGE: 'local', DJS_MEDIA_LOCAL_DIRECTORY: media,
        ...change,
      }
    },
    async close() {
      await fixture.forwarder.close().catch(() => undefined)
      await admin.end().catch(() => undefined)
      rmSync(media, { recursive: true, force: true })
    },
  }
  return fixture
}
