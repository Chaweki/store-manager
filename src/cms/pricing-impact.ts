import type { ImpactChange } from '../components/manager/pricing/impact-contract'
import type { ManagerLanguage } from '../components/manager/language'
import { affectedApprovals, breaksBinding, referenceStateOf, type ImpactProductInput, type ImpactReferenceRecords, type ImpactResult } from '../server/modules/pricing-reference/impact'
import { readCalculatedPriceActivationsEveryEngine } from './calculated-price-activations'
import { readCalculatedPriceApprovalsEveryEngine } from './calculated-price-approvals'
import { readCalculatedDraftHistoryEveryEngine } from './calculated-price-drafts'
import { readGoldQuoteHistoryV2 } from './gold-quotes'
import type { OwnerSession } from './native-auth'
import { readLatestProductList, readPublishedProductList } from './native-reads'
import { readPricingReferenceHistory } from './pricing-reference-writes'

// The impact read: the approvals a proposed reference change would make
// stale, for the owner the session authenticated. Read only, built ONLY from the existing owner readers (no new SQL,
// grant or profile; the dashboard's signals are the precedent: src/lib/manager-dashboard-signals.ts, products in
// batches of CALCULATED_BATCH through the per-product readers):
//
// | Read (existing reader)                                                    | When                          | Statements |
// |---------------------------------------------------------------------------|-------------------------------|------------|
// | `readLatestProductList` (French, by id): the products and their names       | always                        | 1          |
// | `readLatestProductList` (Arabic, by id): Arabic names, French as fallback   | `lang=ar` only                | 1          |
// | `readPublishedProductList` (French): which activation each main row sells   | always                        | 1          |
// | the reference the change names: `readGoldQuoteHistoryV2` (quote),           | always, one of the four       | 1          |
// |   `readPricingReferenceHistory` rates (rate), profiles (deactivation),      |                               |            |
// |   store rules (rounding: the revision not superseded)                       |                               |            |
// | `readCalculatedPriceApprovalsEveryEngine`                                   | each product                  | N          |
// | `readCalculatedDraftHistoryEveryEngine` and                                 | each product with a live      | 2 K        |
// |   `readCalculatedPriceActivationsEveryEngine`                               |   approval the change breaks  |            |
//
// So one read costs 3 + N + 2K statements in French (4 + N + 2K in Arabic), N the products of the latest list and K ≤ N
// those holding an approval the change breaks; at most 4 + 3N. Every product is read, whatever its pricing method, not
// only the calculated ones: a product still sold at a fixed or custom price can hold an approved calculated price that
// waits for its activation (its price step links « Préparer un prix calculé
// (brouillon) », ProductPriceStep.tsx), and that approval is « not yet active ». Any reader's failure fails the whole
// read (thrown): the route answers « unavailable » and the dialog keeps its general text; nothing is guessed from a
// partial read.
//
// Cost bound. A page can ask for several reads at once (« Taux de change » asks one per active
// source), and the Manager's pool is small (5 locally; DJS_DATABASE_POOL_MAX may be 2 hosted). So every statement of every
// impact read in this process passes one FIFO limiter of IMPACT_CONCURRENCY: together they never hold more than one
// pool connection, and the Manager's other requests keep the rest. A read whose request is aborted (the dialog closed,
// the page left, the client's time-out) or that already failed stops before its next statement.

/** Products are taken IMPACT_BATCH at a time; their statements still pass the limiter one by one. */
export const IMPACT_BATCH = 4

/** At most this many impact statements run at once in this process, all impact reads together (the cost bound above). */
export const IMPACT_CONCURRENCY = 1

let running = 0
const waiting: (() => void)[] = []

/** One impact read's stop: aborted by its request, or by `fail` at its own first failure. */
interface ReadScope {
  readonly stop: AbortSignal
  readonly fail: () => void
}

/**
 * Runs `read` once the limiter has a slot, unless the scope is stopped first; the slot then passes to the next in line.
 * A failure stops the scope BEFORE the slot passes on, so none of the read's other statements starts after it.
 */
