// The pricing-impact read's core: given a proposed change to the reference data and each product's histories, the
// approvals the change would make stale. Pure: no database, clock or network; the caller (src/cms/pricing-impact.ts)
// reads everything through the existing owner readers.
//
// An approval is listed when all of these hold:
// 1. it is the live approval (not superseded) of its product's current draft, of that draft's engine. The draft chain is
//    judged by the evaluator's own rule (`draftChainOf`); a broken chain lists nothing, as its approval is not valid.
//    A live approval of an older draft revision is already stale (`draft_replaced`): it cannot « become » stale;
// 2. it is not yet active (« the approvals that are not yet active »): no activation of this approval exists, whether
//    its price is already on sale or only activated into the draft (the row says « pas encore actif »). As a second
//    guard, an approval the published main row sells is never listed either (the rule of
//    `assessCalculatedPriceActivation`, src/components/manager/calculated-price-activation-state.ts). A price on sale
//    never changes; an activated price is re-checked at publication, which the product page's stale states show;
// 3. the change breaks the binding it names, by the evaluator's own predicates (readiness-v2.ts, the multi-currency
//    migration's `v2Checks`):
//    - `quote` (karat, currency): engine v2, the bound quote is the active quote of that karat and currency, as bound
//      (`quoteHolds`); engine v1 only when the currency is USD, bound to the active USD quote of that karat, as bound;
//    - `rate` (profile, base, quote): engine v2 converted, bound to that profile and pair, the bound entry still its
//      profile's active entry for the pair (`rateHolds`);
//    - `deactivation` (profile): engine v2 converted, bound to that profile, still active as bound (`profileHolds`);
//    - `rounding` (currency, k): engine v2 selling in that currency, the bound k still the store's current k
//      (`roundingHolds`) and different from the proposed k (only the selling currency's k counts).
// Engine v1 binds neither a rate, a source nor a rounding step: only a USD quote change reaches its approvals.
// The result is sorted by product name (the language's collation), then approval number, and capped at IMPACT_LIMIT.

import { IMPACT_LIMIT, type ImpactChange, type ImpactItem, type ImpactResult } from '../../../components/manager/pricing/impact-contract'
import type { ManagerLanguage } from '../../../components/manager/language'
import { LEGACY_GOLD_QUOTE_CURRENCY, type GoldQuoteRecordV2 } from '../../../domain/gold-quote-v2'
import {
  isEngineV2Record,
  type CalculatedDraftHistoryEntry,
  type CalculatedPriceActivationEntry,
  type CalculatedPriceApprovalEntry,
} from '../calculated-prices/any-engine'
import {
  currentIncrement,
  draftChainOf,
  profileHolds,
  quoteHolds,
  rateHolds,
  roundingHolds,
  type ReferenceStateV2,
} from '../calculated-prices/readiness-v2'
import type { ExchangeRateRecord } from './exchange-rates'
import type { RateProfileRecord } from './profiles'
import type { StoreRulesRevisionRecord } from './store-rules'

export type { ImpactChange, ImpactItem, ImpactResult }

// ---- The reference state, from the owner readers' records ----------------------------------------

/** The reference records the change needs; a part the change does not use may be left out. */
export interface ImpactReferenceRecords {
  /** Every gold quote, both forms (`readGoldQuoteHistoryV2`): a legacy row is USD. */
  readonly quotes?: readonly GoldQuoteRecordV2[]
  readonly profiles?: readonly RateProfileRecord[]
  readonly rates?: readonly ExchangeRateRecord[]
  /** The current store-rules revision; null when none exists (k = 1 everywhere). */
  readonly storeRules?: StoreRulesRevisionRecord | null
}

/** The evaluator's reference state (readiness-v2.ts) from the readers' records, as the multi-currency migration's guards read the same rows. */
export function referenceStateOf(records: ImpactReferenceRecords): ReferenceStateV2 {
  const rules = records.storeRules ?? null
  return {
    storeCurrency: null,
    storeRules: rules === null ? null : { id: rules.id, revision: rules.revision, increments: rules.increments },
    quotes: (records.quotes ?? []).map((quote) => ({
      id: quote.id, karat: quote.karat, currency: quote.currency, revision: quote.revision, amountPerGram: quote.amountPerGram, superseded: quote.supersededAt !== null,
    })),
    profiles: (records.profiles ?? []).map((profile) => ({ id: profile.id, kind: profile.kind, label: profile.label, deactivated: profile.deactivation !== null })),
    rates: (records.rates ?? []).map((rate) => ({
      id: rate.id, profileId: rate.profileId, base: rate.base, quote: rate.quote, rate: rate.rate, revision: rate.revision, superseded: rate.supersededAt !== null,
    })),
  }
}

// ---- One approval against the change ---------------------------------------------------------------

