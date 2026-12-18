// The Manager's product mutations, creation and receipts on the V3 profile, on a new server of its own
// (scripts/test-integration.ts, which sets DJS_V3_FRESH_SERVER_VERIFIED=1: `npm run test:integration -- v3-products`,
// PostgreSQL 17, or `--pg=16`).
//
// The server's superuser only prepares a CREATEROLE, non-superuser installer and the database it owns, then injects
// failures; the profile is installed by the local installer (installV3Local), the catalogue seeded by the native seed,
// the owner bootstrapped. Then the Manager's own code runs, with its environment set as `npm run dev` sets it: the
// seams the product routes call (forwardProductOperation with the V3 in-process settings, lookupDraftReceipt) and the
// in-process runner (runV3Creation, runV3ProductOperation), on the Manager's provider as djs_v3_manager. Every result is
// checked in the database itself: products, versions, receipts and holds, before and after.
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, connect as tcpConnect, type Server, type Socket } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Client } from 'pg'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { nativeOwnerSession } from '@/cms/native-auth'
import { closeManagerNativeProvider, managerDatabase } from '@/cms/native-database'
import { readProductRevisions } from '@/cms/product-revisions'
import { assertDisposableTestDatabase, testDatabaseSettings } from '@/cms/test-database'
import { signIn } from '@/server/auth/login'
import type { AuthDependencies } from '@/server/auth/policy'
import { sessionSigningKey } from '@/server/auth/session-token'
import { authenticateSession, revealSessionId, revealSessionToken, signOut } from '@/server/auth/sessions'
import type { ConnectionProvider, DedicatedConnection, ExtendedQuery } from '@/server/db/connection'
import type { NativeConnectionProvider } from '@/server/db/pool'
import { PHOTO_CREATE_SQL } from '@/server/modules/jewelry-media/photo-create'
import { lookupDraftReceipt } from '@/writer/manager-create'
import { forwardProductOperation, V3_IN_PROCESS, type ManagerProductOperation, type WriterAnswer } from '@/writer/manager-forward'
import type { WriterSession } from '@/writer/product-operations'
import { runV3Creation, runV3ProductOperation, v3ProductOperation } from '@/writer/v3-operations'
import { V3_PROFILE_ROLES } from '../../database/v3/profile-manifest'
import { readPrivateEnvFile } from '../../database/v3/credentials'
import { installV3Local, localTarget, runtimeCredentialsFile } from '../../database/v3/local'
import { createFirstOwner } from '../../scripts/bootstrap-owner'
import { seedCatalog } from '../../scripts/seed-catalog'

const ROOT = process.cwd()
const INSTALLER = 'djs_v3_installer'
const DATABASE = 'djs_v3_products_it'
const OWNER_EMAIL = 'owner@maison-ondaine.invalid'
const ownerPassword = randomBytes(15).toString('base64url')
const installerPassword = randomBytes(18).toString('hex')
const secret = randomBytes(32).toString('hex')
let home = ''
let media = ''
let managerPassword = ''
let serverUri = ''
let admin: Client
let provider: NativeConnectionProvider
let ownerId = 0
let collections: number[] = []
let scenes: number[] = []
let currency = ''
let cookie = ''
let session: WriterSession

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
const managerUri = (port?: number) => uriFor('djs_v3_manager', managerPassword, DATABASE, port)
function setManagerEnv(uri: string): void {
  for (const [key, value] of Object.entries({
    DJS_RUNTIME_IDENTITY: 'manager', DJS_DATABASE_MODE: 'local', DJS_DATABASE_AUTHORITY: 'v3', DJS_DATABASE_URI: uri, DJS_PAYLOAD_SECRET: secret,
    DJS_MEDIA_STORAGE: 'local', DJS_MEDIA_LOCAL_DIRECTORY: media,
  })) vi.stubEnv(key, value)
  vi.stubEnv('DJS_TEST_DATABASE_MARKER', undefined as unknown as string)
}
const deps = (): AuthDependencies => ({ signingKey: sessionSigningKey(secret), now: () => Date.now() })
/** A new owner session: its cookie header and its id. */
async function newSession(): Promise<{ cookie: string; sessionId: string; token: string }> {
  const grant = await signIn(provider, { email: OWNER_EMAIL, password: ownerPassword }, deps())
  const token = revealSessionToken(grant)
  return { cookie: `payload-token=${token}`, sessionId: revealSessionId(await authenticateSession(provider, token, deps())), token }
}
/** What a product route calls (src/app/(manager)/manager/api/products/…): the V3 in-process settings, the request's cookie. */
const forward = (operation: ManagerProductOperation, operationId: string, fields: Record<string, unknown>, cookieHeader: string | null = cookie, owner = String(ownerId)): Promise<WriterAnswer> =>
  forwardProductOperation({ headers: new Headers(cookieHeader ? { cookie: cookieHeader } : {}) }, V3_IN_PROCESS, owner, operation, operationId, fields)