async function limited<R>(scope: ReadScope, read: () => Promise<R>): Promise<R> {
  scope.stop.throwIfAborted()
  if (running < IMPACT_CONCURRENCY) running += 1
  else await new Promise<void>((resolve) => { waiting.push(resolve) })
  try {
    scope.stop.throwIfAborted()
    return await read()
  } catch (error) {
    scope.fail()
    throw error
  } finally {
    const next = waiting.shift()
    if (next) next()
    else running -= 1
  }
}

async function inBatches<T, R>(items: readonly T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  for (let start = 0; start < items.length; start += size) results.push(...await Promise.all(items.slice(start, start + size).map(run)))
  return results
}

/**
 * The current store rules: the one revision not superseded, or null when there is none at all. Revisions with no current
 * one, or two current ones, are an inconsistent history: thrown, as « Arrondi des prix » refuses it (`roundingViewOf`),
 * never read as « no rounding ».
 */
export function currentStoreRules<T extends { readonly supersededAt: string | null }>(revisions: readonly T[]): T | null {
  const current = revisions.filter((revision) => revision.supersededAt === null)
  if (current.length > 1 || (current.length === 0 && revisions.length > 0)) throw new Error('Store rules unreadable')
  return current[0] ?? null
}

/**
 * The rate sources, their entries and the current store rules (the revision not superseded), through the existing owner
 * readers; throws when they disagree, or when revisions exist and none is current (as « Arrondi des prix » refuses it).
 * The calculated-price page and the dashboard read the reference so.
 */
export async function readPricingReference({ db, user }: Pick<OwnerSession, 'db' | 'user'>) {
  const [profiles, rates, rules] = await Promise.all([
    readPricingReferenceHistory(db, user, 'profiles'),
    readPricingReferenceHistory(db, user, 'rates'),
    readPricingReferenceHistory(db, user, 'storeRules'),
  ])
  if (!('profiles' in profiles) || !('rates' in rates) || !('storeRules' in rules)) throw new Error('Pricing reference unavailable')
  return { profiles: profiles.profiles, rates: rates.rates, storeRules: currentStoreRules(rules.storeRules) }
}

/** The reference records the change names, through the existing owner readers. */
async function referenceFor(session: OwnerSession, change: ImpactChange, scope: ReadScope): Promise<ImpactReferenceRecords> {
  const { db, user } = session
  switch (change.kind) {
    case 'quote': return { quotes: await limited(scope, () => readGoldQuoteHistoryV2(db, user)) }
    case 'rate': {
      const history = await limited(scope, () => readPricingReferenceHistory(db, user, 'rates'))
      if (!('rates' in history)) throw new Error('Rates unavailable')
      return { rates: history.rates }
    }
    case 'deactivation': {
      const history = await limited(scope, () => readPricingReferenceHistory(db, user, 'profiles'))
      if (!('profiles' in history)) throw new Error('Profiles unavailable')
      return { profiles: history.profiles }
    }
    case 'rounding': {
      const history = await limited(scope, () => readPricingReferenceHistory(db, user, 'storeRules'))
      if (!('storeRules' in history)) throw new Error('Store rules unavailable')
      return { storeRules: currentStoreRules(history.storeRules) }
    }
  }
}

/** The name the list shows: the language's, else the French, else the stand-in the Manager uses (« Bijou sans nom »). */
function nameOf(french: string | null | undefined, arabic: string | null | undefined): string {
  return arabic?.trim() || french?.trim() || 'Bijou sans nom'
}

/**
 * The products and the reference a read needs, through the existing readers (header): one product list (and the Arabic
 * one for `lang=ar`), the published list, the reference `changes[0]` names (every change of one read names the same
 * kind), each product's approvals, and the drafts and activations of a product only when one of `changes` breaks its
 * live approval. Every statement passes the limiter.
 */
