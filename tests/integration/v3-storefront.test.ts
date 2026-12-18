// The existing storefront on the V3 profile, as djs_v3_storefront, on a new server of its own
// (scripts/test-integration.ts, which sets DJS_V3_FRESH_SERVER_VERIFIED=1: `npm run test:integration -- v3-storefront`,
// PostgreSQL 17, or `--pg=16`).
//
// The server's superuser prepares a CREATEROLE, non-superuser installer and the databases it owns; the V3 profile is
// installed by the local installer (installV3Local), the catalogue seeded, the owner bootstrapped. The products' states
// are then made by the Manager's own V3 operations (forwardProductOperation, runV3Creation), never by direct writes. Then
// the storefront's own code runs, with its environment as `npm run dev:catalogue` and the V3 lane set it
// (DJS_DATABASE_AUTHORITY=v3, the djs_v3_storefront login): the real start-up preflight under the flags of `npm start`, the
// public catalogue (loadCatalog → readPublicCatalog), the public media route (deliverJewelryMedia) and the pool.
//
// What it shows, kept apart:
// - start-up: the preflight passes with the authorized login and refuses each unsafe configuration of the matrix below;
// - direct database privileges of djs_v3_storefront (what the login itself may do, whatever the application asks);
// - application filtering (what the public reader and the media route serve, on top of those privileges);
// - a database outage after start-up and the recovery, through a local forwarder.
// Database changes made for single refusals (a membership, a grant) are undone in the same test; the whole V3 verifier
// must still pass at the end.
import { spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, connect as tcpConnect, type AddressInfo, type Server, type Socket } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from 'pg'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { loadCatalog } from '@/cms/catalog'
import { deliverJewelryMedia } from '@/cms/native-media-delivery'
import { closeManagerNativeProvider, managerDatabase } from '@/cms/native-database'
import { nativeOwnerSession } from '@/cms/native-auth'
import { readProductRevisions } from '@/cms/product-revisions'
import { assertStorefrontReady, closeStorefrontPool, readPublicCatalog } from '@/cms/storefront-reader'
import { assertDisposableTestDatabase, testDatabaseSettings } from '@/cms/test-database'
import { signIn } from '@/server/auth/login'
import { ownerPrincipalFrom } from '@/server/auth/owner-principal'
import { sessionSigningKey } from '@/server/auth/session-token'
import { authenticateSession, revealSessionId, revealSessionToken } from '@/server/auth/sessions'
import type { ConnectionProvider, DedicatedConnection, ExtendedQuery } from '@/server/db/connection'
import type { NativeConnectionProvider } from '@/server/db/pool'
import { readOwnerPreviewMediaNative } from '@/server/modules/jewelry-media/eligibility'
import { PHOTO_CREATE_SQL } from '@/server/modules/jewelry-media/photo-create'
import { forwardProductOperation, V3_IN_PROCESS, type ManagerProductOperation, type WriterAnswer } from '@/writer/manager-forward'
import type { WriterSession } from '@/writer/product-operations'
import { runV3Creation, runV3ProductOperation, v3ProductOperation } from '@/writer/v3-operations'
import { V3_PROFILE_ROLES } from '../../database/v3/profile-manifest'
import { readPrivateEnvFile } from '../../database/v3/credentials'
import { installV3Local, localTarget, runtimeCredentialsFile } from '../../database/v3/local'
import { formatV3Report, verifyV3Database } from '../../database/v3/verify'
import { createFirstOwner } from '../../scripts/bootstrap-owner'
import { seedCatalog } from '../../scripts/seed-catalog'

const ROOT = process.cwd()
const PREFLIGHT = fileURLToPath(new URL('../../scripts/storefront-preflight.mjs', import.meta.url))
const INSTALLER = 'djs_v3_installer'
const DATABASE = 'djs_v3_storefront_it'
const EMPTY = 'djs_v3_storefront_empty_it'
const STOREFRONT = 'djs_v3_storefront'
const OWNER_EMAIL = 'owner@maison-ondaine.invalid'
const ownerPassword = randomBytes(15).toString('base64url')
const installerPassword = randomBytes(18).toString('hex')
const secret = randomBytes(32).toString('hex')
const suffix = randomBytes(4).toString('hex')
/** The error of the per-connection role check (storefront-pool.ts `verify`), whatever the forbidden privilege. */
const ROLE_CHECK_FAILED = /^Storefront database identity or role check failed$/
const NO_V3_AUTHORITY = /^Storefront database does not hold the V3 authority$/
/** The per-connection check of the storefront's confidentiality boundary. */
const NO_PUBLIC_VIEWS = /^Storefront database does not confine its login to the public views$/
/**
 * The eight public views of profile file 14 and the ten tables they replace
 * (database/v3/profile/14-storefront-confidentiality.sql).
 */
const PUBLIC_VIEWS = ['djs_v3_storefront_products', 'djs_v3_storefront_product_locales', 'djs_v3_storefront_product_images', 'djs_v3_storefront_media',
  'djs_v3_storefront_scenes', 'djs_v3_storefront_collections', 'djs_v3_storefront_currency', 'djs_v3_storefront_settings'] as const
const CATALOGUE_TABLES = ['jewelry_products', 'jewelry_products_locales', 'jewelry_products_images', 'jewelry_media', 'jewelry_scenes', 'jewelry_scenes_rels',
  'jewelry_collections', 'jewelry_collections_locales', 'store_currency', 'store_settings'] as const
/** The operating system's variables a child Node needs; nothing of this process's DJS_ configuration. */
const OPERATING_SYSTEM = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'HOME', 'USERPROFILE'])

let home = ''
let media = ''
let emptyDirectory = ''
let serverUri = ''
let managerPassword = ''
let storefrontPassword = ''
let admin: Client
let provider: NativeConnectionProvider
let ownerId = 0
let cookie = ''
let session: WriterSession
let collections: number[] = []
let scenes: number[] = []
let currency = ''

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
const storefrontUri = (database = DATABASE, port?: number, password = storefrontPassword) => uriFor(STOREFRONT, password, database, port)

/** The storefront's DJS_ settings as `npm run dev:catalogue` and the V3 lane set them, with the given changes (undefined removes). */
function storefrontSettings(changes: Record<string, string | undefined> = {}): Record<string, string> {
  const settings: Record<string, string | undefined> = {
    DJS_RUNTIME_IDENTITY: 'storefront', DJS_DATABASE_AUTHORITY: 'v3', DJS_DATABASE_MODE: 'local', DJS_DATABASE_URI: storefrontUri(),
    DJS_STOREFRONT_DATABASE_USER: STOREFRONT, DJS_CATALOG_SOURCE: 'cms', DJS_PUBLIC_CATALOG_ENABLED: 'true', DJS_MEDIA_STORAGE: 'local',
    DJS_MEDIA_LOCAL_DIRECTORY: media, ...changes,
  }
  return Object.fromEntries(Object.entries(settings).filter((entry): entry is [string, string] => entry[1] !== undefined))
}
/** This process's environment set to exactly those DJS_ settings. */
function applySettings(settings: Record<string, string>): void {
  vi.unstubAllEnvs()
  for (const key of Object.keys(process.env)) if (key.startsWith('DJS_')) vi.stubEnv(key, undefined)
  for (const [key, value] of Object.entries(settings)) vi.stubEnv(key, value)
}
function applyManagerSettings(): void {
  applySettings({
    DJS_RUNTIME_IDENTITY: 'manager', DJS_DATABASE_MODE: 'local', DJS_DATABASE_AUTHORITY: 'v3', DJS_DATABASE_URI: uriFor('djs_v3_manager', managerPassword, DATABASE),
    DJS_PAYLOAD_SECRET: secret, DJS_MEDIA_STORAGE: 'local', DJS_MEDIA_LOCAL_DIRECTORY: media,
  })
}

/** The command of `npm run preflight:storefront` (what `npm start` runs before Next), with exactly these settings, in an empty folder. */
function runPreflight(settings: Record<string, string>) {
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'production', ...settings }
  for (const [key, value] of Object.entries(process.env)) if (OPERATING_SYSTEM.has(key.toUpperCase())) env[key] = value
  const result = spawnSync(process.execPath, ['--experimental-strip-types', PREFLIGHT], { cwd: emptyDirectory, env, encoding: 'utf8', timeout: 30_000, windowsHide: true })
  return { status: result.status, passed: result.stdout.includes('Storefront preflight passed'), failed: result.stderr.includes('Storefront preflight failed'), output: `${result.stdout}${result.stderr}` }
}
/** The same start-up check in this process; returns 'passed' or its error message. */
async function checkInProcess(settings: Record<string, string>): Promise<string> {
  applySettings(settings)
  try {
    await assertStorefrontReady()
    return 'passed'
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  } finally {
    await closeStorefrontPool()
  }
}
/** The login's server connections on the V3 database; a backend may need a moment to exit after its client has gone. */
async function connectionsOf(name: string, expected?: number): Promise<number> {
  for (let attempt = 0; ; attempt += 1) {
    const { n } = (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = $1 AND datname = $2', [name, DATABASE])).rows[0]
    if (expected === undefined || n === expected || attempt === 50) return n
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}
async function closedPort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve) })
  const { port } = probe.address() as AddressInfo
  await new Promise<void>((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())))
  return port
}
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
    resolve({ port: address.port, close: () => new Promise((finished) => { for (const s of sockets) s.destroy(); proxy.close(() => finished()) }) })
  }))
}

// ---- The Manager's own V3 operations, for the products' states ----
const forward = (operation: ManagerProductOperation, fields: Record<string, unknown>): Promise<WriterAnswer> =>
  forwardProductOperation({ headers: new Headers({ cookie }) }, V3_IN_PROCESS, String(ownerId), operation, randomUUID(), fields)
