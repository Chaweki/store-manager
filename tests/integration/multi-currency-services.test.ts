// The multi-currency pricing services against the real guards and definers: the four reference-data routes and their
// JSON nonces, engine v2 drafts, statements v2, the any-engine readers, the new stale reasons and engine acceptance.
// Runs on a new disposable PostgreSQL 17 or 16 server of its own (scripts/test-integration.ts, which sets
// DJS_V3_FRESH_SERVER_VERIFIED=1).
//
// Expected answers that are assumptions (not yet observed) are marked « ASSUMPTION »; behaviour asserted as it is, not
// as the specification would want it, is marked « KNOWN BEHAVIOUR » or « DEVIATION ».
//
// One database (djs_v3_r29s4_services): a fresh install of the whole profile, a DZD store, two owners (owner B only
// injects concurrent reference writes: one owner's writes serialize on advisory lock 212, so a race needs a second owner).
//
// Subjects → tests:
//   the four routes' nonce rules ......... the describe « the four routes: … »
//   route refusals, DR001/DR002/DR004 .... the describe « the routes' refusals: … »
//   v2 drafts, missing rate, profile ..... 'drafts · …'
//   statements v2 ........................ 'chain · …'
//   v2 rows fail closed .................. 'malformed v2 rows …'
//   lock order ........................... 'lock order · …'
//   stale reasons ........................ 'stale · rate_changed', 'stale · profile_changed',
//                                          'stale · store_rounding_changed'
//   activation and publication races ..... 'race · …'
//   engine acceptance .................... 'engine_changed · …'
// Every fixture is fictional (demonstration references `DEMO-…`, .invalid, « fictif »). Nothing here reaches a developer
// or hosted database.
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { NextRequest } from 'next/server'
import { Client } from 'pg'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { POST as reauthRoute } from '@/app/(manager)/manager/api/auth/reauth/route'
import { POST as approvalRoute } from '@/app/(manager)/manager/api/products/[id]/calculated-price-draft/approval/route'
import { POST as acknowledgementRoute } from '@/app/(manager)/manager/api/products/[id]/calculated-price-draft/basis-acknowledgement/route'
import { POST as draftRoute } from '@/app/(manager)/manager/api/products/[id]/calculated-price-draft/route'
import { POST as deactivateProfileRoute } from '@/app/(manager)/manager/api/pricing/rate-sources/deactivation/route'
import { POST as createProfileRoute } from '@/app/(manager)/manager/api/pricing/rate-sources/route'
import { POST as setRateRoute } from '@/app/(manager)/manager/api/pricing/rates/route'
import { POST as setRulesRoute } from '@/app/(manager)/manager/api/pricing/store-rules/route'
import { activationResponse, type ActivationWrite } from '@/cms/calculated-price-activations'
import { PRODUCT_FACTS_COLUMNS, approvalRefusal, productFacts, readCalculatedPriceApprovalsEveryEngine, recordApprovalV2, runApprovalSaveV2, sessionReference, type ApprovalRequestV2, type ProductRow } from '@/cms/calculated-price-approvals'
import { calculationDigest, parseCalculatedDraftSaveRequestV2, runCalculatedDraftSaveV2, saveCalculatedDraftV2, type CalculatedDraftWriteV2 } from '@/cms/calculated-price-drafts'
import { recordBasisAcknowledgementV2, recordOverlapReview } from '@/cms/calculated-price-reviews'
import { approvalVerdictOfV2 } from '@/cms/calculated-price-verdict'
import { tokenDigest } from '@/cms/draft-nonce-store'
import { readGoldQuoteHistoryV2, replaceGoldQuoteV2 } from '@/cms/gold-quotes'
import { pgQueryClient } from '@/cms/manager-database'
import { consumeJsonNonce, jsonNonceBinding } from '@/cms/manager-json-nonce'
import { checkedOwnerSession } from '@/cms/manager-route'
import { nativeOwnerSession, type OwnerUser } from '@/cms/native-auth'
import { closeManagerNativeProvider, managerDatabase } from '@/cms/native-database'
import { readProductDraft } from '@/cms/native-reads'
import { changeStoreCurrency } from '@/cms/native-store-currency'
import { isTrustedOrigin } from '@/cms/origin'
import {
  PRICING_HOLD_SQL, PRICING_REFERENCE_OPERATIONS, pricingDefinerCall, pricingHoldOf, pricingReferenceWriteResponse, readPricingReferenceHistory, runPricingReferenceWrite,
  type ExchangeRateSetInput, type PricingReferenceInput, type PricingReferenceOperation, type PricingReferenceRouteDependencies,
} from '@/cms/pricing-reference-writes'
import { readProductRevisions } from '@/cms/product-revisions'
import { activationWriteOf } from '@/cms/product-write-answers'
import { databaseAuthority } from '@/cms/runtime-boundary'
import { managerGeneration } from '@/cms/runtime-generation'
import { assertDisposableTestDatabase, testDatabaseSettings } from '@/cms/test-database'
import { type ActivationRequest } from '@/components/manager/calculated-price-activation-contract'
import { ACTIVATION_STATEMENT_VERSION_V2, activationStatementTextV2, activationStatementV2 } from '@/components/manager/calculated-price-activation-contract-v2'
import { APPROVAL_STATEMENT_VERSION } from '@/components/manager/calculated-price-approval-contract'
import { APPROVAL_STATEMENT_VERSION_V2, approvalStatementTextV2, approvalStatementV2 } from '@/components/manager/calculated-price-approval-contract-v2'
import { sellingPriceOf } from '@/components/manager/calculated-price-readiness'
import { BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION } from '@/components/manager/calculated-price-review-contract'
import { R29_ENGINE_ID, type CalculatedDraftPreviewV2 } from '@/domain/calculated-price-draft-v2'
import type { Karat } from '@/domain/calculated-pricing'
import type { RegistryCurrency } from '@/domain/currency-registry'
import { PRICING_ENGINES_ACCEPTED_FOR_NEW_APPROVALS } from '@/domain/pricing-engine-acceptance'
import { migrations } from '@/migrations'
import { ownerSessionHold } from '@/server/auth/authority-hold'
import { signIn } from '@/server/auth/login'
import { ownerPrincipalFrom } from '@/server/auth/owner-principal'
import type { AuthDependencies } from '@/server/auth/policy'
import { sessionSigningKey } from '@/server/auth/session-token'
import { revealSessionToken } from '@/server/auth/sessions'
import type { ConnectionProvider, DedicatedConnection, ExtendedQuery } from '@/server/db/connection'
import { runMigrations } from '@/server/db/migrations'
import type { NativeConnectionProvider } from '@/server/db/pool'
import type { QueryResultLike } from '@/server/db/queryable'
import { ANY_ENGINE_DRAFT_HISTORY_SQL, isEngineV2Record, readCalculatedDraftHistoryAnyEngine } from '@/server/modules/calculated-prices/any-engine'
import type { CalculatedDraftInputsV2, CalculatedDraftSaveRequestV2 } from '@/server/modules/calculated-prices/draft-request-v2'
import { assessAnyEngineReadiness, statementMatchesV2, type ApprovalBindingV2 } from '@/server/modules/calculated-prices/readiness-v2'
import { readAnyEngineTransactionState } from '@/server/modules/calculated-prices/state-v2'
import { PHOTO_CREATE_SQL } from '@/server/modules/jewelry-media/photo-create'
import { forwardProductOperation, V3_IN_PROCESS, v3SessionOf, type ManagerProductOperation, type WriterAnswer } from '@/writer/manager-forward'
import type { ProductOperationAnswer, WriterRow } from '@/writer/product-operations'
import { runV3Creation, runV3ProductOperation, v3ProductOperation } from '@/writer/v3-operations'
import { HOMEPAGE_FILE, PUBLIC_COLLECTIONS_FILE, R29_FILE, V3_PROFILE_ROLES } from '../../database/v3/profile-manifest'
import { applyV3File, installerMemberships, readV3Profile } from '../../database/v3/install'
import { RUNTIME_LOGINS } from '../../database/v3/verify'
import { createFirstOwner } from '../../scripts/bootstrap-owner'
import { scramVerifier } from '../../scripts/scram-verifier'
import { seedCatalog } from '../../scripts/seed-catalog'
import { createNativeOwner, nativeToken } from './native-sessions'

// The integration timeouts: a database step takes far longer than vitest's 5 s default.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 1_200_000 })

// next/headers is a double: it hands the request's cookie to the real ownerSession().
const request = vi.hoisted(() => ({ cookie: '' }))
vi.mock('next/headers', () => ({ headers: async () => new Headers(request.cookie ? { cookie: request.cookie } : {}) }))
// Engine-acceptance test seam (the unit tests' pattern): the real predicate, except for one engine a test withdraws. Every
// reader of the constant (readiness-v2, the verdicts, both approvals) imports this module, so the toggle reaches them all.
const acceptance = vi.hoisted(() => ({ withdrawn: null as string | null }))
vi.mock('@/domain/pricing-engine-acceptance', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/domain/pricing-engine-acceptance')>()
  return { ...real, isPricingEngineAcceptedForNewApprovals: (engine: unknown) => engine !== acceptance.withdrawn && real.isPricingEngineAcceptedForNewApprovals(engine) }
})

const ROOT = process.cwd()
const INSTALLER = 'djs_r29s4_installer'
const DB_B = 'djs_v3_r29s4_services'
const OWNER_EMAIL = 'owner@r29-s4.invalid'
const OWNER_B_EMAIL = 'owner-b@r29-s4.invalid'
const ORIGIN = 'http://127.0.0.1:3420'
const hex = (n: number) => randomBytes(n).toString('hex') // hex only: safe inside a quoted literal
const installerPassword = hex(18)
const ownerPassword = randomBytes(15).toString('base64url')
const ownerBPassword = randomBytes(15).toString('base64url')
const secret = hex(32)
const passwords = { djs_v3_manager: hex(24), djs_v3_storefront: hex(24) }
const PROFILE = readV3Profile(ROOT)

// ---------------------------------------------------------------------------------------------------------------------
// Connections: every target derives from DJS_DATABASE_URI (testDatabaseSettings().raw), host and port unchanged.

let serverUri = ''
const server = () => new URL(serverUri || (serverUri = testDatabaseSettings().raw))
const uriFor = (user: string, password: string, database: string) => {
  const u = server()
  u.username = user
  u.password = password
  u.pathname = `/${database}`
  return u.toString()
}
const open = async (uri: string) => { const c = new Client({ connectionString: uri }); c.on('error', () => undefined); await c.connect(); return c }
const asSuperuser = (database: string) => open(uriFor(server().username, decodeURIComponent(server().password), database))
const asInstaller = (database: string) => open(uriFor(INSTALLER, installerPassword, database))
const managerUri = (database: string) => uriFor('djs_v3_manager', passwords.djs_v3_manager, database)

let media = ''
let admin: Client
let provider: NativeConnectionProvider
let ownerId = 0
let collections: number[] = []
let scenes: number[] = []

type Owner = { user: OwnerUser; cookie: string; token: string }
let owner: Owner

/** Reads only, as TransactionQuery and FreshnessQueryable want them (the superuser sees every row). */
const adminQuery = { query: (text: string, values?: unknown[]) => admin.query(text, values) }
const one = async <T>(sql: string, values: unknown[] = []): Promise<T> => (await admin.query(sql, values)).rows[0] as T
const count = async (sql: string, values: unknown[] = []): Promise<number> => (await one<{ n: number }>(sql, values)).n

// ---------------------------------------------------------------------------------------------------------------------
// Installs and the Manager's environment