/** True when saving `change` would break the binding of `approval` that it names (rule 3 of the header). */
export function breaksBinding(approval: CalculatedPriceApprovalEntry, change: ImpactChange, reference: ReferenceStateV2): boolean {
  if (!isEngineV2Record(approval)) {
    if (change.kind !== 'quote' || change.currency !== LEGACY_GOLD_QUOTE_CURRENCY || approval.quote.karat !== change.karat) return false
    // Engine v1's binding is the USD quote: the bound quote must be that karat's active USD quote, exactly as bound.
    const bound = approval.quote
    const quote = reference.quotes.find((each) => each.id === bound.quoteId)
    return quote !== undefined && !quote.superseded && quote.currency === LEGACY_GOLD_QUOTE_CURRENCY && quote.karat === bound.karat
      && quote.revision === bound.revision && quote.amountPerGram === bound.usdPerGram
  }
  const { bindings, sellingCurrency, mode } = approval
  switch (change.kind) {
    case 'quote':
      return bindings.quote.karat === change.karat && bindings.quote.currency === change.currency && quoteHolds(bindings, sellingCurrency, mode, reference)
    case 'rate':
      return mode === 'converted' && bindings.profile?.profileId === change.profileId && bindings.rateEntry?.base === change.base
        && bindings.rateEntry.quote === change.quote && rateHolds(bindings, sellingCurrency, reference)
    case 'deactivation':
      return mode === 'converted' && bindings.profile?.profileId === change.profileId && profileHolds(bindings, reference)
    case 'rounding':
      return sellingCurrency === change.currency && roundingHolds(bindings, sellingCurrency, reference) && currentIncrement(reference.storeRules, sellingCurrency) !== change.increment
  }
}

// ---- One product -----------------------------------------------------------------------------------

/** The published main row's pricing facts, as the product readers return them (unknown types: checked here). */
export interface MainPricing {
  readonly status: unknown
  readonly pricingMethod: unknown
  readonly calculatedActivation: unknown
}

export interface ImpactProductInput {
  readonly productId: number
  /** The name to show, as entered: the caller's choice of language and fallback. */
  readonly name: string
  readonly drafts: readonly CalculatedDraftHistoryEntry[]
  readonly approvals: readonly CalculatedPriceApprovalEntry[]
  readonly activations: readonly CalculatedPriceActivationEntry[]
  /** The published main row, or null when the product has none. */
  readonly main: MainPricing | null
}

function idOf(value: unknown): number | null {
  const id = value && typeof value === 'object' ? (value as { id?: unknown }).id : value
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null
}

/** The approval whose activation the published main row sells, or null (calculated-price-activation-state.ts, `mainId`). */
export function onSaleApprovalId(main: MainPricing | null, activations: readonly CalculatedPriceActivationEntry[]): number | null {
  const activationId = main?.status === 'published' && main.pricingMethod === 'calculated' ? idOf(main.calculatedActivation) : null
  if (activationId === null) return null
  return activations.find((activation) => activation.id === activationId)?.approvalId ?? null
}

/** Rule 1: the live approval of the product's current draft, of the draft's engine; null when there is none. */
export function currentLiveApproval(product: Pick<ImpactProductInput, 'productId' | 'drafts' | 'approvals'>): CalculatedPriceApprovalEntry | null {
  const chain = draftChainOf(product.drafts, product.productId)
  const current = chain && chain.length ? chain[chain.length - 1] : null
  if (current === null) return null
  const live = product.approvals.filter((approval) => approval.productId === product.productId && approval.draftId === current.id && approval.supersededAt === null)
  if (live.length !== 1 || isEngineV2Record(live[0]) !== isEngineV2Record(current)) return null
  return live[0]
}

function itemOf(product: ImpactProductInput, approval: CalculatedPriceApprovalEntry): ImpactItem {
  const amountMinor = Number(approval.approved.grossMinor)
  // The registry's ceiling is Number.MAX_SAFE_INTEGER: a stored amount always fits; anything else fails closed.
  if (!/^(0|[1-9][0-9]*)$/.test(approval.approved.grossMinor) || !Number.isSafeInteger(amountMinor)) throw new RangeError('Approved amount out of range')
  return { productId: product.productId, name: product.name, approvalId: approval.id, amountMinor, currency: isEngineV2Record(approval) ? approval.sellingCurrency : LEGACY_GOLD_QUOTE_CURRENCY }
}

// ---- Every product -----------------------------------------------------------------------------------

/** The approvals `change` would make stale (the header's three rules), sorted, the first IMPACT_LIMIT, and their count. */
export function affectedApprovals(change: ImpactChange, products: readonly ImpactProductInput[], reference: ReferenceStateV2, language: ManagerLanguage): ImpactResult {
  const items: ImpactItem[] = []
  for (const product of products) {
    const approval = currentLiveApproval(product)
    if (approval === null || approval.id === onSaleApprovalId(product.main, product.activations) || !breaksBinding(approval, change, reference)) continue
    if (product.activations.some((activation) => activation.approvalId === approval.id)) continue
    items.push(itemOf(product, approval))
  }
  const collator = new Intl.Collator(language === 'ar' ? 'ar' : 'fr')
  items.sort((a, b) => collator.compare(a.name, b.name) || a.approvalId - b.approvalId)
  return { total: items.length, items: items.slice(0, IMPACT_LIMIT) }
}
