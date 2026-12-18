import { readCalculatedPriceActivationsEveryEngine } from '@/cms/calculated-price-activations'
import { readCalculatedPriceApprovalsEveryEngine } from '@/cms/calculated-price-approvals'
import { calculationDigest, readCalculatedDraftHistoryEveryEngine } from '@/cms/calculated-price-drafts'
import { readBasisAcknowledgementsEveryEngine, readOverlapReviews } from '@/cms/calculated-price-reviews'
import { readGoldQuoteHistoryV2 } from '@/cms/gold-quotes'
import type { OwnerSession } from '@/cms/native-auth'
import { readMediaLibrary, readProductDraft, readProductPublished, readProductVersions, readStoreCurrency } from '@/cms/native-reads'
import { readPricingReference } from '@/cms/pricing-impact'
import { assessCalculatedPriceActivation, assessCalculatedPriceActivationV2, type ActivationState } from '@/components/manager/calculated-price-activation-state'
import { onSaleApproval, type OnSaleApprovalView } from '@/components/manager/calculated-price-on-sale'
import { assessCalculatedPriceReadiness, engineV1AcceptedForNewApprovals, sellingFactsOf, sellingPriceOf, type ReadinessCheck, type SellingPrice } from '@/components/manager/calculated-price-readiness'
import { legacyQuotesOf, referenceStateOf } from '@/components/manager/calculated/reference-state'
import { goldQuoteGroupsOf } from '@/components/manager/gold/gold-chains'
import { quoteAgeLabel } from '@/components/manager/gold-quote-view'
import type { RegistryCurrency } from '@/domain/currency-registry'
import type { Karat } from '@/domain/gold-quote'
import { goldQuoteFreshness, type GoldQuoteRecordV2 } from '@/domain/gold-quote-v2'
import { loadCollectionsNative } from '@/lib/manager-collections'
import { isEngineV2Record } from '@/server/modules/calculated-prices/any-engine'
import { assessAnyEngineReadiness, holdsEngineV2, type DraftReadinessV2, type ReferenceStateV2 } from '@/server/modules/calculated-prices/readiness-v2'
import { oneEntryPerSave } from './version-save-pairs'

// The dashboard's action signals. Every one comes from a read the Manager already runs as the signed-in owner on
// another page; nothing here writes, and no read, SQL or grant is new. Each signal loads on its own: one that fails
// shows as unavailable without hiding the others.
//
// The gold rates and the calculated prices read what the calculated-price page reads, with the any-engine readers,
// and judge each product with the page's own evaluator: a history holding an engine v2 record by
// `assessAnyEngineReadiness` against the pricing reference, a history of engine v1 records only by engine v1's
// evaluator on the USD quotes. One product's failure shows on that product only. Still no new read, SQL, grant or
// write.

/** A signal that loaded, or one that could not be read (shown as unavailable, never as zero). */
export type Signal<T> = { readonly ok: true; readonly value: T } | { readonly ok: false }

/** What the dashboard knows of each product from its list read: enough to choose and name the products below. */
export type DashboardProduct = { readonly id: number; readonly name: string; readonly pricingMethod: unknown }

async function signal<T>(name: string, read: () => Promise<T>): Promise<Signal<T>> {
  try {
    return { ok: true, value: await read() }
  } catch (error) {
    console.error(`Manager dashboard ${name} failed:`, error instanceof Error ? error.name : 'Unknown error')
    return { ok: false }
  }
}

/** A read shared by every product of one dashboard load: run at the first product that needs it, then reused. */
function once<T>(read: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null
  return () => (pending ??= read())
}

/**
 * An active gold rate older than seven days (in any currency): a warning to check, which never
 * blocks anything. One per (karat, currency) chain, in the order of « Cours de l’or »; the screen names its currency.
 */
export type StaleGoldRate = { readonly karat: Karat; readonly currency: RegistryCurrency; readonly age: string }

function staleGoldRates(records: readonly GoldQuoteRecordV2[], now: Date): StaleGoldRate[] {
  // The page's own chains, checked by analyzeGoldQuoteHistoryV2: a broken history is unreadable, never guessed.
  const groups = goldQuoteGroupsOf(records)
  if (!groups) throw new Error('Gold quote history unreadable')
  return groups.flatMap((group) => group.chains.flatMap((chain) => {
    const freshness = goldQuoteFreshness(chain.head.createdAt, now.toISOString())
    return freshness?.stale ? [{ karat: chain.karat, currency: chain.currency, age: quoteAgeLabel(freshness.ageDays) }] : []
  }))
}