/** A fresh install of the whole profile: CREATE DATABASE, migrations, profile files, the installer's post-install steps. */
async function install(database: string): Promise<void> {
  const su = await open(testDatabaseSettings().raw)
  try {
    await su.query(`CREATE DATABASE ${database} OWNER ${INSTALLER}`)
  } finally { await su.end() }
  const connect = () => asInstaller(database)
  const migrator = await connect()
  try { await runMigrations(migrator, migrations) } finally { await migrator.end() }
  expect([PROFILE[19].file, PROFILE[20].file, PROFILE.at(-1)!.file]).toEqual([R29_FILE, HOMEPAGE_FILE, PUBLIC_COLLECTIONS_FILE]) // file 20 follows file 19, then file 21
  for (const step of PROFILE) await applyV3File(connect, database, step)
  const setup = await connect()
  try {
    for (const m of await installerMemberships(setup)) if (m.grantor === INSTALLER && !m.admin) await setup.query(`REVOKE ${m.role} FROM CURRENT_USER GRANTED BY CURRENT_USER`)
    await setup.query('BEGIN')
    await setup.query(`REVOKE TEMPORARY ON DATABASE ${database} FROM PUBLIC`)
    for (const login of RUNTIME_LOGINS) await setup.query(`ALTER ROLE ${login} PASSWORD '${scramVerifier(passwords[login])}'`)
    await setup.query('COMMIT')
    expect(await createFirstOwner(setup, OWNER_EMAIL, ownerPassword)).toBe(true)
    await seedCatalog(setup)
  } finally { await setup.end() }
  admin = await asSuperuser(database)
  collections = (await admin.query("SELECT id FROM public.jewelry_collections WHERE _status = 'published' ORDER BY id")).rows.map((r) => r.id as number)
  scenes = (await admin.query('SELECT id FROM public.jewelry_scenes ORDER BY id')).rows.map((r) => r.id as number)
  ownerId = (await one<{ id: number }>('SELECT id FROM public.users WHERE email = $1', [OWNER_EMAIL])).id
}