/** A receipt lookup (no Manager route forwards one; the runner runs the writer's own lookup operations). */
const lookup = (name: 'product.operationReceipt' | 'product.moveReceipt', operationId: string, fields: Record<string, unknown> = {}, as: WriterSession = session) =>
  runV3ProductOperation(provider, v3ProductOperation(name)!, { version: 1, operation: name, ownerId: String(as.ownerId), operationId, ...fields }, as)
const revisionOf = async (id: number) => {
  const owner = await nativeOwnerSession(provider, cookie.slice('payload-token='.length))
  return (await readProductRevisions(provider, owner!.user, [id])).get(id)!
}
/** The product's state in the database (as the superuser): its versions, main row, receipts, and every hold. */
async function stateOf(id: number) {
  return (await admin.query(`SELECT (SELECT count(*)::int FROM public._jewelry_products_v WHERE parent_id = $1) AS versions,
    (SELECT _status::text FROM public.jewelry_products WHERE id = $1) AS status, (SELECT updated_at FROM public.jewelry_products WHERE id = $1) AS updated,
    (SELECT count(*)::int FROM public.djs_product_operation_receipts WHERE product_id = $1) AS receipts,
    (SELECT count(*)::int FROM public.djs_v3_holds) AS holds`, [id])).rows[0] as { versions: number; status: string | null; updated: Date | null; receipts: number; holds: number }
}
const holdOf = async (operationId: string) => (await admin.query('SELECT audience, owner_id, session_id, target_id, expected_revision, applied_at IS NOT NULL AS applied FROM public.djs_v3_holds WHERE operation_id = $1', [operationId])).rows
let photoCount = 0
/** A new stored photo (a real JPEG in the Manager's media folder, its row written as the superuser). */
async function photo(): Promise<number> {
  const n = ++photoCount
  const bytes = await sharp({ create: { width: 480, height: 420, channels: 3, background: { r: (n * 59) % 256, g: (n * 101) % 256, b: (n * 157) % 256 } } }).jpeg({ quality: 90 }).toBuffer()
  const filename = `v3-it-${Date.now()}-${n}.jpg`
  writeFileSync(path.join(media, filename), bytes, { flag: 'wx' })
  return (await admin.query(PHOTO_CREATE_SQL.insert, [filename, 'image/jpeg', bytes.length, 480, 420, 'Photo fictive', 'صورة خيالية'])).rows[0].id as number
}
let slugCount = 0
const slug = (label: string) => `v3-${label}-${Date.now()}-${++slugCount}`
async function create(label: string): Promise<number> {
  const answer = await runV3Creation(provider, session, { slug: slug(label), nameFr: 'Bague fictive', nameAr: 'خاتم خيالي', descriptionFr: 'Texte fictif.', descriptionAr: 'نص خيالي.' }, randomUUID())
  expect(answer.status, JSON.stringify(answer.body)).toBe(201)
  return answer.body.productId as number
}
/** The draft save's full body for a complete product (as the editor's PUT sends it). */
const draftFields = async (id: number, extra: Record<string, unknown> = {}) => ({
  productId: id, expectedRevision: await revisionOf(id), slug: (await admin.query('SELECT slug FROM public.jewelry_products WHERE id = $1', [id])).rows[0].slug,
  nameFr: 'Bague fictive', descriptionFr: 'Texte fictif.', nameAr: 'خاتم خيالي', descriptionAr: 'نص خيالي.', collection: collections[0], scene: scenes[0],
  priceMinor: 120000, pricingMethod: 'fixed', customPriceMinor: null, customPriceReason: '', currency, expectedUpdatedAt: null, expectedCalculatedActivation: null,
  images: [{ media: await photo(), altFr: 'Photo fictive', altAr: 'صورة خيالية' }], ...extra,
})
async function complete(label: string): Promise<number> {
  const id = await create(label)
  const answer = await forward('product.saveDraft', randomUUID(), await draftFields(id))
  expect(answer, JSON.stringify(answer)).toMatchObject({ kind: 'done' })
  return id
}
const done = (answer: WriterAnswer) => { expect(answer, JSON.stringify(answer)).toMatchObject({ kind: 'done' }); return (answer as { body: Record<string, unknown> }).body }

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