/**
 * The next step of a calculated price, read from the same assessments as the calculated-price page:
 * - review: the only open points are overlap reviews or the below-basis acknowledgement, which the owner records;
 * - approval: everything is satisfied or recorded, and no valid approval exists (the approval of the price on sale,
 *   stale only through its own publication, is not missing: `onSaleApproval`, as on the calculated-price page);
 * - activation: approved, and the price can be activated in the draft;
 * - publication: activated in the draft, waiting for « Publier »;
 * - blocked: anything else that prevents approval (a replaced rate, another currency, a calculation the server does not
 *   reproduce, an outdated acknowledgement…), or an activation whose approval no longer holds;
 * - unavailable: this product's reads or assessment failed; the others still show.
 */
export type CalculatedStep = 'review' | 'approval' | 'activation' | 'publication' | 'blocked' | 'unavailable'
export type CalculatedPriceTask = { readonly id: number; readonly name: string; readonly step: CalculatedStep }

/** Engine v1: checks whose block is an owner action recorded on the calculated-price page, not a fault. */
function awaitsOwnerReview(check: ReadinessCheck): boolean {
  return (check.id === 'making_overlap' && check.reason === 'pending') || (check.id === 'valuation_basis' && check.outcome === 'owner_decision')
}

/**
 * Engine v2, by engine v1's rule: an overlap review still open on a calculation the server reproduced (engine v1's
 * « pending »), or the below-basis acknowledgement to record.
 */
function awaitsOwnerReviewV2(current: DraftReadinessV2, check: DraftReadinessV2['checks'][number]): boolean {
  return (check.id === 'making_overlap' && current.verified) || (check.id === 'valuation_basis' && check.outcome === 'owner_decision')
}

/**
 * The approval of the activation the latest version names, read as `activationStateOf` reads it (a calculated latest
 * version, the activation's id as stored); null when it names none.
 */
function latestActivationApproval(latest: { readonly pricingMethod: unknown; readonly calculatedActivation: unknown }, activations: readonly { readonly id: number; readonly approvalId: number }[]): number | null {
  if (latest.pricingMethod !== 'calculated') return null
  const value = latest.calculatedActivation
  const id = value && typeof value === 'object' ? (value as { id?: unknown }).id : value
  return activations.find((activation) => activation.id === id)?.approvalId ?? null
}

/**
 * Once nothing blocks, either engine: approval, then activation, then publication (`onSaleApproval` for the price on
 * sale). Re-pricing a price on sale, the latest version already holds an activation of the live approval while the main
 * row still sells the previous one (the page: « une autre version du prix attend la publication »): publication.
 * The latest version may hold an activation of an approval since replaced (its publication is refused) while
 * the new approval holds and can be activated (a target): activating it writes the next version, so the step is
 * activation, as the page offers. Without a target, the refusal blocks.
 */
function stepAfterChecks(approval: OnSaleApprovalView & { readonly state: string }, activation: { readonly state: ActivationState; readonly target: unknown }, latestApprovalId: number | null): CalculatedStep | null {
  if (approval.state !== 'approved') return onSaleApproval(approval, activation) ? null : 'approval'
  if (activation.state.kind === 'draft_refused') return activation.target ? 'activation' : 'blocked'
  if (activation.state.kind === 'draft') return 'publication'
  if (activation.state.kind === 'on_sale' && activation.state.pending && latestApprovalId !== null && latestApprovalId === approval.live?.id) return 'publication'
  return activation.target ? 'activation' : null
}

/** What every product's assessment shares, read once per dashboard load. */
type SharedPricing = {
  /** Every currency's gold quotes (`readGoldQuoteHistoryV2`); engine v1 reads the USD legacy ones only. */
  readonly quotes: readonly GoldQuoteRecordV2[]
  readonly storeCurrency: () => Promise<string>
  /** The pricing reference engine v2 judges by: read only when a product holds an engine v2 record. */
  readonly reference: () => Promise<ReferenceStateV2>
}