/** Discards an install: the database, then the cluster-wide V3 roles (the installer stays). */
async function discard(database: string): Promise<void> {
  await closeManagerNativeProvider()
  await admin?.end().catch(() => undefined)
  const su = await open(testDatabaseSettings().raw)
  try {
    await su.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`)
    for (const role of V3_PROFILE_ROLES) await su.query(`DROP ROLE IF EXISTS ${role}`)
  } finally { await su.end() }
}

function setManagerEnv(database: string): void {
  for (const [key, value] of Object.entries({
    DJS_RUNTIME_IDENTITY: 'manager', DJS_DATABASE_MODE: 'local', DJS_DATABASE_AUTHORITY: 'v3', DJS_DATABASE_URI: managerUri(database),
    DJS_PAYLOAD_SECRET: secret, DJS_MEDIA_STORAGE: 'local', DJS_MEDIA_LOCAL_DIRECTORY: media, DJS_TRUSTED_ORIGINS: ORIGIN,
  })) vi.stubEnv(key, value)
  vi.stubEnv('DJS_TEST_DATABASE_MARKER', undefined as unknown as string)
}
/** The Manager's environment and pool (djs_v3_manager), and a first owner session. */
async function openManager(database: string): Promise<void> {
  setManagerEnv(database)
  await closeManagerNativeProvider()
  provider = await managerDatabase()
  owner = await signedIn()
}
/** The pool closed and the runner's test environment restored (at the end). */
async function closeManager(): Promise<void> {
  await closeManagerNativeProvider()
  vi.unstubAllEnvs()
}

const deps = (): AuthDependencies => ({ signingKey: sessionSigningKey(secret), now: () => Date.now() })
async function signedIn(email = OWNER_EMAIL, password = ownerPassword): Promise<Owner> {
  const token = revealSessionToken(await signIn(provider, { email, password }, deps()))
  const session = await nativeOwnerSession(provider, token)
  if (!session) throw new Error('no session')
  return { user: session.user, cookie: `payload-token=${token}`, token }
}

/** The 300-holds-per-owner-in-60-s limit (01-session-authority.sql, DG008): waits until the owner has room. */
async function holdRoom(of = ownerId): Promise<void> {
  for (let i = 0; i < 150; i++) {
    if (await count("SELECT pg_catalog.count(*)::int AS n FROM public.djs_v3_holds WHERE owner_id = $1 AND taken_at > pg_catalog.clock_timestamp() - interval '60 seconds'", [of]) < 220) return
    await sleep(500)
  }
  throw new Error('the per-owner hold limit did not clear')
}

// ---------------------------------------------------------------------------------------------------------------------
// Products and the writer (the currency a parameter)

const forward = (operation: ManagerProductOperation, fields: Record<string, unknown>, as: { cookie: string }, operationId = randomUUID()): Promise<WriterAnswer> =>
  forwardProductOperation({ headers: new Headers({ cookie: as.cookie }) }, V3_IN_PROCESS, String(ownerId), operation, operationId, fields)
const revisionOf = async (id: number) => (await readProductRevisions(provider, owner.user, [id])).get(id)!
const done = (answer: WriterAnswer) => { expect(answer, JSON.stringify(answer)).toMatchObject({ kind: 'done' }); return (answer as { body: Record<string, unknown> }).body }
let photoCount = 0
async function libraryPhoto(): Promise<number> {
  const n = ++photoCount
  const bytes = await sharp({ create: { width: 480, height: 420, channels: 3, background: { r: (n * 59) % 256, g: (n * 101) % 256, b: (n * 157) % 256 } } }).jpeg({ quality: 90 }).toBuffer()
  const filename = `r29-s4-${Date.now()}-${n}.jpg`
  writeFileSync(path.join(media, filename), bytes, { flag: 'wx' })
  return (await admin.query(PHOTO_CREATE_SQL.insert, [filename, 'image/jpeg', bytes.length, 480, 420, 'Photo fictive', 'صورة خيالية'])).rows[0].id as number
}
async function completeProduct(label: string, currency: 'USD' | 'DZD'): Promise<number> {
  await holdRoom()
  const slug = `demo-r29-s4-${label}-${Date.now()}`
  const created = await runV3Creation(provider, { ownerId, sessionId: owner.user._sid }, { slug, nameFr: 'Bague fictive', nameAr: 'خاتم خيالي', descriptionFr: 'Texte fictif.', descriptionAr: 'نص خيالي.' }, randomUUID())
  expect(created.status, JSON.stringify(created.body)).toBe(201)
  const id = created.body.productId as number
  done(await forward('product.saveDraft', {
    productId: id, expectedRevision: await revisionOf(id), slug, nameFr: 'Bague fictive', descriptionFr: 'Texte fictif.', nameAr: 'خاتم خيالي', descriptionAr: 'نص خيالي.',
    collection: collections[0], scene: scenes[0], priceMinor: 120000, pricingMethod: 'fixed', customPriceMinor: null, customPriceReason: '', currency,
    expectedUpdatedAt: null, expectedCalculatedActivation: null, images: [{ media: await libraryPhoto(), altFr: 'Photo fictive', altAr: 'صورة خيالية' }],
  }, owner))
  return id
}
/** The main row's selling-price columns, as the approval service and the writer read them. */
const productRow = (id: number) => one<ProductRow>(`SELECT ${PRODUCT_FACTS_COLUMNS} FROM public.jewelry_products WHERE id = $1`, [id])
/** Everything a refused write must leave unchanged: the main row, its versions and its revision. */
async function productState(id: number) {
  return {
    main: (await one<{ r: string }>('SELECT pg_catalog.row_to_json(p)::text AS r FROM public.jewelry_products p WHERE p.id = $1', [id])).r,
    versions: await count('SELECT pg_catalog.count(*)::int AS n FROM public._jewelry_products_v WHERE parent_id = $1', [id]),
    revision: await revisionOf(id),
  }
}
/** One writer operation run directly on `on` (a provider a test interposes), as the in-process forward runs it. */
async function direct(on: ConnectionProvider, operation: ManagerProductOperation, fields: Record<string, unknown>, as: Owner): Promise<ProductOperationAnswer> {
  const body = JSON.parse(JSON.stringify({ version: 1, operation, ownerId: String(ownerId), operationId: randomUUID(), ...fields })) as WriterRow
  return runV3ProductOperation(on, v3ProductOperation(operation)!, body, v3SessionOf(as.cookie, String(ownerId))!)
}

// ---------------------------------------------------------------------------------------------------------------------
// The interposer: a provider whose connections run `before` (once) and/or rewrite the values of the first statement
// whose text contains `marker`. Test-only; it changes no production module.

type Interposition = { readonly marker: string; readonly before?: () => Promise<void>; readonly values?: (values: unknown[]) => unknown[] }
function interposed(base: ConnectionProvider, rule: Interposition): ConnectionProvider {
  let fired = false
  const run = async (connection: DedicatedConnection, arg: string | ExtendedQuery, values?: unknown[]): Promise<QueryResultLike> => {
    const text = typeof arg === 'string' ? arg : arg.text
    if (!fired && text.includes(rule.marker)) {
      fired = true
      await rule.before?.()
      if (rule.values) return typeof arg === 'string' ? connection.query(arg, rule.values([...(values ?? [])])) : connection.query({ ...arg, values: rule.values([...(arg.values ?? [])]) })
    }
    return typeof arg === 'string' ? connection.query(arg, values) : connection.query(arg)
  }
  // A plain object delegating every member, never a Proxy: the pool's lease is frozen, and a Proxy's `get` must answer a
  // frozen property's own value (a TypeError otherwise, at `on`, then at `release`, which leaked the client).
  return {
    async connect(): Promise<DedicatedConnection> {
      const connection = await base.connect()
      return {
        query: ((arg: string | ExtendedQuery, values?: unknown[]) => run(connection, arg, values)) as DedicatedConnection['query'],
        release: (discard?: boolean) => connection.release(discard),
        on: (event: 'error', listener: (error: Error) => void) => connection.on(event, listener),
        off: (event: 'error', listener: (error: Error) => void) => connection.off(event, listener),
      }
    },
  }
}

/** One write on its own pool connection (released, or discarded when it failed), as the Manager's entry points run them. */
async function onOwnConnection<T>(work: (client: ReturnType<typeof pgQueryClient>) => Promise<T>): Promise<T> {
  const connection = await provider.connect()
  let broken = false
  try { return await work(pgQueryClient(connection)) } catch (error) { broken = true; throw error } finally { connection.release(broken) }
}

// ---------------------------------------------------------------------------------------------------------------------
// Helpers: reference data, engine v2 drafts, the chain

let ownerB = 0
let ownerBSession = ''
type Head = { id: number; revision: number }
const quotes = { eur18: { id: 0, revision: 0 }, dzd18: { id: 0, revision: 0 } }
let P0 = 0

/** One reference write through the service, on a session signed in now (the authentication freshness rule: 5 minutes). */
async function refWrite(input: PricingReferenceInput): Promise<number> {
  await holdRoom()
  const s = await signedIn()
  const outcome = await runPricingReferenceWrite(provider, { ownerId, sessionId: s.user._sid }, input)
  expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 'saved' })
  return (outcome as { id: number }).id
}
async function rateHead(profile: number): Promise<Head | null> {
  const row = (await admin.query("SELECT id, revision FROM public.exchange_rates WHERE profile_id = $1 AND base_currency = 'EUR' AND quote_currency = 'DZD' AND superseded_at IS NULL", [profile])).rows[0] as { id: number; revision: number | string } | undefined
  return row ? { id: row.id, revision: Number(row.revision) } : null
}
async function rulesHead(): Promise<Head | null> {
  const row = (await admin.query('SELECT id, revision FROM public.store_pricing_rule_revisions WHERE superseded_at IS NULL')).rows[0] as { id: number; revision: number | string } | undefined
  return row ? { id: row.id, revision: Number(row.revision) } : null
}
const rateInput = (profile: number, rate: string, head: Head | null): ExchangeRateSetInput => ({
  operation: 'exchange-rate-set', profile, base: 'EUR', quote: 'DZD', rate, expectedActive: head?.id ?? null, expectedRevision: head?.revision ?? null,
})
async function profileWithRate(label: string, rate: string | null): Promise<number> {
  const profile = await refWrite({ operation: 'rate-profile-create', kind: 'official', label })
  if (rate !== null) await refWrite(rateInput(profile, rate, null))
  return profile
}
async function setRules(increments: Record<string, number>): Promise<number> {
  const head = await rulesHead()
  return refWrite({ operation: 'store-rules-set', increments, expectedActive: head?.id ?? null, expectedRevision: head?.revision ?? null })
}
async function quoteV2(karat: Karat, currency: RegistryCurrency, amountPerGram: string): Promise<{ id: number; revision: number }> {
  const activeOf = async () => (await readGoldQuoteHistoryV2(provider, owner.user)).find((q) => q.karat === karat && q.currency === currency && q.supersededAt === null)
  const result = await replaceGoldQuoteV2(provider, owner.user, { karat, currency, amountPerGram, expectedActiveQuoteId: (await activeOf())?.id ?? null })
  expect(result.status).toBe('saved')
  const active = await activeOf()
  if (!active) throw new Error('no active quote')
  return { id: active.id, revision: active.revision }
}

/** Owner B's reference write on the Manager's own login (`c`, a transaction of its own): hold, then the definer, COMMIT. */
async function ownerBOn(c: Client, input: PricingReferenceInput, commit = true): Promise<number> {
  const operationId = randomUUID()
  const hold = pricingHoldOf(input)
  await c.query('BEGIN')
  try {
    await c.query("SELECT pg_catalog.set_config('lock_timeout', '10s', true)")
    await c.query(PRICING_HOLD_SQL, [ownerB, ownerBSession, hold.audience, operationId, hold.target, JSON.stringify(hold.request)])
    const call = pricingDefinerCall(input, { ownerId: ownerB, sessionId: ownerBSession }, operationId)
    const id = (await c.query(call.text, call.values)).rows[0].id as number
    if (commit) await c.query('COMMIT')
    return id
  } catch (error) {
    await c.query('ROLLBACK').catch(() => undefined)
    throw error
  }
}
/** Owner B's write on a connection of its own: 'committed', or the refusal's SQLSTATE. */
async function asOwnerB(input: PricingReferenceInput): Promise<string> {
  const c = await open(managerUri(DB_B))
  try { await ownerBOn(c, input); return 'committed' } catch (error) { return `failed ${String((error as { code?: unknown }).code)}` } finally { await c.end() }
}

type GoldChoice = { mode: 'direct'; quote: { id: number; revision: number } } | { mode: 'converted'; quote: { id: number; revision: number }; profile: number }
const inputsV2 = (making = '1000', markup = '20', tax = '19'): CalculatedDraftInputsV2 => ({
  karat: 18, netWeightGrams: '2', making: { kind: 'fixed', amount: making }, charges: [], method: { kind: 'cost_plus', markupPercent: markup }, tax: { mode: 'exclusive', ratePercent: tax },
})
/** Vectors, computed by the pure engine v2 (2 g of 18k, EUR 100.0000/g × 150 → DZD, or DZD 15000.0000/g direct). */
const V = {
  k1: { netMinor: '3720000', taxMinor: '706800', grossMinor: '4426800', belowValuationBasis: false },
  k10000: { netMinor: '3722689', taxMinor: '707311', grossMinor: '4430000', belowValuationBasis: false },
  rate151k10000: { netMinor: '3747899', taxMinor: '712101', grossMinor: '4460000', belowValuationBasis: false },
  /** making 0.4, markup 0, tax 0: below the valuation basis once k = 10000 rounds the net down. */
  belowK10000: { netMinor: '3000000', taxMinor: '0', grossMinor: '3000000', belowValuationBasis: true },
  usd70: { netMinor: '136800', taxMinor: '25992', grossMinor: '162792', belowValuationBasis: false },
} as const satisfies Record<string, CalculatedDraftPreviewV2>
const currentDraftId = async (productId: number): Promise<number | null> =>
  ((await admin.query('SELECT id FROM public.calculated_price_drafts WHERE product_id = $1 AND superseded_at IS NULL', [productId])).rows[0] as { id: number } | undefined)?.id ?? null
async function draftRequestV2(productId: number, gold: GoldChoice, preview: CalculatedDraftPreviewV2, inputs = inputsV2()): Promise<CalculatedDraftSaveRequestV2> {
  return {
    engine: R29_ENGINE_ID, expectedCurrentDraftId: await currentDraftId(productId),
    gold: gold.mode === 'direct' ? { mode: 'direct' as const, quote: gold.quote } : { mode: 'converted' as const, quote: gold.quote, profile: { id: gold.profile } },
    inputs, preview: { ...preview },
  }
}
async function saveDraftV2(productId: number, gold: GoldChoice, preview: CalculatedDraftPreviewV2, inputs = inputsV2()): Promise<CalculatedDraftWriteV2> {
  await holdRoom()
  return saveCalculatedDraftV2(provider, owner.user, productId, await draftRequestV2(productId, gold, preview, inputs))
}
type DraftRowV2 = Record<string, unknown> & { id: number }
const draftRow = (id: number) => one<DraftRowV2>(`SELECT d.id, d.supersedes_id, d.pricing_engine, d.pricing_currency::text AS pricing_currency, d.gold_mode, d.quote_currency::text AS quote_currency,
    d.quote_amount_per_gram, d.quote_usd_per_gram, d.profile_id, d.rate_entry_id, d.rate_base::text AS rate_base, d.rate_quote::text AS rate_quote, d.rate, d.store_rules_id, d.store_rules_increment,
    d.net_minor::text AS net_minor, d.tax_minor::text AS tax_minor, d.gross_minor::text AS gross_minor, d.below_valuation_basis, d.calculation_digest
  FROM public.calculated_price_drafts d WHERE d.id = $1`, [id])

async function assessV2(productId: number, engineAccepted?: (engine: string) => boolean) {
  const state = await readAnyEngineTransactionState(adminQuery, productId)
  const row = await productRow(productId)
  const facts = productFacts(row)
  const readiness = assessAnyEngineReadiness({
    productId, drafts: state.drafts, reviews: state.reviews, acknowledgements: state.acknowledgements, approvals: state.approvals, reference: state.reference,
    selling: sellingPriceOf(facts, row.custom_price_reason, row.calculated_activation_id), sellingFacts: facts, digest: calculationDigest,
    ...(engineAccepted ? { engineAccepted } : {}),
  })
  if (readiness.kind !== 'assessed') throw new Error(`not assessed: ${JSON.stringify(readiness)}`)
  return readiness.current
}
const verdictV2 = async (productId: number, approvalId: number) => approvalVerdictOfV2(productId, await productRow(productId), approvalId, await readAnyEngineTransactionState(adminQuery, productId))

async function reviewV2(productId: number): Promise<void> {
  await holdRoom()
  const current = await assessV2(productId)
  const calculation = { draftId: current.draft.id, draftRevision: current.draft.revision, calculationDigest: current.draft.digest, quote: { id: current.draft.bindings.quote.quoteId, revision: current.draft.bindings.quote.revision } }
  for (const line of current.lines) {
    if (line.live) continue
    const write = line.line === 0
      ? await recordOverlapReview(provider, owner.user, productId, { calculation, line: 0, identityKey: 'making', expectedReviewId: null, review: { kind: 'making', makingScope: 'none', makingIncludedKeys: [] }, evidenceReference: 'Devis fictif DEMO', reason: 'Façon seule.' })
      : await recordOverlapReview(provider, owner.user, productId, { calculation, line: line.line, identityKey: line.identityKey!, expectedReviewId: null, review: { kind: 'charge', decision: 'distinct' }, evidenceReference: 'Facture fictive DEMO', reason: 'Facturé à part.' })
    expect(write.status, JSON.stringify(write)).toBe('recorded')
  }
}
const approvalRequestOf = (binding: ApprovalBindingV2): ApprovalRequestV2 => ({
  engine: R29_ENGINE_ID, calculation: binding.calculation, approved: binding.approved, tax: { ...binding.tax, statedJurisdiction: 'DZ', confirmed: true },
  overlapReviewIds: binding.overlapReviewIds, basisAcknowledgementId: binding.basisAcknowledgementId, sellingPrice: binding.sellingPrice, expectedApprovalId: binding.expectedApprovalId,
  statementVersion: APPROVAL_STATEMENT_VERSION_V2,
})
async function bindingOf(productId: number): Promise<ApprovalBindingV2> {
  const current = await assessV2(productId)
  if (!current.approval.binding) throw new Error(`not approvable: ${JSON.stringify(current.checks)}`)
  return current.approval.binding
}
/** The approval through the service on a session signed in now (fresh, never used for an approval). */
async function approveV2(productId: number): Promise<{ approvalId: number; binding: ApprovalBindingV2; approver: Owner }> {
  await holdRoom()
  const binding = await bindingOf(productId)
  const approver = await signedIn()
  const recorded = await recordApprovalV2(provider, approver.user, productId, approvalRequestOf(binding))
  expect(recorded, JSON.stringify(recorded)).toMatchObject({ status: 'recorded' })
  return { approvalId: (recorded as { approvalId: number }).approvalId, binding, approver }
}
async function activationRequestV2(productId: number, approvalId: number): Promise<ActivationRequest> {
  const approval = (await readCalculatedPriceApprovalsEveryEngine(provider, owner.user, productId)).find((each) => each.id === approvalId)
  if (!approval || !isEngineV2Record(approval)) throw new Error('no engine v2 approval')
  const latest = await readProductDraft({ db: provider, user: owner.user }, productId, 'fr')
  if (!latest?.updatedAt) throw new Error('no latest version')
  return {
    approval: { id: approvalId, draftId: approval.draftId, draftRevision: approval.draftRevision, calculationDigest: approval.calculationDigest, quote: { id: approval.bindings.quote.quoteId, revision: approval.bindings.quote.revision } },
    amount: { basis: 'gross', minor: approval.approved.grossMinor }, replaced: productFacts(await productRow(productId))!, latestVersion: { updatedAt: latest.updatedAt },
    statementVersion: ACTIVATION_STATEMENT_VERSION_V2,
  }
}
const activationFields = async (productId: number, approvalId: number) => ({ productId, expectedRevision: await revisionOf(productId), activation: await activationRequestV2(productId, approvalId) })
/** The activation through the writer, on another session signed in now (never the approving one). */
async function activateV2(productId: number, approvalId: number): Promise<number> {
  await holdRoom()
  const body = done(await forward('product.activateCalculatedPrice', await activationFields(productId, approvalId), await signedIn()))
  return body.activationId as number
}
async function publication(productId: number, action: 'product.publish' | 'product.hide'): Promise<WriterAnswer> {
  await holdRoom()
  return forward(action, { productId, expectedRevision: await revisionOf(productId) }, owner)
}

type Prepared = { id: number; profile: number; approvalId: number; binding: ApprovalBindingV2 | null }
/**
 * A product of the stale-reason tests, converted through `profile` with k = 10000:
 * - `reviewed`: drafted and reviewed, its approval binding kept (never approved);
 * - `approved`: approved through the service (not activated);
 * - `rechained`: approved, activated, published, hidden, then approved and activated again on the hidden row (a
 *   publication binds the main row's facts, so the first approval no longer holds once the product went on sale):
 *   its re-publication after hiding is what the stale reasons refuse. ASSUMPTION (read in the code, not yet observed):
 *   a hidden product's draft can be approved again (superseding the live approval) and activated again before it is
 *   re-published.
 */
async function prepare(label: string, profile: number, kind: 'reviewed' | 'approved' | 'rechained'): Promise<Prepared> {
  owner = await signedIn()
  const id = await completeProduct(label, 'DZD')
  expect(await saveDraftV2(id, { mode: 'converted', quote: quotes.eur18, profile }, V.k10000)).toMatchObject({ status: 'saved' })
  await reviewV2(id)
  if (kind === 'reviewed') return { id, profile, approvalId: 0, binding: await bindingOf(id) }
  let { approvalId } = await approveV2(id)
  if (kind === 'rechained') {
    await activateV2(id, approvalId)
    done(await publication(id, 'product.publish'))
    done(await publication(id, 'product.hide'))
    approvalId = (await approveV2(id)).approvalId
    await activateV2(id, approvalId)
  }
  return { id, profile, approvalId, binding: null }
}

/** Every pricing table (and the holds), digested: issuing nonces must change none of them. */
const PRICING_TABLES = ['gold_quotes', 'exchange_rate_profiles', 'exchange_rates', 'store_pricing_rule_revisions', 'calculated_price_drafts', 'calculated_price_overlap_reviews',
  'calculated_price_basis_acknowledgements', 'calculated_price_approvals', 'calculated_price_activations', 'jewelry_products', 'djs_v3_holds'] as const
async function pricingDigest(): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const table of PRICING_TABLES) {
    out[table] = (await one<{ d: string }>(`SELECT pg_catalog.md5(coalesce(pg_catalog.string_agg(x::text, E'\\n' ORDER BY x::text), '')) AS d FROM public.${table} x`)).d
  }
  return out
}
const counts = async () => ({
  profiles: await count('SELECT pg_catalog.count(*)::int AS n FROM public.exchange_rate_profiles'),
  rates: await count('SELECT pg_catalog.count(*)::int AS n FROM public.exchange_rates'),
  rules: await count('SELECT pg_catalog.count(*)::int AS n FROM public.store_pricing_rule_revisions'),
  deactivated: await count('SELECT pg_catalog.count(*)::int AS n FROM public.exchange_rate_profiles WHERE deactivated_at IS NOT NULL'),
})
const nonceRows = (token: string) => count('SELECT pg_catalog.count(*)::int AS n FROM public.djs_v3_draft_nonces WHERE nonce_hash = $1', [tokenDigest(token)])

// ---------------------------------------------------------------------------------------------------------------------
// The four routes, called as Next calls them

const ROUTES: Record<PricingReferenceOperation, (request: NextRequest) => Promise<Response>> = {
  'rate-profile-create': createProfileRoute, 'rate-profile-deactivate': deactivateProfileRoute, 'exchange-rate-set': setRateRoute, 'store-rules-set': setRulesRoute,
}
type Call = { cookie?: string | null; nonce?: string; issue?: string; origin?: string | null; contentType?: string; path?: string; raw?: string }
function routeRequest(operation: PricingReferenceOperation, body: unknown, call: Call): NextRequest {
  const headers = new Headers()
  if (call.origin !== null) headers.set('origin', call.origin ?? ORIGIN)
  headers.set('content-type', call.contentType ?? 'application/json')
  if (call.cookie) headers.set('cookie', call.cookie)
  if (call.issue !== undefined) headers.set('x-djs-nonce-issue', call.issue)
  if (call.nonce !== undefined) headers.set('x-djs-nonce', call.nonce)
  return new NextRequest(`${ORIGIN}${call.path ?? PRICING_REFERENCE_OPERATIONS[operation].path}`, { method: 'POST', headers, body: call.raw ?? JSON.stringify(body) })
}
type Answer = { status: number; text: string; json: unknown }
async function answerOf(response: Response): Promise<Answer> {
  const text = await response.text()
  let json: unknown = null
  try { json = JSON.parse(text) } catch { json = null }
  return { status: response.status, text, json }
}
/** A POST of the real route; the next/headers double sees the same cookie. */
async function post(operation: PricingReferenceOperation, body: unknown, call: Call): Promise<Answer> {
  request.cookie = call.cookie ?? ''
  return answerOf(await ROUTES[operation](routeRequest(operation, body, call)))
}
/** The route's own handler with test dependencies (the database-clock seam, the interposer); everything else the route's. */
async function postWith(write: PricingReferenceRouteDependencies['write'], operation: PricingReferenceOperation, body: unknown, call: Call): Promise<Answer> {
  request.cookie = call.cookie ?? ''
  const dependencies: PricingReferenceRouteDependencies = { trustedOrigin: (r) => isTrustedOrigin(r), authority: () => databaseAuthority(), session: checkedOwnerSession, write, history: readPricingReferenceHistory }
  return answerOf(await pricingReferenceWriteResponse(routeRequest(operation, body, call), operation, dependencies))
}
async function issue(operation: PricingReferenceOperation, body: unknown, cookie: string, via: typeof post = post): Promise<string> {
  const answer = await via(operation, body, { cookie, issue: '1' })
  expect(answer.status, answer.text).toBe(200)
  const nonce = (answer.json as { nonce?: unknown }).nonce
  if (typeof nonce !== 'string') throw new Error('no nonce')
  return nonce
}
async function reauthenticated(from: Owner): Promise<Owner> {
  request.cookie = from.cookie
  const response = await reauthRoute(new NextRequest(`${ORIGIN}/manager/api/auth/reauth`, {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: from.cookie }, body: JSON.stringify({ password: ownerPassword }),
  }))
  expect(response.status).toBe(200)
  const cookie = response.headers.get('set-cookie')?.split(';')[0]
  if (!cookie?.startsWith('payload-token=')) throw new Error('no rotated cookie')
  const token = cookie.slice('payload-token='.length)
  const session = await nativeOwnerSession(provider, token)
  if (!session) throw new Error('no rotated session')
  return { user: session.user, cookie, token }
}
const createdAt = async (sid: string) => (await one<{ c: Date }>('SELECT created_at AS c FROM public.users_sessions WHERE id = $1', [sid])).c
const expectQuiet = (answer: Answer, ...secrets: string[]) => { for (const value of secrets) expect(answer.text, 'no input echoed').not.toContain(value) }

// =====================================================================================================================

beforeAll(async () => {
  expect(process.env.DJS_V3_FRESH_SERVER_VERIFIED, 'run on a new server of its own (the S3 wrapper)').toBe('1')
  await assertDisposableTestDatabase()
  const su = await open(testDatabaseSettings().raw)
  try {
    expect((await su.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ANY ($1::text[]) OR rolname = $2', [[...V3_PROFILE_ROLES], INSTALLER])).rows[0].n, 'no V3 role before the test').toBe(0)
    const version = Number((await su.query("SELECT pg_catalog.current_setting('server_version_num') AS v")).rows[0].v)
    expect(version >= 160000 && version < 180000, String(version)).toBe(true)
    await su.query(`CREATE ROLE ${INSTALLER} LOGIN CREATEROLE NOSUPERUSER NOCREATEDB NOREPLICATION NOBYPASSRLS PASSWORD '${installerPassword}'`)
  } finally { await su.end() }
  media = mkdtempSync(path.join(os.tmpdir(), 'djs-r29s4-media-'))
})

afterAll(async () => {
  acceptance.withdrawn = null
  await closeManagerNativeProvider()
  vi.unstubAllEnvs()
  await admin?.end().catch(() => undefined)
  if (media) rmSync(media, { recursive: true, force: true })
})

// =====================================================================================================================
// A fresh install, a DZD store, two owners

describe('a fresh multi-currency install in a DZD store', () => {
  beforeAll(async () => {
    await install(DB_B)
    ownerB = await createNativeOwner(admin, { email: OWNER_B_EMAIL, password: ownerBPassword })
    ownerBSession = randomUUID()
    await admin.query("INSERT INTO public.users_sessions (_order, _parent_id, id, created_at, expires_at) VALUES (1, $1, $2, now(), now() + interval '3 hours')", [ownerB, ownerBSession])
    await openManager(DB_B) // the Manager's environment for the whole phase
    expect((await changeStoreCurrency(provider, owner.user, 'DZD')).status).toBe(200)
    quotes.eur18 = await quoteV2(18, 'EUR', '100.0000')
    quotes.dzd18 = await quoteV2(18, 'DZD', '15000.0000')
    P0 = await profileWithRate('DEMO banque fictive P0', '150.0000000000')
  })

  afterAll(async () => {
    acceptance.withdrawn = null
    await closeManager()
    await discard(DB_B)
  })

  // -------------------------------------------------------------------------------------------------------------------
  describe('the four routes: the nonce rules through the real handlers, nonces and definers', () => {
    let PI = 0
    beforeAll(async () => { PI = await profileWithRate('DEMO profil fictif I', '150.0000000000') })
    const rateBody = async (rate: string, profile = PI) => {
      const head = await rateHead(profile)
      return { profile, base: 'EUR', quote: 'DZD', rate, expectedActive: head?.id ?? null, expectedRevision: head?.revision ?? null }
    }

    it('reauth → issue → write: exactly one row, the nonce row gone, 200 with the history', async () => {
      await holdRoom()
      const fresh = await reauthenticated(await signedIn())
      const start = await counts()
      const body = await rateBody('151.0000000000')
      const nonce = await issue('exchange-rate-set', body, fresh.cookie)
      expect(await nonceRows(nonce)).toBe(1)
      const answer = await post('exchange-rate-set', body, { cookie: fresh.cookie, nonce })
      expect(answer.status, answer.text).toBe(200)
      const json = answer.json as { status?: unknown; id?: unknown; rates?: unknown }
      expect(json.status).toBe('saved')
      expect(Array.isArray(json.rates) && json.rates.length > 0).toBe(true)
      expect(await counts()).toEqual({ ...start, rates: start.rates + 1 })
      expect(await one('SELECT rate, profile_id FROM public.exchange_rates WHERE id = $1', [json.id])).toEqual({ rate: '151.0000000000', profile_id: PI })
      expect(await nonceRows(nonce)).toBe(0)
      expect(await count("SELECT pg_catalog.count(*)::int AS n FROM public.djs_v3_holds WHERE session_id = $1 AND audience = 'pricing.setExchangeRate' AND applied_at IS NOT NULL", [fresh.user._sid])).toBe(1)
    })

    it('the same token again: 403, no second row', async () => {
      const s = await signedIn()
      const body = await rateBody('152.0000000000')
      const nonce = await issue('exchange-rate-set', body, s.cookie)
      expect((await post('exchange-rate-set', body, { cookie: s.cookie, nonce })).status).toBe(200)
      const start = await counts()
      const again = await post('exchange-rate-set', body, { cookie: s.cookie, nonce })
      expect([again.status, again.json]).toEqual([403, { error: 'Invalid nonce' }])
      expectQuiet(again, nonce)
      expect(await counts()).toEqual(start)
    })

    it('a mismatch (one byte of the body, another path, another session, other cookie bytes of the same session): 403, the nonce spent, no row', async () => {
      const start = await counts()
      const s = await signedIn()
      // One byte of the body.
      const body = await rateBody('153.0000000000')
      let nonce = await issue('exchange-rate-set', body, s.cookie)
      const changed = await post('exchange-rate-set', { ...body, rate: '153.0000000001' }, { cookie: s.cookie, nonce })
      expect([changed.status, changed.json]).toEqual([403, { error: 'Invalid nonce' }])
      expect(await nonceRows(nonce)).toBe(0)
      // Another path: the binding of the same cookie and bytes under the store rules' path (at the service).
      nonce = await issue('exchange-rate-set', body, s.cookie)
      const bytes = new TextEncoder().encode(JSON.stringify(body))
      const otherPath = await consumeJsonNonce({ db: provider, ownerId, sessionId: s.user._sid }, nonce, jsonNonceBinding(s.token, PRICING_REFERENCE_OPERATIONS['store-rules-set'].path, bytes))
      expect(otherPath?.status).toBe(403)
      expect(await nonceRows(nonce)).toBe(0)
      // Another session of the same owner.
      nonce = await issue('exchange-rate-set', body, s.cookie)
      const other = await signedIn()
      expect((await post('exchange-rate-set', body, { cookie: other.cookie, nonce })).status).toBe(403)
      expect(await nonceRows(nonce)).toBe(0)
      // The same session under other cookie bytes (another signature of the same session id): the binding digests the cookie.
      nonce = await issue('exchange-rate-set', body, s.cookie)
      const resigned = `payload-token=${nativeToken(ownerId, s.user._sid, 3599)}`
      expect(resigned).not.toBe(s.cookie)
      const bytesChanged = await post('exchange-rate-set', body, { cookie: resigned, nonce })
      expect([bytesChanged.status, bytesChanged.json]).toEqual([403, { error: 'Invalid nonce' }])
      expect(await nonceRows(nonce)).toBe(0)
      expect(await counts()).toEqual(start)
    })

    it('the old cookie after a reauth: DEVIATION — 401 (the route\'s session check runs first), the nonce untouched, no row', async () => {
      const start = await counts()
      const s = await signedIn()
      const body = await rateBody('154.0000000000')
      const nonce = await issue('exchange-rate-set', body, s.cookie)
      await reauthenticated(s)
      // The nonce rules expect « mismatch → 403, the nonce spent »; the old session no longer exists, so
      // checkedOwnerSession answers 401 before managerJsonNonce: the nonce is not consumed. Asserted as it is; marked as a
      // deviation.
      const old = await post('exchange-rate-set', body, { cookie: s.cookie, nonce })
      expect([old.status, old.json]).toEqual([401, { error: 'Sign in as the owner' }])
      expect(await nonceRows(nonce)).toBe(1)
      expect(await counts()).toEqual(start)
    })

    it('a nonce issued before the reauth and consumed after it: 403 (mismatch), spent, no row', async () => {
      const start = await counts()
      const s = await signedIn()
      const body = await rateBody('155.0000000000')
      const nonce = await issue('exchange-rate-set', body, s.cookie)
      const rotated = await reauthenticated(s)
      const answer = await post('exchange-rate-set', body, { cookie: rotated.cookie, nonce })
      expect([answer.status, answer.json]).toEqual([403, { error: 'Invalid nonce' }])
      expect(await nonceRows(nonce)).toBe(0)
      expect(await counts()).toEqual(start)
    })

    it('expired (the installer back-dates issued_at and expires_at together): 403, spent, no row', async () => {
      const start = await counts()
      const s = await signedIn()
      const body = await rateBody('156.0000000000')
      const nonce = await issue('exchange-rate-set', body, s.cookie)
      const installer = await asInstaller(DB_B)
      try {
        const moved = await installer.query("UPDATE public.djs_v3_draft_nonces SET issued_at = issued_at - interval '31 seconds', expires_at = expires_at - interval '31 seconds' WHERE nonce_hash = $1", [tokenDigest(nonce)])
        expect(moved.rowCount).toBe(1)
      } finally { await installer.end() }
      const answer = await post('exchange-rate-set', body, { cookie: s.cookie, nonce })
      expect([answer.status, answer.json]).toEqual([403, { error: 'Invalid nonce' }])
      expect(await nonceRows(nonce)).toBe(0)
      expect(await counts()).toEqual(start)
    })

    it('freshness on the database clock: created_at + 5 min writes; + 5 min 1 ms is 403 reauthentication_required, no row, the nonce spent, no applied hold', async () => {
      await holdRoom()
      const s = await signedIn()
      const signed = await createdAt(s.user._sid)
      // Exactly five minutes: still fresh (the hold is applied).
      const onTime = randomUUID()
      const okWrite: PricingReferenceRouteDependencies['write'] = (db, o, input) => runPricingReferenceWrite(db, o, input, { operationId: onTime, freshnessAt: new Date(signed.getTime() + 300_000) })
      const body = await rateBody('157.0000000000')
      let nonce = await issue('exchange-rate-set', body, s.cookie, (op, b, call) => postWith(okWrite, op, b, call))
      const saved = await postWith(okWrite, 'exchange-rate-set', body, { cookie: s.cookie, nonce })
      expect(saved.status, saved.text).toBe(200)
      expect(await count('SELECT pg_catalog.count(*)::int AS n FROM public.djs_v3_holds WHERE operation_id = $1 AND applied_at IS NOT NULL', [onTime])).toBe(1)
      // One millisecond later: refused before the definer; the transaction rolled back, so no hold row at all.
      const start = await counts()
      const late = randomUUID()
      const lateWrite: PricingReferenceRouteDependencies['write'] = (db, o, input) => runPricingReferenceWrite(db, o, input, { operationId: late, freshnessAt: new Date(signed.getTime() + 300_001) })
      const next = await rateBody('158.0000000000')
      nonce = await issue('exchange-rate-set', next, s.cookie, (op, b, call) => postWith(lateWrite, op, b, call))
      const refused = await postWith(lateWrite, 'exchange-rate-set', next, { cookie: s.cookie, nonce })
      expect([refused.status, refused.json]).toEqual([403, { status: 'reauthentication_required' }])
      expect(await counts()).toEqual(start)
      expect(await nonceRows(nonce)).toBe(0)
      expect(await count('SELECT pg_catalog.count(*)::int AS n FROM public.djs_v3_holds WHERE operation_id = $1', [late])).toBe(0)
    })

    it('issuance changes no pricing data: every pricing table (and the holds) digests the same before and after 10 issues', async () => {
      const s = await signedIn()
      const start = await pricingDigest()
      const bodies: Array<[PricingReferenceOperation, unknown]> = [
        ['rate-profile-create', { kind: 'custom', label: 'DEMO jamais écrit' }], ['rate-profile-deactivate', { profile: PI }],
        ['exchange-rate-set', await rateBody('159.0000000000')], ['store-rules-set', { increments: { DZD: 100 }, expectedActive: null, expectedRevision: null }],
      ]
      const nonces: string[] = []
      for (let i = 0; i < 10; i++) {
        const [operation, body] = bodies[i % bodies.length]
        nonces.push(await issue(operation, body, s.cookie))
      }
      expect(await pricingDigest()).toEqual(start)
      for (const nonce of nonces) expect(await nonceRows(nonce)).toBe(1)
    })

    it('consumption commits first: a stale expected head makes the definer answer DR004 → 409; the same token again → 403', async () => {
      await holdRoom()
      const s = await signedIn()
      const stale = await one<{ id: number; revision: number }>('SELECT id, revision FROM public.exchange_rates WHERE profile_id = $1 AND superseded_at IS NOT NULL ORDER BY id LIMIT 1', [PI])
      const body = { profile: PI, base: 'EUR', quote: 'DZD', rate: '160.0000000000', expectedActive: stale.id, expectedRevision: Number(stale.revision) }
      const start = await counts()
      const nonce = await issue('exchange-rate-set', body, s.cookie)
      const conflict = await post('exchange-rate-set', body, { cookie: s.cookie, nonce })
      expect([conflict.status, conflict.json]).toEqual([409, { status: 'conflict' }])
      expect(await nonceRows(nonce)).toBe(0)
      const again = await post('exchange-rate-set', body, { cookie: s.cookie, nonce })
      expect([again.status, again.json]).toEqual([403, { error: 'Invalid nonce' }])
      expect(await counts()).toEqual(start)
    })

    it('L-1 · KNOWN LIMITATION, never counted as a protection: the Manager credential calls the definer under a hold, with no nonce and no freshness, and succeeds', async () => {
      // A session signed in an hour ago (not fresh), still live.
      const staleSession = randomUUID()
      await admin.query("INSERT INTO public.users_sessions (_order, _parent_id, id, created_at, expires_at) VALUES (1, $1, $2, now() - interval '1 hour', now() + interval '1 hour')", [ownerId, staleSession])
      const input = rateInput(PI, '161.0000000000', await rateHead(PI))
      // The service refuses it (the authentication freshness rule)…
      expect(await runPricingReferenceWrite(provider, { ownerId, sessionId: staleSession }, input)).toEqual({ status: 'reauthentication_required' })
      // …but djs_v3_manager itself, holding its own hold, writes with neither a nonce nor a fresh session.
      const c = await open(managerUri(DB_B))
      try {
        const operationId = randomUUID()
        const hold = pricingHoldOf(input)
        await c.query('BEGIN')
        await c.query(PRICING_HOLD_SQL, [ownerId, staleSession, hold.audience, operationId, hold.target, JSON.stringify(hold.request)])
        const call = pricingDefinerCall(input, { ownerId, sessionId: staleSession }, operationId)
        const id = (await c.query(call.text, call.values)).rows[0].id as number
        await c.query('COMMIT')
        expect(await one('SELECT rate FROM public.exchange_rates WHERE id = $1', [id])).toEqual({ rate: '161.0000000000' })
      } finally { await c.end() }
    })
  })

  // -------------------------------------------------------------------------------------------------------------------
  describe('the routes\' refusals: origin, session, body, wrong hold kinds, DR001 → 400, DR002 → 401, DR004 → 409; nothing echoed', () => {
    const marker = `DEMO-ECHO-${hex(6)}`
    let PR = 0
    beforeAll(async () => { PR = await profileWithRate(`DEMO profil fictif refus ${hex(3)}`, '150.0000000000') })

    it('refuses before any statement: origin, session, content type, size, JSON, schema, headers, query string; no input echoed, nothing written', async () => {
      const s = await signedIn()
      const start = await counts()
      // « Before any statement » includes the nonce table: no refused request issues (or consumes) a nonce.
      const noncesAtStart = await count('SELECT pg_catalog.count(*)::int AS n FROM public.djs_v3_draft_nonces')
      const create = { kind: 'official', label: marker }
      const cases: Array<[string, PricingReferenceOperation, unknown, Call, number, unknown]> = [
        ['no origin', 'rate-profile-create', create, { cookie: s.cookie, issue: '1', origin: null }, 403, { error: 'Invalid origin' }],
        ['foreign origin', 'rate-profile-create', create, { cookie: s.cookie, issue: '1', origin: 'https://boutique-fictive.invalid' }, 403, { error: 'Invalid origin' }],
        ['no cookie', 'rate-profile-create', create, { cookie: null, issue: '1' }, 401, { error: 'Sign in as the owner' }],
        ['text/plain', 'rate-profile-create', create, { cookie: s.cookie, issue: '1', contentType: 'text/plain' }, 400, { error: 'Invalid request' }],
        ['over 4096 bytes', 'rate-profile-create', { kind: 'official', label: `${marker}${'x'.repeat(5000)}` }, { cookie: s.cookie, issue: '1' }, 413, { error: 'Request too large' }],
        ['not JSON', 'rate-profile-create', null, { cookie: s.cookie, issue: '1', raw: `{"kind":"${marker}` }, 400, { error: 'Invalid request' }],
        ['an extra key', 'rate-profile-create', { ...create, extra: marker }, { cookie: s.cookie, issue: '1' }, 400, { error: 'Invalid request' }],
        ['a non-canonical rate', 'exchange-rate-set', { profile: PR, base: 'EUR', quote: 'DZD', rate: '150.5', expectedActive: null, expectedRevision: null }, { cookie: s.cookie, issue: '1' }, 400, { error: 'Invalid request' }],
        ['both nonce headers', 'rate-profile-create', create, { cookie: s.cookie, issue: '1', nonce: marker }, 400, { error: 'Invalid request' }],
        ['issue ≠ 1', 'rate-profile-create', create, { cookie: s.cookie, issue: '2' }, 400, { error: 'Invalid request' }],
        ['no nonce header', 'rate-profile-create', create, { cookie: s.cookie }, 403, { error: 'Invalid nonce' }],
        ['an unknown nonce', 'rate-profile-create', create, { cookie: s.cookie, nonce: marker }, 403, { error: 'Invalid nonce' }],
        ['a query string', 'rate-profile-create', create, { cookie: s.cookie, issue: '1', path: `${PRICING_REFERENCE_OPERATIONS['rate-profile-create'].path}?echo=${marker}` }, 400, { error: 'Invalid request' }],
      ]
      for (const [name, operation, body, call, status, json] of cases) {
        const answer = await post(operation, body, call)
        expect({ name, status: answer.status, json: answer.json }).toEqual({ name, status, json })
        expectQuiet(answer, marker, s.token)
      }
      expect(await counts()).toEqual(start)
      expect(await count('SELECT pg_catalog.count(*)::int AS n FROM public.djs_v3_draft_nonces')).toBe(noncesAtStart)
      expect(await count('SELECT pg_catalog.count(*)::int AS n FROM public.exchange_rate_profiles WHERE label LIKE $1', [`${marker}%`])).toBe(0)
    })

    // The parser validates exactly the definers' rules, so DR001 and DR002 cannot come from a well-formed request: the
    // interposer changes the bound values on their way to the database (the route, nonce, hold and service are real).
    const valid = async (): Promise<Array<[PricingReferenceOperation, unknown]>> => [
      ['rate-profile-create', { kind: 'official', label: `${marker} DR` }],
      ['rate-profile-deactivate', { profile: PR }],
      ['exchange-rate-set', { profile: PR, base: 'EUR', quote: 'DZD', rate: '150.0000000001', expectedActive: (await rateHead(PR))!.id, expectedRevision: (await rateHead(PR))!.revision }],
      ['store-rules-set', { increments: { DZD: 1 }, expectedActive: (await rulesHead())?.id ?? null, expectedRevision: (await rulesHead())?.revision ?? null }],
    ]
    const DR001: Record<PricingReferenceOperation, Interposition> = {
      'rate-profile-create': { marker: 'djs_r29_profile_create(', values: (v) => Object.assign([...v], { 3: 'not-a-kind' }) },
      'rate-profile-deactivate': { marker: 'djs_r29_profile_deactivate(', values: (v) => Object.assign([...v], { 3: 0 }) },
      'exchange-rate-set': { marker: 'djs_r29_rate_set(', values: (v) => Object.assign([...v], { 6: '0.0000000000' }) },
      'store-rules-set': { marker: 'djs_r29_store_rules_set(', values: (v) => Object.assign([...v], { 3: JSON.stringify({ DZD: 0 }) }) },
    }
    // Another operation's audience on the hold, with the same target shape: the definer finds no hold of its kind.
    const SWAPPED: Record<PricingReferenceOperation, PricingReferenceOperation> = {
      'rate-profile-create': 'store-rules-set', 'store-rules-set': 'rate-profile-create', 'rate-profile-deactivate': 'exchange-rate-set', 'exchange-rate-set': 'rate-profile-deactivate',
    }

    it('DR001 (an input the definer refuses) → 400 « Invalid request »; nothing written, the nonce spent', async () => {
      for (const [operation, body] of await valid()) {
        await holdRoom()
        const s = await signedIn()
        const start = await counts()
        const write: PricingReferenceRouteDependencies['write'] = (db, o, input) => runPricingReferenceWrite(interposed(db, DR001[operation]), o, input)
        const nonce = await issue(operation, body, s.cookie, (op, b, call) => postWith(write, op, b, call))
        const answer = await postWith(write, operation, body, { cookie: s.cookie, nonce })
        expect({ operation, status: answer.status, json: answer.json }).toEqual({ operation, status: 400, json: { error: 'Invalid request' } })
        expectQuiet(answer, marker, nonce)
        expect(await counts()).toEqual(start)
        expect(await nonceRows(nonce)).toBe(0)
        expect(await count('SELECT pg_catalog.count(*)::int AS n FROM public.djs_v3_holds WHERE session_id = $1', [s.user._sid])).toBe(0)
      }
    })

    it('DR002 (a hold of another kind, through the Manager\'s path) → 401 « Sign in as the owner »; nothing written (the swap keeps the shape rules of the hold: target and request kinds pair up, r29-multi-currency.sql:103–115)', async () => {
      for (const [operation, body] of await valid()) {
        await holdRoom()
        const s = await signedIn()
        const start = await counts()
        const audience = PRICING_REFERENCE_OPERATIONS[SWAPPED[operation]].audience
        const write: PricingReferenceRouteDependencies['write'] = (db, o, input) => runPricingReferenceWrite(interposed(db, { marker: 'djs_v3_authority_hold(', values: (v) => Object.assign([...v], { 2: audience }) }), o, input)
        const nonce = await issue(operation, body, s.cookie, (op, b, call) => postWith(write, op, b, call))
        const answer = await postWith(write, operation, body, { cookie: s.cookie, nonce })
        expect({ operation, status: answer.status, json: answer.json }).toEqual({ operation, status: 401, json: { error: 'Sign in as the owner' } })
        expectQuiet(answer, marker, nonce)
        expect(await counts()).toEqual(start)
      }
    })

    it('DR004 → 409 conflict: a duplicate label, an already deactivated profile, a stale store-rules head (the stale rate head: see the consumption test)', async () => {
      const write = async (operation: PricingReferenceOperation, body: unknown) => {
        await holdRoom()
        const s = await signedIn()
        const nonce = await issue(operation, body, s.cookie)
        return post(operation, body, { cookie: s.cookie, nonce })
      }
      const label = `${marker} doublon`
      expect((await write('rate-profile-create', { kind: 'supplier', label })).status).toBe(200)
      let start = await counts()
      const duplicate = await write('rate-profile-create', { kind: 'market', label })
      expect([duplicate.status, duplicate.json]).toEqual([409, { status: 'conflict' }])
      expectQuiet(duplicate, marker)
      expect(await counts()).toEqual(start)
      const profile = await one<{ id: number }>('SELECT id FROM public.exchange_rate_profiles WHERE label = $1', [label])
      expect((await write('rate-profile-deactivate', { profile: profile.id })).status).toBe(200)
      start = await counts()
      expect((await write('rate-profile-deactivate', { profile: profile.id })).json).toEqual({ status: 'conflict' })
      // A first store-rules revision (EUR only: DZD keeps k = 1), then the same « first revision » again.
      expect((await write('store-rules-set', { increments: { EUR: 5 }, expectedActive: null, expectedRevision: null })).status).toBe(200)
      start = await counts()
      const rules = await write('store-rules-set', { increments: { EUR: 10 }, expectedActive: null, expectedRevision: null })
      expect([rules.status, rules.json]).toEqual([409, { status: 'conflict' }])
      expect(await counts()).toEqual(start)
    })
  })

  // -------------------------------------------------------------------------------------------------------------------
  describe('engine v2 drafts in the DZD store (direct, converted, k, a missing rate, an explicit profile, below basis)', () => {
    it('drafts · converted EUR→DZD with k = 1 (no DZD increment): saved with every binding by value', async () => {
      const id = await completeProduct('d-k1', 'DZD')
      const written = await saveDraftV2(id, { mode: 'converted', quote: quotes.eur18, profile: P0 }, V.k1)
      expect(written, JSON.stringify(written)).toMatchObject({ status: 'saved' })
      expect(await draftRow((written as { draftId: number }).draftId)).toMatchObject({
        pricing_engine: R29_ENGINE_ID, pricing_currency: 'DZD', gold_mode: 'converted', quote_currency: 'EUR', quote_amount_per_gram: '100.0000', quote_usd_per_gram: null,
        profile_id: P0, rate_base: 'EUR', rate_quote: 'DZD', rate: '150.0000000000', store_rules_increment: 1, net_minor: V.k1.netMinor, tax_minor: V.k1.taxMinor, gross_minor: V.k1.grossMinor,
      })
    })

    it('drafts · the store rules set k = 10000 for DZD: the k = 1 preview is a preview_mismatch, the rounded one saves (k > 1)', async () => {
      const rules = await setRules({ DZD: 10000 })
      const id = await completeProduct('d-k10000', 'DZD')
      expect(await saveDraftV2(id, { mode: 'converted', quote: quotes.eur18, profile: P0 }, V.k1)).toEqual({ status: 'preview_mismatch' })
      expect(await currentDraftId(id)).toBeNull()
      const written = await saveDraftV2(id, { mode: 'converted', quote: quotes.eur18, profile: P0 }, V.k10000)
      expect(written, JSON.stringify(written)).toMatchObject({ status: 'saved' })
      expect(await draftRow((written as { draftId: number }).draftId)).toMatchObject({ store_rules_id: rules, store_rules_increment: 10000, gross_minor: V.k10000.grossMinor })
    })

    it('drafts · direct in DZD: the DZD quote, no profile or rate; a EUR quote in direct mode is invalid (quote_currency_mismatch)', async () => {
      const id = await completeProduct('d-direct', 'DZD')
      const written = await saveDraftV2(id, { mode: 'direct', quote: quotes.dzd18 }, V.k10000)
      expect(written, JSON.stringify(written)).toMatchObject({ status: 'saved' })
      expect(await draftRow((written as { draftId: number }).draftId)).toMatchObject({ gold_mode: 'direct', quote_currency: 'DZD', profile_id: null, rate_entry_id: null, rate: null, gross_minor: V.k10000.grossMinor })
      const other = await completeProduct('d-direct-eur', 'DZD')
      expect(await saveDraftV2(other, { mode: 'direct', quote: quotes.eur18 }, V.k10000)).toMatchObject({ status: 'invalid', errors: [{ code: 'quote_currency_mismatch' }] })
    })

    it('drafts · a profile without an active EUR→DZD entry answers rate_unavailable, nothing written', async () => {
      const empty = await profileWithRate('DEMO profil fictif sans taux', null)
      const id = await completeProduct('d-no-rate', 'DZD')
      expect(await saveDraftV2(id, { mode: 'converted', quote: quotes.eur18, profile: empty }, V.k10000)).toEqual({ status: 'rate_unavailable' })
      expect(await currentDraftId(id)).toBeNull()
    })

    it('drafts · the profile is explicit — none is refused, the named one binds its own rate, a deactivated one is unavailable', async () => {
      const request = await draftRequestV2(1, { mode: 'converted', quote: quotes.eur18, profile: P0 }, V.k10000)
      const { profile: _named, ...withoutProfile } = request.gold as { mode: 'converted'; quote: { id: number; revision: number }; profile: { id: number } }
      expect(_named.id).toBe(P0)
      expect(parseCalculatedDraftSaveRequestV2({ ...request, gold: withoutProfile }).ok).toBe(false)
      const p151 = await profileWithRate('DEMO profil fictif 151', '151.0000000000')
      const id = await completeProduct('d-p151', 'DZD')
      // P0's preview is not what the named profile prices: never another profile's rate, never a default.
      expect(await saveDraftV2(id, { mode: 'converted', quote: quotes.eur18, profile: p151 }, V.k10000)).toEqual({ status: 'preview_mismatch' })
      const written = await saveDraftV2(id, { mode: 'converted', quote: quotes.eur18, profile: p151 }, V.rate151k10000)
      expect(written, JSON.stringify(written)).toMatchObject({ status: 'saved' })
      expect(await draftRow((written as { draftId: number }).draftId)).toMatchObject({ profile_id: p151, rate: '151.0000000000', gross_minor: V.rate151k10000.grossMinor })
      const dead = await profileWithRate('DEMO profil fictif retiré', '150.0000000000')
      await refWrite({ operation: 'rate-profile-deactivate', profile: dead })
      const other = await completeProduct('d-dead', 'DZD')
      expect(await saveDraftV2(other, { mode: 'converted', quote: quotes.eur18, profile: dead }, V.k10000)).toEqual({ status: 'profile_unavailable' })
    })

    it('drafts · below the valuation basis at k = 10000: saved, then acknowledged (statement below-basis-v1, the quote by value)', async () => {
      const id = await completeProduct('d-below', 'DZD')
      const written = await saveDraftV2(id, { mode: 'converted', quote: quotes.eur18, profile: P0 }, V.belowK10000, inputsV2('0.4', '0', '0'))
      expect(written, JSON.stringify(written)).toMatchObject({ status: 'saved' })
      let current = await assessV2(id)
      expect(current.checks.find((c) => c.id === 'valuation_basis')?.outcome).toBe('owner_decision')
      const draft = current.draft
      const recorded = await recordBasisAcknowledgementV2(provider, owner.user, id, {
        engine: R29_ENGINE_ID,
        calculation: { draftId: draft.id, draftRevision: draft.revision, calculationDigest: draft.digest, quote: { id: draft.bindings.quote.quoteId, revision: draft.bindings.quote.revision, karat: draft.bindings.quote.karat, currency: draft.bindings.quote.currency, amountPerGram: draft.bindings.quote.amountPerGram } },
        valuationBasis: draft.evidence.valuationBasis, exactNet: draft.evidence.exactNet, statementVersion: BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION,
      })
      expect(recorded, JSON.stringify(recorded)).toMatchObject({ status: 'recorded' })
      current = await assessV2(id)
      expect(current.checks.find((c) => c.id === 'valuation_basis')?.outcome).toBe('recorded')
      expect(await one('SELECT quote_currency::text AS currency, quote_amount_per_gram FROM public.calculated_price_basis_acknowledgements WHERE draft_id = $1', [draft.id])).toEqual({ currency: 'EUR', quote_amount_per_gram: '100.0000' })
    })
  })

  // -------------------------------------------------------------------------------------------------------------------
  describe('the retired engine v1: its well-formed requests are refused by the routes', () => {
    it('the draft, below-basis acknowledgement and approval routes answer 400 to a valid engine v1 body, before any statement; nothing written', async () => {
      const id = await completeProduct('v1-retired', 'DZD')
      const s = await signedIn()
      const start = await pricingDigest()
      const digest = calculationDigest('DEMO engine v1 request')
      const quote = { id: 1, revision: 1, karat: 18, usdPerGram: '70.0000' }
      const calculation = { draftId: 1, draftRevision: 1, calculationDigest: digest, quote }
      const v1 = {
        draft: {
          expectedCurrentDraftId: null, quote: { id: 1, revision: 1 },
          inputs: { karat: 18, netWeightGrams: '2', making: { kind: 'fixed', amountUsd: '10' }, charges: [], method: { kind: 'cost_plus', markupPercent: '20' }, tax: { mode: 'exclusive', ratePercent: '5.5' } },
          preview: { netMinor: '18000', taxMinor: '990', grossMinor: '18990', belowValuationBasis: false },
        },
        acknowledgement: { calculation, valuationBasis: '150/1', exactNet: '140/1', statementVersion: BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION },
        approval: {
          calculation, approved: { netMinor: '18000', taxMinor: '990', grossMinor: '18990' }, tax: { mode: 'exclusive', ratePercent: '5.5000', statedJurisdiction: 'DZ', confirmed: true },
          overlapReviewIds: [1], basisAcknowledgementId: null, sellingPrice: productFacts(await productRow(id))!, expectedApprovalId: null, statementVersion: APPROVAL_STATEMENT_VERSION,
        },
      }
      // These bodies are exactly the engine v1 request schemas (each was accepted by its parser before the engine v1
      // services were removed). Every route now reads engine v2 requests only, so each is refused as invalid. The other
      // side, an engine v1 row already in the database, is covered by src/cms/retired-engine-v1.test.ts.
      const call = async (route: (r: NextRequest, c: { params: Promise<{ id: string }> }) => Promise<Response>, path: string, body: unknown) => {
        request.cookie = s.cookie
        return answerOf(await route(new NextRequest(`${ORIGIN}/manager/api/products/${id}/calculated-price-draft${path}`, {
          method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: s.cookie }, body: JSON.stringify(body),
        }), { params: Promise.resolve({ id: String(id) }) }))
      }
      for (const [name, answer] of [
        ['draft', await call(draftRoute, '', v1.draft)],
        ['acknowledgement', await call(acknowledgementRoute, '/basis-acknowledgement', v1.acknowledgement)],
        ['approval', await call(approvalRoute, '/approval', v1.approval)],
      ] as const) {
        expect(answer.status, `${name}: ${answer.text}`).toBe(400)
        expect((answer.json as { error?: unknown }).error, name).toMatch(/^Invalid /)
        expectQuiet(answer, digest)
      }
      // Every pricing table, the product and the holds: unchanged.
      expect(await pricingDigest()).toEqual(start)
    })
  })

  describe('the chain with statements v2: review → approval → activation → publication', () => {
    let chain = 0

    it('chain · the approval stores statement v2 and its SHA-256; the activation statement v2; the publication puts the DZD price on sale', async () => {
      owner = await signedIn()
      chain = await completeProduct('chain', 'DZD')
      expect(await saveDraftV2(chain, { mode: 'converted', quote: quotes.eur18, profile: P0 }, V.k10000)).toMatchObject({ status: 'saved' })
      await reviewV2(chain)
      // The service states the main row's facts as it reads them (productFacts), not the request's copy: so does the check.
      const sellingAtApproval = productFacts(await productRow(chain))!
      const { approvalId, binding, approver } = await approveV2(chain)
      expect(binding.sellingPrice).toEqual(sellingAtApproval)
      const expectedApproval = calculationDigest(approvalStatementTextV2(approvalStatementV2({
        sellingCurrency: binding.sellingCurrency, grossMinor: binding.approved.grossMinor, netMinor: binding.approved.netMinor, taxMinor: binding.approved.taxMinor,
        draftRevision: binding.calculation.draftRevision, calculationDigest: binding.calculation.calculationDigest, bindings: binding.bindings, taxMode: binding.tax.mode,
        taxRatePercent: binding.tax.ratePercent, statedJurisdiction: 'DZ', basisAcknowledgementId: binding.basisAcknowledgementId, selling: sellingAtApproval,
      })))
      expect(await one(`SELECT statement_version, statement_digest, auth_session_ref, quote_usd_per_gram, pricing_engine, pricing_currency::text AS pricing_currency, gross_minor::text AS gross,
          store_rules_increment, rate FROM public.calculated_price_approvals WHERE id = $1`, [approvalId])).toEqual({
        statement_version: APPROVAL_STATEMENT_VERSION_V2, statement_digest: expectedApproval, auth_session_ref: sessionReference(approver.user._sid), quote_usd_per_gram: null,
        pricing_engine: R29_ENGINE_ID, pricing_currency: 'DZD', gross: V.k10000.grossMinor, store_rules_increment: 10000, rate: '150.0000000000',
      })
      const record = (await readCalculatedPriceApprovalsEveryEngine(provider, owner.user, chain)).find((a) => a.id === approvalId)!
      expect(isEngineV2Record(record) && statementMatchesV2(record, calculationDigest)).toBe(true)

      const replaced = productFacts(await productRow(chain))!
      const activationId = await activateV2(chain, approvalId)
      const expectedActivation = calculationDigest(activationStatementTextV2(activationStatementV2({
        approvalId, sellingCurrency: 'DZD', grossMinor: binding.approved.grossMinor, netMinor: binding.approved.netMinor, taxMinor: binding.approved.taxMinor,
        draftRevision: binding.calculation.draftRevision, calculationDigest: binding.calculation.calculationDigest, bindings: { quote: binding.bindings.quote, rateEntry: binding.bindings.rateEntry }, selling: replaced,
      })))
      expect(await one('SELECT statement_version, statement_digest, pricing_engine, pricing_currency::text AS pricing_currency, amount_minor::text AS amount FROM public.calculated_price_activations WHERE id = $1', [activationId]))
        .toEqual({ statement_version: ACTIVATION_STATEMENT_VERSION_V2, statement_digest: expectedActivation, pricing_engine: R29_ENGINE_ID, pricing_currency: 'DZD', amount: V.k10000.grossMinor })
      expect(await verdictV2(chain, approvalId)).toBeNull()

      done(await publication(chain, 'product.publish'))
      expect(await productRow(chain)).toMatchObject({ status: 'published', pricing_method: 'calculated', calculated_price_minor: V.k10000.grossMinor, calculated_activation_id: activationId, currency: 'DZD' })
    })

    it('malformed v2 rows are refused (fail closed); the stored rows read', async () => {
      const principal = ownerPrincipalFrom(owner.user)!
      const direct = await completeProduct('malformed-direct', 'DZD')
      expect(await saveDraftV2(direct, { mode: 'direct', quote: quotes.dzd18 }, V.k10000)).toMatchObject({ status: 'saved' })
      const rowsOf = async (id: number) => (await admin.query(ANY_ENGINE_DRAFT_HISTORY_SQL, [id])).rows as Array<Record<string, unknown>>
      const reading = (rows: ReadonlyArray<Record<string, unknown>>, id: number) => readCalculatedDraftHistoryAnyEngine({ query: async () => ({ rows }) }, principal, id)
      const converted = await rowsOf(chain)
      const directRows = await rowsOf(direct)
      expect((await reading(converted, chain)).length).toBe(converted.length)
      expect((await reading(directRows, direct)).length).toBe(directRows.length)
      const evidenceWith = (row: Record<string, unknown>, increment: number) => {
        const stored = typeof row.evidence === 'string' ? JSON.parse(row.evidence) as Record<string, unknown> : row.evidence as Record<string, unknown>
        const changed = { ...stored, rule: { ...(stored.rule as Record<string, unknown>), increment } }
        return typeof row.evidence === 'string' ? JSON.stringify(changed) : changed
      }
      const mutations: Array<[string, Record<string, unknown>, (row: Record<string, unknown>) => Record<string, unknown>, number]> = [
        ['a USD amount on a v2 row', converted[0], (row) => ({ ...row, quote_usd_per_gram: '70.0000' }), chain],
        ['a rate not in its stored form', converted[0], (row) => ({ ...row, rate: '150' }), chain],
        ['a rate base other than the quote currency', converted[0], (row) => ({ ...row, rate_base: 'USD' }), chain],
        ['a rate quote other than the selling currency', converted[0], (row) => ({ ...row, rate_quote: 'EUR' }), chain],
        ['k = 0', converted[0], (row) => ({ ...row, store_rules_increment: 0 }), chain],
        ['k over 10^6', converted[0], (row) => ({ ...row, store_rules_increment: 1_000_001 }), chain],
        ['a rules revision without its id', converted[0], (row) => ({ ...row, store_rules_id: null }), chain],
        ['an unknown engine', converted[0], (row) => ({ ...row, pricing_engine: 'r29-unknown-engine' }), chain],
        ['binding columns without an engine', converted[0], (row) => ({ ...row, pricing_engine: null }), chain],
        ['direct mode with a profile and a rate', converted[0], (row) => ({ ...row, gold_mode: 'direct' }), chain],
        ['an evidence k other than the bound one', converted[0], (row) => ({ ...row, evidence: evidenceWith(row, 100) }), chain],
        ['a per-gram amount at the wrong scale', converted[0], (row) => ({ ...row, quote_amount_per_gram: '100.00' }), chain],
        ['a rate on a direct row', directRows[0], (row) => ({ ...row, rate: '150.0000000000' }), direct],
      ]
      for (const [name, row, mutate, id] of mutations) {
        const rows = (id === chain ? converted : directRows).map((each) => (each === row ? mutate(each) : each))
        await expect(reading(rows, id), name).rejects.toMatchObject({ category: 'unreadable' })
      }
    })
  })

  // -------------------------------------------------------------------------------------------------------------------
  describe('lock order against a concurrent rate supersession (owner B): no 40P01', () => {
    let PL = 0
    beforeAll(async () => { PL = await profileWithRate('DEMO profil fictif verrous', '150.0000000000') })

    it('lock order · A\'s draft holds the rate (paused after its locks): B\'s supersession waits, then both commit', async () => {
      const id = await completeProduct('lock-a', 'DZD')
      const request = await draftRequestV2(id, { mode: 'converted', quote: quotes.eur18, profile: PL }, V.k10000)
      const b = await open(managerUri(DB_B))
      try {
        const bPid = (await b.query('SELECT pg_catalog.pg_backend_pid() AS p')).rows[0].p as number
        const head = await rateHead(PL)
        let bOutcome: Promise<string> = Promise.resolve('not started')
        const user = owner.user
        const a = await onOwnConnection((client) => runCalculatedDraftSaveV2(client, id, request, ownerId, {
          authorize: async (tx) => ownerSessionHold(user, await managerGeneration())(tx),
          afterQuoteLock: async () => {
            bOutcome = ownerBOn(b, rateInput(PL, '162.0000000000', head)).then(() => 'committed', (error: { code?: unknown }) => `failed ${String(error.code)}`)
            await blocked(bPid)
          },
        }))
        expect(a, JSON.stringify(a)).toMatchObject({ status: 'saved' })
        expect(await bOutcome).toBe('committed')
        expect(await rateHead(PL)).not.toEqual(head)
      } finally { await b.end() }
    })

    it('lock order · B\'s supersession uncommitted: A\'s draft waits on the rate, then answers rate_changed (nothing written)', async () => {
      const id = await completeProduct('lock-b', 'DZD')
      // The preview is never reached: the rate is read again under the lock, before the engine runs.
      const request = await draftRequestV2(id, { mode: 'converted', quote: quotes.eur18, profile: PL }, V.k10000)
      const b = await open(managerUri(DB_B))
      try {
        await ownerBOn(b, rateInput(PL, '163.0000000000', await rateHead(PL)), false)
        let aPid = 0
        const user = owner.user
        const a = onOwnConnection((client) => runCalculatedDraftSaveV2(client, id, request, ownerId, {
          authorize: async (tx) => {
            await ownerSessionHold(user, await managerGeneration())(tx)
            aPid = (await tx.query('SELECT pg_catalog.pg_backend_pid() AS p')).rows[0].p as number
          },
        }))
        for (let i = 0; i < 400 && aPid === 0; i++) await sleep(10)
        await blocked(aPid)
        await b.query('COMMIT')
        expect(await a).toEqual({ status: 'rate_changed' })
        expect(await currentDraftId(id)).toBeNull()
      } finally { await b.end() }
    })
  })

  // -------------------------------------------------------------------------------------------------------------------
  describe('the new stale reasons, engine acceptance, and the races', () => {
    const sets: Record<'rate' | 'profile' | 'rounding', { approved: Prepared; reviewed: Prepared; rechained: Prepared }> = {} as never
    const races: { activationRate: Prepared; activationProfile: Prepared; publicationRate: Prepared; publicationProfile: Prepared } = {} as never

    beforeAll(async () => {
      for (const reason of ['rate', 'profile', 'rounding'] as const) {
        // Rounding moves every DZD draft with the store's k: it shares P0 and runs last.
        const profile = reason === 'rounding' ? P0 : await profileWithRate(`DEMO profil fictif ${reason}`, '150.0000000000')
        sets[reason] = {
          approved: await prepare(`${reason}-approved`, profile, 'approved'),
          reviewed: await prepare(`${reason}-reviewed`, profile, 'reviewed'),
          rechained: await prepare(`${reason}-rechained`, profile, 'rechained'),
        }
      }
      races.activationRate = await prepare('race-activation-rate', await profileWithRate('DEMO profil fictif course A1', '150.0000000000'), 'approved')
      races.activationProfile = await prepare('race-activation-profile', await profileWithRate('DEMO profil fictif course A2', '150.0000000000'), 'approved')
      races.publicationRate = await prepare('race-publication-rate', await profileWithRate('DEMO profil fictif course P1', '150.0000000000'), 'rechained')
      races.publicationProfile = await prepare('race-publication-profile', await profileWithRate('DEMO profil fictif course P2', '150.0000000000'), 'rechained')
    })

    /** The approval as the database's guard sees it, written directly (installer + djs_product_editor, rolled back): '<state> <constraint>' or 'none'. */
    async function databaseApproval(productId: number): Promise<{ outcome: string; error: unknown }> {
      const s = await signedIn()
      const c = await asInstaller(DB_B)
      try {
        await c.query('BEGIN')
        await c.query('GRANT djs_product_editor TO CURRENT_USER WITH INHERIT TRUE GRANTED BY CURRENT_USER')
        const d = (await c.query('SELECT * FROM public.calculated_price_drafts WHERE product_id = $1 AND superseded_at IS NULL', [productId])).rows[0] as Record<string, unknown> & { id: number; canonical_inputs: { tax: { mode: string; ratePercent: string } } }
        const reviews = (await c.query('SELECT id FROM public.calculated_price_overlap_reviews WHERE draft_id = $1 AND superseded_at IS NULL ORDER BY line, id', [d.id])).rows.map((r) => r.id as number)
        const p = (await c.query('SELECT _status::text AS status, pricing_method::text AS method, price_minor, custom_price_minor, calculated_price_minor, currency::text AS currency FROM public.jewelry_products WHERE id = $1', [productId])).rows[0] as Record<string, unknown>
        const values: Record<string, unknown> = {
          product_id: productId, draft_id: d.id, draft_revision: d.revision, calculation_digest: d.calculation_digest, gold_quote_id: d.gold_quote_id, quote_karat: d.karat,
          quote_revision: d.quote_revision, quote_usd_per_gram: d.quote_usd_per_gram, pricing_currency: d.pricing_currency, net_minor: d.net_minor, tax_minor: d.tax_minor, gross_minor: d.gross_minor,
          tax_mode: d.canonical_inputs.tax.mode, tax_rate_percent: d.canonical_inputs.tax.ratePercent, stated_jurisdiction: 'DZ', legal_tax_rule: 'unsupported',
          below_valuation_basis: d.below_valuation_basis, basis_acknowledgement_id: null, overlap_review_ids: JSON.stringify(reviews), selling_status: p.status, selling_pricing_method: p.method,
          selling_price_minor: p.price_minor, selling_custom_price_minor: p.custom_price_minor, selling_calculated_price_minor: p.calculated_price_minor, selling_currency: p.currency,
          statement_version: APPROVAL_STATEMENT_VERSION_V2, statement_digest: calculationDigest(`DEMO statement ${d.id}`), auth_session_ref: sessionReference(s.user._sid),
          auth_signed_in_at: await createdAt(s.user._sid), approved_by_id: ownerId,
        }
        for (const column of ['pricing_engine', 'gold_mode', 'quote_currency', 'quote_amount_per_gram', 'profile_id', 'profile_kind', 'profile_label', 'rate_entry_id', 'rate_entry_revision',
          'rate_base', 'rate_quote', 'rate', 'store_rules_id', 'store_rules_revision', 'store_rules_increment']) values[column] = d[column]
        const columns = Object.keys(values)
        try {
          await c.query(`INSERT INTO public.calculated_price_approvals (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(values))
          return { outcome: 'none', error: null }
        } catch (error) {
          const e = error as { code?: unknown; constraint?: unknown }
          return { outcome: `${String(e.code)} ${String(e.constraint)}`, error }
        }
      } finally {
        await c.query('ROLLBACK').catch(() => undefined)
        await c.end()
      }
    }
    const approvals = (productId: number) => count('SELECT pg_catalog.count(*)::int AS n FROM public.calculated_price_approvals WHERE product_id = $1', [productId])
    const activations = (productId: number) => count('SELECT pg_catalog.count(*)::int AS n FROM public.calculated_price_activations WHERE product_id = $1', [productId])
    const republish = async (productId: number) => {
      const state = await productState(productId)
      const answer = await publication(productId, 'product.publish')
      expect(answer).toEqual({ kind: 'refused', reason: 'product-calculated-price-refused' })
      expect(await productState(productId)).toEqual(state)
    }

    it('engine_changed · an engine outside the accepted constant is refused by the application before any write', async () => {
      expect([...PRICING_ENGINES_ACCEPTED_FOR_NEW_APPROVALS]).toEqual([R29_ENGINE_ID])
      const { approved, reviewed, rechained } = sets.rate
      // Controls first: every product of the set holds.
      expect(await verdictV2(approved.id, approved.approvalId)).toBeNull()
      expect(await verdictV2(rechained.id, rechained.approvalId)).toBeNull()
      expect((await databaseApproval(reviewed.id)).outcome).toBe('none')
      const startApprovals = await approvals(reviewed.id)
      const startActivations = await activations(approved.id)
      // The approval service's own seam: the predicate refuses engine v2.
      const approver = await signedIn()
      const hooked = await onOwnConnection((client) => runApprovalSaveV2(client, reviewed.id, approvalRequestOf(reviewed.binding!), { id: ownerId, sid: approver.user._sid }, {
        authorize: async (tx) => ownerSessionHold(approver.user, await managerGeneration())(tx), engineAccepted: () => false,
      }))
      expect(hooked.status).toBe('not_approvable')
      expect((hooked as { checks: readonly string[] }).checks).toContain('engine_accepted')
      // The constant itself, withdrawn for this test only (the vi.mock toggle): evaluator, verdict, approval, activation, publication.
      acceptance.withdrawn = R29_ENGINE_ID
      try {
        const current = await assessV2(approved.id)
        expect([current.approval.state, current.approval.staleReasons]).toEqual(['stale', ['engine_changed']])
        expect(current.checks.find((c) => c.id === 'engine_accepted')?.outcome).toBe('blocked')
        expect(await verdictV2(approved.id, approved.approvalId)).toEqual({ reasons: ['engine_changed'] })
        const refused = await recordApprovalV2(provider, (await signedIn()).user, reviewed.id, approvalRequestOf(reviewed.binding!))
        expect(refused.status).toBe('not_approvable')
        expect((refused as { checks: readonly string[] }).checks).toContain('engine_accepted')
        const answer = await forward('product.activateCalculatedPrice', await activationFields(approved.id, approved.approvalId), await signedIn())
        expect(answer).toEqual({ kind: 'refused', reason: 'activation-not-activatable', details: ['engine_changed'] })
        await republish(rechained.id)
      } finally { acceptance.withdrawn = null }
      expect(await approvals(reviewed.id)).toBe(startApprovals)
      expect(await activations(approved.id)).toBe(startActivations)
      expect(await verdictV2(approved.id, approved.approvalId)).toBeNull()
    })

    /** One reason, end to end: evaluator and verdict, the service's and the database's approval, the activation, the re-publication. */
    async function staleEverywhere(reason: 'rate_changed' | 'profile_changed' | 'store_rounding_changed', set: { approved: Prepared; reviewed: Prepared; rechained: Prepared }, change: () => Promise<void>) {
      expect((await databaseApproval(set.reviewed.id)).outcome).toBe('none')
      expect(await verdictV2(set.approved.id, set.approved.approvalId)).toBeNull()
      expect(await verdictV2(set.rechained.id, set.rechained.approvalId)).toBeNull()
      await change()
      // The evaluator and the server verdict.
      const current = await assessV2(set.approved.id)
      expect([current.approval.state, current.approval.staleReasons]).toEqual(['stale', [reason]])
      expect(await verdictV2(set.approved.id, set.approved.approvalId)).toEqual({ reasons: [reason] })
      // The approval: the service (under its locks) and the database's own guard.
      const startApprovals = await approvals(set.reviewed.id)
      expect(await recordApprovalV2(provider, (await signedIn()).user, set.reviewed.id, approvalRequestOf(set.reviewed.binding!))).toEqual({ status: reason })
      const database = await databaseApproval(set.reviewed.id)
      expect(database.outcome).toBe(`23514 djs_calc_approval_${reason}`)
      expect(approvalRefusal(database.error)).toEqual({ status: reason })
      expect(await approvals(set.reviewed.id)).toBe(startApprovals)
      // The activation through the writer: the evaluator refuses before the definer.
      const startActivations = await activations(set.approved.id)
      const answer = await forward('product.activateCalculatedPrice', await activationFields(set.approved.id, set.approved.approvalId), await signedIn())
      expect(answer).toEqual({ kind: 'refused', reason: 'activation-not-activatable', details: [reason] })
      const write = activationWriteOf(answer, set.approved.id)
      expect(write).toEqual({ status: 'not_activatable', reasons: [reason] })
      expect(activationResponse(write as ActivationWrite).status).toBe(422)
      expect(await activations(set.approved.id)).toBe(startActivations)
      // Hidden, then published again: refused, nothing changed.
      expect(await verdictV2(set.rechained.id, set.rechained.approvalId)).toEqual({ reasons: [reason] })
      await republish(set.rechained.id)
    }

    it('stale · rate_changed (the bound entry superseded)', async () => {
      const profile = sets.rate.approved.profile
      await staleEverywhere('rate_changed', sets.rate, async () => { await refWrite(rateInput(profile, '151.0000000000', await rateHead(profile))) })
    })

    it('stale · profile_changed (the bound profile deactivated)', async () => {
      const profile = sets.profile.approved.profile
      await staleEverywhere('profile_changed', sets.profile, async () => { await refWrite({ operation: 'rate-profile-deactivate', profile }) })
    })

    /** Owner B's write injected just before `marker` runs in the writer's transaction (after every application check). */
    async function raced(prepared: Prepared, operation: ManagerProductOperation, marker: string, fields: Record<string, unknown>, inject: PricingReferenceInput) {
      let injected = 'not run'
      const on = interposed(provider, { marker, before: async () => { injected = await asOwnerB(inject) } })
      const answer = await direct(on, operation, fields, await signedIn())
      expect(injected, 'owner B\'s write is not blocked by the writer\'s locks').toBe('committed')
      return answer
    }

    it('race · activation: the rate superseded after the writer\'s checks → 409 activation-rate-changed → rate_changed (409); no activation', async () => {
      const p = races.activationRate
      const fields = await activationFields(p.id, p.approvalId)
      const answer = await raced(p, 'product.activateCalculatedPrice', 'djs_product_activate_calculated_price(', fields, rateInput(p.profile, '152.0000000000', await rateHead(p.profile)))
      expect(answer).toMatchObject({ status: 409, body: { error: 'Operation refused', reason: 'activation-rate-changed' } })
      const write = activationWriteOf({ kind: 'refused', reason: String(answer.body.reason) }, p.id)
      expect(write).toEqual({ status: 'rate_changed' })
      const response = activationResponse(write as ActivationWrite)
      expect([response.status, await response.json()]).toEqual([409, { status: 'rate_changed' }])
      expect(await activations(p.id)).toBe(0)
    })

    it('race · activation: the profile deactivated after the writer\'s checks → 409 activation-profile-changed → profile_changed (409); no activation', async () => {
      const p = races.activationProfile
      const fields = await activationFields(p.id, p.approvalId)
      const answer = await raced(p, 'product.activateCalculatedPrice', 'djs_product_activate_calculated_price(', fields, { operation: 'rate-profile-deactivate', profile: p.profile })
      expect(answer).toMatchObject({ status: 409, body: { error: 'Operation refused', reason: 'activation-profile-changed' } })
      const write = activationWriteOf({ kind: 'refused', reason: String(answer.body.reason) }, p.id)
      expect(write).toEqual({ status: 'profile_changed' })
      expect((activationResponse(write as ActivationWrite)).status).toBe(409)
      expect(await activations(p.id)).toBe(0)
    })

    // KNOWN BEHAVIOUR, asserted and not fixed (this suite adds no SQL): 010's djs_editor_lifecycle_database_refusal maps
    // only djs_calc_price_guard and djs_calc_price_publish (010-lifecycle.sql:818). The pricing chain's
    // djs_calc_price_rate_changed and djs_calc_price_profile_changed are re-raised, so the writer answers its plain 503
    // « Writer unavailable »: a refusal that changed nothing, not a 409. Without the race the evaluator refuses first
    // (409, hidden then published again, above).
    for (const [name, key] of [['rate', 'publicationRate'], ['profile', 'publicationProfile']] as const) {
      it(`race · re-publication after hiding: the ${name} moved after the writer's checks → KNOWN BEHAVIOUR 503, nothing changed`, async () => {
        const p = races[key]
        expect(await verdictV2(p.id, p.approvalId)).toBeNull()
        const state = await productState(p.id)
        const inject: PricingReferenceInput = name === 'rate' ? rateInput(p.profile, '153.0000000000', await rateHead(p.profile)) : { operation: 'rate-profile-deactivate', profile: p.profile }
        const answer = await raced(p, 'product.publish', 'djs_product_publish(', { productId: p.id, expectedRevision: await revisionOf(p.id) }, inject)
        expect(answer).toEqual({ status: 503, body: { error: 'Writer unavailable' } })
        expect(await productState(p.id)).toEqual(state)
        await republish(p.id)
      })
    }

    it('stale · store_rounding_changed (k for DZD 10000 → 100; last: it moves every DZD draft)', async () => {
      await staleEverywhere('store_rounding_changed', sets.rounding, async () => { await setRules({ DZD: 100 }) })
    })
  })
})

/** pg_blocking_pids of `pid` non-empty: the backend waits for a lock (on the superuser connection). */
async function blocked(pid: number): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if ((await admin.query('SELECT pg_catalog.cardinality(pg_catalog.pg_blocking_pids($1)) > 0 AS b', [pid])).rows[0].b) return
    await sleep(25)
  }
  throw new Error(`backend ${pid} never waited for a lock`)
}
