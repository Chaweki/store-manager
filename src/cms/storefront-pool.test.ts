// The storefront's start-up module must load under Node's own TypeScript loader, which `npm start` and
// `npm run preflight:storefront` use (`node --experimental-strip-types`). That loader resolves no extensionless relative
// import and no `@/` alias: when the preflight's module once imported one, every storefront start failed
// (ERR_MODULE_NOT_FOUND). tests/integration/v3-storefront.test.ts runs the real preflight against an installed V3 profile.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

import * as pool from './storefront-pool'
import * as reader from './storefront-reader'

const root = fileURLToPath(new URL('../..', import.meta.url))
const MODULE = path.join(root, 'src/cms/storefront-pool.ts')
const PREFLIGHT = path.join(root, 'scripts/storefront-preflight.mjs')
const OPERATING_SYSTEM = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'HOME', 'USERPROFILE'])

/** Every module specifier a source file imports or re-exports, statically or dynamically, comments removed. */
function importsOf(file: string): string[] {
  const source = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const found = new Set<string>()
  for (const match of source.matchAll(/\b(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|\bimport\s+['"]([^'"]+)['"]/g)) {
    found.add(match[1] ?? match[2] ?? match[3])
  }
  return [...found].sort()
}

it('the start-up module imports only pg and Node built-ins, so Node loads it without a bundler', () => {
  expect(importsOf(MODULE)).toEqual(['pg'])
})

it('the preflight script loads that module, by its file name', () => {
  // And the store mode's checks (src/cms/store-mode.ts), which import nothing at all (the next test).
  expect(importsOf(PREFLIGHT)).toEqual(['../src/cms/store-mode.ts', '../src/cms/storefront-pool.ts', '@next/env', 'node:url'])
})

it('the store mode module the preflight and npm start load imports nothing, so Node loads it without a bundler', () => {
  expect(importsOf(path.join(root, 'src/cms/store-mode.ts'))).toEqual([])
  expect(importsOf(path.join(root, 'scripts/start.mjs'))).toEqual(['../src/cms/runtime-boundary.ts', '../src/cms/store-mode.ts', './storefront-preflight.mjs', '@next/env', 'node:child_process'])
})

it('the catalogue reader re-exports the same functions: one module, one pool', () => {
  for (const name of ['assertStorefrontReadOnly', 'assertStorefrontReady', 'closeStorefrontPool', 'readLiveStoreFacts', 'storefrontPool'] as const) expect(reader[name], name).toBe(pool[name])
})

it('the preflight reaches its own configuration check under the flags of npm start, not a module-loading error', () => {
  // The preflight's function in a child Node with only the operating system's variables and the storefront identity,
  // no database configured, in an empty folder (it loads .env files from there): the refusal must be the module's own.
  // Before the loader-compatible imports it was ERR_MODULE_NOT_FOUND.
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'production', DJS_RUNTIME_IDENTITY: 'storefront' }
  for (const [key, value] of Object.entries(process.env)) if (OPERATING_SYSTEM.has(key.toUpperCase())) env[key] = value
  const code = "const { preflightStorefront } = await import(process.argv[1]); try { await preflightStorefront(); console.log('passed') } catch (error) { console.log(`refused: ${error.code ? `${error.code} ` : ''}${String(error.message).split('\\n')[0]}`) }"
  const cwd = mkdtempSync(path.join(tmpdir(), 'djs-o6-unit-'))
  try {
    const result = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', code, pathToFileURL(PREFLIGHT).href], { cwd, env, encoding: 'utf8', timeout: 30_000, windowsHide: true })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout.trim()).toBe('refused: Storefront database identity is required')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

// The explicit V3 storefront. These are the configuration rules, checked before any pool or connection exists;
// tests/integration/v3-storefront.test.ts runs the real preflight and the per-connection checks against an installed V3
// profile.
describe('the V3 storefront authority selection', () => {
  const V3: Record<string, string> = {
    DJS_RUNTIME_IDENTITY: 'storefront', DJS_DATABASE_AUTHORITY: 'v3', DJS_DATABASE_MODE: 'local', DJS_CATALOG_SOURCE: 'cms',
    DJS_DATABASE_URI: 'postgresql://djs_v3_storefront:not-a-real-password@127.0.0.1:54650/djs_v3_dev', DJS_STOREFRONT_DATABASE_USER: 'djs_v3_storefront',
  }
  const login = (name: string) => ({ DJS_DATABASE_URI: V3.DJS_DATABASE_URI.replace('djs_v3_storefront', name), DJS_STOREFRONT_DATABASE_USER: name })
  const withEnv = (changes: Record<string, string | undefined>) => {
    vi.unstubAllEnvs()
    for (const key of Object.keys(process.env)) if (key.startsWith('DJS_')) vi.stubEnv(key, undefined)
    for (const [key, value] of Object.entries({ ...V3, ...changes })) vi.stubEnv(key, value)
  }
  afterEach(async () => {
    await pool.closeStorefrontPool()
    vi.unstubAllEnvs()
  })

  it('accepts exactly djs_v3_storefront on a loopback djs_v3_* database in local mode (no connection is opened)', () => {
    withEnv({})
    expect(pool.storefrontPool()).toBeDefined()
  })

  // The text is kept as tests/integration/v3-storefront.test.ts matches it; the Supabase mode it names is retired and refused.
  const LOCAL_ONLY = 'The V3 storefront runs on a loopback djs_v3_* database in local mode'
  const HOSTED_SETTING = 'Hosted database settings cannot be used by the local V3 storefront'
  const refusals: ReadonlyArray<readonly [string, Record<string, string | undefined>, string]> = [
    ['an unknown authority', { DJS_DATABASE_AUTHORITY: 'v2' }, 'DJS_DATABASE_AUTHORITY must be v3 when set'],
    ['the retired Supabase provider in local mode', { DJS_DATABASE_PROVIDER: 'supabase' }, HOSTED_SETTING],
    ['the V3 Manager login', login('djs_v3_manager'), 'The V3 storefront requires the djs_v3_storefront login'],
    ['the V3 installer login', login('djs_v3_installer'), 'The V3 storefront requires the djs_v3_storefront login'],
    ['the server superuser', login('postgres'), 'The V3 storefront requires the djs_v3_storefront login'],
    ['a V2 storefront login', login('djs_proof_storefront'), 'The V3 storefront requires the djs_v3_storefront login'],
    ['a V2 runtime login', login('djs_v205_runtime'), 'The V3 storefront requires the djs_v3_storefront login'],
    ['a URI login other than the expected one', { DJS_STOREFRONT_DATABASE_USER: 'djs_v3_manager' }, 'Invalid storefront database identity'],
    ['a V2 database', { DJS_DATABASE_URI: V3.DJS_DATABASE_URI.replace('/djs_v3_dev', '/djs_test') }, LOCAL_ONLY],
    ['a remote host', { DJS_DATABASE_URI: V3.DJS_DATABASE_URI.replace('127.0.0.1', 'db.example.invalid') }, LOCAL_ONLY],
    ['test mode', { DJS_DATABASE_MODE: 'test' }, LOCAL_ONLY],
    ['hosted mode', { DJS_DATABASE_MODE: 'hosted' }, LOCAL_ONLY],
    ['the retired Supabase mode', { DJS_DATABASE_MODE: 'hosted', DJS_DATABASE_PROVIDER: 'supabase', DJS_DATABASE_URI: 'postgresql://djs_v3_storefront:x@db.example.invalid:6543/postgres' }, LOCAL_ONLY],
    ['no mode', { DJS_DATABASE_MODE: undefined }, LOCAL_ONLY],
    ['a hosted setting', { DJS_DATABASE_EXPECTED_HOST: '127.0.0.1' }, HOSTED_SETTING],
    ['a CA certificate', { DJS_DATABASE_CA_CERT: 'not-a-certificate' }, HOSTED_SETTING],
    ['the runtime connection role', { DJS_DATABASE_CONNECTION_ROLE: 'runtime' }, HOSTED_SETTING],
    ['an empty hosted setting', { DJS_DATABASE_TLS: '' }, HOSTED_SETTING],
    ['a pool bound of the retired hosted mode', { DJS_DATABASE_POOL_MAX: '3' }, HOSTED_SETTING],
    ['the fixture catalogue', { DJS_CATALOG_SOURCE: 'fixture' }, 'The V3 storefront serves its database catalogue only'],
    ['the V3 installer URI beside it', { DJS_V3_INSTALLER_DATABASE_URI: 'postgresql://djs_v3_installer:x@127.0.0.1:54650/djs_v3_dev' }, 'Privileged configuration is forbidden in storefront mode'],
    // The Supabase installer's URI is refused by name, in local mode too (not only ignored).
    ['the Supabase installer URI beside it', { DJS_V3_SUPABASE_INSTALLER_URI: 'postgresql://postgres.abcdefghijklmnopqrst:x@db.example.invalid:5432/postgres' }, 'Privileged configuration is forbidden in storefront mode'],
    ['a Manager signing secret beside it', { DJS_PAYLOAD_SECRET: 'not-a-real-secret' }, 'Privileged configuration is forbidden in storefront mode'],
    ['an owner password beside it', { DJS_OWNER_PASSWORD: 'not-a-real-password' }, 'Privileged configuration is forbidden in storefront mode'],
    ['a writer setting beside it', { DJS_WRITER_SERVICE_TOKEN: 'not-a-real-token' }, 'Privileged configuration is forbidden in storefront mode'],
    ['an issuer setting beside it', { DJS_ISSUER_DATABASE_URI: 'postgresql://djs_v205_issuer:x@127.0.0.1:5432/djs_test' }, 'Privileged configuration is forbidden in storefront mode'],
    ['the V2 Manager URI beside it', { DJS_V205_MANAGER_URI: 'postgresql://djs_v205_runtime:x@127.0.0.1:5432/djs_test' }, 'Privileged configuration is forbidden in storefront mode'],
  ]
  for (const [name, changes, message] of refusals) {
    it(`refuses ${name}`, () => {
      withEnv(changes)
      expect(() => pool.storefrontPool()).toThrow(message)
    })
  }

  it('the V2 rules refuse a V3 login or database without the V3 authority, and keep their own test mode', () => {
    withEnv({ DJS_DATABASE_AUTHORITY: undefined, DJS_DATABASE_MODE: 'test' })
    expect(() => pool.storefrontPool()).toThrow('A V3 login or database requires DJS_DATABASE_AUTHORITY=v3')
    withEnv({ DJS_DATABASE_AUTHORITY: undefined, DJS_DATABASE_MODE: 'test', DJS_DATABASE_URI: 'postgresql://djs_proof_storefront:x@127.0.0.1:5432/djs_v3_dev', DJS_STOREFRONT_DATABASE_USER: 'djs_proof_storefront' })
    expect(() => pool.storefrontPool()).toThrow('A V3 login or database requires DJS_DATABASE_AUTHORITY=v3')
    withEnv({ DJS_DATABASE_AUTHORITY: undefined, DJS_DATABASE_MODE: 'test', DJS_DATABASE_URI: 'postgresql://djs_proof_storefront:x@127.0.0.1:5432/djs_test', DJS_STOREFRONT_DATABASE_USER: 'djs_proof_storefront' })
    expect(pool.storefrontPool()).toBeDefined()
  })

  it('the V2 rules run in test mode on loopback only, without a setting of the retired hosted profiles', () => {
    const v2 = { DJS_DATABASE_AUTHORITY: undefined, DJS_DATABASE_MODE: 'test', DJS_DATABASE_URI: 'postgresql://djs_proof_storefront:x@127.0.0.1:5432/djs_test', DJS_STOREFRONT_DATABASE_USER: 'djs_proof_storefront' }
    for (const mode of ['local', 'hosted', undefined]) {
      withEnv({ ...v2, DJS_DATABASE_MODE: mode })
      expect(() => pool.storefrontPool(), String(mode)).toThrow('The V2 storefront runs on a loopback database in test mode only')
    }
    withEnv({ ...v2, DJS_DATABASE_URI: v2.DJS_DATABASE_URI.replace('127.0.0.1', 'db.example.invalid') })
    expect(() => pool.storefrontPool()).toThrow('The V2 storefront runs on a loopback database in test mode only')
    for (const setting of ['DJS_DATABASE_TLS', 'DJS_DATABASE_CA_CERT', 'DJS_DATABASE_EXPECTED_HOST', 'DJS_DATABASE_PROVIDER']) {
      withEnv({ ...v2, [setting]: '' })
      expect(() => pool.storefrontPool(), setting).toThrow('Hosted database settings cannot be used by the test-mode storefront')
    }
  })

  it('the V3 authority check needs the gate and both holds, no hold execution and no V2 object', async () => {
    const query = vi.fn()
    const check = () => pool.assertV3StorefrontAuthority({ query } as never)
    const authority = { gate: true, holds: true, no_hold: true, no_v2: true }
    const passing = { ...authority, public_views: true }
    query.mockResolvedValue({ rows: [passing] })
    await expect(check()).resolves.toBeUndefined()
    expect(query.mock.calls[0][0]).toBe(pool.V3_STOREFRONT_AUTHORITY_SQL)
    for (const failed of Object.keys(authority)) {
      query.mockResolvedValue({ rows: [{ ...passing, [failed]: false }] })
      await expect(check(), failed).rejects.toThrow('Storefront database does not hold the V3 authority')
    }
    // The authority alone is not enough; the login must be confined to its public views.
    for (const value of [false, null, undefined, 'true']) {
      query.mockResolvedValue({ rows: [{ ...authority, public_views: value }] })
      await expect(check(), String(value)).rejects.toThrow('Storefront database does not confine its login to the public views')
    }
    query.mockResolvedValue({ rows: [passing, passing] })
    await expect(check()).rejects.toThrow('Storefront database does not hold the V3 authority')
    query.mockRejectedValue(new Error('permission denied'))
    await expect(check()).rejects.toThrow('Storefront database does not hold the V3 authority')
  })
})

// The V3 storefront reads its public views. tests/integration/v3-storefront.test.ts shows the database's side (no base
// table, the views' rows and columns); these are the statements' side, without a database.
describe('the public statements under V3 name the storefront views only', () => {
  const V3: Record<string, string> = {
    DJS_RUNTIME_IDENTITY: 'storefront', DJS_DATABASE_AUTHORITY: 'v3', DJS_DATABASE_MODE: 'local', DJS_CATALOG_SOURCE: 'cms',
    DJS_DATABASE_URI: 'postgresql://djs_v3_storefront:not-a-real-password@127.0.0.1:54650/djs_v3_dev', DJS_STOREFRONT_DATABASE_USER: 'djs_v3_storefront',
  }
  const V2: Record<string, string> = {
    DJS_RUNTIME_IDENTITY: 'storefront', DJS_DATABASE_MODE: 'test', DJS_CATALOG_SOURCE: 'cms',
    DJS_DATABASE_URI: 'postgresql://djs_proof_storefront:not-a-real-password@127.0.0.1:5432/djs_test', DJS_STOREFRONT_DATABASE_USER: 'djs_proof_storefront',
  }
  const withEnv = (settings: Record<string, string>) => {
    vi.unstubAllEnvs()
    for (const key of Object.keys(process.env)) if (key.startsWith('DJS_')) vi.stubEnv(key, undefined)
    for (const [key, value] of Object.entries(settings)) vi.stubEnv(key, value)
  }
  /** Every statement the public reads send through the pool, captured without a connection (each answers no row). */
  async function statements(settings: Record<string, string>): Promise<string[]> {
    withEnv(settings)
    const sent: string[] = []
    const spy = vi.spyOn(pool.storefrontPool(), 'query').mockImplementation(((text: string) => { sent.push(text); return Promise.resolve({ rows: [] }) }) as never)
    // Under V3 each statement runs on a checked-out connection, inside its guarded transaction; the guard, COMMIT and
    // ROLLBACK are the transaction's own, not public statements.
    const transaction = new Set([pool.V3_STOREFRONT_GUARD, 'COMMIT', 'ROLLBACK'])
    const client = { query: (text: string) => { if (!transaction.has(text)) sent.push(text); return Promise.resolve({ rows: [], command: text === 'COMMIT' ? 'COMMIT' : 'SELECT' }) }, release: () => undefined, on: () => client, removeListener: () => client }
    const connect = vi.spyOn(pool.storefrontPool(), 'connect').mockImplementation((() => Promise.resolve(client)) as never)
    try {
      await reader.readPublicCatalog().catch(() => undefined) // no store settings row: refused after every statement was sent
      const { readPublicMediaNative } = await import('../server/modules/jewelry-media/eligibility')
      await readPublicMediaNative(reader.storefrontQueryable(), 7, { storefront: true, publicCatalogueEnabled: true, fixtureCatalogue: false }).catch(() => undefined)
    } finally {
      spy.mockRestore()
      connect.mockRestore()
    }
    return sent
  }
  afterEach(async () => {
    await pool.closeStorefrontPool()
    vi.unstubAllEnvs()
  })

  it('a connection lost while a statement holds its client: the caller gets the failure, nothing escapes as an uncaught error, the client is discarded', async () => {
    withEnv(V3)
    const { EventEmitter } = await import('node:events')
    const client = Object.assign(new EventEmitter(), {
      released: [] as unknown[],
      listenersWhenLost: -1,
      query(text: string) {
        if (text === pool.V3_STOREFRONT_GUARD) return Promise.resolve({ rows: [], command: 'SET' })
        // As pg does when the server ends the connection: the pending query fails AND the client emits 'error'.
        const failure = new Error('Connection terminated unexpectedly')
        client.listenersWhenLost = client.listenerCount('error')
        if (client.listenersWhenLost > 0) client.emit('error', failure)
        return Promise.reject(failure)
      },
      release(error?: unknown) { client.released.push(error) },
    })
    const connect = vi.spyOn(pool.storefrontPool(), 'connect').mockImplementation((() => Promise.resolve(client)) as never)
    try {
      await expect(pool.storefrontQueryable().query('SELECT id FROM public.jewelry_products')).rejects.toThrow('Connection terminated unexpectedly')
      expect(client.listenersWhenLost).toBe(1) // pg would otherwise have thrown it as an uncaught exception
      expect(client.released).toEqual([true])
      expect(client.listenerCount('error')).toBe(0)
    } finally {
      connect.mockRestore()
    }
  })

  it('maps each base relation to its view and refuses any other relation of public before sending it', () => {
    expect(pool.v3StorefrontStatement('SELECT l.name FROM public.jewelry_products p JOIN public.jewelry_products_locales l ON l._parent_id = p.id'))
      .toBe('SELECT l.name FROM public.djs_v3_storefront_products p JOIN public.djs_v3_storefront_product_locales l ON l._parent_id = p.id')
    for (const other of ['SELECT 1 FROM public.users', 'SELECT 1 FROM public._jewelry_products_v', 'SELECT 1 FROM public.jewelry_scenes_rels', 'SELECT 1 FROM public.jewelry_collections_locales', 'SELECT 1 FROM public.djs_v3_holds']) {
      expect(() => pool.v3StorefrontStatement(other), other).toThrow('The V3 storefront reads its public views only')
    }
  })

  it('under V3: the catalogue\'s six statements and the public media statement name only the eight views', async () => {
    const sent = await statements(V3)
    // First, the catalogue looks up whether the collections view has its names (profile file 21); the lookup reads
    // the system catalogue only. A database without them (no row here) is read without the names, so the six follow
    // unchanged.
    expect(sent).toHaveLength(8)
    expect(sent[0]).toBe(reader.COLLECTION_NAMES_PRESENT_SQL)
    expect(sent[0]).not.toMatch(/\bpublic\./)
    const named = new Set<string>()
    for (const text of sent) {
      for (const m of text.matchAll(/\bpublic\.([a-z_0-9]+)/g)) named.add(`public.${m[1]}`)
      expect(text).not.toMatch(/\bpublic\.(?:jewelry_|store_)/)
    }
    expect([...named].sort()).toEqual(Object.values(pool.V3_STOREFRONT_VIEWS).sort())
  })

  it('under V2: the same statements are sent unchanged, on the base tables', async () => {
    const sent = await statements(V2)
    expect(sent).toHaveLength(8)
    expect(sent[0]).toBe(reader.COLLECTION_NAMES_PRESENT_SQL)
    // The lookup names the view as a value of the system catalogue; a V2 database has no such view, so the rest reads
    // the base tables, as before.
    for (const text of sent.slice(1)) expect(text).not.toContain('djs_v3_storefront_')
    expect(sent.join('\n')).toContain('FROM public.jewelry_products p')
  })
})