async function calculatedPriceStep(session: OwnerSession, product: DashboardProduct, shared: SharedPricing): Promise<CalculatedStep | null> {
  const { db, user } = session
  const drafts = await readCalculatedDraftHistoryEveryEngine(db, user, product.id)
  if (!drafts.length) return null
  const [latest, live, reviews, acknowledgements, approvals, activations] = await Promise.all([
    readProductDraft(session, product.id, 'fr'),
    readProductPublished(session, product.id, 'fr'),
    readOverlapReviews(db, user, product.id),
    readBasisAcknowledgementsEveryEngine(db, user, product.id),
    readCalculatedPriceApprovalsEveryEngine(db, user, product.id),
    readCalculatedPriceActivationsEveryEngine(db, user, product.id),
  ])
  if (!latest) return null
  // A product still sold at a fixed or custom price shows its FIRST calculated price only: once a calculated price of it
  // was activated, its pricing method left « calculated » on purpose, which the dashboard does not follow.
  if (latest.pricingMethod !== 'calculated' && activations.length) return null
  // As the calculated-price page reads them: the selling price is the published version's.
  const published = live?._status === 'published' ? live : null
  const sellingFacts = sellingFactsOf(live ? { status: live._status, pricingMethod: live.pricingMethod, priceMinor: live.priceMinor, customPriceMinor: live.customPriceMinor, calculatedPriceMinor: live.calculatedPriceMinor, currency: live.currency } : null)
  const selling: SellingPrice = !published ? { state: 'unpublished' } : sellingPriceOf(sellingFacts, published.customPriceReason, published.calculatedActivation)
  const versions = {
    latest: { pricingMethod: latest.pricingMethod, calculatedPriceMinor: latest.calculatedPriceMinor, calculatedActivation: latest.calculatedActivation, updatedAt: latest.updatedAt },
    main: live ? { status: live._status, pricingMethod: live.pricingMethod, calculatedPriceMinor: live.calculatedPriceMinor, calculatedActivation: live.calculatedActivation } : null,
    sellingFacts, activations,
  }
  const latestApprovalId = latestActivationApproval(latest, activations)

  if (holdsEngineV2({ drafts, acknowledgements, approvals })) {
    // The any-engine evaluator, against the reference the server's verdict judges by.
    const readiness = assessAnyEngineReadiness({ productId: product.id, drafts, reviews, acknowledgements, approvals, reference: await shared.reference(), selling, sellingFacts, digest: calculationDigest })
    if (readiness.kind === 'none') return null
    if (readiness.kind === 'unverifiable') return 'blocked'
    const current = readiness.current
    const blocking = current.checks.filter((check) => check.outcome === 'blocked' || check.outcome === 'owner_decision')
    if (blocking.length) return blocking.every((check) => awaitsOwnerReviewV2(current, check)) ? 'review' : 'blocked'
    return stepAfterChecks(current.approval, assessCalculatedPriceActivationV2({ readiness: current, ...versions }), latestApprovalId)
  }

  // Engine v1 records only: engine v1's evaluator, unchanged, on the USD quotes (a stated quote is never read as USD).
  const storeCurrency = await shared.storeCurrency()
  const readiness = assessCalculatedPriceReadiness({
    productId: product.id, drafts: drafts.flatMap((each) => isEngineV2Record(each) ? [] : [each]), quotes: legacyQuotesOf(shared.quotes), storeCurrency, selling, reviews,
    acknowledgements: acknowledgements.flatMap((each) => isEngineV2Record(each) ? [] : [each]), approvals: approvals.flatMap((each) => isEngineV2Record(each) ? [] : [each]),
    sellingFacts, digest: calculationDigest,
  })
  if (readiness.kind === 'none') return null
  if (readiness.kind === 'unverifiable') return 'blocked'
  const current = readiness.current
  const blocking = current.checks.filter((check) => check.outcome === 'blocked' || (check.outcome === 'owner_decision' && check.id !== 'tax_confirmation'))
  if (blocking.length) return blocking.every(awaitsOwnerReview) ? 'review' : 'blocked'
  const activation = assessCalculatedPriceActivation({ readiness: current, ...versions, storeCurrency })
  // As the page applies it: when engine v1 no longer receives new approvals, nothing of it can be
  // approved or activated (unreachable while both engines are accepted); only the price already on sale asks nothing.
  if (!engineV1AcceptedForNewApprovals()) return onSaleApproval(current.approval, activation) ? null : 'blocked'
  return stepAfterChecks(current.approval, activation, latestApprovalId)
}

/** A photo no piece uses: never attached (« Non attachée ») or removed from every piece (« Retirée »). */
export type UnusedPhoto = { readonly id: number; readonly filename: string; readonly state: 'unattached' | 'removed' }

/** A collection with no published piece. */
export type QuietCollection = { readonly id: number; readonly name: string }

/**
 * One saved version of a product, as the versions record it: its time and the status it was saved with. A
 * publication saves a published version; a draft save, a hide and a restore save draft versions, which this feed
 * does not tell apart (no event is inferred).
 */
export type VersionActivity = { readonly productId: number; readonly name: string; readonly versionId: number; readonly at: string; readonly published: boolean }

/** At most this many products' calculated-price reads (seven each) run at once, whatever the catalogue's size. */
export const CALCULATED_BATCH = 4