const done = (answer: WriterAnswer) => { expect(answer, JSON.stringify(answer)).toMatchObject({ kind: 'done' }); return (answer as { body: Record<string, unknown> }).body }
const revisionOf = async (id: number) => {
  const owner = await nativeOwnerSession(provider, cookie.slice('payload-token='.length))
  return (await readProductRevisions(provider, owner!.user, [id])).get(id)!
}
let photoCount = 0
/** A new stored photo (a real JPEG in the media folder, its row written by the reviewed photo statement as the superuser). */
async function photo(): Promise<{ id: number; filename: string }> {
  const n = ++photoCount
  const bytes = await sharp({ create: { width: 480, height: 420, channels: 3, background: { r: (n * 59) % 256, g: (n * 101) % 256, b: (n * 157) % 256 } } }).jpeg({ quality: 90 }).toBuffer()
  const filename = `v3-storefront-it-${suffix}-${n}.jpg`
  writeFileSync(path.join(media, filename), bytes, { flag: 'wx' })
  return { id: (await admin.query(PHOTO_CREATE_SQL.insert, [filename, 'image/jpeg', bytes.length, 480, 420, 'Photo fictive', 'صورة خيالية'])).rows[0].id as number, filename }
}
type Made = { id: number; slug: string; media: number; nameFr: string }
async function make(label: string, nameFr = `Bague fictive ${label}`): Promise<Made> {
  const slug = `demo-v3sf-${suffix}-${label}`
  const created = await runV3Creation(provider, session, { slug, nameFr, nameAr: 'خاتم خيالي', descriptionFr: 'Texte fictif.', descriptionAr: 'نص خيالي.' }, randomUUID())
  expect(created.status, JSON.stringify(created.body)).toBe(201)
  return { id: created.body.productId as number, slug, media: 0, nameFr }
}
/** A draft save of `product` through the Manager's own operation: its usual complete fields, with `changes` applied. */
async function saveDraft(product: Made, changes: Record<string, unknown> = {}) {
  return done(await forward('product.saveDraft', {
    productId: product.id, expectedRevision: await revisionOf(product.id), slug: product.slug, nameFr: product.nameFr, descriptionFr: 'Texte fictif.',
    nameAr: 'خاتم خيالي', descriptionAr: 'نص خيالي.', collection: collections[0], scene: scenes[0], priceMinor: 120050, pricingMethod: 'fixed',
    customPriceMinor: null, customPriceReason: '', currency, expectedUpdatedAt: null, expectedCalculatedActivation: null,
    images: [{ media: product.media, altFr: 'Photo fictive', altAr: 'صورة خيالية' }], ...changes,
  }))
}
async function complete(product: Made, changes: Record<string, unknown> = {}): Promise<Made> {
  const image = await photo()
  await saveDraft({ ...product, media: image.id }, changes)
  return { ...product, media: image.id }
}
const publish = async (product: Made) => done(await forward('product.publish', { productId: product.id, expectedRevision: await revisionOf(product.id) }))
/** An internal note that must never reach the storefront login (a custom price's reason). */
const CUSTOM_REASON = 'Motif interne fictif : remise négociée'
const versionsOf = async (id: number) => (await admin.query('SELECT id FROM public._jewelry_products_v WHERE parent_id = $1 ORDER BY id', [id])).rows.map((row) => row.id as number)

const product: Record<'published' | 'draft' | 'hidden' | 'edited' | 'deleted' | 'restored' | 'custom' | 'revised', Made> = {} as never
/** A photo only an unpublished revision names, and a library photo no product names. */
let revisionPhoto: { id: number; filename: string }
let libraryPhoto: { id: number; filename: string }

