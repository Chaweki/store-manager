// The existing Manager's runtime wiring, authentication, session authority and representative reads on
// the V3 profile, on a new server of its own (scripts/test-integration.ts, which sets DJS_V3_FRESH_SERVER_VERIFIED=1:
// `npm run test:integration -- v3-manager`, PostgreSQL 17, or `--pg=16`).
//
// The server's superuser only prepares a CREATEROLE, non-superuser installer and the databases it owns; the V3 profile is
// installed by the local installer (installV3Local), as `npm run setup` does. Then the Manager's own code runs, with
// its environment set as `npm run dev` sets it (DJS_DATABASE_AUTHORITY=v3, the djs_v3_manager login): the provider
// (managerNativeProvider / managerDatabase), the sign-in and session modules, the session lookup every Manager request
// makes (nativeOwnerSession), the runtime hold (holdOwnerSession) and the Manager's native reads. Destructive scenarios
// (the write gate closed, the rate limit, a server outage) run here only, never against the persistent development
// database.
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, connect as tcpConnect, type Server, type Socket } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { assertManagerDatabaseStartup } from '@/cms/manager-startup'
import { nativeOwnerSession } from '@/cms/native-auth'
import { assertV3Authority, closeManagerNativeProvider, managerDatabase, managerNativeConfiguration, managerNativeProvider } from '@/cms/native-database'
import { readCollectionDraftList, readLatestProductList, readMediaLibrary, readStoreCurrency, readStoreSettings } from '@/cms/native-reads'
import { assertDisposableTestDatabase, testDatabaseSettings } from '@/cms/test-database'
import { readGoldQuoteHistory } from '@/cms/gold-quotes'
import { AuthorityFenced, AuthorityRateLimited, AuthorityRefused, holdOwnerSession } from '@/server/auth/authority-hold'
import { signIn } from '@/server/auth/login'
import type { AuthDependencies } from '@/server/auth/policy'
import { sessionSigningKey } from '@/server/auth/session-token'
import { authenticateSession, revealSessionId, revealSessionToken, signOut } from '@/server/auth/sessions'
import { createNativeConnectionProvider } from '@/server/db/pool'
import { withTransaction } from '@/server/db/transaction'
import { V3_PROFILE_ROLES } from '../../database/v3/profile-manifest'
import { readPrivateEnvFile } from '../../database/v3/credentials'
import { installV3Local, localTarget, runtimeCredentialsFile } from '../../database/v3/local'
import { createFirstOwner } from '../../scripts/bootstrap-owner'

const ROOT = process.cwd()
const INSTALLER = 'djs_v3_installer'
const DATABASE = 'djs_v3_manager_it'
const EMPTY = 'djs_v3_empty_it'
const OWNER_EMAIL = 'owner@maison-ondaine.invalid'
const ownerPassword = randomBytes(15).toString('base64url')
const installerPassword = randomBytes(18).toString('hex')
const secret = randomBytes(32).toString('hex')
let home = ''
let admin: Client
let managerPassword = ''

let serverUri = ''
/** The disposable server's superuser URI, read once before any test switches the environment to the Manager's. */
const server = () => new URL(serverUri || (serverUri = testDatabaseSettings().raw))
const uriFor = (user: string, password: string, database: string, port?: number) => {
  const u = server()
  u.username = user
  u.password = password
  u.pathname = `/${database}`
  if (port) u.port = String(port)
  return u.toString()
}
const open = async (uri: string) => { const c = new Client({ connectionString: uri }); c.on('error', () => undefined); await c.connect(); return c }
const asSuperuser = (database: string) => open(uriFor(server().username, decodeURIComponent(server().password), database))
const managerUri = (database = DATABASE, port?: number, password = managerPassword) => uriFor('djs_v3_manager', password, database, port)
/** The Manager's environment as `npm run dev` sets it (the test's own database variables are replaced). */
const v3Env = (uri: string) => ({ DJS_RUNTIME_IDENTITY: 'manager', DJS_DATABASE_MODE: 'local', DJS_DATABASE_AUTHORITY: 'v3', DJS_DATABASE_URI: uri, DJS_PAYLOAD_SECRET: secret })
function setManagerEnv(uri: string): void {
  for (const [key, value] of Object.entries(v3Env(uri))) vi.stubEnv(key, value)
  vi.stubEnv('DJS_TEST_DATABASE_MARKER', undefined as unknown as string)
}
const deps = (): AuthDependencies => ({ signingKey: sessionSigningKey(secret), now: () => Date.now() })
const holds = async () => (await admin.query('SELECT count(*)::int AS n FROM public.djs_v3_holds')).rows[0].n as number
let main: Client