async function inBatches<T, R>(items: readonly T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  for (let start = 0; start < items.length; start += size) results.push(...await Promise.all(items.slice(start, start + size).map(run)))
  return results
}

/**
 * Every listed product's next calculated-price step: the products whose pricing method is « calculated », and a
 * product still sold at a fixed or custom price that prepares its first calculated price. A product whose reads fail
 * shows as « unavailable »; the signal itself is unavailable only when every product failed.
 */
async function calculatedPriceTasks(session: OwnerSession, products: readonly DashboardProduct[], quotes: readonly GoldQuoteRecordV2[]): Promise<CalculatedPriceTask[]> {
  const storeCurrency = once(async () => String((await readStoreCurrency(session)).currency))
  const reference = once(async () => referenceStateOf({ storeCurrency: await storeCurrency(), quotes, ...await readPricingReference(session) }))
  const shared: SharedPricing = { quotes, storeCurrency, reference }
  const results = await inBatches(products, CALCULATED_BATCH, (product) => signal('calculated price of one product', () => calculatedPriceStep(session, product, shared)))
  if (results.length && results.every((result) => !result.ok)) throw new Error('Calculated prices unavailable')
  return products.flatMap((product, index) => {
    const result = results[index]
    const step = result.ok ? result.value : 'unavailable'
    return step ? [{ id: product.id, name: product.name, step }] : []
  })
}

/** How many entries the feed shows, and so how many products and versions of each it reads. */
export const ACTIVITY_LIMIT = 8

/**
 * The store's newest saved versions, from the existing per-product versions read (the history page's). The newest
 * versions belong to the most recently changed products, which lead the product list (it is ordered by each product's
 * latest version), so reading ACTIVITY_LIMIT versions of each of the first ACTIVITY_LIMIT products and merging them
 * gives the store's newest ACTIVITY_LIMIT. Entries are ordered and dated by the version's own `updatedAt`, the key that
 * orders the product list (`version_updated_at`), so the two orders agree.
 */
async function versionActivity(session: OwnerSession, products: readonly DashboardProduct[]): Promise<VersionActivity[]> {
  const recent = products.slice(0, ACTIVITY_LIMIT)
  // One entry per draft save (src/lib/version-save-pairs.ts), so twice the rows are read to fill the feed.
  const pages = await Promise.all(recent.map((product) => readProductVersions(session, product.id, { limit: 2 * ACTIVITY_LIMIT, page: 1 })))
  return pages
    .flatMap((page, index) => oneEntryPerSave(page.docs).map((entry) => ({ productId: recent[index].id, name: recent[index].name, versionId: entry.id, at: entry.version.updatedAt ?? entry.updatedAt, published: entry.version._status === 'published' })))
    .sort((a, b) => b.at.localeCompare(a.at) || b.versionId - a.versionId)
    .slice(0, ACTIVITY_LIMIT)
}

export type DashboardSignals = {
  readonly gold: Signal<StaleGoldRate[]>
  readonly calculated: Signal<CalculatedPriceTask[]>
  readonly photos: Signal<UnusedPhoto[]>
  readonly collections: Signal<QuietCollection[]>
  readonly activity: Signal<VersionActivity[]>
}

/** Every signal but the drafts (src/lib/manager-dashboard.ts), each read on its own. `products`: the product list, newest change first. */
export async function loadDashboardSignals(session: OwnerSession, products: readonly DashboardProduct[], now: Date): Promise<DashboardSignals> {
  const quotes = signal('gold quotes', () => readGoldQuoteHistoryV2(session.db, session.user))
  const [gold, calculated, photos, collections, activity] = await Promise.all([
    signal('gold rates', async () => {
      const read = await quotes
      if (!read.ok) throw new Error('Gold quotes unavailable')
      return staleGoldRates(read.value, now)
    }),
    signal('calculated prices', async () => {
      const read = await quotes
      if (!read.ok) throw new Error('Gold quotes unavailable')
      return calculatedPriceTasks(session, products, read.value)
    }),
    signal('photos', async () => (await readMediaLibrary(session, now))
      .filter((photo): photo is typeof photo & { state: 'unattached' | 'removed' } => photo.state === 'unattached' || photo.state === 'removed')
      .map((photo) => ({ id: photo.id, filename: photo.filename, state: photo.state }))),
    signal('collections', async () => (await loadCollectionsNative(session)).collections
      .filter((collection) => collection.publishedCount === 0)
      .map((collection) => ({ id: collection.id, name: collection.nameFr }))),
    signal('activity', () => versionActivity(session, products)),
  ])
  return { gold, calculated, photos, collections, activity }
}