async function impactProducts(session: OwnerSession, changes: readonly ImpactChange[], language: ManagerLanguage, scope: ReadScope) {
  const { db, user } = session
  const [latest, arabic, published, records] = await Promise.all([
    limited(scope, () => readLatestProductList(session, { locale: 'fr', sort: 'id' })),
    language === 'ar' ? limited(scope, () => readLatestProductList(session, { locale: 'ar', sort: 'id' })) : Promise.resolve(null),
    limited(scope, () => readPublishedProductList(session, 'fr')),
    referenceFor(session, changes[0], scope),
  ])
  const reference = referenceStateOf(records)
  const arabicNames = new Map((arabic ?? []).map((product) => [product.id, product.name]))
  const mains = new Map(published.map((product) => [product.id, product]))
  // Every product, whatever its pricing method (header): an approval may wait for the activation that switches it.
  const products = await inBatches(latest, IMPACT_BATCH, async (product): Promise<ImpactProductInput | null> => {
    const approvals = await limited(scope, () => readCalculatedPriceApprovalsEveryEngine(db, user, product.id))
    // Only a live approval a change breaks can be listed: the other products need no further read.
    if (!approvals.some((approval) => approval.supersededAt === null && changes.some((change) => breaksBinding(approval, change, reference)))) return null
    const [drafts, activations] = await Promise.all([
      limited(scope, () => readCalculatedDraftHistoryEveryEngine(db, user, product.id)),
      limited(scope, () => readCalculatedPriceActivationsEveryEngine(db, user, product.id)),
    ])
    const main = mains.get(product.id)
    return {
      productId: product.id, name: nameOf(product.name, language === 'ar' ? arabicNames.get(product.id) : null), drafts, approvals, activations,
      main: main ? { status: main._status, pricingMethod: main.pricingMethod, calculatedActivation: main.calculatedActivation } : null,
    }
  })
  return { reference, products: products.filter((product): product is ImpactProductInput => product !== null) }
}

/** Runs `read` in its own scope: stopped by `signal` (the request's), or by the read's own first failure (header). */
async function inScope<R>(signal: AbortSignal | undefined, read: (scope: ReadScope) => Promise<R>): Promise<R> {
  const failed = new AbortController()
  const scope: ReadScope = { stop: signal ? AbortSignal.any([signal, failed.signal]) : failed.signal, fail: () => failed.abort() }
  try {
    return await read(scope)
  } catch (error) {
    failed.abort()
    throw error
  }
}

/**
 * The approvals `change` would make stale, for the session's owner: sorted, at most IMPACT_LIMIT, and their count.
 * `signal` is the request's: once it is aborted, the read stops before its next statement (header).
 */
export async function loadPricingImpact(session: OwnerSession, change: ImpactChange, language: ManagerLanguage, signal?: AbortSignal): Promise<ImpactResult> {
  return inScope(signal, async (scope) => {
    const { reference, products } = await impactProducts(session, [change], language, scope)
    return affectedApprovals(change, products, reference, language)
  })
}

/**
 * « Utilisée par … » for every active source of « Taux de change » in ONE read: each source's count is exactly the
 * count `loadPricingImpact` gives its deactivation, but the product list, the published list, the profiles and each
 * product's approvals are read once for all the sources, instead of once per source (3 + N + 2K statements for the
 * page, not that many for each source; all of them still pass the limiter one by one). The counts only: the dialog's
 * list (« Désactiver la source ») keeps its own read.
 */
export async function loadDeactivationUsage(session: OwnerSession, profileIds: readonly number[], signal?: AbortSignal): Promise<{ readonly profileId: number; readonly total: number }[]> {
  if (profileIds.length === 0) return []
  const changes: ImpactChange[] = profileIds.map((profileId) => ({ kind: 'deactivation', profileId }))
  return inScope(signal, async (scope) => {
    const { reference, products } = await impactProducts(session, changes, 'fr', scope)
    return profileIds.map((profileId, index) => ({ profileId, total: affectedApprovals(changes[index], products, reference, 'fr').total }))
  })
}