/** A local TCP forwarder in front of the server: closing it ends every connection through it (a database outage). */
function forwarder(port = 0): Promise<{ port: number; close: () => Promise<void> }> {
  const target = Number(server().port)
  const sockets = new Set<Socket>()
  const proxy: Server = createServer((socket) => {
    const upstream = tcpConnect(target, '127.0.0.1')
    sockets.add(socket)
    sockets.add(upstream)
    socket.pipe(upstream).pipe(socket)
    socket.on('error', () => upstream.destroy())
    upstream.on('error', () => socket.destroy())
    socket.on('close', () => { sockets.delete(socket); upstream.destroy() })
    upstream.on('close', () => { sockets.delete(upstream); socket.destroy() })
  })
  return new Promise((resolve) => proxy.listen(port, '127.0.0.1', () => {
    const address = proxy.address()
    if (!address || typeof address === 'string') throw new Error('no forwarder port')
    resolve({ port: address.port, close: () => new Promise((done) => { for (const s of sockets) s.destroy(); proxy.close(() => done()) }) })
  }))
}

beforeAll(async () => {
  expect(process.env.DJS_V3_FRESH_SERVER_VERIFIED, 'run on a new server of its own (npm run test:integration -- v3-manager)').toBe('1')
  await assertDisposableTestDatabase()
  admin = await asSuperuser('djs_test')
  expect((await admin.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ANY ($1::text[])', [[...V3_PROFILE_ROLES]])).rows[0].n, 'no V3 role before the test').toBe(0)
  await admin.query(`CREATE ROLE ${INSTALLER} LOGIN CREATEROLE NOSUPERUSER NOCREATEDB NOREPLICATION NOBYPASSRLS PASSWORD '${installerPassword}'`)
  await admin.query(`CREATE DATABASE ${DATABASE} OWNER ${INSTALLER}`)
  await admin.query(`CREATE DATABASE ${EMPTY} OWNER ${INSTALLER}`)
  await admin.end()
  home = mkdtempSync(path.join(os.tmpdir(), 'djs-v3-manager-it-'))
  const target = localTarget(uriFor(INSTALLER, installerPassword, DATABASE), DATABASE)
  const outcome = await installV3Local(target, { root: ROOT, home })
  expect(outcome.state).toBe('installed')
  const installer = await open(uriFor(INSTALLER, installerPassword, DATABASE))
  try { expect(await createFirstOwner(installer, OWNER_EMAIL, ownerPassword)).toBe(true) } finally { await installer.end() }
  managerPassword = readPrivateEnvFile(runtimeCredentialsFile(home, DATABASE), ['DJS_V3_MANAGER_PASSWORD'], 'test')!.DJS_V3_MANAGER_PASSWORD
  // An empty V3-named database: no profile, PUBLIC's TEMPORARY revoked (so the identity policy passes and only the V3
  // authority check can refuse it).
  const empty = await open(uriFor(INSTALLER, installerPassword, EMPTY))
  try { await empty.query(`REVOKE TEMPORARY ON DATABASE ${EMPTY} FROM PUBLIC`) } finally { await empty.end() }
  admin = await asSuperuser(DATABASE)
  main = admin
}, 240_000)

afterAll(async () => {
  await closeManagerNativeProvider()
  vi.unstubAllEnvs()
  await main?.end().catch(() => undefined)
  if (home) rmSync(home, { recursive: true, force: true })
})

describe('the Manager runtime on the V3 authority', () => {
  it('opens its provider as djs_v3_manager, on the confirmed database, after the V3 authority check', async () => {
    setManagerEnv(managerUri())
    await closeManagerNativeProvider()
    const provider = await managerDatabase()
    const who = (await provider.query("SELECT current_user::text AS u, session_user::text AS s, pg_catalog.current_database()::text AS d, pg_catalog.current_setting('application_name') AS app")).rows[0]
    expect(who).toEqual({ u: 'djs_v3_manager', s: 'djs_v3_manager', d: DATABASE, app: 'djs-native' })
    // The role is the restricted one the verifier checks: no attribute, no membership.
    const role = (await admin.query("SELECT rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolreplication, (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid) AS memberships FROM pg_roles r WHERE rolname = 'djs_v3_manager'")).rows[0]
    expect(role).toEqual({ rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolbypassrls: false, rolreplication: false, memberships: 0 })
  })

  it('never falls back to a privileged login: the configuration refuses them, and so does the identity policy on a connection', async () => {
    for (const login of [INSTALLER, server().username, 'djs_v3_storefront']) {
      expect(managerNativeConfiguration(v3Env(uriFor(login, 'x', DATABASE)))).toBeNull()
    }
    // Even if a configuration named them, every connection is refused before its first use.
    for (const [user, password] of [[INSTALLER, installerPassword], [server().username, decodeURIComponent(server().password)]] as const) {
      const provider = createNativeConnectionProvider({ connectionString: uriFor(user, password, DATABASE), ssl: false, max: 1, connectionTimeoutMillis: 5000 }, { user, database: DATABASE })
      await expect(provider.query('SELECT 1')).rejects.toMatchObject({ category: 'unavailable', reason: expect.stringMatching(/^(role-attributes|database-privileges|object-ownership|schema-privileges)$/) })
      await provider.close()
    }
  })

  it('refuses an incompatible database (no V3 authority) and invalid credentials: no provider, managerDatabase throws its fixed error', async () => {
    const empty = createNativeConnectionProvider({ connectionString: managerUri(EMPTY), ssl: false, max: 1, connectionTimeoutMillis: 5000 }, { user: 'djs_v3_manager', database: EMPTY })
    try {
      expect((await empty.query('SELECT current_user::text AS u')).rows[0]).toEqual({ u: 'djs_v3_manager' }) // the identity policy passes
      await expect(assertV3Authority(empty)).rejects.toThrow('The Manager database does not hold the V3 authority')
    } finally { await empty.close() }
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    for (const uri of [managerUri(EMPTY), managerUri(DATABASE, undefined, 'wrong-password')]) {
      setManagerEnv(uri)
      await closeManagerNativeProvider()
      expect(await managerNativeProvider()).toBeNull()
      await expect(managerDatabase()).rejects.toThrow('Manager database unavailable')
    }
    vi.mocked(console.error).mockRestore()
  })

  it('fails closed while the database is unavailable and recovers on its own when it returns (pool recovery)', async () => {
    let proxy = await forwarder()
    const port = proxy.port
    setManagerEnv(managerUri(DATABASE, port))
    await closeManagerNativeProvider()
    const provider = await managerDatabase()
    expect((await provider.query('SELECT 1 AS one')).rows[0]).toEqual({ one: 1 })
    await proxy.close()
    await expect(provider.query('SELECT 1 AS one')).rejects.toBeDefined()
    await expect(provider.query('SELECT 1 AS one')).rejects.toBeDefined()
    proxy = await forwarder(port)
    try {
      let recovered = false
      for (let attempt = 0; attempt < 20 && !recovered; attempt++) {
        try { recovered = ((await provider.query('SELECT 1 AS one')).rows[0] as { one?: unknown } | undefined)?.one === 1 } catch { await new Promise((r) => setTimeout(r, 250)) }
      }
      expect(recovered).toBe(true)
      expect((await provider.query('SELECT current_user::text AS u')).rows[0]).toEqual({ u: 'djs_v3_manager' })
    } finally {
      await closeManagerNativeProvider()
      await proxy.close()
    }
  })
})

describe('the Manager\'s start-up readiness (assertManagerDatabaseStartup)', () => {
  const ready = async (uri: string) => {
    setManagerEnv(uri)
    await closeManagerNativeProvider()
    return assertManagerDatabaseStartup({ ...process.env })
  }
  const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => undefined)

  it('a valid runtime connection: ready, and the provider it leaves open runs as djs_v3_manager', async () => {
    await expect(ready(managerUri())).resolves.toBeUndefined()
    expect((await (await managerDatabase()).query('SELECT current_user::text AS u, session_user::text AS s')).rows[0]).toEqual({ u: 'djs_v3_manager', s: 'djs_v3_manager' })
  })

  it('invalid runtime credentials: start-up refused', async () => {
    const spy = quiet()
    await expect(ready(managerUri(DATABASE, undefined, 'wrong-password'))).rejects.toThrow('Manager start-up refused: database not ready')
    spy.mockRestore()
  })

  it('the database unavailable: start-up refused, also for a provider opened before the outage', async () => {
    const spy = quiet()
    const proxy = await forwarder()
    const port = proxy.port
    await proxy.close()
    await expect(ready(managerUri(DATABASE, port))).rejects.toThrow('Manager start-up refused: database not ready')
    const again = await forwarder(port)
    await expect(ready(managerUri(DATABASE, port))).resolves.toBeUndefined()
    await again.close()
    await expect(assertManagerDatabaseStartup({ ...process.env })).rejects.toThrow('Manager start-up refused: database not ready')
    await closeManagerNativeProvider()
    spy.mockRestore()
  })

  it('an incorrect runtime identity: another login is refused before any connection; a djs_v3_manager that gained a membership fails the identity policy', async () => {
    const spy = quiet()
    for (const [login, password] of [['djs_v3_storefront', 'x'], [INSTALLER, installerPassword], [server().username, decodeURIComponent(server().password)]] as const) {
      await expect(ready(uriFor(login, password, DATABASE))).rejects.toThrow('Manager start-up refused: database not ready')
    }
    await admin.query('GRANT djs_v3_storefront TO djs_v3_manager')
    try {
      await expect(ready(managerUri())).rejects.toThrow('Manager start-up refused: database not ready')
    } finally {
      await admin.query('REVOKE djs_v3_storefront FROM djs_v3_manager')
    }
    await expect(ready(managerUri())).resolves.toBeUndefined()
    spy.mockRestore()
  })

  it('an incompatible database authority (a djs_v3_* database without the V3 profile): start-up refused', async () => {
    const spy = quiet()
    await expect(ready(managerUri(EMPTY))).rejects.toThrow('Manager start-up refused: database not ready')
    spy.mockRestore()
    await closeManagerNativeProvider()
  })
})

describe('authentication and the V3 session authority', () => {
  it('signs the owner in and out through the existing modules; the session lookup of every request accepts only a live session', async () => {
    setManagerEnv(managerUri())
    await closeManagerNativeProvider()
    const provider = await managerDatabase()
    await expect(signIn(provider, { email: OWNER_EMAIL, password: `${ownerPassword}x` }, deps())).rejects.toMatchObject({ category: 'unauthenticated' })
    await expect(nativeOwnerSession(provider, undefined)).resolves.toBeNull()
    const grant = await signIn(provider, { email: OWNER_EMAIL, password: ownerPassword }, deps())
    const token = revealSessionToken(grant)
    const session = await authenticateSession(provider, token, deps())
    const sid = revealSessionId(session)
    expect((await admin.query('SELECT count(*)::int AS n FROM users_sessions WHERE id = $1', [sid])).rows[0].n).toBe(1)
    const owner = await nativeOwnerSession(provider, token)
    expect(owner?.user).toMatchObject({ email: OWNER_EMAIL, role: 'owner', _sid: sid })
    expect(await nativeOwnerSession(provider, `${token.slice(0, -2)}xx`)).toBeNull()
    await expect(signOut(provider, token, deps())).resolves.toEqual({ revoked: true })
    expect((await admin.query('SELECT count(*)::int AS n FROM users_sessions WHERE id = $1', [sid])).rows[0].n).toBe(0)
    expect(await nativeOwnerSession(provider, token)).toBeNull()
    // An expired session is refused too.
    const later = await signIn(provider, { email: OWNER_EMAIL, password: ownerPassword }, deps())
    const laterSid = revealSessionId(await authenticateSession(provider, revealSessionToken(later), deps()))
    await admin.query("UPDATE users_sessions SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1", [laterSid])
    expect(await nativeOwnerSession(provider, revealSessionToken(later))).toBeNull()
  })

  it('a sign-in prunes the owner\'s expired sessions and leaves the valid ones unchanged (the 030 sign-in definer, V3 profile; the persistent smoke\'s rule)', async () => {
    setManagerEnv(managerUri())
    await closeManagerNativeProvider()
    const provider = await managerDatabase()
    const sidOf = async (grant: Awaited<ReturnType<typeof signIn>>) => revealSessionId(await authenticateSession(provider, revealSessionToken(grant), deps()))
    const row = async (sid: string) => (await admin.query<{ expires_at: Date }>('SELECT expires_at FROM users_sessions WHERE id = $1', [sid])).rows[0]
    const valid = await signIn(provider, { email: OWNER_EMAIL, password: ownerPassword }, deps())
    const validSid = await sidOf(valid)
    const stale = await signIn(provider, { email: OWNER_EMAIL, password: ownerPassword }, deps())
    const staleSid = await sidOf(stale)
    // Fixture, on this disposable database only: one of the owner's sessions has expired.
    await admin.query("UPDATE users_sessions SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1", [staleSid])
    const validBefore = (await row(validSid)).expires_at.getTime()
    const others = (await admin.query<{ n: number }>("SELECT count(*)::int AS n FROM users_sessions s JOIN users u ON u.id = s._parent_id WHERE u.email = $1 AND s.id <> ALL ($2::text[])", [OWNER_EMAIL, [validSid, staleSid]])).rows[0].n
    const next = await signIn(provider, { email: OWNER_EMAIL, password: ownerPassword }, deps())
    const nextSid = await sidOf(next)
    expect(await row(staleSid), 'the expired session is pruned').toBeUndefined()
    expect((await row(validSid))?.expires_at.getTime(), 'the valid session stays, unchanged').toBe(validBefore)
    expect(await row(nextSid), 'the new session').toBeTruthy()
    const after = (await admin.query<{ n: number }>("SELECT count(*)::int AS n FROM users_sessions s JOIN users u ON u.id = s._parent_id WHERE u.email = $1 AND s.id <> ALL ($2::text[])", [OWNER_EMAIL, [validSid, nextSid]])).rows[0].n
    expect(after, 'no other session added or removed').toBe(others)
    await signOut(provider, revealSessionToken(valid), deps())
    await signOut(provider, revealSessionToken(next), deps())
  })

  it('takes the V3 runtime hold for a live session (one recorded hold, the only one in its transaction) and refuses an unknown or revoked session', async () => {
    setManagerEnv(managerUri())
    const provider = await managerDatabase()
    const grant = await signIn(provider, { email: OWNER_EMAIL, password: ownerPassword }, deps())
    const sid = revealSessionId(await authenticateSession(provider, revealSessionToken(grant), deps()))
    const ownerId = (await admin.query('SELECT id FROM users WHERE email = $1', [OWNER_EMAIL])).rows[0].id as number
    const before = await holds()
    await withTransaction(provider, 'v3.hold', async (tx) => {
      await holdOwnerSession(tx, ownerId, sid, null)
      expect((await tx.query('SELECT count(*)::int AS n FROM public.djs_v3_holds WHERE session_id = $1', [sid])).rows[0]).toEqual({ n: 1 })
      // One hold per transaction: a second one (runtime or product) is refused.
      await expect(holdOwnerSession(tx, ownerId, sid, null)).rejects.toBeInstanceOf(AuthorityRefused)
    }).catch(() => undefined) // the refused statement aborts the transaction: it rolls back
    expect(await holds()).toBe(before)
    await withTransaction(provider, 'v3.hold', async (tx) => { await holdOwnerSession(tx, ownerId, sid, null) })
    expect(await holds()).toBe(before + 1)
    /** The hold's own error (withTransaction answers NativeOperationError only, so it is caught inside the work). */
    const holdError = async (session: string) => {
      let caught: unknown
      await withTransaction(provider, 'v3.hold', async (tx) => {
        try { await holdOwnerSession(tx, ownerId, session, null) } catch (error) { caught = error; throw error }
      }).catch(() => undefined)
      return caught
    }
    for (const session of ['0f6a1c2e-3b4d-4e5f-9a0b-1c2d3e4f5a6b', `${sid.slice(0, -1)}${sid.endsWith('a') ? 'b' : 'a'}`]) {
      expect(await holdError(session)).toBeInstanceOf(AuthorityRefused)
    }
    await signOut(provider, revealSessionToken(grant), deps())
    expect(await holdError(sid)).toBeInstanceOf(AuthorityRefused)
    expect(await holds()).toBe(before + 1)
  })

  it('refuses every hold while the write gate is closed (503, nothing recorded), and the Manager cannot open it, forge or erase holds', async () => {
    setManagerEnv(managerUri())
    const provider = await managerDatabase()
    const grant = await signIn(provider, { email: OWNER_EMAIL, password: ownerPassword }, deps())
    const sid = revealSessionId(await authenticateSession(provider, revealSessionToken(grant), deps()))
    const ownerId = (await admin.query('SELECT id FROM users WHERE email = $1', [OWNER_EMAIL])).rows[0].id as number
    const before = await holds()
    await admin.query('UPDATE public.djs_v3_write_gate SET open = false, changed_at = clock_timestamp() WHERE id = 1')
    try {
      let caught: unknown
      await withTransaction(provider, 'v3.hold', async (tx) => {
        try { await holdOwnerSession(tx, ownerId, sid, null) } catch (error) { caught = error; throw error }
      }).catch(() => undefined)
      expect(caught).toBeInstanceOf(AuthorityFenced)
      expect(caught).toMatchObject({ code: 'DG007' })
      expect(await holds()).toBe(before)
      for (const statement of [
        'UPDATE public.djs_v3_write_gate SET open = true WHERE id = 1',
        "INSERT INTO public.djs_v3_holds (consumed_xact, audience, operation_kind, owner_id, session_id, operation_id, request_fingerprint, taken_at) VALUES (pg_current_xact_id(), 'runtime', 'runtime', 1, 'abcdefgh', gen_random_uuid(), 'sql1:sha256:' || repeat('0', 64), now())",
        'DELETE FROM public.djs_v3_holds',
        'UPDATE public.djs_v3_holds SET revoked_at = now()',
      ]) {
        await expect(provider.query(statement)).rejects.toMatchObject({ code: '42501' })
      }
    } finally {
      await admin.query('UPDATE public.djs_v3_write_gate SET open = true, changed_at = clock_timestamp() WHERE id = 1')
    }
    await withTransaction(provider, 'v3.hold', (tx) => holdOwnerSession(tx, ownerId, sid, null))
    expect(await holds()).toBe(before + 1)
    await signOut(provider, revealSessionToken(grant), deps())
  })

  it('refuses the 61st hold of a session within 60 s as rate limited (a kind of fenced: 503, nothing written)', async () => {
    setManagerEnv(managerUri())
    const provider = await managerDatabase()
    const grant = await signIn(provider, { email: OWNER_EMAIL, password: ownerPassword }, deps())
    const sid = revealSessionId(await authenticateSession(provider, revealSessionToken(grant), deps()))
    const ownerId = (await admin.query('SELECT id FROM users WHERE email = $1', [OWNER_EMAIL])).rows[0].id as number
    for (let i = 0; i < 60; i++) await withTransaction(provider, 'v3.hold', (tx) => holdOwnerSession(tx, ownerId, sid, null))
    const before = await holds()
    let caught: unknown
    await withTransaction(provider, 'v3.hold', async (tx) => {
      try { await holdOwnerSession(tx, ownerId, sid, null) } catch (error) { caught = error; throw error }
    }).catch(() => undefined)
    expect(caught).toBeInstanceOf(AuthorityRateLimited)
    expect(caught).toBeInstanceOf(AuthorityFenced)
    expect(await holds()).toBe(before)
    await signOut(provider, revealSessionToken(grant), deps())
  }, 120_000)
})

describe('representative Manager reads on the V3 authority', () => {
  it('reads the dashboard\'s and the editor\'s sources as djs_v3_manager: products, collections, store currency and settings, photos, gold quotes', async () => {
    setManagerEnv(managerUri())
    const provider = await managerDatabase()
    const grant = await signIn(provider, { email: OWNER_EMAIL, password: ownerPassword }, deps())
    const owner = await nativeOwnerSession(provider, revealSessionToken(grant))
    expect(owner).not.toBeNull()
    const session = { db: provider, user: owner!.user }
    await expect(readLatestProductList(session, { locale: 'fr', sort: 'updated-desc' })).resolves.toEqual([])
    await expect(readCollectionDraftList(session, 'fr')).resolves.toEqual([])
    await expect(readStoreCurrency(session)).resolves.toBeDefined()
    await expect(readStoreSettings(session)).resolves.toBeDefined()
    await expect(readMediaLibrary(session, new Date())).resolves.toEqual([])
    await expect(readGoldQuoteHistory(provider, owner!.user)).resolves.toEqual([])
    await signOut(provider, revealSessionToken(grant), deps())
  })
})