beforeAll(async () => {
  expect(process.env.DJS_V3_FRESH_SERVER_VERIFIED, 'run on a new server of its own (npm run test:integration -- v3-products)').toBe('1')
  await assertDisposableTestDatabase()
  const superuser = await open(testDatabaseSettings().raw)
  expect((await superuser.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ANY ($1::text[])', [[...V3_PROFILE_ROLES]])).rows[0].n, 'no V3 role before the test').toBe(0)
  await superuser.query(`CREATE ROLE ${INSTALLER} LOGIN CREATEROLE NOSUPERUSER NOCREATEDB NOREPLICATION NOBYPASSRLS PASSWORD '${installerPassword}'`)
  await superuser.query(`CREATE DATABASE ${DATABASE} OWNER ${INSTALLER}`)
  await superuser.end()
  home = mkdtempSync(path.join(os.tmpdir(), 'djs-v3-products-it-'))
  media = mkdtempSync(path.join(os.tmpdir(), 'djs-v3-products-media-'))
  expect((await installV3Local(localTarget(uriFor(INSTALLER, installerPassword, DATABASE), DATABASE), { root: ROOT, home })).state).toBe('installed')
  const installer = await open(uriFor(INSTALLER, installerPassword, DATABASE))
  try {
    expect(await createFirstOwner(installer, OWNER_EMAIL, ownerPassword)).toBe(true)
    await seedCatalog(installer)
  } finally { await installer.end() }
  managerPassword = readPrivateEnvFile(runtimeCredentialsFile(home, DATABASE), ['DJS_V3_MANAGER_PASSWORD'], 'test')!.DJS_V3_MANAGER_PASSWORD
  admin = await open(uriFor(server().username, decodeURIComponent(server().password), DATABASE))
  collections = (await admin.query("SELECT id FROM public.jewelry_collections WHERE _status = 'published' ORDER BY id")).rows.map((r) => r.id as number)
  scenes = (await admin.query('SELECT id FROM public.jewelry_scenes ORDER BY id')).rows.map((r) => r.id as number)
  currency = (await admin.query('SELECT currency::text AS c FROM public.store_currency')).rows[0].c as string
  expect(collections.length).toBeGreaterThanOrEqual(2)
  expect(scenes.length).toBeGreaterThanOrEqual(1)
  ownerId = (await admin.query('SELECT id FROM public.users WHERE email = $1', [OWNER_EMAIL])).rows[0].id as number
  setManagerEnv(managerUri())
  await closeManagerNativeProvider()
  provider = await managerDatabase()
  const first = await newSession()
  cookie = first.cookie
  session = { ownerId, sessionId: first.sessionId }
}, 240_000)

afterAll(async () => {
  await closeManagerNativeProvider()
  vi.unstubAllEnvs()
  await admin?.end().catch(() => undefined)
  for (const dir of [home, media]) if (dir) rmSync(dir, { recursive: true, force: true })
})

describe('creation and its receipt', () => {
  it('creates a draft in one transaction under its own V3 hold (create audience, the request bound), as djs_v3_manager; the receipt and the hold commit with it', async () => {
    const operationId = randomUUID()
    const before = (await admin.query('SELECT count(*)::int AS products, (SELECT count(*)::int FROM public.djs_creation_receipts) AS receipts FROM public.jewelry_products')).rows[0]
    const fields = { slug: slug('create'), nameFr: 'Bague fictive', nameAr: 'خاتم خيالي', descriptionFr: 'Texte fictif.', descriptionAr: 'نص خيالي.' }
    const created = await runV3Creation(provider, session, fields, operationId)
    expect(created.status).toBe(201)
    expect(created.body).toMatchObject({ version: 1, productId: expect.any(Number), stableId: expect.stringMatching(/^DEMO-CMS-/) })
    const after = (await admin.query('SELECT count(*)::int AS products, (SELECT count(*)::int FROM public.djs_creation_receipts) AS receipts FROM public.jewelry_products')).rows[0]
    expect(after).toEqual({ products: before.products + 1, receipts: before.receipts + 1 })
    expect(await holdOf(operationId)).toEqual([{ audience: 'product.createDraft', owner_id: ownerId, session_id: session.sessionId, target_id: null, expected_revision: null, applied: true }])
    // The same request again (a lost answer, retried): the same product, nothing new (002's receipt replays it).
    const replay = await runV3Creation(provider, session, fields, operationId)
    expect(replay).toEqual({ status: 201, body: created.body })
    expect((await admin.query('SELECT count(*)::int AS products FROM public.jewelry_products')).rows[0].products).toBe(after.products)
    // The same key for another request: refused, nothing written.
    expect((await runV3Creation(provider, session, { ...fields, nameFr: 'Autre' }, operationId)).status).toBe(409)
    // Another key for the same slug: refused (unique slug), nothing written.
    expect((await runV3Creation(provider, session, fields, randomUUID())).status).toBe(409)
    expect((await admin.query('SELECT count(*)::int AS products FROM public.jewelry_products')).rows[0].products).toBe(after.products)
  })

  it('answers the creation receipt through the route\'s seam (lookupDraftReceipt): found for the committed creation, not found for another key; only for the cookie\'s owner', async () => {
    const operationId = randomUUID()
    const fields = { slug: slug('receipt'), nameFr: 'Bague fictive', nameAr: 'خاتم خيالي', descriptionFr: 'Texte fictif.', descriptionAr: 'نص خيالي.' }
    const created = await runV3Creation(provider, session, fields, operationId)
    const request = (cookieHeader: string | null) => ({ headers: new Headers(cookieHeader ? { cookie: cookieHeader } : {}) }) as unknown as Parameters<typeof lookupDraftReceipt>[0]
    const found = await lookupDraftReceipt(request(cookie), String(ownerId), operationId)
    expect(found.status).toBe(200)
    expect(await found.json()).toEqual({ version: 1, found: true, productId: created.body.productId, stableId: created.body.stableId })
    const missing = await lookupDraftReceipt(request(cookie), String(ownerId), randomUUID())
    expect(await missing.json()).toEqual({ found: false })
    for (const header of [null, 'payload-token=forged', `${cookie}; ${cookie}`]) expect((await lookupDraftReceipt(request(header), String(ownerId), operationId)).status).toBe(403)
    expect((await lookupDraftReceipt(request(cookie), String(ownerId + 1), operationId)).status).toBe(403)
  })
})

describe('a creation receipt looked up while the creation is in flight', () => {
  // The contract under test, unchanged (no tracker): djs_create_bilingual_draft (002) takes the operation's advisory lock
  // (hashtextextended(operation, 205)) before reading its receipt, so a retry of the same key waits and replays; and every
  // V3 hold, the receipt lookup's included, takes the owner's transaction-level advisory lock 212 (000-session-authority),
  // so a lookup waits for an in-flight creation of the same owner to end, then reads its committed outcome; past the
  // hold's 5 s lock cap it answers busy (503), never a false "not found".
  // Its own owner session, so these holds never meet the 60-per-session limit of the main one.
  let mine: WriterSession
  let mineCookie = ''
  beforeAll(async () => { const s = await newSession(); mine = { ownerId, sessionId: s.sessionId }; mineCookie = s.cookie })
  const fields = (label: string) => ({ slug: slug(label), nameFr: 'Bague fictive', nameAr: 'خاتم خيالي', descriptionFr: 'Texte fictif.', descriptionAr: 'نص خيالي.' })
  const receiptRequest = () => ({ headers: new Headers({ cookie: mineCookie }) }) as unknown as Parameters<typeof lookupDraftReceipt>[0]
  const productCount = async () => (await admin.query('SELECT count(*)::int AS n FROM public.jewelry_products')).rows[0].n as number
  const receiptCount = async (operationId: string) => (await admin.query('SELECT count(*)::int AS n FROM public.djs_creation_receipts WHERE operation_id = $1', [operationId])).rows[0].n as number
  /** Backends of this database waiting for an advisory lock (the lookup or retry parked behind the paused creation). */
  const waitingOnAdvisory = async () => (await admin.query(`SELECT count(*)::int AS n FROM pg_catalog.pg_locks l JOIN pg_catalog.pg_stat_activity a ON a.pid = l.pid
    WHERE NOT l.granted AND l.locktype = 'advisory' AND a.datname = pg_catalog.current_database()`)).rows[0].n as number
  async function until(condition: () => Promise<boolean>, what: string): Promise<void> {
    for (let i = 0; i < 100; i++) { if (await condition()) return; await new Promise((resolve) => setTimeout(resolve, 20)) }
    throw new Error(`timed out waiting for ${what}`)
  }
  /**
   * The Manager's own provider, whose connections hold the creation's transaction open at its COMMIT (the creation
   * function has run: product, version and receipt written, uncommitted, its locks held) until released; then COMMIT, or
   * ROLLBACK in its place for a creation that fails at the end.
   */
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
  /** Waits until `creating` is parked at its COMMIT; a creation that ends before it fails the test with its answer. */
  const parked = (paused: { atCommit: Promise<void> }, creating: Promise<unknown>) =>
    Promise.race([paused.atCommit, creating.then((answer) => { throw new Error(`the creation ended before its COMMIT: ${JSON.stringify(answer)}`) })])

  it('a lookup during the creation waits for it (pending, never "not found"), then finds the committed product; after the commit it finds it at once', async () => {
    const operationId = randomUUID()
    const before = await productCount()
    const paused = pausedAtCommit('commit')
    const creating = runV3Creation(paused.provider, mine, fields('inflight'), operationId)
    await parked(paused, creating)
    // In flight: written, uncommitted. The lookup parks on the owner's hold lock; it has not answered.
    let lookupAnswered = false
    const lookingUp = lookupDraftReceipt(receiptRequest(), String(ownerId), operationId).then((response) => { lookupAnswered = true; return response })
    await until(async () => (await waitingOnAdvisory()) >= 1, 'the lookup to wait for the creation')
    expect(lookupAnswered).toBe(false)
    expect(await receiptCount(operationId)).toBe(0) // not visible before COMMIT
    paused.release()
    const created = await creating
    expect(created.status).toBe(201)
    const found = await lookingUp
    expect(found.status).toBe(200)
    expect(await found.json()).toEqual({ version: 1, found: true, productId: created.body.productId, stableId: created.body.stableId })
    // After the commit: found at once; one product, one receipt.
    expect(await (await lookupDraftReceipt(receiptRequest(), String(ownerId), operationId)).json()).toMatchObject({ found: true, productId: created.body.productId })
    expect(await productCount()).toBe(before + 1)
    expect(await receiptCount(operationId)).toBe(1)
  })

  it('a creation that rolls back leaves no product and no receipt; the waiting lookup then says "not found" (definitive: nothing in flight); the same request retried creates exactly one product, and again replays it', async () => {
    const operationId = randomUUID()
    const request = fields('rollback')
    const before = await productCount()
    const paused = pausedAtCommit('rollback')
    const creating = runV3Creation(paused.provider, mine, request, operationId)
    await parked(paused, creating)
    const lookingUp = lookupDraftReceipt(receiptRequest(), String(ownerId), operationId)
    await until(async () => (await waitingOnAdvisory()) >= 1, 'the lookup to wait for the creation')
    paused.release()
    expect((await creating).status).toBe(503) // its COMMIT answered ROLLBACK: never reported as created
    expect(await (await lookingUp).json()).toEqual({ found: false })
    expect(await productCount()).toBe(before)
    expect(await receiptCount(operationId)).toBe(0)
    const retried = await runV3Creation(provider, mine, request, operationId)
    expect(retried.status).toBe(201)
    const again = await runV3Creation(provider, mine, request, operationId)
    expect(again).toEqual(retried)
    expect(await productCount()).toBe(before + 1)
    expect(await receiptCount(operationId)).toBe(1)
  })

  it('the same creation retried while the first is in flight waits, then replays the committed product: no duplicate', async () => {
    const operationId = randomUUID()
    const request = fields('retry')
    const before = await productCount()
    const paused = pausedAtCommit('commit')
    const first = runV3Creation(paused.provider, mine, request, operationId)
    await parked(paused, first)
    let retryAnswered = false
    const retry = runV3Creation(provider, mine, request, operationId).then((answer) => { retryAnswered = true; return answer })
    await until(async () => (await waitingOnAdvisory()) >= 1, 'the retry to wait for the first creation')
    expect(retryAnswered).toBe(false)
    paused.release()
    const [committed, replayed] = await Promise.all([first, retry])
    expect(committed.status).toBe(201)
    expect(replayed).toEqual(committed)
    expect(await productCount()).toBe(before + 1)
    expect(await receiptCount(operationId)).toBe(1)
  })

  it('a creation held past the hold\'s 5 s lock cap makes the lookup answer busy (503: the outcome is pending), never "not found"; it then finds the product', async () => {
    const operationId = randomUUID()
    const paused = pausedAtCommit('commit')
    const creating = runV3Creation(paused.provider, mine, fields('slow'), operationId)
    await parked(paused, creating)
    const started = Date.now()
    const pending = await lookupDraftReceipt(receiptRequest(), String(ownerId), operationId)
    expect(Date.now() - started).toBeGreaterThanOrEqual(4_500)
    expect(pending.status).toBe(503)
    expect(await pending.json()).toEqual({ error: 'Unavailable' })
    paused.release()
    const created = await creating
    expect(created.status).toBe(201)
    expect(await (await lookupDraftReceipt(receiptRequest(), String(ownerId), operationId)).json()).toMatchObject({ found: true, productId: created.body.productId })
  }, 30_000)
})

describe('product mutations through the routes\' seam', () => {
  it('saves a draft: one new version, its receipt and an applied hold bound to the product, its revision and the request; a retry replays it', async () => {
    const id = await create('save')
    const before = await stateOf(id)
    const operationId = randomUUID()
    const fields = await draftFields(id)
    const saved = done(await forward('product.saveDraft', operationId, fields))
    expect(saved).toMatchObject({ version: 1, productId: id, replayed: false, revision: expect.stringMatching(/^[0-9a-f]{32}\.\d+$/), updatedAt: expect.any(String) })
    const after = await stateOf(id)
    // A bilingual save writes a version per locale (the native save, unchanged); one receipt and one hold.
    expect(after.versions).toBeGreaterThan(before.versions)
    expect(after).toMatchObject({ receipts: before.receipts + 1, holds: before.holds + 1 })
    expect(await holdOf(operationId)).toEqual([{ audience: 'product.saveDraft', owner_id: ownerId, session_id: session.sessionId, target_id: id, expected_revision: fields.expectedRevision, applied: true }])
    // The answer was lost; the client retries the same request: replayed, the same revision, no new version.
    const replay = done(await forward('product.saveDraft', operationId, fields))
    expect(replay).toMatchObject({ replayed: true, revision: saved.revision })
    expect(await stateOf(id)).toMatchObject({ versions: after.versions, receipts: after.receipts })
    // The receipt lookup reconciles it too.
    const receipt = await lookup('product.operationReceipt', operationId)
    expect(receipt).toMatchObject({ status: 200, body: { version: 1, found: true, kind: 'draft-save', productId: id, revision: saved.revision, deleted: false } })
    expect((await lookup('product.operationReceipt', randomUUID())).body).toEqual({ found: false, version: 1 })
  })

  it('refuses a stale revision, a reused key, an invalid payload and an unknown product: nothing written, the hold rolled back', async () => {
    const id = await create('refuse')
    const first = await draftFields(id)
    done(await forward('product.saveDraft', randomUUID(), first))
    const before = await stateOf(id)
    // The revision the first save replaced: stale.
    expect(await forward('product.saveDraft', randomUUID(), { ...first, images: null })).toEqual({ kind: 'refused', reason: 'mutation-revision-stale' })
    // A key already used, for another request.
    const key = randomUUID()
    const current = await draftFields(id, { images: null })
    done(await forward('product.saveDraft', key, current))
    const afterKey = await stateOf(id)
    expect(await forward('product.saveDraft', key, { ...current, nameFr: 'Autre nom' })).toEqual({ kind: 'refused', reason: 'mutation-key-reused' })
    expect(await stateOf(id)).toEqual(afterKey)
    // An invalid payload: refused before any statement.
    expect(await forward('product.saveDraft', randomUUID(), { ...current, pricingMethod: 'free' })).toEqual({ kind: 'invalid' })
    expect(await forward('product.saveDraft', randomUUID(), { ...current, extra: 1 })).toEqual({ kind: 'invalid' })
    // An unknown product.
    expect(await forward('product.publish', randomUUID(), { productId: 2_000_000_000, expectedRevision: current.expectedRevision })).toEqual({ kind: 'not-found' })
    expect(await stateOf(id)).toMatchObject({ versions: afterKey.versions, receipts: afterKey.receipts, holds: afterKey.holds })
    expect(before.versions).toBeLessThan(afterKey.versions)
  })

  it('publishes and hides, deletes a draft that was never published, restores a version and moves products to a collection, each with its receipt', async () => {
    const id = await complete('lifecycle')
    const publishKey = randomUUID()
    const published = done(await forward('product.publish', publishKey, { productId: id, expectedRevision: await revisionOf(id) }))
    expect(published).toMatchObject({ productId: id })
    expect((await stateOf(id)).status).toBe('published')
    expect((await lookup('product.operationReceipt', publishKey)).body).toMatchObject({ found: true, kind: 'publish', productId: id })
    done(await forward('product.hide', randomUUID(), { productId: id, expectedRevision: await revisionOf(id) }))
    expect((await stateOf(id)).status).toBe('draft')
    // Restore: an earlier version as the new draft.
    const versions = (await admin.query('SELECT id FROM public._jewelry_products_v WHERE parent_id = $1 ORDER BY id', [id])).rows.map((r) => r.id as number)
    const beforeRestore = await stateOf(id)
    const restored = done(await forward('product.restoreVersion', randomUUID(), { productId: id, expectedRevision: await revisionOf(id), versionId: versions[1], expectedLatestId: versions[versions.length - 1] }))
    expect(restored).toMatchObject({ productId: id })
    expect((await stateOf(id)).versions).toBe(beforeRestore.versions + 1)
    // Move two products to another collection, then its receipt.
    const other = await complete('move')
    const moveKey = randomUUID()
    const items = [{ productId: Math.min(id, other), expectedRevision: await revisionOf(Math.min(id, other)) }, { productId: Math.max(id, other), expectedRevision: await revisionOf(Math.max(id, other)) }]
    const moved = done(await forward('product.moveToCollection', moveKey, { collectionId: collections[1], items }))
    expect(moved).toMatchObject({ collectionId: collections[1], moved: 2, replayed: false })
    expect((await lookup('product.moveReceipt', moveKey, { collectionId: collections[1], items })).body).toMatchObject({ found: true, collectionId: collections[1] })
    // Delete a draft that was never published, then its receipt says deleted.
    const draft = await create('delete')
    const deleteKey = randomUUID()
    done(await forward('product.deleteDraft', deleteKey, { productId: draft, expectedRevision: await revisionOf(draft) }))
    expect((await admin.query('SELECT count(*)::int AS n FROM public.jewelry_products WHERE id = $1', [draft])).rows[0].n).toBe(0)
    expect((await lookup('product.operationReceipt', deleteKey)).body).toMatchObject({ found: true, kind: 'delete', productId: draft, deleted: true, revision: null })
    // A published product is never deleted.
    done(await forward('product.publish', randomUUID(), { productId: id, expectedRevision: await revisionOf(id) }))
    const refused = await forward('product.deleteDraft', randomUUID(), { productId: id, expectedRevision: await revisionOf(id) })
    expect(refused).toMatchObject({ kind: 'refused' })
    expect((await stateOf(id)).status).toBe('published')
  })

  it('runs the calculated-price activation under its hold to the reviewed definer, which refuses an approval that does not exist; nothing written', async () => {
    const id = await complete('activation')
    const before = await stateOf(id)
    const answer = await forward('product.activateCalculatedPrice', randomUUID(), {
      productId: id, expectedRevision: await revisionOf(id),
      activation: {
        approval: { id: 999_999, draftId: 999_998, draftRevision: 1, calculationDigest: 'b'.repeat(64), quote: { id: 999_997, revision: 1 } },
        amount: { basis: 'gross', minor: '125000' },
        replaced: { status: 'draft', pricingMethod: 'fixed', priceMinor: 120000, customPriceMinor: null, calculatedPriceMinor: null, currency },
        latestVersion: { updatedAt: new Date().toISOString() }, statementVersion: 'calculated-activation-v1',
      },
    })
    expect(answer.kind === 'refused' || answer.kind === 'not-found', JSON.stringify(answer)).toBe(true)
    expect(await stateOf(id)).toMatchObject({ versions: before.versions, receipts: before.receipts, holds: before.holds })
  })
})

describe('authorization under the V3 hold', () => {
  it('refuses a missing, forged, foreign-owner, revoked or expired session cookie: nothing written', async () => {
    const id = await create('auth')
    const fields = await draftFields(id, { images: null })
    const before = await stateOf(id)
    for (const header of [null, 'payload-token=forged', `${cookie}; ${cookie}`]) expect(await forward('product.saveDraft', randomUUID(), fields, header)).toEqual({ kind: 'forbidden' })
    expect(await forward('product.saveDraft', randomUUID(), fields, cookie, String(ownerId + 1))).toEqual({ kind: 'forbidden' })
    const revoked = await newSession()
    await signOut(provider, revoked.token, deps())
    expect(await forward('product.saveDraft', randomUUID(), fields, revoked.cookie)).toEqual({ kind: 'forbidden' })
    const expired = await newSession()
    await admin.query("UPDATE public.users_sessions SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1", [expired.sessionId])
    expect(await forward('product.saveDraft', randomUUID(), fields, expired.cookie)).toEqual({ kind: 'forbidden' })
    expect(await stateOf(id)).toEqual(before)
  })

  it('refuses every mutation while the write gate is closed (503, nothing written) and runs again once it reopens', async () => {
    const id = await create('gate')
    const fields = await draftFields(id, { images: null })
    const before = await stateOf(id)
    await admin.query('UPDATE public.djs_v3_write_gate SET open = false, changed_at = clock_timestamp() WHERE id = 1')
    try {
      expect(await forward('product.saveDraft', randomUUID(), fields)).toEqual({ kind: 'unavailable' })
      expect((await runV3Creation(provider, session, { slug: slug('gate'), nameFr: 'B', nameAr: 'خ', descriptionFr: '', descriptionAr: '' }, randomUUID())).status).toBe(503)
      expect(await stateOf(id)).toEqual(before)
    } finally {
      await admin.query('UPDATE public.djs_v3_write_gate SET open = true, changed_at = clock_timestamp() WHERE id = 1')
    }
    done(await forward('product.saveDraft', randomUUID(), fields))
  })
})

describe('concurrency, failures and reconciliation', () => {
  it('lets one of two concurrent saves of the same revision win and refuses the other as stale; the same for two concurrent publications', async () => {
    const id = await complete('race')
    const base = await draftFields(id, { images: null })
    const answers = await Promise.all([forward('product.saveDraft', randomUUID(), { ...base, nameFr: 'Un' }), forward('product.saveDraft', randomUUID(), { ...base, nameFr: 'Deux' })])
    expect(answers.filter((a) => a.kind === 'done')).toHaveLength(1)
    expect(answers.filter((a) => a.kind === 'refused' && a.reason === 'mutation-revision-stale')).toHaveLength(1)
    const revision = await revisionOf(id)
    const publications = await Promise.all([forward('product.publish', randomUUID(), { productId: id, expectedRevision: revision }), forward('product.publish', randomUUID(), { productId: id, expectedRevision: revision })])
    expect(publications.filter((a) => a.kind === 'done')).toHaveLength(1)
    expect(publications.filter((a) => a.kind === 'refused' && a.reason === 'mutation-revision-stale')).toHaveLength(1)
  })

  it('rolls everything back when the receipt cannot be stored (the hold, the version, the receipt), and answers 503', async () => {
    const id = await create('receipt-failure')
    const fields = await draftFields(id, { images: null })
    const before = await stateOf(id)
    await admin.query("CREATE FUNCTION public.djs_v3_it_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected failure'; END $$")
    await admin.query('CREATE TRIGGER djs_v3_it_fail_receipt BEFORE INSERT ON public.djs_product_operation_receipts FOR EACH ROW EXECUTE FUNCTION public.djs_v3_it_fail()')
    try {
      expect(await forward('product.saveDraft', randomUUID(), fields)).toEqual({ kind: 'unavailable' })
      expect(await stateOf(id)).toEqual(before)
    } finally {
      await admin.query('DROP TRIGGER djs_v3_it_fail_receipt ON public.djs_product_operation_receipts')
    }
  })

  it('answers a COMMIT that fails after the mutation as unconfirmed, never a success; nothing committed, the receipt says not found, and the same request then commits once', async () => {
    const id = await create('commit-failure')
    const fields = await draftFields(id, { images: null })
    const before = await stateOf(id)
    const operationId = randomUUID()
    await admin.query('CREATE CONSTRAINT TRIGGER djs_v3_it_fail_commit AFTER INSERT ON public.djs_product_operation_receipts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.djs_v3_it_fail()')
    try {
      expect(await forward('product.saveDraft', operationId, fields)).toEqual({ kind: 'unconfirmed' })
      expect(await stateOf(id)).toEqual(before)
    } finally {
      await admin.query('DROP TRIGGER djs_v3_it_fail_commit ON public.djs_product_operation_receipts')
      await admin.query('DROP FUNCTION public.djs_v3_it_fail()')
    }
    expect((await lookup('product.operationReceipt', operationId)).body).toEqual({ found: false, version: 1 })
    const saved = done(await forward('product.saveDraft', operationId, fields))
    expect(saved).toMatchObject({ replayed: false })
    const committed = await stateOf(id)
    expect(committed.versions).toBeGreaterThan(before.versions)
    expect(committed.receipts).toBe(before.receipts + 1)
    expect(done(await forward('product.saveDraft', operationId, fields))).toMatchObject({ replayed: true, revision: saved.revision })
    expect(await stateOf(id)).toMatchObject({ versions: committed.versions, receipts: committed.receipts })
  })

  it('fails closed while the database is unavailable and works again when it returns', async () => {
    const id = await create('outage')
    const fields = await draftFields(id, { images: null })
    const before = await stateOf(id)
    let proxy = await forwarder()
    const port = proxy.port
    setManagerEnv(managerUri(port))
    await closeManagerNativeProvider()
    try {
      await managerDatabase()
      await proxy.close()
      expect(await forward('product.saveDraft', randomUUID(), fields)).toEqual({ kind: 'unavailable' })
      expect(await stateOf(id)).toEqual(before)
      proxy = await forwarder(port)
      let answer: WriterAnswer = { kind: 'unavailable' }
      for (let attempt = 0; attempt < 20 && answer.kind !== 'done'; attempt++) answer = await forward('product.saveDraft', randomUUID(), fields)
      expect(answer.kind).toBe('done')
    } finally {
      await proxy.close()
      setManagerEnv(managerUri())
      await closeManagerNativeProvider()
      provider = await managerDatabase()
    }
  })

  it('refuses over the hold limits (60 per session per 60 s): rate limited, nothing written', async () => {
    const limited = await newSession()
    const as = { ownerId, sessionId: limited.sessionId }
    const id = await create('limit')
    const fields = await draftFields(id, { images: null })
    for (let i = 0; i < 60; i++) expect((await lookup('product.operationReceipt', randomUUID(), {}, as)).status).toBe(200)
    const before = await stateOf(id)
    expect(await forward('product.saveDraft', randomUUID(), fields, limited.cookie)).toEqual({ kind: 'rate-limited', retryAfter: null })
    expect(await stateOf(id)).toEqual(before)
  }, 120_000)
})
