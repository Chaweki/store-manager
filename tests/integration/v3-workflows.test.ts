// The Manager's pricing, collection, settings and media workflows on the V3 profile, on a new server of its own
// (scripts/test-integration.ts, which sets DJS_V3_FRESH_SERVER_VERIFIED=1: `npm run test:integration -- v3-workflows`,
// PostgreSQL 17, or `--pg=16`).
//
// The profile is installed by the local installer, the catalogue seeded, the owner bootstrapped; then everything runs
// through the Manager's own services (the functions its routes call after their session check) on the Manager's provider
// as djs_v3_manager, with its environment as `npm run dev` sets it: the store currency (to USD, where calculated prices
// exist), gold quotes, the calculated draft, the overlap reviews, the approval on a fresh sign-in, and the
// activation through the V3 product operation, in the order the V2 writer's tests drove them; then collections, store
// settings and photo upload. Results are checked in the database itself.
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client } from 'pg'
import sharp from 'sharp'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  databaseSessionFreshness, FRESH_SIGN_IN_MS, isFreshApprovalSession, PRODUCT_FACTS_COLUMNS, productFacts, readCalculatedPriceApprovalsEveryEngine, recordApprovalV2,
  type ApprovalRequestV2, type ProductRow,
} from '@/cms/calculated-price-approvals'
import { calculationDigest, saveCalculatedDraftV2 } from '@/cms/calculated-price-drafts'
import { recordBasisAcknowledgementV2, recordOverlapReview } from '@/cms/calculated-price-reviews'
import { readGoldQuoteHistoryV2, replaceGoldQuoteV2 } from '@/cms/gold-quotes'
import { nativeOwnerSession, type OwnerUser } from '@/cms/native-auth'
import { createCollectionWrite, deleteCollectionWrite, updateCollectionWrite } from '@/cms/native-collection-writes'
import { closeManagerNativeProvider, managerDatabase } from '@/cms/native-database'
import { createUploadedPhoto, photoUploadFailure } from '@/cms/native-photo-upload'
import { readProductDraft } from '@/cms/native-reads'
import { changeStoreCurrency } from '@/cms/native-store-currency'
import { changeStoreSettings } from '@/cms/native-store-settings'
import { readProductRevisions } from '@/cms/product-revisions'
import { assertDisposableTestDatabase, testDatabaseSettings } from '@/cms/test-database'
import { type ActivationRequest } from '@/components/manager/calculated-price-activation-contract'
import { ACTIVATION_STATEMENT_VERSION_V2 } from '@/components/manager/calculated-price-activation-contract-v2'
import { APPROVAL_STATEMENT_VERSION_V2 } from '@/components/manager/calculated-price-approval-contract-v2'
import { sellingPriceOf } from '@/components/manager/calculated-price-readiness'
import { BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION } from '@/components/manager/calculated-price-review-contract'
import { previewOfV2, R29_ENGINE_ID } from '@/domain/calculated-price-draft-v2'
import { calculatePriceV2 } from '@/domain/calculated-pricing-v2'
import { parseGoldQuoteReplacementRequestV2 } from '@/domain/gold-quote-v2'
import { signIn } from '@/server/auth/login'
import type { AuthDependencies } from '@/server/auth/policy'
import { sessionSigningKey } from '@/server/auth/session-token'
import { revealSessionToken, signOut } from '@/server/auth/sessions'
import type { NativeConnectionProvider } from '@/server/db/pool'
import { isEngineV2Record } from '@/server/modules/calculated-prices/any-engine'
import type { CalculatedDraftInputsV2 } from '@/server/modules/calculated-prices/draft-request-v2'
import { assessAnyEngineReadiness, type ApprovalBindingV2 } from '@/server/modules/calculated-prices/readiness-v2'
import { readAnyEngineTransactionState } from '@/server/modules/calculated-prices/state-v2'
import { PHOTO_CREATE_SQL } from '@/server/modules/jewelry-media/photo-create'
import { forwardProductOperation, V3_IN_PROCESS, type ManagerProductOperation, type WriterAnswer } from '@/writer/manager-forward'
import { runV3Creation, runV3ProductOperation, v3ProductOperation } from '@/writer/v3-operations'
import { V3_PROFILE_ROLES } from '../../database/v3/profile-manifest'
import { readPrivateEnvFile } from '../../database/v3/credentials'
import { installV3Local, localTarget, runtimeCredentialsFile } from '../../database/v3/local'
import { createFirstOwner } from '../../scripts/bootstrap-owner'
import { seedCatalog } from '../../scripts/seed-catalog'

const ROOT = process.cwd()
const INSTALLER = 'djs_v3_installer'
const DATABASE = 'djs_v3_workflows_it'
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
let owner: { user: OwnerUser; cookie: string; token: string }

// The fixture inputs (engine v2, the store's USD, a direct USD quote): 18 carat, 4.2 g net, a fixed making charge, one
// setting line, cost plus 20 %, 5.5 % exclusive tax.
const inputs: CalculatedDraftInputsV2 = {
  karat: 18, netWeightGrams: '4.2', making: { kind: 'fixed', amount: '50' },
  charges: [{ category: 'setting', identity: { kind: 'invoice_line', supplierId: 'Atelier Fictif V3', invoiceId: 'F-7', lineId: '1' }, amount: '30' }],
  method: { kind: 'cost_plus', markupPercent: '20' }, tax: { mode: 'exclusive', ratePercent: '5.5' },
}
/** No markup and 10 % inclusive tax: the extracted net is below the valuation basis, so an approval needs the owner's
 * below-basis acknowledgement of this exact draft. */
const belowBasis: CalculatedDraftInputsV2 = { ...inputs, method: { kind: 'cost_plus', markupPercent: '0' }, tax: { mode: 'inclusive', ratePercent: '10' } }
let quoteValue = 70