beforeAll(async () => {
  expect(process.env.DJS_V3_FRESH_SERVER_VERIFIED, 'run on a new server of its own (npm run test:integration -- v3-storefront)').toBe('1')
  await assertDisposableTestDatabase()
  const superuser = await open(testDatabaseSettings().raw)
  try {
    expect((await superuser.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ANY ($1::text[])', [[...V3_PROFILE_ROLES]])).rows[0].n, 'no V3 role before the test').toBe(0)
    await superuser.query(`CREATE ROLE ${INSTALLER} LOGIN CREATEROLE NOSUPERUSER NOCREATEDB NOREPLICATION NOBYPASSRLS PASSWORD '${installerPassword}'`)
    await superuser.query(`CREATE DATABASE ${DATABASE} OWNER ${INSTALLER}`)
    await superuser.query(`CREATE DATABASE ${EMPTY} OWNER ${INSTALLER}`)
  } finally { await superuser.end() }
  home = mkdtempSync(path.join(os.tmpdir(), 'djs-v3-storefront-it-'))
  media = mkdtempSync(path.join(os.tmpdir(), 'djs-v3-storefront-media-'))
  emptyDirectory = mkdtempSync(path.join(os.tmpdir(), 'djs-v3-storefront-cwd-'))
  expect((await installV3Local(localTarget(uriFor(INSTALLER, installerPassword, DATABASE), DATABASE), { root: ROOT, home })).state).toBe('installed')
  const installer = await open(uriFor(INSTALLER, installerPassword, DATABASE))
  try {
    expect(await createFirstOwner(installer, OWNER_EMAIL, ownerPassword)).toBe(true)
    await seedCatalog(installer)
  } finally { await installer.end() }
  // An empty V3-named database: no profile, PUBLIC's TEMPORARY revoked, so only the V3 authority check can refuse it.
  const empty = await open(uriFor(INSTALLER, installerPassword, EMPTY))
  try { await empty.query(`REVOKE TEMPORARY ON DATABASE ${EMPTY} FROM PUBLIC`) } finally { await empty.end() }
  const passwords = readPrivateEnvFile(runtimeCredentialsFile(home, DATABASE), ['DJS_V3_MANAGER_PASSWORD', 'DJS_V3_STOREFRONT_PASSWORD'], 'test')!
  managerPassword = passwords.DJS_V3_MANAGER_PASSWORD
  storefrontPassword = passwords.DJS_V3_STOREFRONT_PASSWORD
  admin = await open(uriFor(server().username, decodeURIComponent(server().password), DATABASE))
  collections = (await admin.query("SELECT id FROM public.jewelry_collections WHERE _status = 'published' ORDER BY id")).rows.map((r) => r.id as number)
  scenes = (await admin.query("SELECT id FROM public.jewelry_scenes WHERE scene_key = 'new-arrivals'")).rows.map((r) => r.id as number)
  currency = (await admin.query('SELECT currency::text AS c FROM public.store_currency')).rows[0].c as string
  ownerId = (await admin.query('SELECT id FROM public.users WHERE email = $1', [OWNER_EMAIL])).rows[0].id as number
  expect(collections.length, "two collections (one only a draft names)").toBeGreaterThanOrEqual(2)
  expect(scenes).toHaveLength(1)

  // The products' states, through the Manager's own V3 operations as djs_v3_manager.
  applyManagerSettings()
  await closeManagerNativeProvider()
  provider = await managerDatabase()
  const grant = await signIn(provider, { email: OWNER_EMAIL, password: ownerPassword }, { signingKey: sessionSigningKey(secret), now: () => Date.now() })
  const token = revealSessionToken(grant)
  cookie = `payload-token=${token}`
  session = { ownerId, sessionId: revealSessionId(await authenticateSession(provider, token, { signingKey: sessionSigningKey(secret), now: () => Date.now() })) }
  product.published = await complete(await make('published'))
  await publish(product.published)
  product.draft = await complete(await make('draft'))
  // The hidden product names the second collection, which no published product uses (a hidden product's main
  // row keeps its last published content; a never-published draft's edits are in _jewelry_products_v).
  product.hidden = await complete(await make('hidden'), { collection: collections[1] })
  await publish(product.hidden)
  done(await forward('product.hide', { productId: product.hidden.id, expectedRevision: await revisionOf(product.hidden.id) }))
  product.edited = await complete(await make('edited', 'Bague fictive publiée'))
  await publish(product.edited)
  done(await forward('product.saveDraft', {
    productId: product.edited.id, expectedRevision: await revisionOf(product.edited.id), slug: product.edited.slug, nameFr: 'Bague fictive brouillon non publié',
    descriptionFr: 'Texte fictif.', nameAr: 'خاتم خيالي', descriptionAr: 'نص خيالي.', collection: collections[0], scene: scenes[0], priceMinor: 999900,
    pricingMethod: 'fixed', customPriceMinor: null, customPriceReason: '', currency, expectedUpdatedAt: null, expectedCalculatedActivation: null,
    images: [{ media: product.edited.media, altFr: 'Photo fictive', altAr: 'صورة خيالية' }],
  }))
  product.deleted = await make('deleted')
  done(await forward('product.deleteDraft', { productId: product.deleted.id, expectedRevision: await revisionOf(product.deleted.id) }))
  // A complete draft that was never published, restored to its first version: restoring stays a draft.
  product.restored = await complete(await make('restored'))
  const versions = await versionsOf(product.restored.id)
  done(await forward('product.restoreVersion', { productId: product.restored.id, expectedRevision: await revisionOf(product.restored.id), versionId: versions[0], expectedLatestId: versions[versions.length - 1] }))
  // A published custom price (its reason and fixed reference are internal); a published product whose unpublished
  // revision names a new photo; a library photo that no product names.
  product.custom = await complete(await make('custom', 'Bague fictive prix personnalisé'), { pricingMethod: 'custom', customPriceMinor: 99000, customPriceReason: CUSTOM_REASON })
  await publish(product.custom)
  product.revised = await complete(await make('revised', 'Bague fictive révisée publiée'))
  await publish(product.revised)
  revisionPhoto = await photo()
  await saveDraft({ ...product.revised, nameFr: 'Bague fictive révisée brouillon', media: revisionPhoto.id })
  libraryPhoto = await photo()
  await closeManagerNativeProvider()
  vi.unstubAllEnvs()
}, 300_000)

afterAll(async () => {
  await closeStorefrontPool().catch(() => undefined)
  await closeManagerNativeProvider().catch(() => undefined)
  vi.unstubAllEnvs()
  await admin?.end().catch(() => undefined)
  for (const dir of [home, media, emptyDirectory]) if (dir) rmSync(dir, { recursive: true, force: true })
})

describe('start-up on the V3 authority', () => {
  it('passes with djs_v3_storefront under the flags of npm start, and leaves no connection behind', async () => {
    const run = runPreflight(storefrontSettings())
    expect(run.status, run.output).toBe(0)
    expect(run.passed, run.output).toBe(true)
    expect(await connectionsOf(STOREFRONT, 0), 'connections of the login after the process exited').toBe(0)
    expect(await checkInProcess(storefrontSettings())).toBe('passed')
    expect(await connectionsOf(STOREFRONT, 0), 'connections after the pool was closed').toBe(0)
  }, 60_000)

  /** Each refusal: its settings, then the reason the in-process check must give. */
  const refusals: ReadonlyArray<readonly [string, () => Record<string, string>, RegExp]> = [
    ['a wrong password', () => storefrontSettings({ DJS_DATABASE_URI: storefrontUri(DATABASE, undefined, 'not-the-password') }), /password authentication failed/],
    ['the V3 Manager login', () => storefrontSettings({ DJS_DATABASE_URI: uriFor('djs_v3_manager', managerPassword, DATABASE), DJS_STOREFRONT_DATABASE_USER: 'djs_v3_manager' }), /^The V3 storefront requires the djs_v3_storefront login$/],
    ['the V3 installer login', () => storefrontSettings({ DJS_DATABASE_URI: uriFor(INSTALLER, installerPassword, DATABASE), DJS_STOREFRONT_DATABASE_USER: INSTALLER }), /^The V3 storefront requires the djs_v3_storefront login$/],
    ['the server superuser', () => storefrontSettings({ DJS_DATABASE_URI: uriFor(server().username, decodeURIComponent(server().password), DATABASE), DJS_STOREFRONT_DATABASE_USER: server().username }), /^The V3 storefront requires the djs_v3_storefront login$/],
    ['the login on another, empty V3 database (incompatible authority)', () => storefrontSettings({ DJS_DATABASE_URI: storefrontUri(EMPTY) }), NO_V3_AUTHORITY],
    ['the login on the V2 test database (incorrect target)', () => storefrontSettings({ DJS_DATABASE_URI: storefrontUri('djs_test') }), /^The V3 storefront runs on a loopback djs_v3_\* database in local mode$/],
    ['the V3 login and database under the V2 rules', () => storefrontSettings({ DJS_DATABASE_AUTHORITY: undefined, DJS_DATABASE_MODE: 'test' }), /^A V3 login or database requires DJS_DATABASE_AUTHORITY=v3$/],
    ['an unknown authority', () => storefrontSettings({ DJS_DATABASE_AUTHORITY: 'v4' }), /^DJS_DATABASE_AUTHORITY must be v3 when set$/],
    ['test mode', () => storefrontSettings({ DJS_DATABASE_MODE: 'test' }), /^The V3 storefront runs on a loopback djs_v3_\* database in local mode$/],
    ['the fixture catalogue', () => storefrontSettings({ DJS_CATALOG_SOURCE: 'fixture' }), /^The V3 storefront serves its database catalogue only$/],
    ['a hosted setting', () => storefrontSettings({ DJS_DATABASE_EXPECTED_HOST: '127.0.0.1' }), /^Hosted database settings cannot be used by the local V3 storefront$/],
    ['the V3 installer URI beside it', () => storefrontSettings({ DJS_V3_INSTALLER_DATABASE_URI: uriFor(INSTALLER, installerPassword, DATABASE) }), /^Privileged configuration is forbidden in storefront mode$/],
    ['a Manager signing secret beside it', () => storefrontSettings({ DJS_PAYLOAD_SECRET: secret }), /^Privileged configuration is forbidden in storefront mode$/],
    ['a writer setting beside it', () => storefrontSettings({ DJS_WRITER_SERVICE_TOKEN: 'test-only-forbidden-token' }), /^Privileged configuration is forbidden in storefront mode$/],
    ['an issuer setting beside it', () => storefrontSettings({ DJS_ISSUER_SERVICE_TOKEN: 'test-only-forbidden-token' }), /^Privileged configuration is forbidden in storefront mode$/],
    ['no database URI', () => storefrontSettings({ DJS_DATABASE_URI: undefined }), /^Storefront database identity is required$/],
    ['another runtime identity', () => storefrontSettings({ DJS_RUNTIME_IDENTITY: 'manager' }), /^Storefront identity is required$/],
  ]
  for (const [condition, settings, reason] of refusals) {
    it(`refuses ${condition}, before anything is served`, async () => {
      const run = runPreflight(settings())
      expect(run.status, run.output).toBe(1)
      expect(run.passed, run.output).toBe(false)
      expect(run.failed, run.output).toBe(true)
      expect(await checkInProcess(settings())).toMatch(reason)
      for (const value of [storefrontPassword, managerPassword, installerPassword, secret]) expect(run.output).not.toContain(value)
    }, 60_000)
  }

  it('refuses an unavailable database', async () => {
    const settings = storefrontSettings({ DJS_DATABASE_URI: storefrontUri(DATABASE, await closedPort()) })
    const run = runPreflight(settings)
    expect(run.status, run.output).toBe(1)
    expect(await checkInProcess(settings)).toMatch(/ECONNREFUSED/)
  }, 60_000)

  // Disposable server only: one forbidden privilege at a time is given to djs_v3_storefront, checked, then taken back.
  const changes: ReadonlyArray<readonly [string, string, string, RegExp]> = [
    ['an unexpected role membership', `CREATE ROLE djs_v3sf_group_${suffix} NOLOGIN; GRANT djs_v3sf_group_${suffix} TO ${STOREFRONT}`, `REVOKE djs_v3sf_group_${suffix} FROM ${STOREFRONT}; DROP ROLE djs_v3sf_group_${suffix}`, ROLE_CHECK_FAILED],
    ['INSERT on the product table', `GRANT INSERT ON public.jewelry_products TO ${STOREFRONT}`, `REVOKE INSERT ON public.jewelry_products FROM ${STOREFRONT}`, ROLE_CHECK_FAILED],
    ['UPDATE on a store-settings column', `GRANT UPDATE (name_fr) ON public.store_settings TO ${STOREFRONT}`, `REVOKE UPDATE (name_fr) ON public.store_settings FROM ${STOREFRONT}`, ROLE_CHECK_FAILED],
    ['EXECUTE on the V3 runtime hold', `GRANT EXECUTE ON FUNCTION public.djs_runtime_authority_hold(integer, text) TO ${STOREFRONT}`, `REVOKE EXECUTE ON FUNCTION public.djs_runtime_authority_hold(integer, text) FROM ${STOREFRONT}`, ROLE_CHECK_FAILED],
    ['TEMPORARY on the database', `GRANT TEMPORARY ON DATABASE ${DATABASE} TO ${STOREFRONT}`, `REVOKE TEMPORARY ON DATABASE ${DATABASE} FROM ${STOREFRONT}`, ROLE_CHECK_FAILED],
    ['the CREATEDB attribute', `ALTER ROLE ${STOREFRONT} CREATEDB`, `ALTER ROLE ${STOREFRONT} NOCREATEDB`, ROLE_CHECK_FAILED],
    // The confidentiality boundary, on every new connection.
    ['SELECT on a base table beside the views', `GRANT SELECT ON public.jewelry_products TO ${STOREFRONT}`, `REVOKE SELECT ON public.jewelry_products FROM ${STOREFRONT}`, NO_PUBLIC_VIEWS],
    ['SELECT on one private column', `GRANT SELECT (custom_price_reason) ON public.jewelry_products TO ${STOREFRONT}`, `REVOKE SELECT (custom_price_reason) ON public.jewelry_products FROM ${STOREFRONT}`, NO_PUBLIC_VIEWS],
    ['SELECT for PUBLIC on a base table', 'GRANT SELECT ON public.jewelry_scenes_rels TO PUBLIC', 'REVOKE SELECT ON public.jewelry_scenes_rels FROM PUBLIC', NO_PUBLIC_VIEWS],
    ['a public view without its security barrier', 'ALTER VIEW public.djs_v3_storefront_products SET (security_barrier = false)', 'ALTER VIEW public.djs_v3_storefront_products SET (security_barrier = true)', NO_PUBLIC_VIEWS],
    ['a public view run with the reader\'s rights', 'ALTER VIEW public.djs_v3_storefront_media SET (security_invoker = true)', 'ALTER VIEW public.djs_v3_storefront_media RESET (security_invoker)', NO_PUBLIC_VIEWS],
    ['the privileges of the profile before its storefront views (ten tables, no view)',
      `REVOKE SELECT ON ${PUBLIC_VIEWS.map((v) => `public.${v}`).join(', ')} FROM ${STOREFRONT}; GRANT SELECT ON ${CATALOGUE_TABLES.map((t) => `public.${t}`).join(', ')} TO ${STOREFRONT}`,
      `REVOKE SELECT ON ${CATALOGUE_TABLES.map((t) => `public.${t}`).join(', ')} FROM ${STOREFRONT}; GRANT SELECT ON ${PUBLIC_VIEWS.map((v) => `public.${v}`).join(', ')} TO ${STOREFRONT}`, NO_PUBLIC_VIEWS],
  ]
  for (const [condition, apply, undo, reason] of changes) {
    it(`refuses ${condition}, and passes again once it is taken back`, async () => {
      await admin.query(apply)
      try {
        const run = runPreflight(storefrontSettings())
        expect(run.status, run.output).toBe(1)
        expect(await checkInProcess(storefrontSettings())).toMatch(reason)
      } finally {
        await admin.query(undo)
      }
      expect(await checkInProcess(storefrontSettings())).toBe('passed')
    }, 60_000)
  }
})

describe('direct database privileges of djs_v3_storefront (the login itself, not the application)', () => {
  let login: Client
  beforeAll(async () => { login = await open(storefrontUri()) })
  afterAll(async () => { await login?.end().catch(() => undefined) })
  const code = async (sql: string, values: unknown[] = []) => {
    try { await login.query(sql, values); return 'ok' } catch (error) { return (error as { code?: string }).code ?? 'error' }
  }

  it('is itself, read-only by default, with no attribute, membership or ownership', async () => {
    const row = (await login.query(`SELECT current_user::text AS who, session_user::text AS session, current_setting('default_transaction_read_only') AS ro,
      r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolreplication, r.rolbypassrls, r.rolinherit,
      (SELECT count(*)::int FROM pg_auth_members WHERE member = r.oid) AS memberships,
      (SELECT count(*)::int FROM pg_class WHERE relowner = r.oid) + (SELECT count(*)::int FROM pg_proc WHERE proowner = r.oid) AS owned
      FROM pg_roles r WHERE r.rolname = current_user`)).rows[0]
    expect(row).toEqual({ who: STOREFRONT, session: STOREFRONT, ro: 'on', rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false, rolinherit: false, memberships: 0, owned: 0 })
  })

  it('cannot read private authentication, pricing, receipt, hold or version data', async () => {
    for (const table of ['users', 'users_sessions', 'users_password_history', '_jewelry_products_v', '_jewelry_products_v_locales', 'gold_quotes', 'calculated_price_drafts',
      'calculated_price_overlap_reviews', 'calculated_price_basis_acknowledgements', 'calculated_price_approvals', 'calculated_price_activations',
      'djs_product_operation_receipts', 'djs_creation_receipts', 'djs_v3_holds', 'djs_v3_write_gate', 'djs_v3_install_ledger', 'payload_preferences', '_jewelry_collections_v']) {
      const exists = (await admin.query('SELECT to_regclass($1) IS NOT NULL AS e', [`public.${table}`])).rows[0].e as boolean
      if (!exists) continue
      expect(await code(`SELECT 1 FROM public.${table} LIMIT 1`), table).toBe('42501')
    }
  })

  it('cannot change products, publication, prices, collections, photos, settings or the currency: refused as read-only, and refused by privilege when read-only is switched off', async () => {
    const writes = [
      `UPDATE public.jewelry_products SET _status = 'published' WHERE id = ${product.draft.id}`,
      `UPDATE public.jewelry_products SET price_minor = 1 WHERE id = ${product.published.id}`,
      `DELETE FROM public.jewelry_products WHERE id = ${product.published.id}`,
      "INSERT INTO public.jewelry_collections (stable_id) VALUES ('demo-forbidden')",
      `UPDATE public.jewelry_collections SET _status = 'draft' WHERE id = ${collections[0]}`,
      `UPDATE public.jewelry_media SET owner_product_id = NULL WHERE id = ${product.published.media}`,
      "UPDATE public.store_settings SET name_fr = 'Interdit' WHERE id = 1",
      "UPDATE public.store_currency SET currency = 'USD'",
    ]
    for (const write of writes) expect(await code(write), write).toBe('25006')
    await login.query('SET default_transaction_read_only = off')
    try {
      for (const write of writes) expect(await code(write), write).toBe('42501')
      expect(await code('CREATE TABLE public.djs_v3sf_forbidden (id int)')).toBe('42501')
      expect(await code('CREATE TEMPORARY TABLE djs_v3sf_forbidden (id int)')).toBe('42501')
    } finally {
      await login.query('SET default_transaction_read_only = on')
    }
  })

  it('cannot execute any SECURITY DEFINER function: sessions, holds, product, collection, photo, price and settings writes', async () => {
    const executable = (await admin.query(`SELECT p.oid::regprocedure::text AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.prosecdef AND has_function_privilege($1, p.oid, 'EXECUTE')`, [STOREFRONT])).rows
    expect(executable, 'definers the storefront may execute').toEqual([])
    const definers = (await admin.query(`SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosecdef`)).rows[0].n as number
    expect(definers, 'the profile holds definers to refuse').toBeGreaterThan(20)
    expect(await code("SELECT public.djs_auth_start_session(1, 'x', 'x', 'x', 'x', gen_random_uuid())")).toBe('42501')
    expect(await code("SELECT public.djs_runtime_authority_hold(1, 'x')")).toBe('42501')
    expect(await code("SELECT public.djs_v3_authority_hold(1, 'x', 'product.publish', gen_random_uuid(), 1, 'x', '{}'::jsonb)")).toBe('42501')
    expect(await code("SELECT public.djs_auth_reserve_by_email('owner@maison-ondaine.invalid')")).toBe('42501')
  })

  // This was once a known limitation: the login's table-level SELECT also read unpublished main rows and every photo row,
  // and only the application filtered them. On the profile before the storefront's public views (files 00–13) this test
  // fails: the login reads the draft rows and the draft's photo row directly. The next describe holds the rest of the
  // boundary.
  it('REGRESSION: no longer reads unpublished main rows or any photo row through its own privileges: every catalogue table is refused, whole or by column', async () => {
    for (const table of CATALOGUE_TABLES) {
      expect(await code(`SELECT * FROM public.${table} LIMIT 1`), table).toBe('42501')
      expect(await code(`SELECT count(*) FROM public.${table}`), `${table} count`).toBe('42501')
    }
    expect(await code("SELECT count(*)::int AS n FROM public.jewelry_products WHERE _status = 'draft'"), 'the draft rows').toBe('42501')
    expect(await code('SELECT count(*)::int AS n FROM public.jewelry_media WHERE id = $1', [product.draft.media]), 'the draft\'s photo row').toBe('42501')
  })
})

// Database-level storefront confidentiality: the boundary as the database enforces it, against a holder of
// djs_v3_storefront's credentials who sends any SQL the login may send. Refusals are told apart: 42501 (no privilege:
// the relation or column is closed), 42703 (the column is not
// part of a view), and rows a view leaves out (its rows exist: the server's superuser shows them first). The application's
// own filtering is unchanged and tested in the next describe.
describe('database-enforced confidentiality of djs_v3_storefront (direct SQL as the login)', () => {
  let login: Client
  beforeAll(async () => { login = await open(storefrontUri()) })
  afterAll(async () => { await login?.end().catch(() => undefined) })
  const code = async (sql: string, values: unknown[] = []) => {
    try { await login.query(sql, values); return 'ok' } catch (error) { return (error as { code?: string }).code ?? 'error' }
  }
  const ids = async (sql: string, values: unknown[] = []) => (await login.query(sql, values)).rows.map((row) => row.id as number)
  const sorted = (values: number[]) => [...values].sort((a, b) => a - b)
  const published = () => [product.published, product.edited, product.custom, product.revised]

  it('refuses explicit private columns and every other query shape on the base tables: joins, subqueries, aggregates, EXISTS', async () => {
    for (const sql of [
      'SELECT custom_price_reason FROM public.jewelry_products',
      'SELECT price_minor, custom_price_minor, calculated_price_minor, calculated_activation_id FROM public.jewelry_products',
      'SELECT created_at, updated_at FROM public.jewelry_products',
      "SELECT EXISTS (SELECT 1 FROM public.jewelry_products WHERE _status = 'draft')",
      'SELECT v.id FROM public.djs_v3_storefront_products v JOIN public.jewelry_products p ON p.id = v.id AND p._status = \'draft\'',
      'SELECT v.id FROM public.djs_v3_storefront_products v WHERE v.id IN (SELECT _parent_id FROM public.jewelry_products_locales)',
      'SELECT max(id) FROM public.jewelry_media',
      'SELECT filename, mime_type, prefix, _objectkey, filesize FROM public.jewelry_media',
      'SELECT name FROM public.jewelry_collections_locales',
      'SELECT parent_id, jewelry_products_id FROM public.jewelry_scenes_rels',
      'SELECT created_at, updated_at FROM public.store_settings',
      'TABLE public.jewelry_products',
      'COPY public.jewelry_products TO STDOUT',
    ]) expect(await code(sql), sql).toBe('42501')
  })

  it('draft, hidden, deleted and restored products exist (superuser) but no view returns any of their rows, texts, photo rows or photos', async () => {
    const closed = [product.draft, product.hidden, product.restored]
    expect((await admin.query('SELECT _status::text AS s FROM public.jewelry_products WHERE id = ANY ($1::int[]) ORDER BY id', [closed.map((p) => p.id)])).rows.map((r) => r.s)).toEqual(['draft', 'draft', 'draft'])
    expect((await admin.query('SELECT count(*)::int AS n FROM public.jewelry_products_locales WHERE _parent_id = ANY ($1::int[])', [closed.map((p) => p.id)])).rows[0].n).toBe(6)
    expect((await admin.query('SELECT count(*)::int AS n FROM public.jewelry_products WHERE id = $1', [product.deleted.id])).rows[0].n, 'the deleted draft is gone').toBe(0)
    const all = [...closed, product.deleted].map((p) => p.id)
    for (const [view, column] of [['djs_v3_storefront_products', 'id'], ['djs_v3_storefront_product_locales', '_parent_id'], ['djs_v3_storefront_product_images', '_parent_id'], ['djs_v3_storefront_media', 'owner_product_id']] as const) {
      expect((await login.query(`SELECT count(*)::int AS n FROM public.${view} WHERE ${column} = ANY ($1::int[])`, [all])).rows[0].n, view).toBe(0)
    }
    // Their photos, the photo only an unpublished revision names and the library photo exist, but are not public.
    const closedPhotos = [product.draft.media, product.hidden.media, product.restored.media, revisionPhoto.id, libraryPhoto.id]
    expect((await admin.query('SELECT count(*)::int AS n FROM public.jewelry_media WHERE id = ANY ($1::int[])', [closedPhotos])).rows[0].n).toBe(closedPhotos.length)
    expect((await admin.query('SELECT owner_product_id AS o FROM public.jewelry_media WHERE id = $1', [libraryPhoto.id])).rows[0].o, 'the library photo has no owner').toBeNull()
    expect(await ids('SELECT id FROM public.djs_v3_storefront_media WHERE id = ANY ($1::int[])', [closedPhotos])).toEqual([])
    // What the views hold: exactly the published products, and each one's own primary photo.
    expect(sorted(await ids('SELECT id FROM public.djs_v3_storefront_products'))).toEqual(sorted(published().map((p) => p.id)))
    expect(sorted(await ids('SELECT id FROM public.djs_v3_storefront_media'))).toEqual(sorted(published().map((p) => p.media)))
    expect(sorted((await login.query('SELECT DISTINCT _parent_id AS id FROM public.djs_v3_storefront_product_locales')).rows.map((r) => r.id as number))).toEqual(sorted(published().map((p) => p.id)))
    expect(sorted((await login.query('SELECT DISTINCT _parent_id AS id FROM public.djs_v3_storefront_product_images')).rows.map((r) => r.id as number))).toEqual(sorted(published().map((p) => p.id)))
  })

  it('a published product shows its published version only: never an unpublished edit, a pricing input, the custom price\'s reason or a timestamp', async () => {
    const products = (await login.query(`SELECT id, price_minor::text AS price, pricing_method::text AS method, custom_price_minor, custom_price_reason, calculated_price_minor, calculated_activation_id
      FROM public.djs_v3_storefront_products WHERE id = ANY ($1::int[]) ORDER BY id`, [[product.edited.id, product.custom.id]])).rows
    const inputs = { method: 'fixed', custom_price_minor: null, custom_price_reason: null, calculated_price_minor: null, calculated_activation_id: null }
    expect(products).toEqual(sorted([product.edited.id, product.custom.id]).map((id) => ({ id, price: id === product.custom.id ? '99000' : '120050', ...inputs })))
    // The stored row holds the inputs (superuser): the reason and the fixed reference never reach the login.
    expect((await admin.query('SELECT pricing_method::text AS m, price_minor::text AS p, custom_price_minor::text AS c, custom_price_reason AS r FROM public.jewelry_products WHERE id = $1', [product.custom.id])).rows[0])
      .toEqual({ m: 'custom', p: '120050', c: '99000', r: CUSTOM_REASON })
    expect((await login.query("SELECT name FROM public.djs_v3_storefront_product_locales WHERE _parent_id = $1 AND _locale = 'fr'", [product.edited.id])).rows).toEqual([{ name: 'Bague fictive publiée' }])
    expect((await login.query('SELECT media_id FROM public.djs_v3_storefront_product_images WHERE _parent_id = $1', [product.revised.id])).rows).toEqual([{ media_id: product.revised.media }])
    // Nothing a view returns carries an unpublished text or the internal note.
    let everything = ''
    for (const view of PUBLIC_VIEWS) everything += JSON.stringify((await login.query(`SELECT * FROM public.${view}`)).rows)
    for (const secret of ['brouillon non publié', 'révisée brouillon', CUSTOM_REASON, '999900', revisionPhoto.filename, libraryPhoto.filename, product.draft.slug]) expect(everything, secret).not.toContain(secret)
    // Columns that are not part of a view do not exist for the login.
    for (const [view, column] of [['djs_v3_storefront_products', 'created_at'], ['djs_v3_storefront_products', 'updated_at'], ['djs_v3_storefront_media', 'alt_fr'], ['djs_v3_storefront_media', 'filesize'],
      ['djs_v3_storefront_media', 'url'], ['djs_v3_storefront_media', 'thumbnail_u_r_l'], ['djs_v3_storefront_media', 'focal_x'], ['djs_v3_storefront_media', 'created_at'],
      ['djs_v3_storefront_product_locales', 'id'], ['djs_v3_storefront_scenes', 'stable_id'], ['djs_v3_storefront_collections', '_status'], ['djs_v3_storefront_collections', 'name'],
      ['djs_v3_storefront_currency', 'created_at'], ['djs_v3_storefront_settings', 'updated_at']] as const) {
      expect(await code(`SELECT ${column} FROM public.${view}`), `${view}.${column}`).toBe('42703')
    }
  })

  it('the selling price the products view hands over equals the reviewed rule (djs_editor_lifecycle_active_price) for every published product', async () => {
    const expected = (await admin.query(`SELECT p.id, public.djs_editor_lifecycle_active_price(p.pricing_method::text, p.price_minor, p.custom_price_minor, p.custom_price_reason,
        p.calculated_price_minor, p.calculated_activation_id)::text AS price FROM public.jewelry_products p WHERE p._status = 'published' ORDER BY p.id`)).rows
    expect(expected.length).toBeGreaterThanOrEqual(4)
    expect((await login.query('SELECT id, price_minor::text AS price FROM public.djs_v3_storefront_products ORDER BY id')).rows).toEqual(expected)
  })

  // Profile file 21: a published collection a published product names is public, with its key and both
  // names; never its status, nor a collection only a hidden product names (before file 21, the key only).
  it('collections: the key and both names of a published collection a published product names; never a status or a collection only a hidden product names', async () => {
    expect((await admin.query('SELECT collection_id AS c, _status::text AS s FROM public.jewelry_products WHERE id = $1', [product.hidden.id])).rows[0]).toEqual({ c: collections[1], s: 'draft' })
    expect((await admin.query('SELECT count(*)::int AS n FROM public.jewelry_collections_locales WHERE _parent_id = $1', [collections[1]])).rows[0].n).toBeGreaterThan(0)
    const named = (await admin.query(`SELECT c.id, c.stable_id, fr.name AS name_fr, ar.name AS name_ar FROM public.jewelry_collections c
      JOIN public.jewelry_collections_locales fr ON fr._parent_id = c.id AND fr._locale = 'fr' JOIN public.jewelry_collections_locales ar ON ar._parent_id = c.id AND ar._locale = 'ar'
      WHERE c.id = $1 AND c._status = 'published'`, [collections[0]])).rows
    expect(named).toHaveLength(1)
    expect((await login.query('SELECT id, stable_id, name_fr, name_ar FROM public.djs_v3_storefront_collections ORDER BY id')).rows).toEqual(named)
  })

  it('legitimate public data stays readable: published products and texts, the selling price, scenes, the public photo\'s delivery fields, the settings and the currency', async () => {
    const row = (await login.query(`SELECT id, slug, stable_id, collection_id, scene_id, scene_order::text AS scene_order, primary_media_id, currency::text AS currency, _status::text AS status, price_minor::text AS price
      FROM public.djs_v3_storefront_products WHERE id = $1`, [product.published.id])).rows[0]
    expect(row).toMatchObject({ id: product.published.id, slug: product.published.slug, collection_id: collections[0], scene_id: scenes[0], primary_media_id: product.published.media, currency, status: 'published', price: '120050' })
    expect(row.stable_id).toMatch(/^DEMO-CMS-/)
    expect((await login.query('SELECT _locale::text AS locale, name, description FROM public.djs_v3_storefront_product_locales WHERE _parent_id = $1 ORDER BY _locale::text', [product.published.id])).rows)
      .toEqual([{ locale: 'ar', name: 'خاتم خيالي', description: 'نص خيالي.' }, { locale: 'fr', name: product.published.nameFr, description: 'Texte fictif.' }].sort((a, b) => a.locale.localeCompare(b.locale)))
    expect((await login.query('SELECT media_id, alt_fr, alt_ar, _order FROM public.djs_v3_storefront_product_images WHERE _parent_id = $1', [product.published.id])).rows)
      .toEqual([{ media_id: product.published.media, alt_fr: 'Photo fictive', alt_ar: 'صورة خيالية', _order: expect.any(Number) }])
    expect((await login.query("SELECT owner_product_id, filename, mime_type, coalesce(prefix, '') AS prefix, coalesce(_objectkey, '') AS _objectkey, width::text AS width, height::text AS height FROM public.djs_v3_storefront_media WHERE id = $1", [product.published.media])).rows)
      .toEqual([{ owner_product_id: product.published.id, filename: expect.stringMatching(/^v3-storefront-it-/), mime_type: 'image/jpeg', prefix: '', _objectkey: '', width: '480', height: '420' }])
    expect((await login.query('SELECT scene_key::text AS k FROM public.djs_v3_storefront_scenes ORDER BY id')).rows.map((r) => r.k).sort()).toEqual(['bracelets', 'necklaces', 'new-arrivals', 'rings'])
    expect((await login.query('SELECT currency::text AS c FROM public.djs_v3_storefront_currency')).rows).toEqual([{ c: currency }])
    expect((await login.query('SELECT id, revision FROM public.djs_v3_storefront_settings')).rows).toEqual([{ id: 1, revision: expect.any(Number) }])
  })

  it('bypass attempts change nothing: row_security, read-only off, SET ROLE, grants, view options, policies, object creation, writes through a view', async () => {
    const before = sorted(await ids('SELECT id FROM public.djs_v3_storefront_products'))
    await login.query('SET row_security = off')
    try {
      expect(await code('SELECT 1 FROM public.jewelry_products LIMIT 1')).toBe('42501')
      expect(sorted(await ids('SELECT id FROM public.djs_v3_storefront_products'))).toEqual(before)
    } finally { await login.query('RESET row_security') }
    for (const sql of ['SET ROLE djs_v3_manager', `SET ROLE ${INSTALLER}`, 'SET ROLE djs_product_editor', `SET SESSION AUTHORIZATION ${INSTALLER}`]) expect(await code(sql), sql).toBe('42501')
    await login.query('SET default_transaction_read_only = off')
    try {
      for (const sql of [
        `GRANT SELECT ON public.jewelry_products TO ${STOREFRONT}`,
        `GRANT SELECT (custom_price_reason) ON public.jewelry_products TO ${STOREFRONT}`,
        'ALTER VIEW public.djs_v3_storefront_products SET (security_barrier = false)',
        'ALTER VIEW public.djs_v3_storefront_media SET (security_invoker = true)',
        `ALTER VIEW public.djs_v3_storefront_products OWNER TO ${STOREFRONT}`,
        'CREATE OR REPLACE VIEW public.djs_v3_storefront_scenes AS SELECT id, scene_key FROM public.jewelry_scenes',
        'DROP VIEW public.djs_v3_storefront_media',
        `CREATE POLICY djs_v3sf_forbidden ON public.jewelry_products FOR SELECT TO ${STOREFRONT} USING (true)`,
        'ALTER TABLE public.jewelry_products DISABLE ROW LEVEL SECURITY',
        'CREATE VIEW public.djs_v3sf_forbidden AS SELECT 1 AS x',
        'CREATE FUNCTION public.djs_v3sf_forbidden() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$',
        'CREATE TEMPORARY VIEW djs_v3sf_forbidden AS SELECT 1 AS x',
        'CREATE SCHEMA djs_v3sf_forbidden',
        `UPDATE public.djs_v3_storefront_products SET slug = 'demo-forbidden' WHERE id = ${product.published.id}`,
        "UPDATE public.djs_v3_storefront_settings SET name_fr = 'Interdit'",
        'DELETE FROM public.djs_v3_storefront_scenes',
        "INSERT INTO public.djs_v3_storefront_currency (id, currency) VALUES (2, 'USD')",
      ]) expect(await code(sql), sql).toBe('42501')
    } finally { await login.query('SET default_transaction_read_only = on') }
    // The functions it may run reveal nothing: the two pure price helpers compute from their argument; trigger functions
    // run only as triggers; nothing else of the profile is executable (the previous describe: no definer).
    expect((await login.query("SELECT public.djs_editor_lifecycle_amount(90) AS a, public.djs_editor_lifecycle_trim(' x ') AS t")).rows[0]).toEqual({ a: true, t: 'x' })
    expect(await code('SELECT public.djs_currency_lock()')).toBe('0A000')
    expect(await code("SELECT public.djs_editor_lifecycle_draft_texts(1, 'fr')")).toBe('42501')
    expect(await code("SELECT public.djs_editor_lifecycle_active_price('fixed', 1, NULL, NULL, NULL, NULL)")).toBe('42501')
    expect(sorted(await ids('SELECT id FROM public.djs_v3_storefront_products'))).toEqual(before)
  })

  it('a condition the login adds never meets a row a view leaves out (security barriers): an error-raising predicate on a closed row\'s value never fires', async () => {
    const probes = [
      ['djs_v3_storefront_products', 'slug', product.draft.slug, product.published.slug],
      ['djs_v3_storefront_product_locales', 'name', product.draft.nameFr, product.published.nameFr],
      ['djs_v3_storefront_media', 'filename', libraryPhoto.filename, null],
      ['djs_v3_storefront_collections', 'id', collections[1], collections[0]],
    ] as const
    for (const [view, column, closed, open] of probes) {
      // Division by zero exactly when the closed row's value is met: the view's own condition runs first, so it never is.
      expect(await code(`SELECT count(*) FROM public.${view} WHERE 1 / (CASE WHEN ${column} = $1 THEN 0 ELSE 1 END) = 1`, [closed]), `${view} ${String(closed)}`).toBe('ok')
      // The same probe on a published value does fire: the probe is live.
      if (open !== null) expect(await code(`SELECT count(*) FROM public.${view} WHERE 1 / (CASE WHEN ${column} = $1 THEN 0 ELSE 1 END) = 1`, [open]), `${view} ${String(open)}`).toBe('22012')
    }
  })

  it('the base tables\' column statistics are not visible to the login (pg_stats); counts in the catalogue are the recorded metadata exposure', async () => {
    await admin.query('ANALYZE public.jewelry_products, public.jewelry_products_locales, public.jewelry_media, public.jewelry_collections_locales')
    expect((await admin.query("SELECT count(*)::int AS n FROM pg_catalog.pg_stats WHERE schemaname = 'public' AND tablename = 'jewelry_products'")).rows[0].n, 'statistics exist').toBeGreaterThan(0)
    expect((await login.query("SELECT count(*)::int AS n FROM pg_catalog.pg_stats WHERE schemaname = 'public' AND tablename IN ('jewelry_products', 'jewelry_products_locales', 'jewelry_media', 'jewelry_collections_locales')")).rows[0].n).toBe(0)
  })
})

describe('the public catalogue and media as djs_v3_storefront (application filtering)', () => {
  it('serves exactly the published products, with their published content, in French and Arabic; never drafts, hidden, deleted or restored drafts', async () => {
    applySettings(storefrontSettings())
    try {
      for (const locale of ['fr', 'ar'] as const) {
        const catalog = await loadCatalog(locale)
        const slugs = catalog.products.map((entry) => entry.id)
        expect(slugs, locale).toEqual(expect.arrayContaining([product.published.slug, product.edited.slug]))
        for (const absent of [product.draft, product.hidden, product.deleted, product.restored]) expect(slugs, `${locale} ${absent.slug}`).not.toContain(absent.slug)
        const published = catalog.products.find((entry) => entry.id === product.published.slug)!
        expect(published.name[locale]).toBe(locale === 'fr' ? product.published.nameFr : 'خاتم خيالي')
        expect(published.reference).toMatch(/^DEMO-CMS-/)
        expect(published.price).toEqual({ amountMinor: 120050, currency })
        expect(catalog.media.find((entry) => entry.id === published.images[0].mediaId)?.file).toBe(`/jewelry-media/${product.published.media}`)
        // A published product with a later unpublished draft keeps its published content (the draft name and price never show).
        const edited = catalog.products.find((entry) => entry.id === product.edited.slug)!
        expect(edited.name.fr).toBe('Bague fictive publiée')
        expect(edited.price?.amountMinor).toBe(120050)
        // The public price contract is unchanged through the views: a custom price shows its amount, a revised
        // product its published version.
        expect(catalog.products.find((entry) => entry.id === product.custom.slug)?.price).toEqual({ amountMinor: 99000, currency })
        expect(catalog.products.find((entry) => entry.id === product.revised.slug)?.name.fr).toBe('Bague fictive révisée publiée')
        expect(catalog.media.find((entry) => entry.id === `cms-${product.revised.media}`)?.file).toBe(`/jewelry-media/${product.revised.media}`)
        expect(catalog.store.currency).toBe(currency)
        expect(catalog.scenes.find((scene) => scene.id === 'new-arrivals')?.productIds).toEqual(expect.arrayContaining([product.published.slug, product.edited.slug]))
      }
      // Every connection the reads used is djs_v3_storefront's own (the pool's per-connection checks ran on each).
      const logins = (await admin.query('SELECT DISTINCT usename::text AS u FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid() AND backend_type = $2', [DATABASE, 'client backend'])).rows.map((r) => r.u as string)
      expect(logins).toEqual([STOREFRONT])
      expect(await connectionsOf(STOREFRONT)).toBeGreaterThanOrEqual(1)
      expect(await connectionsOf(STOREFRONT)).toBeLessThanOrEqual(5)
    } finally {
      await closeStorefrontPool()
      vi.unstubAllEnvs()
    }
    expect(await connectionsOf(STOREFRONT, 0), 'connections after the pool was closed').toBe(0)
  }, 60_000)

  it('the raw reader returns published rows only (its own WHERE), with no unpublished field', async () => {
    applySettings(storefrontSettings())
    try {
      const rows = await readPublicCatalog()
      expect(new Set(rows.frResult.map((row) => (row as Record<string, unknown>)._status))).toEqual(new Set(['published']))
      expect(rows.frResult.map((row) => (row as Record<string, unknown>).slug)).not.toContain(product.draft.slug)
      expect(Object.keys(rows.storeSettings as object).sort()).toEqual(['appointmentUrl', 'enquiryEmail', 'nameAr', 'nameFr', 'revision', 'whatsapp'].sort())
      // The reader receives the price on sale as a fixed price, never the pricing inputs.
      const custom = rows.frResult.find((row) => (row as Record<string, unknown>).id === product.custom.id) as Record<string, unknown>
      expect(custom).toMatchObject({ pricingMethod: 'fixed', priceMinor: 99000, customPriceMinor: null, customPriceReason: null, calculatedPriceMinor: null, calculatedActivation: null })
      expect(JSON.stringify(rows)).not.toContain(CUSTOM_REASON)
      expect(rows.mediaResult.map((row) => (row as Record<string, unknown>).id)).not.toContain(libraryPhoto.id)
    } finally {
      await closeStorefrontPool()
      vi.unstubAllEnvs()
    }
  }, 60_000)

  it('delivers a published photo to anyone; refuses a draft\'s, a hidden product\'s, an unknown or invalid one, and every preview request', async () => {
    applySettings(storefrontSettings())
    try {
      const published = await deliverJewelryMedia(String(product.published.media), new URLSearchParams())
      expect(published.status).toBe(200)
      expect(published.headers.get('content-type')).toBe('image/jpeg')
      expect((await published.arrayBuffer()).byteLength).toBeGreaterThan(1000)
      for (const [label, id, query] of [
        ['a complete draft\'s photo', String(product.draft.media), ''], ['a hidden product\'s photo', String(product.hidden.media), ''],
        ['a restored draft\'s photo', String(product.restored.media), ''], ['an unknown id', '2000000000', ''], ['an invalid id', 'abc', ''],
        ['a path', '..%2F..%2Fetc', ''], ['a preview of a published photo', String(product.published.media), 'preview=1'], ['a preview of a draft photo', String(product.draft.media), 'preview=1'],
      ] as const) {
        const answer = await deliverJewelryMedia(id, new URLSearchParams(query))
        expect(answer.status, label).toBeGreaterThanOrEqual(400)
        expect(answer.status, label).not.toBe(200)
        expect((await answer.arrayBuffer()).byteLength, label).toBe(0)
      }
    } finally {
      await closeStorefrontPool()
      vi.unstubAllEnvs()
    }
  }, 60_000)
})

// What djs_v3_storefront can read follows publication: the Manager's own V3 operations (runV3ProductOperation on
// its provider, as djs_v3_manager, a session of their own so their holds stay apart from the main one's), and direct SQL
// as the storefront login after each step. Then the same transitions while the Manager's transaction is held open at its
// COMMIT (a provider that parks COMMIT, as in v3-products.test.ts): PostgreSQL's ordinary snapshot rules, nothing added.
describe('the boundary follows publication and its transactions (Manager operations, direct SQL as the login)', () => {
  let login: Client
  let other: Client
  let mine: WriterSession
  beforeAll(async () => {
    login = await open(storefrontUri())
    other = await open(storefrontUri())
    applyManagerSettings()
    await closeManagerNativeProvider()
    provider = await managerDatabase()
    const grant = await signIn(provider, { email: OWNER_EMAIL, password: ownerPassword }, { signingKey: sessionSigningKey(secret), now: () => Date.now() })
    mine = { ownerId, sessionId: revealSessionId(await authenticateSession(provider, revealSessionToken(grant), { signingKey: sessionSigningKey(secret), now: () => Date.now() })) }
  }, 60_000)
  afterAll(async () => {
    await login?.end().catch(() => undefined)
    await other?.end().catch(() => undefined)
    await closeManagerNativeProvider().catch(() => undefined)
    vi.unstubAllEnvs()
  })

  const run = (name: string, fields: Record<string, unknown>, via: ConnectionProvider = provider) =>
    runV3ProductOperation(via, v3ProductOperation(name)!, { version: 1, operation: name, ownerId: String(ownerId), operationId: randomUUID(), ...fields }, mine)
  const ok = (answer: { status: number; body: unknown }) => { expect(answer.status, JSON.stringify(answer.body)).toBe(200); return answer.body as Record<string, unknown> }
  const fields = async (target: Made, changes: Record<string, unknown> = {}) => ({
    productId: target.id, expectedRevision: await revisionOf(target.id), slug: target.slug, nameFr: target.nameFr, descriptionFr: 'Texte fictif.',
    nameAr: 'خاتم خيالي', descriptionAr: 'نص خيالي.', collection: collections[0], scene: scenes[0], priceMinor: 120050, pricingMethod: 'fixed',
    customPriceMinor: null, customPriceReason: '', currency, expectedUpdatedAt: null, expectedCalculatedActivation: null,
    images: [{ media: target.media, altFr: 'Photo fictive', altAr: 'صورة خيالية' }], ...changes,
  })
  async function draft(label: string, nameFr = `Bague fictive ${label}`): Promise<Made> {
    const slug = `demo-v3sf-${suffix}-${label}`
    const created = await runV3Creation(provider, mine, { slug, nameFr, nameAr: 'خاتم خيالي', descriptionFr: 'Texte fictif.', descriptionAr: 'نص خيالي.' }, randomUUID())
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const image = await photo()
    const made = { id: created.body.productId as number, slug, media: image.id, nameFr }
    ok(await run('product.saveDraft', await fields(made)))
    return made
  }
  const revision = async (target: Made) => ({ productId: target.id, expectedRevision: await revisionOf(target.id) })
  /** What the login reads of one product through its views, on `client` (the login by default). */
  async function seen(target: Made, client: Client = login) {
    const row = (await client.query(`SELECT (SELECT count(*)::int FROM public.djs_v3_storefront_products WHERE id = $1) AS product,
        (SELECT count(*)::int FROM public.djs_v3_storefront_product_locales WHERE _parent_id = $1) AS locales,
        (SELECT count(*)::int FROM public.djs_v3_storefront_product_images WHERE _parent_id = $1) AS images,
        (SELECT name FROM public.djs_v3_storefront_product_locales WHERE _parent_id = $1 AND _locale = 'fr') AS name,
        (SELECT price_minor::text FROM public.djs_v3_storefront_products WHERE id = $1) AS price,
        (SELECT coalesce(array_agg(id ORDER BY id), '{}') FROM public.djs_v3_storefront_media WHERE owner_product_id = $1) AS media`, [target.id])).rows[0]
    return row as { product: number; locales: number; images: number; name: string | null; price: string | null; media: number[] }
  }
  const NOTHING = { product: 0, locales: 0, images: 0, name: null, price: null, media: [] }
  const statusOf = async (target: Made) => (await admin.query('SELECT _status::text AS s FROM public.jewelry_products WHERE id = $1', [target.id])).rows[0]?.s as string | undefined

  /** A provider whose transaction is held at its COMMIT until released, then commits (or rolls back in its place). */
  function pausedAtCommit(end: 'commit' | 'rollback') {
    let reached!: () => void
    let release!: () => void
    const atCommit = new Promise<void>((resolve) => { reached = resolve })
    const released = new Promise<void>((resolve) => { release = resolve })
    // The lease is frozen (src/server/db/pool.ts), so a plain wrapper, not a Proxy: COMMIT parked, everything else passed on.
    const paused: ConnectionProvider = { connect: async () => {
      const connection = await provider.connect()
      function query(text: string, values?: unknown[]): ReturnType<DedicatedConnection['query']>
      function query(config: ExtendedQuery): ReturnType<DedicatedConnection['query']>
      async function query(config: string | ExtendedQuery, values?: unknown[]) {
        if (config === 'COMMIT') { reached(); await released; return connection.query(end === 'commit' ? 'COMMIT' : 'ROLLBACK') }
        return typeof config === 'string' ? connection.query(config, values) : connection.query(config)
      }
      const wrapped: DedicatedConnection = {
        query,
        release: (discard?: boolean) => connection.release(discard),
        on: (event, listener) => { connection.on(event, listener); return wrapped },
        off: (event, listener) => { connection.off(event, listener); return wrapped },
      }
      return wrapped
    } }
    return { provider: paused, atCommit, release }
  }
  const parked = (paused: { atCommit: Promise<void> }, operation: Promise<unknown>) =>
    Promise.race([paused.atCommit, operation.then((answer) => { throw new Error(`the operation ended before its COMMIT: ${JSON.stringify(answer)}`) })])
  /** A read of the login while the Manager holds its row locks: answered at once (MVCC), never waiting on them. */
  async function promptly<T>(read: () => Promise<T>): Promise<T> {
    const started = Date.now()
    const value = await read()
    expect(Date.now() - started, 'a public read waited on the Manager\'s locks').toBeLessThan(2_000)
    return value
  }

  it('draft → publish → unpublished edit → republish → hide → restore → delete: the login reads exactly the published version, its photo included, at each step', async () => {
    // 1–2. A complete draft: nothing of it, not its photo.
    let cycle = await draft('cycle', 'Bague fictive cycle v1')
    const first = cycle.media
    expect(await seen(cycle)).toEqual(NOTHING)
    // 3–4. Published: its row, its two texts, its photo row and its photo.
    ok(await run('product.publish', await revision(cycle)))
    expect(await seen(cycle)).toEqual({ product: 1, locales: 2, images: 1, name: 'Bague fictive cycle v1', price: '120050', media: [first] })
    // 5–6. An unpublished edit (name, price, a new photo): the published version stays; the new photo is not public.
    const second = await photo()
    ok(await run('product.saveDraft', await fields({ ...cycle, nameFr: 'Bague fictive cycle v2', media: second.id }, { priceMinor: 130000 })))
    expect(await statusOf(cycle)).toBe('published')
    expect(await seen(cycle)).toEqual({ product: 1, locales: 2, images: 1, name: 'Bague fictive cycle v1', price: '120050', media: [first] })
    // 7–8. Republished: the new version, the new photo; the old photo is no longer the primary one, so no longer public.
    ok(await run('product.publish', await revision(cycle)))
    cycle = { ...cycle, nameFr: 'Bague fictive cycle v2', media: second.id }
    expect(await seen(cycle)).toEqual({ product: 1, locales: 2, images: 1, name: 'Bague fictive cycle v2', price: '130000', media: [second.id] })
    expect((await login.query('SELECT count(*)::int AS n FROM public.djs_v3_storefront_media WHERE id = $1', [first])).rows[0].n, 'the replaced photo').toBe(0)
    // 9–10. Hidden: nothing.
    ok(await run('product.hide', await revision(cycle)))
    expect(await statusOf(cycle)).toBe('draft')
    expect(await seen(cycle)).toEqual(NOTHING)
    // 11–12. An earlier version restored: a draft again, so nothing.
    const versions = await versionsOf(cycle.id)
    ok(await run('product.restoreVersion', { ...(await revision(cycle)), versionId: versions[1], expectedLatestId: versions[versions.length - 1] }))
    expect(await statusOf(cycle)).toBe('draft')
    expect(await seen(cycle)).toEqual(NOTHING)
    // 13–14. Deletion applies to a draft that was never published: nothing of it before, nothing after (its row is gone).
    const doomed = await draft('cycle-delete')
    expect(await seen(doomed)).toEqual(NOTHING)
    ok(await run('product.deleteDraft', await revision(doomed)))
    expect(await statusOf(doomed)).toBeUndefined()
    expect(await seen(doomed)).toEqual(NOTHING)
    expect((await login.query('SELECT count(*)::int AS n FROM public.djs_v3_storefront_media WHERE id = $1', [doomed.media])).rows[0].n).toBe(0)
  }, 120_000)

  it('a publication in flight is not readable until it commits; one rolled back never is; a new query after the commit reads it at once', async () => {
    const committed = await draft('inflight-commit')
    const rolledBack = await draft('inflight-rollback')
    const pausedCommit = pausedAtCommit('commit')
    const publishing = run('product.publish', await revision(committed), pausedCommit.provider)
    await parked(pausedCommit, publishing)
    // Written and uncommitted, its row locks held: the login reads nothing of it, without waiting.
    expect(await promptly(() => seen(committed))).toEqual(NOTHING)
    pausedCommit.release()
    expect((await publishing).status).toBe(200)
    expect(await seen(committed)).toMatchObject({ product: 1, locales: 2, images: 1, media: [committed.media] })
    const pausedRollback = pausedAtCommit('rollback')
    const failing = run('product.publish', await revision(rolledBack), pausedRollback.provider)
    await parked(pausedRollback, failing)
    expect(await promptly(() => seen(rolledBack))).toEqual(NOTHING)
    pausedRollback.release()
    expect((await failing).status, 'the Manager cannot confirm a COMMIT that rolled back').toBe(503)
    expect(await statusOf(rolledBack)).toBe('draft')
    expect(await seen(rolledBack)).toEqual(NOTHING)
  }, 120_000)

  it('hiding in flight leaves the product readable until it commits; a snapshot opened before keeps what it read; every new query then reads nothing', async () => {
    const shown = await draft('inflight-hide')
    ok(await run('product.publish', await revision(shown)))
    const open = { product: 1, locales: 2, images: 1, media: [shown.media] }
    // An existing REPEATABLE READ snapshot of the login (read-only, as its sessions are).
    await login.query('BEGIN ISOLATION LEVEL REPEATABLE READ')
    try {
      expect(await seen(shown)).toMatchObject(open)
      const paused = pausedAtCommit('commit')
      const hiding = run('product.hide', await revision(shown), paused.provider)
      await parked(paused, hiding)
      expect(await promptly(() => seen(shown, other)), 'uncommitted hide: still published for a new query').toMatchObject(open)
      paused.release()
      expect((await hiding).status).toBe(200)
      expect(await seen(shown, other), 'a new query after the commit').toEqual(NOTHING)
      expect(await seen(shown), 'the snapshot taken before the hide (PostgreSQL\'s ordinary isolation; already read data is not retracted)').toMatchObject(open)
    } finally {
      await login.query('COMMIT')
    }
    expect(await seen(shown), 'the same login, in its next transaction').toEqual(NOTHING)
  }, 120_000)

  it('a republication that changes the primary photo swaps the public photo in one commit: the old one until then, the new one after, never both or neither', async () => {
    const swapped = await draft('inflight-photo')
    ok(await run('product.publish', await revision(swapped)))
    const next = await photo()
    ok(await run('product.saveDraft', await fields({ ...swapped, media: next.id })))
    const photos = async () => (await other.query('SELECT coalesce(array_agg(id ORDER BY id), \'{}\') AS ids FROM public.djs_v3_storefront_media WHERE id = ANY ($1::int[])', [[swapped.media, next.id]])).rows[0].ids as number[]
    expect(await photos()).toEqual([swapped.media])
    const paused = pausedAtCommit('commit')
    const publishing = run('product.publish', await revision(swapped), paused.provider)
    await parked(paused, publishing)
    expect(await promptly(photos)).toEqual([swapped.media])
    paused.release()
    expect((await publishing).status).toBe(200)
    expect(await photos()).toEqual([next.id])
  }, 120_000)
})

// Which photo metadata and photo rows the login may read, against what the public media route serves. Products are made
// and published by the Manager's own V3 operations; the
// states that supported operations cannot produce (a primary photo that is not the first stored row, two first rows on the
// same position, a storage prefix or object key, an unpriced or incomplete published row, a photo named by two products)
// are made afterwards by the server's superuser, standing for database drift or legacy rows. The superuser also shows
// that every protected row exists. HTTP answers come from the real route (deliverJewelryMedia) in storefront identity.
describe('public photo metadata and photo rows follow the public photo rule', () => {
  let login: Client
  let mine: WriterSession
  type Photo = { id: number; filename: string }
  const made: Record<'eligible' | 'reordered' | 'tied' | 'stored' | 'unpriced' | 'incomplete' | 'holder' | 'borrower', { product: Made; photos: Photo[] }> = {} as never
  const run = (name: string, fields: Record<string, unknown>) =>
    runV3ProductOperation(provider, v3ProductOperation(name)!, { version: 1, operation: name, ownerId: String(ownerId), operationId: randomUUID(), ...fields }, mine)
  const fieldsOf = async (target: Made, photos: Photo[], changes: Record<string, unknown> = {}) => ({
    productId: target.id, expectedRevision: await revisionOf(target.id), slug: target.slug, nameFr: target.nameFr, descriptionFr: 'Texte fictif.',
    nameAr: 'خاتم خيالي', descriptionAr: 'نص خيالي.', collection: collections[0], scene: scenes[0], priceMinor: 120050, pricingMethod: 'fixed',
    customPriceMinor: null, customPriceReason: '', currency, expectedUpdatedAt: null, expectedCalculatedActivation: null,
    images: photos.map((p, i) => ({ media: p.id, altFr: `Photo fictive ${i + 1}`, altAr: `صورة خيالية ${i + 1}` })), ...changes,
  })
  /** A product published by the Manager with `count` photos (the first is its primary photo). */
  async function publishedWith(label: string, count: number): Promise<{ product: Made; photos: Photo[] }> {
    const slug = `demo-v3sf-${suffix}-r-${label}`
    const created = await runV3Creation(provider, mine, { slug, nameFr: `Bague fictive ${label}`, nameAr: 'خاتم خيالي', descriptionFr: 'Texte fictif.', descriptionAr: 'نص خيالي.' }, randomUUID())
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const photos: Photo[] = []
    for (let i = 0; i < count; i++) photos.push(await photo())
    const product = { id: created.body.productId as number, slug, media: photos[0].id, nameFr: `Bague fictive ${label}` }
    const saved = await run('product.saveDraft', await fieldsOf(product, photos))
    expect(saved.status, JSON.stringify(saved.body)).toBe(200)
    const published = await run('product.publish', { productId: product.id, expectedRevision: await revisionOf(product.id) })
    expect(published.status, JSON.stringify(published.body)).toBe(200)
    return { product, photos }
  }
  const viewMedia = async (ids: number[]) => (await login.query("SELECT id, coalesce(prefix, '') AS prefix, coalesce(_objectkey, '') AS objectkey FROM public.djs_v3_storefront_media WHERE id = ANY ($1::int[]) ORDER BY id", [ids])).rows as Array<{ id: number; prefix: string; objectkey: string }>
  const viewRows = async (product: Made) => (await login.query('SELECT media_id, alt_fr, alt_ar, id FROM public.djs_v3_storefront_product_images WHERE _parent_id = $1 ORDER BY _order', [product.id])).rows
  async function http(id: number): Promise<number> {
    applySettings(storefrontSettings())
    // Back to the Manager's settings afterwards: its provider and session checks need them.
    try { return (await deliverJewelryMedia(String(id), new URLSearchParams())).status } finally { await closeStorefrontPool(); applyManagerSettings() }
  }

  beforeAll(async () => {
    login = await open(storefrontUri())
    applyManagerSettings()
    await closeManagerNativeProvider()
    provider = await managerDatabase()
    const grant = await signIn(provider, { email: OWNER_EMAIL, password: ownerPassword }, { signingKey: sessionSigningKey(secret), now: () => Date.now() })
    mine = { ownerId, sessionId: revealSessionId(await authenticateSession(provider, revealSessionToken(grant), { signingKey: sessionSigningKey(secret), now: () => Date.now() })) }
    // Through supported operations: an eligible product with a primary and a secondary photo.
    made.eligible = await publishedWith('eligible', 2)
    // Drift: the primary photo is no longer the first stored row (the secondary photo moved before it).
    made.reordered = await publishedWith('reordered', 2)
    await admin.query('UPDATE public.jewelry_products_images SET _order = CASE WHEN media_id = $2 THEN 9 ELSE 1 END WHERE _parent_id = $1', [made.reordered.product.id, made.reordered.photos[0].id])
    // Drift: the first two rows share their position (the storefront refuses to choose).
    made.tied = await publishedWith('tied', 2)
    await admin.query('UPDATE public.jewelry_products_images SET _order = 1 WHERE _parent_id = $1', [made.tied.product.id])
    // Drift or legacy row: a storage prefix and object key on the primary photo (unsupported storage: delivery refuses it).
    made.stored = await publishedWith('stored', 1)
    await admin.query("UPDATE public.jewelry_media SET prefix = 'tenant-private/', _objectkey = 'private-bucket/originals/fictive-key.jpg' WHERE id = $1", [made.stored.photos[0].id])
    // Drift: a published row without a selling price.
    made.unpriced = await publishedWith('unpriced', 1)
    await admin.query('UPDATE public.jewelry_products SET price_minor = NULL WHERE id = $1', [made.unpriced.product.id])
    // Drift: a published row whose Arabic description became blank (publication would refuse it).
    made.incomplete = await publishedWith('incomplete', 1)
    await admin.query("UPDATE public.jewelry_products_locales SET description = '   ' WHERE _parent_id = $1 AND _locale = 'ar'", [made.incomplete.product.id])
    // Shared photo: a published holder; a draft borrower names the holder's photo by drift (the Manager refuses it, below).
    made.holder = await publishedWith('holder', 1)
    const borrowerSlug = `demo-v3sf-${suffix}-r-borrower`
    const borrower = await runV3Creation(provider, mine, { slug: borrowerSlug, nameFr: 'Bague fictive emprunt', nameAr: 'خاتم خيالي', descriptionFr: 'Texte fictif.', descriptionAr: 'نص خيالي.' }, randomUUID())
    expect(borrower.status).toBe(201)
    made.borrower = { product: { id: borrower.body.productId as number, slug: borrowerSlug, media: made.holder.photos[0].id, nameFr: 'Bague fictive emprunt' }, photos: [made.holder.photos[0]] }
  }, 300_000)
  afterAll(async () => {
    await login?.end().catch(() => undefined)
    await closeManagerNativeProvider().catch(() => undefined)
    vi.unstubAllEnvs()
  })

  it('the protected rows exist (superuser): every photo, every photo row, the storage fields', async () => {
    const all = Object.values(made).filter((m) => m !== made.borrower).flatMap((m) => m.photos.map((p) => p.id))
    expect((await admin.query('SELECT count(*)::int AS n FROM public.jewelry_media WHERE id = ANY ($1::int[])', [all])).rows[0].n).toBe(all.length)
    expect((await admin.query('SELECT count(*)::int AS n FROM public.jewelry_products_images WHERE _parent_id = $1', [made.eligible.product.id])).rows[0].n).toBe(2)
    expect((await admin.query('SELECT prefix, _objectkey AS key FROM public.jewelry_media WHERE id = $1', [made.stored.photos[0].id])).rows[0]).toEqual({ prefix: 'tenant-private/', key: 'private-bucket/originals/fictive-key.jpg' })
    expect((await admin.query("SELECT _status::text AS s FROM public.jewelry_products WHERE id = ANY ($1::int[]) ORDER BY id", [[made.reordered, made.tied, made.stored, made.unpriced, made.incomplete].map((m) => m.product.id)])).rows.map((r) => r.s))
      .toEqual(['published', 'published', 'published', 'published', 'published'])
  })

  it('public HTTP delivery (unchanged by the views): the eligible primary photo only; every other photo answers 404 with no body', async () => {
    expect(await http(made.eligible.photos[0].id)).toBe(200)
    expect(await http(made.holder.photos[0].id)).toBe(200)
    for (const [label, id] of [
      ['a secondary photo', made.eligible.photos[1].id], ['a primary photo that is not the first row', made.reordered.photos[0].id], ['the photo moved first', made.reordered.photos[1].id],
      ['a tied first row', made.tied.photos[0].id], ['a photo with storage fields', made.stored.photos[0].id], ['an unpriced product\'s photo', made.unpriced.photos[0].id],
      ['an incomplete product\'s photo', made.incomplete.photos[0].id],
    ] as const) expect(await http(id), label).toBe(404)
  }, 120_000)

  it('the media view holds a photo only when the public photo rule holds for it: owned primary of a published product, first row, no tie, no storage fields', async () => {
    expect((await viewMedia([made.eligible.photos[0].id, made.holder.photos[0].id])).map((r) => r.id)).toEqual([made.eligible.photos[0].id, made.holder.photos[0].id].sort((a, b) => a - b))
    for (const [label, id] of [
      ['a secondary photo', made.eligible.photos[1].id], ['a primary photo that is not the first row', made.reordered.photos[0].id], ['the photo moved first', made.reordered.photos[1].id],
      ['a tied first row', made.tied.photos[0].id], ['a photo with storage fields', made.stored.photos[0].id],
    ] as const) expect(await viewMedia([id]), label).toEqual([])
  })

  it('storage prefixes and object keys are never handed over, and a photo carrying them is not public', async () => {
    expect((await login.query("SELECT count(*)::int AS n FROM public.djs_v3_storefront_media WHERE coalesce(prefix, '') <> '' OR coalesce(_objectkey, '') <> ''")).rows[0].n).toBe(0)
    let everything = ''
    for (const view of PUBLIC_VIEWS) everything += JSON.stringify((await login.query(`SELECT * FROM public.${view}`)).rows)
    for (const secret of ['tenant-private/', 'private-bucket/originals/fictive-key.jpg', made.stored.photos[0].filename]) expect(everything, secret).not.toContain(secret)
  })

  it('the photo rows the login reads are each listed product\'s one public photo row; no secondary row, description or row id', async () => {
    expect(await viewRows(made.eligible.product)).toEqual([{ media_id: made.eligible.photos[0].id, alt_fr: 'Photo fictive 1', alt_ar: 'صورة خيالية 1', id: null }])
    for (const [label, m] of [['reordered', made.reordered], ['tied', made.tied], ['stored', made.stored]] as const) expect(await viewRows(m.product), label).toEqual([])
    const secondary = (await login.query('SELECT count(*)::int AS n FROM public.djs_v3_storefront_product_images WHERE media_id = ANY ($1::int[]) OR alt_fr = \'Photo fictive 2\'', [[made.eligible.photos[1].id, made.reordered.photos[1].id, made.tied.photos[1].id]])).rows[0].n
    expect(secondary).toBe(0)
    // Every row the view holds is the first stored row of its product, and its photo is in the media view.
    const orphans = (await login.query(`SELECT count(*)::int AS n FROM public.djs_v3_storefront_product_images i
      WHERE NOT EXISTS (SELECT 1 FROM public.djs_v3_storefront_media m WHERE m.id = i.media_id AND m.owner_product_id = i._parent_id)`)).rows[0].n
    expect(orphans).toBe(0)
  })

  it('shared photo: the Manager refuses a photo another product owns; named by a draft through drift, the holder\'s photo stays public and the draft adds nothing', async () => {
    const refused = await run('product.saveDraft', await fieldsOf(made.borrower.product, made.borrower.photos))
    expect(refused.status, JSON.stringify(refused.body)).not.toBe(200)
    expect(JSON.stringify(refused.body)).toContain('product-photo-owned')
    await admin.query("INSERT INTO public.jewelry_products_images (_order, _parent_id, id, media_id, alt_fr, alt_ar) VALUES (1, $1, $2, $3, 'Photo empruntée', 'صورة مستعارة')",
      [made.borrower.product.id, randomBytes(12).toString('hex'), made.holder.photos[0].id])
    expect((await viewMedia([made.holder.photos[0].id])).map((r) => r.id)).toEqual([made.holder.photos[0].id])
    expect(await viewRows(made.borrower.product)).toEqual([])
    expect((await login.query("SELECT count(*)::int AS n FROM public.djs_v3_storefront_product_images WHERE alt_fr = 'Photo empruntée'")).rows[0].n).toBe(0)
    expect(await http(made.holder.photos[0].id)).toBe(200)
  }, 60_000)

  it('the Manager keeps its private media access: it reads every photo row and storage field, and the owner preview decides as before', async () => {
    const all = [made.eligible, made.reordered, made.tied, made.stored].flatMap((m) => m.photos.map((p) => p.id))
    expect((await provider.query('SELECT count(*)::int AS n FROM public.jewelry_media WHERE id = ANY ($1::int[])', [all])).rows[0]).toMatchObject({ n: all.length })
    expect((await provider.query('SELECT count(*)::int AS n FROM public.jewelry_products_images WHERE _parent_id = $1', [made.eligible.product.id])).rows[0]).toMatchObject({ n: 2 })
    const owner = await nativeOwnerSession(provider, cookie.slice('payload-token='.length))
    const principal = ownerPrincipalFrom(owner!.user)!
    expect(await readOwnerPreviewMediaNative(provider, principal, made.eligible.photos[1].id)).toMatchObject({ kind: 'eligible', mode: 'owner-preview' })
    expect(await readOwnerPreviewMediaNative(provider, principal, made.reordered.photos[0].id)).toMatchObject({ kind: 'eligible' })
    // A row with storage fields is refused by the delivery rule itself, for the owner as for the public (unchanged).
    expect((await readOwnerPreviewMediaNative(provider, principal, made.stored.photos[0].id)).kind).toBe('absent')
  })

  it('KNOWN BEHAVIOUR (not enforced by the views): a published row made unpriced or incomplete by drift keeps its photo in the media view; the route refuses it', async () => {
    // The selling price and text completeness (names, descriptions, alt texts after JavaScript trim) are enforced by the
    // database's publication rules at every supported publication (djs_editor_lifecycle_publication_rules) and by the
    // application; the views do not repeat them. These states need a privileged writer (drift); each photo is that published
    // product's own primary photo. (The products view hands the unpriced row over with price_minor NULL: no price.)
    for (const m of [made.unpriced, made.incomplete]) {
      expect((await viewMedia([m.photos[0].id])).map((r) => r.id), m.product.slug).toEqual([m.photos[0].id])
      expect(await http(m.photos[0].id), m.product.slug).toBe(404)
    }
  }, 60_000)
})

describe('a database outage after start-up, and the recovery', () => {
  it('fails closed while the database is unreachable (no fixture, no closed catalogue, no other login), then serves again from the same pool rules', async () => {
    const relay = await forwarder()
    const port = relay.port
    applySettings(storefrontSettings({ DJS_DATABASE_URI: storefrontUri(DATABASE, port) }))
    let again: Awaited<ReturnType<typeof forwarder>> | undefined
    try {
      await assertStorefrontReady()
      expect((await loadCatalog('fr')).products.map((entry) => entry.id)).toContain(product.published.slug)
      await relay.close()
      await expect(loadCatalog('fr'), 'an unreachable database fails the catalogue').rejects.toThrow()
      const media = await deliverJewelryMedia(String(product.published.media), new URLSearchParams())
      expect(media.status, 'the media route answers its private failure').toBe(503)
      expect(await connectionsOf(STOREFRONT, 0), 'no connection survives the outage').toBe(0)
      again = await forwarder(port)
      expect((await loadCatalog('fr')).products.map((entry) => entry.id), 'the next request reconnects and is checked again').toContain(product.published.slug)
      expect(await connectionsOf(STOREFRONT)).toBeGreaterThanOrEqual(1)
    } finally {
      await closeStorefrontPool()
      vi.unstubAllEnvs()
      await again?.close()
    }
    expect(await connectionsOf(STOREFRONT, 0)).toBe(0)
  }, 120_000)
})

describe('end state', () => {
  it('the V3 verifier still passes (every single-refusal change was taken back)', async () => {
    const installer = await open(uriFor(INSTALLER, installerPassword, DATABASE))
    try {
      const report = await verifyV3Database(installer, { root: ROOT, database: DATABASE })
      expect(report.ok, formatV3Report(report).join('\n')).toBe(true)
    } finally { await installer.end() }
    expect((await admin.query("SELECT count(*)::int AS n FROM pg_roles WHERE rolname LIKE 'djs\\_v3sf\\_%'")).rows[0].n).toBe(0)
  }, 120_000)
})