const server = () => new URL(serverUri || (serverUri = testDatabaseSettings().raw))
const uriFor = (user: string, password: string, database: string) => {
  const u = server()
  u.username = user
  u.password = password
  u.pathname = `/${database}`
  return u.toString()
}
const open = async (uri: string) => { const c = new Client({ connectionString: uri }); c.on('error', () => undefined); await c.connect(); return c }
function setManagerEnv(directory = media): void {
  for (const [key, value] of Object.entries({
    DJS_RUNTIME_IDENTITY: 'manager', DJS_DATABASE_MODE: 'local', DJS_DATABASE_AUTHORITY: 'v3', DJS_DATABASE_URI: uriFor('djs_v3_manager', managerPassword, DATABASE),
    DJS_PAYLOAD_SECRET: secret, DJS_MEDIA_STORAGE: 'local', DJS_MEDIA_LOCAL_DIRECTORY: directory,
  })) vi.stubEnv(key, value)
  vi.stubEnv('DJS_TEST_DATABASE_MARKER', undefined as unknown as string)
}
const deps = (): AuthDependencies => ({ signingKey: sessionSigningKey(secret), now: () => Date.now() })
/** A fresh sign-in of the owner, as the sign-in route makes it: the OwnerUser every request sees, its cookie, its token. */
async function signedIn(): Promise<{ user: OwnerUser; cookie: string; token: string }> {
  const token = revealSessionToken(await signIn(provider, { email: OWNER_EMAIL, password: ownerPassword }, deps()))
  const session = await nativeOwnerSession(provider, token)
  if (!session) throw new Error('no session')
  return { user: session.user, cookie: `payload-token=${token}`, token }
}
const forward = (operation: ManagerProductOperation, fields: Record<string, unknown>, as: { cookie: string }, operationId = randomUUID()): Promise<WriterAnswer> =>
  forwardProductOperation({ headers: new Headers({ cookie: as.cookie }) }, V3_IN_PROCESS, String(ownerId), operation, operationId, fields)
const revisionOf = async (id: number) => (await readProductRevisions(provider, owner.user, [id])).get(id)!
const done = (answer: WriterAnswer) => { expect(answer, JSON.stringify(answer)).toMatchObject({ kind: 'done' }); return (answer as { body: Record<string, unknown> }).body }
const holds = async () => (await admin.query('SELECT count(*)::int AS n FROM public.djs_v3_holds')).rows[0].n as number
const one = async <T = Record<string, unknown>>(sql: string, values: unknown[] = []) => (await admin.query(sql, values)).rows[0] as T

let photoCount = 0
async function jpeg(width = 480, height = 420): Promise<Buffer> {
  const n = ++photoCount
  return sharp({ create: { width, height, channels: 3, background: { r: (n * 59) % 256, g: (n * 101) % 256, b: (n * 157) % 256 } } }).jpeg({ quality: 90 }).toBuffer()
}
/** A library photo as the seed would have it (a real JPEG in the Manager's media folder, its row written by the superuser). */
async function libraryPhoto(): Promise<number> {
  const bytes = await jpeg()
  const filename = `v3-wf-${Date.now()}-${photoCount}.jpg`
  writeFileSync(path.join(media, filename), bytes, { flag: 'wx' })
  return (await admin.query(PHOTO_CREATE_SQL.insert, [filename, 'image/jpeg', bytes.length, 480, 420, 'Photo fictive', 'صورة خيالية'])).rows[0].id as number
}
let slugCount = 0
/** A complete product (both languages, collection, scene, photo, fixed price), through the V3 creation and draft save. */
async function completeProduct(label: string): Promise<{ id: number; slug: string }> {
  const slug = `v3-wf-${label}-${Date.now()}-${++slugCount}`
  const created = await runV3Creation(provider, { ownerId, sessionId: owner.user._sid }, { slug, nameFr: 'Bague fictive', nameAr: 'خاتم خيالي', descriptionFr: 'Texte fictif.', descriptionAr: 'نص خيالي.' }, randomUUID())
  expect(created.status, JSON.stringify(created.body)).toBe(201)
  const id = created.body.productId as number
  done(await forward('product.saveDraft', {
    productId: id, expectedRevision: await revisionOf(id), slug, nameFr: 'Bague fictive', descriptionFr: 'Texte fictif.', nameAr: 'خاتم خيالي', descriptionAr: 'نص خيالي.',
    collection: collections[0], scene: scenes[0], priceMinor: 120000, pricingMethod: 'fixed', customPriceMinor: null, customPriceReason: '', currency: 'USD',
    expectedUpdatedAt: null, expectedCalculatedActivation: null, images: [{ media: await libraryPhoto(), altFr: 'Photo fictive', altAr: 'صورة خيالية' }],
  }, owner))
  return { id, slug }
}

/** The active 18 k USD quote (engine v2's quote history), created at `quoteValue` when there is none. */
async function activeQuote18(): Promise<{ id: number; revision: number; karat: number; currency: string; amountPerGram: string }> {
  const active = (await readGoldQuoteHistoryV2(provider, owner.user)).find((q) => q.karat === 18 && q.currency === 'USD' && q.supersededAt === null)
  if (active) return { id: active.id, revision: active.revision, karat: active.karat, currency: active.currency, amountPerGram: active.amountPerGram }
  expect((await replaceGoldQuoteV2(provider, owner.user, { karat: 18, currency: 'USD', amountPerGram: `${quoteValue}.0000`, expectedActiveQuoteId: null })).status).toBe('saved')
  return activeQuote18()
}
async function replaceQuote(): Promise<void> {
  quoteValue += 1
  expect((await replaceGoldQuoteV2(provider, owner.user, { karat: 18, currency: 'USD', amountPerGram: `${quoteValue}.0000`, expectedActiveQuoteId: (await activeQuote18()).id })).status).toBe('saved')
}
const adminQuery = { query: (text: string, values?: unknown[]) => admin.query(text, values) }
/** The main row's selling-price columns, as the approval service and the writer read them. */
const productRow = (id: number) => one<ProductRow>(`SELECT ${PRODUCT_FACTS_COLUMNS} FROM public.jewelry_products WHERE id = $1`, [id])
/** The Manager's readiness assessment (engine v2), as the calculated-price page computes it. */
async function assess(productId: number) {
  const state = await readAnyEngineTransactionState(adminQuery, productId)
  const row = await productRow(productId)
  const facts = productFacts(row)
  const readiness = assessAnyEngineReadiness({
    productId, drafts: state.drafts, reviews: state.reviews, acknowledgements: state.acknowledgements, approvals: state.approvals, reference: state.reference,
    selling: sellingPriceOf(facts, row.custom_price_reason, row.calculated_activation_id), sellingFacts: facts, digest: calculationDigest,
  })
  if (readiness.kind !== 'assessed') throw new Error(`not assessed: ${JSON.stringify(readiness)}`)
  return readiness.current
}
/** The draft (engine v2, direct USD quote, no store rounding) of `base` for the active 18 k USD quote (`changed` alters
 * the eligible cost), then its overlap reviews. The preview is the pure engine's, as the page computes it. */
async function draftAndReviews(productId: number, changed = false, base: CalculatedDraftInputsV2 = inputs): Promise<void> {
  const quote = await activeQuote18()
  const draftInputs: CalculatedDraftInputsV2 = changed ? { ...base, charges: [{ ...base.charges[0], amount: '45' }] } : base
  const priced = calculatePriceV2({ sellingCurrency: 'USD', ...draftInputs, gold: { mode: 'direct', quote: { karat: 18, currency: 'USD', amountPerGram: quote.amountPerGram } }, increment: 1 })
  if (!priced.ok) throw new Error('the fixture inputs must price')
  const previous = (await one<{ id: number } | undefined>('SELECT id FROM public.calculated_price_drafts WHERE product_id = $1 AND superseded_at IS NULL', [productId]))?.id ?? null
  const saved = await saveCalculatedDraftV2(provider, owner.user, productId, {
    engine: R29_ENGINE_ID, expectedCurrentDraftId: previous, gold: { mode: 'direct', quote: { id: quote.id, revision: quote.revision } }, inputs: draftInputs, preview: previewOfV2(priced.value),
  })
  expect(saved.status, JSON.stringify(saved)).toBe('saved')
  const current = await assess(productId)
  const calculation = { draftId: current.draft.id, draftRevision: current.draft.revision, calculationDigest: current.draft.digest, quote: { id: current.draft.bindings.quote.quoteId, revision: current.draft.bindings.quote.revision } }
  for (const line of current.lines) {
    if (line.live) continue
    const write = line.line === 0
      ? await recordOverlapReview(provider, owner.user, productId, { calculation, line: 0, identityKey: 'making', expectedReviewId: null, review: { kind: 'making', makingScope: 'none', makingIncludedKeys: [] }, evidenceReference: 'Devis fictif', reason: 'Façon seule.' })
      : await recordOverlapReview(provider, owner.user, productId, { calculation, line: line.line, identityKey: line.identityKey!, expectedReviewId: null, review: { kind: 'charge', decision: 'distinct' }, evidenceReference: 'Facture fictive', reason: 'Facturé à part.' })
    expect(write.status, JSON.stringify(write)).toBe('recorded')
  }
}
const approvalRequestOf = (binding: ApprovalBindingV2): ApprovalRequestV2 => ({
  engine: R29_ENGINE_ID, calculation: binding.calculation, approved: binding.approved, tax: { ...binding.tax, statedJurisdiction: 'AE', confirmed: true },
  overlapReviewIds: binding.overlapReviewIds, basisAcknowledgementId: binding.basisAcknowledgementId, sellingPrice: binding.sellingPrice, expectedApprovalId: binding.expectedApprovalId,
  statementVersion: APPROVAL_STATEMENT_VERSION_V2,
})
/** The approval, recorded on a fresh sign-in (the approval requires one): its id. */
async function approve(productId: number, approver: OwnerUser): Promise<number> {
  const binding = (await assess(productId)).approval.binding
  if (!binding) throw new Error('not approvable')
  const recorded = await recordApprovalV2(provider, approver, productId, approvalRequestOf(binding))
  expect(recorded.status, JSON.stringify(recorded)).toBe('recorded')
  return (recorded as { approvalId: number }).approvalId
}
/** The activation request as the activation dialog builds it from the approval it shows. */
async function activationRequest(productId: number, approvalId: number): Promise<ActivationRequest> {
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
const activations = async (productId: number) => (await one<{ n: number }>('SELECT count(*)::int AS n FROM public.calculated_price_activations WHERE product_id = $1', [productId])).n

beforeAll(async () => {
  expect(process.env.DJS_V3_FRESH_SERVER_VERIFIED, 'run on a new server of its own (npm run test:integration -- v3-workflows)').toBe('1')
  await assertDisposableTestDatabase()
  const superuser = await open(testDatabaseSettings().raw)
  expect((await superuser.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ANY ($1::text[])', [[...V3_PROFILE_ROLES]])).rows[0].n, 'no V3 role before the test').toBe(0)
  await superuser.query(`CREATE ROLE ${INSTALLER} LOGIN CREATEROLE NOSUPERUSER NOCREATEDB NOREPLICATION NOBYPASSRLS PASSWORD '${installerPassword}'`)
  await superuser.query(`CREATE DATABASE ${DATABASE} OWNER ${INSTALLER}`)
  await superuser.end()
  home = mkdtempSync(path.join(os.tmpdir(), 'djs-v3-workflows-it-'))
  media = mkdtempSync(path.join(os.tmpdir(), 'djs-v3-workflows-media-'))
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
  ownerId = (await one<{ id: number }>('SELECT id FROM public.users WHERE email = $1', [OWNER_EMAIL])).id
  setManagerEnv()
  await closeManagerNativeProvider()
  provider = await managerDatabase()
  owner = await signedIn()
}, 240_000)

afterAll(async () => {
  await closeManagerNativeProvider()
  vi.unstubAllEnvs()
  await admin?.end().catch(() => undefined)
  for (const dir of [home, media]) if (dir) rmSync(dir, { recursive: true, force: true })
})

describe('store currency and settings', () => {
  it('changes the store currency to USD while no price exists, through the reviewed definer under the V3 hold; the settings are untouched', async () => {
    const settingsBefore = await one('SELECT revision, name_fr FROM public.store_settings')
    const holdsBefore = await holds()
    const changed = await changeStoreCurrency(provider, owner.user, 'USD')
    expect(changed.status, await changed.clone().text()).toBe(200)
    expect((await one<{ c: string }>('SELECT currency::text AS c FROM public.store_currency')).c).toBe('USD')
    expect(await holds()).toBe(holdsBefore + 1)
    expect(await one('SELECT revision, name_fr FROM public.store_settings')).toEqual(settingsBefore)
    expect((await changeStoreCurrency(provider, owner.user, 'GBP')).status).toBe(400) // not an accepted currency
  })

  it('saves the store settings with their revision, refuses a stale revision and invalid values; the currency is untouched', async () => {
    const before = await one<{ revision: number }>('SELECT revision FROM public.store_settings')
    const values = { nameFr: 'Maison fictive V3', nameAr: 'دار خيالية', whatsapp: '', enquiryEmail: '', appointmentUrl: '' }
    const saved = await changeStoreSettings(provider, owner.user, { values, revision: before.revision })
    expect(saved.status, await saved.clone().text()).toBe(200)
    expect(await one('SELECT revision, name_fr, name_ar FROM public.store_settings')).toEqual({ revision: before.revision + 1, name_fr: 'Maison fictive V3', name_ar: 'دار خيالية' })
    expect((await changeStoreSettings(provider, owner.user, { values: { ...values, nameFr: 'Autre' }, revision: before.revision })).status).toBe(409)
    expect((await changeStoreSettings(provider, owner.user, { values: { ...values, enquiryEmail: 'pas-un-courriel' }, revision: before.revision + 1 })).status).toBe(400)
    expect((await one<{ revision: number }>('SELECT revision FROM public.store_settings')).revision).toBe(before.revision + 1)
    expect((await one<{ c: string }>('SELECT currency::text AS c FROM public.store_currency')).c).toBe('USD')
  })
})

describe('gold quotes', () => {
  it('creates, replaces and keeps the history of the 18 k quote; refuses a stale replacement and an unchanged one; invalid input never reaches the service', async () => {
    const first = await activeQuote18()
    expect(first).toMatchObject({ karat: 18, currency: 'USD' })
    const before = await one<{ n: number }>('SELECT count(*)::int AS n FROM public.gold_quotes')
    await replaceQuote()
    const replaced = await activeQuote18()
    expect(replaced.id).not.toBe(first.id)
    expect(await one('SELECT superseded_at IS NOT NULL AS superseded FROM public.gold_quotes WHERE id = $1', [first.id])).toEqual({ superseded: true })
    expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM public.gold_quotes')).n).toBe(before.n + 1)
    // The replacement names the quote it replaces: an older one is a conflict; the same value is unchanged; nothing written.
    expect((await replaceGoldQuoteV2(provider, owner.user, { karat: 18, currency: 'USD', amountPerGram: '99.0000', expectedActiveQuoteId: first.id })).status).toBe('conflict')
    expect((await replaceGoldQuoteV2(provider, owner.user, { karat: 18, currency: 'USD', amountPerGram: `${quoteValue}.0000`, expectedActiveQuoteId: replaced.id })).status).toBe('unchanged')
    expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM public.gold_quotes')).n).toBe(before.n + 1)
    // Invalid input, the retired USD-only form among it, never reaches the service.
    for (const invalid of [{ karat: 19, currency: 'USD', amountPerGram: '70.0000', expectedActiveQuoteId: null }, { karat: 18, currency: 'USD', amountPerGram: '-1', expectedActiveQuoteId: null },
      { karat: 18, currency: 'USD', amountPerGram: '70.0000' }, { karat: 18, usdPerGram: '70.0000', expectedActiveQuoteId: null }]) {
      expect(parseGoldQuoteReplacementRequestV2(invalid)).toMatchObject({ ok: false })
    }
  })

  it('refuses a quote replacement while the write gate is closed and for a revoked session, writing nothing', async () => {
    const before = await one<{ n: number }>('SELECT count(*)::int AS n FROM public.gold_quotes')
    await admin.query('UPDATE public.djs_v3_write_gate SET open = false, changed_at = clock_timestamp() WHERE id = 1')
    try {
      await expect(replaceGoldQuoteV2(provider, owner.user, { karat: 18, currency: 'USD', amountPerGram: '88.0000', expectedActiveQuoteId: (await activeQuote18()).id })).rejects.toMatchObject({ code: 'DG007' })
    } finally {
      await admin.query('UPDATE public.djs_v3_write_gate SET open = true, changed_at = clock_timestamp() WHERE id = 1')
    }
    const revoked = await signedIn()
    await signOut(provider, revoked.token, deps())
    await expect(replaceGoldQuoteV2(provider, revoked.user, { karat: 18, currency: 'USD', amountPerGram: '88.0000', expectedActiveQuoteId: (await activeQuote18()).id })).rejects.toMatchObject({ code: 'DC002' })
    expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM public.gold_quotes')).n).toBe(before.n)
  })
})

describe('the calculated-price workflow and its activation', () => {
  it('drafts, reviews, approves on a fresh sign-in and ACTIVATES a calculated price through the V3 product operation: the price, the record, the receipt, the hold; a replay activates nothing more', async () => {
    const product = await completeProduct('activate')
    await draftAndReviews(product.id)
    const approver = await signedIn()
    const approvalId = await approve(product.id, approver.user)
    expect(await one('SELECT count(*)::int AS n FROM public.calculated_price_approvals WHERE id = $1 AND superseded_at IS NULL', [approvalId])).toEqual({ n: 1 })
    const request = await activationRequest(product.id, approvalId)
    const activator = await signedIn()
    const expectedRevision = await revisionOf(product.id)
    const operationId = randomUUID()
    const activated = done(await forward('product.activateCalculatedPrice', { productId: product.id, expectedRevision, activation: request }, activator, operationId))
    expect(activated).toMatchObject({ productId: product.id, replayed: false, amountMinor: Number(request.amount.minor), revision: expect.stringMatching(/^[0-9a-f]{32}\.\d+$/) })
    expect(activated.revision).not.toBe(expectedRevision)
    // The history: one activation record naming this approval, its amount, in USD, by the owner.
    const record = await one(`SELECT approval_id, amount_minor::text AS amount, pricing_currency, activated_by_id FROM public.calculated_price_activations WHERE id = $1`, [activated.activationId])
    expect(record).toEqual({ approval_id: approvalId, amount: request.amount.minor, pricing_currency: 'USD', activated_by_id: ownerId })
    // The Manager's own read (the editor and the calculated-price page): the latest version carries the activated price.
    const latest = await readProductDraft({ db: provider, user: owner.user }, product.id, 'fr')
    expect(latest).toMatchObject({ pricingMethod: 'calculated', calculatedPriceMinor: Number(request.amount.minor) })
    // The receipt and the hold, bound to this product and revision, applied.
    expect(await one('SELECT operation_kind, product_id, result_revision FROM public.djs_product_operation_receipts WHERE operation_id = $1', [operationId]))
      .toEqual({ operation_kind: 'calculated-activation', product_id: product.id, result_revision: activated.revision })
    expect(await one('SELECT audience, target_id, expected_revision, applied_at IS NOT NULL AS applied FROM public.djs_v3_holds WHERE operation_id = $1', [operationId]))
      .toEqual({ audience: 'product.activateCalculatedPrice', target_id: product.id, expected_revision: expectedRevision, applied: true })
    // A lost answer, retried: replayed, one activation.
    const replay = done(await forward('product.activateCalculatedPrice', { productId: product.id, expectedRevision, activation: request }, activator, operationId))
    expect(replay).toMatchObject({ replayed: true, activationId: activated.activationId, revision: activated.revision })
    expect(await activations(product.id)).toBe(1)
    // The identity that did all of it.
    expect((await provider.query('SELECT current_user::text AS u')).rows[0]).toEqual({ u: 'djs_v3_manager' })
  })

  it('refuses activation after a quote change, a changed eligible cost, by the approving session, on a stale revision; one of two concurrent activations wins; writing nothing on refusal', async () => {
    // A quote replaced after the approval: the approval no longer holds.
    const quoted = await completeProduct('quote-changed')
    await draftAndReviews(quoted.id)
    const quotedApproval = await approve(quoted.id, (await signedIn()).user)
    const quotedRequest = await activationRequest(quoted.id, quotedApproval)
    await replaceQuote()
    const quoteRefusal = await forward('product.activateCalculatedPrice', { productId: quoted.id, expectedRevision: await revisionOf(quoted.id), activation: quotedRequest }, await signedIn())
    expect(quoteRefusal, JSON.stringify(quoteRefusal)).toMatchObject({ kind: 'refused' })
    expect(await activations(quoted.id)).toBe(0)
    // A new draft with another eligible cost after the approval: the approved draft is stale.
    const costed = await completeProduct('cost-changed')
    await draftAndReviews(costed.id)
    const costedApproval = await approve(costed.id, (await signedIn()).user)
    const costedRequest = await activationRequest(costed.id, costedApproval)
    await draftAndReviews(costed.id, true)
    const staleDraft = await forward('product.activateCalculatedPrice', { productId: costed.id, expectedRevision: await revisionOf(costed.id), activation: costedRequest }, await signedIn())
    expect(staleDraft, JSON.stringify(staleDraft)).toMatchObject({ kind: 'refused' })
    expect(await activations(costed.id)).toBe(0)
    // The approving session itself, then a stale revision, then two concurrent activations.
    const product = await completeProduct('race')
    await draftAndReviews(product.id)
    const approver = await signedIn()
    const approvalId = await approve(product.id, approver.user)
    const request = await activationRequest(product.id, approvalId)
    const sameSession = await forward('product.activateCalculatedPrice', { productId: product.id, expectedRevision: await revisionOf(product.id), activation: request }, { cookie: approver.cookie })
    expect(sameSession, JSON.stringify(sameSession)).toMatchObject({ kind: 'refused' })
    const stale = `${'0'.repeat(32)}.1`
    expect(await forward('product.activateCalculatedPrice', { productId: product.id, expectedRevision: stale, activation: request }, await signedIn())).toEqual({ kind: 'refused', reason: 'mutation-revision-stale' })
    expect(await activations(product.id)).toBe(0)
    const revision = await revisionOf(product.id)
    const [a, b] = [await signedIn(), await signedIn()]
    const racing = await Promise.all([
      forward('product.activateCalculatedPrice', { productId: product.id, expectedRevision: revision, activation: request }, a),
      forward('product.activateCalculatedPrice', { productId: product.id, expectedRevision: revision, activation: request }, b),
    ])
    expect(racing.filter((answer) => answer.kind === 'done'), JSON.stringify(racing)).toHaveLength(1)
    expect(racing.filter((answer) => answer.kind === 'refused')).toHaveLength(1)
    expect(await activations(product.id)).toBe(1)
  }, 180_000)

  it('rolls an activation back when it fails before COMMIT: no activation, no receipt, no hold, the revision unchanged', async () => {
    const product = await completeProduct('failure')
    await draftAndReviews(product.id)
    const approvalId = await approve(product.id, (await signedIn()).user)
    const request = await activationRequest(product.id, approvalId)
    const revision = await revisionOf(product.id)
    const holdsBefore = await holds()
    const operationId = randomUUID()
    await admin.query("CREATE FUNCTION public.djs_v3_wf_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected failure'; END $$")
    await admin.query('CREATE TRIGGER djs_v3_wf_fail_activation BEFORE INSERT ON public.calculated_price_activations FOR EACH ROW EXECUTE FUNCTION public.djs_v3_wf_fail()')
    try {
      expect(await forward('product.activateCalculatedPrice', { productId: product.id, expectedRevision: revision, activation: request }, await signedIn(), operationId)).toEqual({ kind: 'unavailable' })
    } finally {
      await admin.query('DROP TRIGGER djs_v3_wf_fail_activation ON public.calculated_price_activations')
      await admin.query('DROP FUNCTION public.djs_v3_wf_fail()')
    }
    expect(await activations(product.id)).toBe(0)
    expect(await one('SELECT count(*)::int AS n FROM public.djs_product_operation_receipts WHERE operation_id = $1', [operationId])).toEqual({ n: 0 })
    expect(await holds()).toBe(holdsBefore)
    expect(await revisionOf(product.id)).toBe(revision)
  })

  it('needs the below-basis acknowledgement of the exact draft (a stale one is refused), refuses an absent, altered or superseded approval at activation, then activates the acknowledged price', async () => {
    const product = await completeProduct('below-basis')
    const approvals = async () => (await one<{ n: number }>('SELECT count(*)::int AS n FROM public.calculated_price_approvals WHERE product_id = $1', [product.id])).n
    const acknowledge = async () => {
      const current = await assess(product.id)
      if (!current.below) throw new Error('the fixture draft must be below its valuation basis')
      expect(current.checks.find((c) => c.id === 'valuation_basis')?.outcome).toBe('owner_decision')
      const draft = current.draft
      const written = await recordBasisAcknowledgementV2(provider, owner.user, product.id, {
        engine: R29_ENGINE_ID,
        calculation: { draftId: draft.id, draftRevision: draft.revision, calculationDigest: draft.digest, quote: { id: draft.bindings.quote.quoteId, revision: draft.bindings.quote.revision, karat: draft.bindings.quote.karat, currency: draft.bindings.quote.currency, amountPerGram: draft.bindings.quote.amountPerGram } },
        valuationBasis: draft.evidence.valuationBasis, exactNet: draft.evidence.exactNet, statementVersion: BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION,
      })
      expect(written.status, JSON.stringify(written)).toBe('recorded')
      return (written as { acknowledgementId: number }).acknowledgementId
    }
    // Draft 1, below the basis: not approvable until acknowledged.
    await draftAndReviews(product.id, false, belowBasis)
    expect((await assess(product.id)).approval.binding).toBeNull()
    const firstAcknowledgement = await acknowledge()
    expect((await assess(product.id)).approval.binding?.basisAcknowledgementId).toBe(firstAcknowledgement)
    // Draft 2 (another eligible cost), reviewed: draft 1's acknowledgement does not carry over.
    await draftAndReviews(product.id, true, belowBasis)
    const current = await assess(product.id)
    expect(current.approval.binding).toBeNull()
    const draft = current.draft
    const unacknowledged = async (basisAcknowledgementId: number | null): Promise<ApprovalRequestV2> => ({
      engine: R29_ENGINE_ID,
      calculation: { draftId: draft.id, draftRevision: draft.revision, calculationDigest: draft.digest },
      approved: { netMinor: draft.result.netMinor, taxMinor: draft.result.taxMinor, grossMinor: draft.result.grossMinor },
      tax: { mode: 'inclusive', ratePercent: current.price!.input.tax.ratePercent, statedJurisdiction: 'AE', confirmed: true },
      overlapReviewIds: current.lines.map((line) => line.live!.id), basisAcknowledgementId, sellingPrice: productFacts(await productRow(product.id))!,
      expectedApprovalId: null, statementVersion: APPROVAL_STATEMENT_VERSION_V2,
    })
    const stale = await recordApprovalV2(provider, (await signedIn()).user, product.id, await unacknowledged(firstAcknowledgement))
    expect(stale.status, JSON.stringify(stale)).toBe('acknowledgement_changed')
    const missing = await recordApprovalV2(provider, (await signedIn()).user, product.id, await unacknowledged(null))
    expect(missing.status, JSON.stringify(missing)).toBe('not_approvable')
    expect(await approvals()).toBe(0)
    // Acknowledged, approved (A), then corrected by a second approval (B), each on its own fresh sign-in.
    await acknowledge()
    const approvalA = await approve(product.id, (await signedIn()).user)
    const requestA = await activationRequest(product.id, approvalA)
    const approvalB = await approve(product.id, (await signedIn()).user)
    expect(approvalB).not.toBe(approvalA)
    const requestB = await activationRequest(product.id, approvalB)
    const activate = async (activation: ActivationRequest) =>
      forward('product.activateCalculatedPrice', { productId: product.id, expectedRevision: await revisionOf(product.id), activation }, await signedIn())
    expect(await activate({ ...requestB, approval: { ...requestB.approval, id: 2_000_000_000 } })).toEqual({ kind: 'refused', reason: 'activation-approval-changed' })
    expect(await activate({ ...requestB, amount: { ...requestB.amount, minor: String(BigInt(requestB.amount.minor) + 1n) } })).toEqual({ kind: 'refused', reason: 'activation-invalid' })
    expect(await activate(requestA)).toEqual({ kind: 'refused', reason: 'activation-approval-changed' })
    expect(await activations(product.id)).toBe(0)
    // The live approval B activates: the acknowledged below-basis amount, once.
    const activated = done(await activate(requestB))
    expect(activated).toMatchObject({ productId: product.id, replayed: false, amountMinor: Number(requestB.amount.minor) })
    expect(await one('SELECT approval_id, amount_minor::text AS amount FROM public.calculated_price_activations WHERE id = $1', [activated.activationId])).toEqual({ approval_id: approvalB, amount: requestB.amount.minor })
    expect(await activations(product.id)).toBe(1)
  }, 180_000)

  it('refuses to change the store currency once prices exist (the currency guard), changing nothing', async () => {
    const refused = await changeStoreCurrency(provider, owner.user, 'EUR')
    expect(refused.status, await refused.clone().text()).toBe(409)
    expect((await one<{ c: string }>('SELECT currency::text AS c FROM public.store_currency')).c).toBe('USD')
  })
})

describe('collections', () => {
  it('creates, renames, publishes and deletes a collection under the V3 hold; refuses deleting one in use and a revoked session', async () => {
    const stableId = `v3-wf-collection-${Date.now()}`
    const created = await createCollectionWrite(owner.user, { stableId, nameFr: 'Collection fictive', nameAr: 'مجموعة خيالية', publish: false })
    expect(created.status, await created.clone().text()).toBe(201)
    const id = (await created.json() as { id: number }).id
    expect(await one('SELECT stable_id, _status::text AS status FROM public.jewelry_collections WHERE id = $1', [id])).toEqual({ stable_id: stableId, status: 'draft' })
    const updated = await updateCollectionWrite(owner.user, id, { nameFr: 'Collection fictive B', nameAr: 'مجموعة خيالية ب', publish: true })
    expect(updated.status, await updated.clone().text()).toBe(200)
    expect(await one('SELECT _status::text AS status FROM public.jewelry_collections WHERE id = $1', [id])).toEqual({ status: 'published' })
    // A taken identifier is the existing contract's 400 (collection-identifier-taken).
    expect((await createCollectionWrite(owner.user, { stableId, nameFr: 'Doublon', nameAr: 'مكرر', publish: false })).status).toBe(400)
    // In use: a product in it is never orphaned.
    expect((await deleteCollectionWrite(owner.user, collections[0])).status).toBe(400) // collection-in-use (the existing mapping)
    const revoked = await signedIn()
    await signOut(provider, revoked.token, deps())
    expect([401, 403]).toContain((await deleteCollectionWrite(revoked.user, id)).status)
    const deleted = await deleteCollectionWrite(owner.user, id)
    expect(deleted.status, await deleted.clone().text()).toBe(200)
    expect(await one('SELECT count(*)::int AS n FROM public.jewelry_collections WHERE id = $1', [id])).toEqual({ n: 0 })
  })
})

describe('photo upload', () => {
  it('stores a valid photo and its row under the V3 hold; refuses an invalid image, a revoked session, and leaves nothing when the row cannot be written', async () => {
    const before = await one<{ n: number }>('SELECT count(*)::int AS n FROM public.jewelry_media')
    const bytes = await jpeg(800, 600)
    const record = await createUploadedPhoto(provider, owner.user, { data: bytes, name: 'bague-fictive.jpg', mimetype: 'image/jpeg', size: bytes.length }, { altFr: 'Bague fictive', altAr: 'خاتم خيالي' })
    expect(record).toMatchObject({ id: expect.any(Number), width: 800, height: 600 })
    expect(existsSync(path.join(media, record.filename))).toBe(true)
    expect(await one('SELECT filename, alt_fr, alt_ar, mime_type FROM public.jewelry_media WHERE id = $1', [record.id])).toMatchObject({ filename: record.filename, alt_fr: 'Bague fictive', alt_ar: 'خاتم خيالي', mime_type: 'image/jpeg' })
    // Not an image: refused before storage, nothing written.
    const text = Buffer.from('not an image at all')
    const invalid = await createUploadedPhoto(provider, owner.user, { data: text, name: 'bad.jpg', mimetype: 'image/jpeg', size: text.length }).catch((error: unknown) => error)
    expect(photoUploadFailure(invalid).status).toBe(400)
    const small = await jpeg(100, 100)
    expect(photoUploadFailure(await createUploadedPhoto(provider, owner.user, { data: small, name: 'small.jpg', mimetype: 'image/jpeg', size: small.length }).catch((error: unknown) => error)).status).toBe(400)
    // A revoked session.
    const revoked = await signedIn()
    await signOut(provider, revoked.token, deps())
    const refused = await createUploadedPhoto(provider, revoked.user, { data: bytes, name: 'revoked.jpg', mimetype: 'image/jpeg', size: bytes.length }).catch((error: unknown) => error)
    expect([401, 403]).toContain(photoUploadFailure(refused).status)
    // The row cannot be written (an injected failure): the stored file is cleaned up, no row.
    const files = readdirSync(media).length
    await admin.query("CREATE FUNCTION public.djs_v3_wf_fail_media() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected failure'; END $$")
    await admin.query('CREATE TRIGGER djs_v3_wf_fail_media BEFORE INSERT ON public.jewelry_media FOR EACH ROW EXECUTE FUNCTION public.djs_v3_wf_fail_media()')
    try {
      const failed = await createUploadedPhoto(provider, owner.user, { data: bytes, name: 'failed.jpg', mimetype: 'image/jpeg', size: bytes.length }).catch((error: unknown) => error)
      expect(photoUploadFailure(failed).status).toBeGreaterThanOrEqual(500)
    } finally {
      await admin.query('DROP TRIGGER djs_v3_wf_fail_media ON public.jewelry_media')
      await admin.query('DROP FUNCTION public.djs_v3_wf_fail_media()')
    }
    expect(readdirSync(media).length).toBe(files)
    expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM public.jewelry_media')).n).toBe(before.n + 1)
  })

  it('writes no row when the file cannot be stored', async () => {
    const before = await one<{ n: number }>('SELECT count(*)::int AS n FROM public.jewelry_media')
    const blocker = path.join(media, `not-a-folder-${Date.now()}`)
    writeFileSync(blocker, 'a file where the media folder should be')
    setManagerEnv(path.join(blocker, 'media'))
    try {
      const bytes = await jpeg(800, 600)
      const failed = await createUploadedPhoto(provider, owner.user, { data: bytes, name: 'unstored.jpg', mimetype: 'image/jpeg', size: bytes.length }).catch((error: unknown) => error)
      expect(failed).toBeInstanceOf(Error)
      expect(photoUploadFailure(failed).status).toBeGreaterThanOrEqual(500)
    } finally {
      setManagerEnv()
    }
    expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM public.jewelry_media')).n).toBe(before.n)
  })

  it('refuses a product save naming an unknown photo or a photo whose file is missing, writing nothing', async () => {
    const product = await completeProduct('media-references')
    const revision = await revisionOf(product.id)
    const receipts = async () => (await one<{ n: number }>('SELECT count(*)::int AS n FROM public.djs_product_operation_receipts WHERE product_id = $1', [product.id])).n
    const receiptsBefore = await receipts()
    const save = async (mediaId: number) => forward('product.saveDraft', {
      productId: product.id, expectedRevision: revision, slug: product.slug, nameFr: 'Bague fictive', descriptionFr: 'Texte fictif.', nameAr: 'خاتم خيالي', descriptionAr: 'نص خيالي.',
      collection: collections[0], scene: scenes[0], priceMinor: 120000, pricingMethod: 'fixed', customPriceMinor: null, customPriceReason: '', currency: 'USD',
      expectedUpdatedAt: null, expectedCalculatedActivation: null, images: [{ media: mediaId, altFr: 'Photo fictive', altAr: 'صورة خيالية' }],
    }, owner)
    expect(await save(2_000_000_000)).toEqual({ kind: 'refused', reason: 'product-photo-unavailable' })
    const fileless = await libraryPhoto()
    rmSync(path.join(media, (await one<{ filename: string }>('SELECT filename FROM public.jewelry_media WHERE id = $1', [fileless])).filename))
    expect(await save(fileless)).toEqual({ kind: 'refused', reason: 'product-photo-unavailable' })
    expect(await revisionOf(product.id)).toBe(revision)
    expect(await receipts()).toBe(receiptsBefore)
  })
})


// The authentication freshness rule on the database's clock, on the V3 path: the djs_v3_manager login, recordApproval
// under the V3 hold, the in-process activation through the reviewed 070 definer.
// - The Manager process's clock is moved with fake Date only (still advancing), never the host's. Sessions are signed in
//   on the real clock and aged on the database's clock by the superuser fixture (this disposable database only).
// - Under a moved clock the approval and the activation take the session already authenticated (recordApproval's user,
//   runV3ProductOperation's session), as the routes hand them over: the cookie's token rule (a token issued
//   more than 5 s in the Manager clock's future is refused) is a separate, unchanged contract, and would refuse a token
//   issued a moment ago by the database while the Manager clock is 10 s behind.
// - The suite runs within one minute and shares the owner's V3 hold limit (300 a minute, DG008, not raised): the block
//   first waits until that minute has room for its writes.
describe('authentication freshness on the database clock (V3)', () => {
  const ageOnDatabaseClock = (sid: string, seconds: number) => admin.query(
    "UPDATE public.users_sessions SET created_at = pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp()) - pg_catalog.make_interval(secs => $2::float8) WHERE id = $1", [sid, seconds])
  async function withManagerClock<T>(shiftMs: number, work: () => Promise<T>): Promise<T> {
    const real = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true, now: real + shiftMs })
    try {
      expect(Math.abs(Date.now() - real - shiftMs), 'the Manager clock is moved').toBeLessThan(1_000)
      return await work()
    } finally {
      vi.useRealTimers()
    }
  }
  /** The approval's answer (not asserted): the binding the page would send, on `approver`'s session. */
  async function approvalStatus(productId: number, approver: OwnerUser): Promise<string> {
    const binding = (await assess(productId)).approval.binding
    if (!binding) throw new Error('not approvable')
    return (await recordApprovalV2(provider, approver, productId, approvalRequestOf(binding))).status
  }
  /** The activation, run in this process as forwardProductOperation runs it, on the already authenticated session. */
  async function activation(productId: number, approvalId: number, activator: OwnerUser): Promise<{ status: number; reason: unknown }> {
    const operation = v3ProductOperation('product.activateCalculatedPrice')!
    const body = JSON.parse(JSON.stringify({ version: 1, operation: 'product.activateCalculatedPrice', ownerId: String(ownerId), operationId: randomUUID(),
      productId, expectedRevision: await revisionOf(productId), activation: await activationRequest(productId, approvalId) })) as Record<string, unknown>
    const answer = await runV3ProductOperation(provider, operation, body, { ownerId, sessionId: activator._sid })
    return { status: answer.status, reason: answer.body.reason }
  }
  const approvalsOf = async (productId: number) => (await one<{ n: number }>('SELECT count(*)::int AS n FROM public.calculated_price_approvals WHERE product_id = $1', [productId])).n
  const liveApprovalOf = async (productId: number) => (await readCalculatedPriceApprovalsEveryEngine(provider, owner.user, productId)).find((each) => each.supersededAt === null)!.id

  beforeAll(async () => {
    // Room in the owner's hold minute for this block's writes (fewer than 100): wait for the window, never raise it.
    for (const deadline = Date.now() + 75_000; ;) {
      const { n } = await one<{ n: number }>("SELECT count(*)::int AS n FROM public.djs_v3_holds WHERE owner_id = $1 AND taken_at > pg_catalog.clock_timestamp() - interval '60 seconds'", [ownerId])
      if (n <= 200) break
      if (Date.now() > deadline) throw new Error(`the owner's hold minute stays full (${n})`)
      await new Promise((resolve) => setTimeout(resolve, 1_000))
    }
  }, 90_000)
  // The fixtures' writes run on a session of their own for each test (the per-session minute, 60 holds, not raised).
  beforeEach(async () => { owner = await signedIn() })

  it('the window on a fixed database time, judged through the djs_v3_manager login: exact boundaries, future, expired, missing, revoked, unknown', async () => {
    const session = await signedIn()
    const sid = session.user._sid
    const at = (await one<{ at: Date }>('SELECT created_at AS at FROM public.users_sessions WHERE id = $1', [sid])).at
    const verdict = async (offsetMs: number, id = sid) => (await databaseSessionFreshness(provider, ownerId, id, new Date(at.getTime() + offsetMs))).fresh
    expect([await verdict(0), await verdict(FRESH_SIGN_IN_MS - 1), await verdict(FRESH_SIGN_IN_MS)], 'signed in then, 4 min 59.999 s, exactly 5 min').toEqual([true, true, true])
    expect([await verdict(FRESH_SIGN_IN_MS + 1), await verdict(-1)], '5 min 0.001 s, and 1 ms before the sign-in').toEqual([false, false])
    await admin.query("UPDATE public.users_sessions SET expires_at = created_at + interval '1 second' WHERE id = $1", [sid])
    expect([await verdict(999), await verdict(1000)], 'expires 1 s after the sign-in: fresh 1 ms before, not at it').toEqual([true, false])
    await admin.query('UPDATE public.users_sessions SET created_at = NULL WHERE id = $1', [sid])
    expect(await verdict(0), 'no sign-in time').toBe(false)
    await admin.query('DELETE FROM public.users_sessions WHERE id = $1', [sid])
    expect(await verdict(0), 'revoked').toBe(false)
    expect(await verdict(0, randomUUID()), 'unknown').toBe(false)
  })

  it('approval and activation do not depend on the Manager clock (correct, 10 s ahead, 10 s behind): fresh on the database clock is accepted', async () => {
    for (const shift of [0, 10_000, -10_000]) {
      const product = await completeProduct(`o5-clock-${shift > 0 ? 'ahead' : shift < 0 ? 'behind' : 'correct'}`)
      await draftAndReviews(product.id)
      // 10 s ahead: a session of 4 min 55 s used to look 5 min 5 s old. 10 s behind: a session just signed in used to
      // look 10 s in the future. Both are fresh on the database's clock.
      const ageSeconds = shift > 0 ? 295 : 0
      const approver = await signedIn()
      const activator = await signedIn()
      await ageOnDatabaseClock(approver.user._sid, ageSeconds)
      await ageOnDatabaseClock(activator.user._sid, ageSeconds)
      const outcome = await withManagerClock(shift, async () => {
        const approvalEarly = await isFreshApprovalSession(provider, approver.user)
        const approval = await approvalStatus(product.id, approver.user)
        const activationEarly = await isFreshApprovalSession(provider, activator.user)
        const activated = await activation(product.id, await liveApprovalOf(product.id), activator.user)
        return { approvalEarly, approval, activationEarly, activation: activated.status }
      })
      expect([shift, outcome]).toEqual([shift, { approvalEarly: true, approval: 'recorded', activationEarly: true, activation: 200 }])
      expect(await activations(product.id)).toBe(1)
    }
  })

  it('a session stale on the database clock is refused even when the Manager clock (10 s behind) says fresh: no approval, no activation', async () => {
    const product = await completeProduct('o5-stale')
    await draftAndReviews(product.id)
    const approvalsBefore = await approvalsOf(product.id)
    // 5 min 5 s on the database clock; the Manager clock 10 s behind used to see 4 min 55 s and record the approval.
    const approver = await signedIn()
    await ageOnDatabaseClock(approver.user._sid, 305)
    const refusedApproval = await withManagerClock(-10_000, async () => ({ early: await isFreshApprovalSession(provider, approver.user), approval: await approvalStatus(product.id, approver.user) }))
    expect(refusedApproval).toEqual({ early: false, approval: 'reauthentication_required' })
    expect(await approvalsOf(product.id), 'no approval recorded').toBe(approvalsBefore)
    // An approval from a fresh session, then an activation attempt from a stale one.
    const approvalId = await approve(product.id, (await signedIn()).user)
    const revision = await revisionOf(product.id)
    const activator = await signedIn()
    await ageOnDatabaseClock(activator.user._sid, 305)
    // The route would stop at its early check; past it, the reviewed definer refuses on the database clock too.
    const refusedActivation = await withManagerClock(-10_000, async () => ({ early: await isFreshApprovalSession(provider, activator.user), activation: await activation(product.id, approvalId, activator.user) }))
    expect(refusedActivation).toEqual({ early: false, activation: { status: expect.any(Number), reason: 'activation-reauthentication-required' } })
    expect(refusedActivation.activation.status).not.toBe(200)
    expect(await activations(product.id), 'no activation recorded').toBe(0)
    expect(await revisionOf(product.id), 'the product is unchanged').toBe(revision)
  })

  it('the protected checks read the session in their own transaction: stale or revoked after the early check is refused, nothing written', async () => {
    const product = await completeProduct('o5-transaction')
    await draftAndReviews(product.id)
    const approvalsBefore = await approvalsOf(product.id)
    const becomesStale = await signedIn()
    expect(await isFreshApprovalSession(provider, becomesStale.user)).toBe(true)
    await ageOnDatabaseClock(becomesStale.user._sid, 301)
    expect(await approvalStatus(product.id, becomesStale.user), 'stale after the early check').toBe('reauthentication_required')
    const revoked = await signedIn()
    expect(await isFreshApprovalSession(provider, revoked.user)).toBe(true)
    await signOut(provider, revoked.token, deps())
    expect(await approvalStatus(product.id, revoked.user), 'revoked after the early check').toBe('reauthentication_required')
    expect(await approvalsOf(product.id), 'no approval recorded').toBe(approvalsBefore)
    const approvalId = await approve(product.id, (await signedIn()).user)
    const revision = await revisionOf(product.id)
    const request = await activationRequest(product.id, approvalId)
    const staleActivator = await signedIn()
    expect(await isFreshApprovalSession(provider, staleActivator.user)).toBe(true)
    await ageOnDatabaseClock(staleActivator.user._sid, 301)
    expect(await forward('product.activateCalculatedPrice', { productId: product.id, expectedRevision: revision, activation: request }, staleActivator)).toEqual({ kind: 'refused', reason: 'activation-reauthentication-required' })
    const revokedActivator = await signedIn()
    expect(await isFreshApprovalSession(provider, revokedActivator.user)).toBe(true)
    await signOut(provider, revokedActivator.token, deps())
    expect((await forward('product.activateCalculatedPrice', { productId: product.id, expectedRevision: revision, activation: request }, revokedActivator)).kind, 'revoked activator').not.toBe('done')
    expect(await activations(product.id), 'no activation recorded').toBe(0)
    expect(await revisionOf(product.id), 'the product is unchanged').toBe(revision)
    // The refusals rolled back: a fresh activator still activates.
    expect((await forward('product.activateCalculatedPrice', { productId: product.id, expectedRevision: revision, activation: request }, await signedIn())).kind).toBe('done')
  })
})
