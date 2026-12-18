// Why an engine v2 approval is no longer valid, and the way back (StaleApprovalNotice.tsx).
//
// The reasons are the evaluator's own (readiness-v2.ts `assessAnyEngineReadiness`, the same list as the server's
// verdict); this module only gathers, for each reason the notice explains, the facts it names: what the
// approved calculation used, what is current now, and the price a new draft would have with today's quote, rate and
// rounding (« Indicatif »: engine v2 on the stored inputs with today's bindings, computed for comparison only, never
// stored, never sent; nothing is chosen for the retailer, whose new draft starts in the editor). Nothing here changes a
// price: the price on sale, the approval and the draft all stay in place (« Ce qui reste en place »).
// Pure: no React, no clock, no network.

import type { ApprovalStaleReasonV2 } from '../calculated-price-approval-contract-v2'
import { evidenceOfV2, type CalculatedDraftEvidenceV2 } from '@/domain/calculated-price-draft-v2'
import { calculatePriceV2 } from '@/domain/calculated-pricing-v2'
import type { RegistryCurrency } from '@/domain/currency-registry'
import type { CalculatedDraftRecordV2 } from '@/server/modules/calculated-prices/any-engine'
import { currentIncrement, engineInputOfV2, type QuoteStateV2, type RateEntryStateV2, type ReferenceStateV2 } from '@/server/modules/calculated-prices/readiness-v2'

/** The reasons the notice explains on their own, in the notice's order; the others are listed in words. */
export const GUIDED_STALE_REASONS = Object.freeze(['rate_changed', 'profile_changed', 'store_rounding_changed', 'quote_changed', 'engine_changed'] as const)
export type GuidedStaleReason = (typeof GUIDED_STALE_REASONS)[number]

export type StaleFacts =
  | { readonly reason: 'rate_changed'; readonly profileLabel: string; readonly bound: { readonly id: number; readonly rate: string; readonly base: RegistryCurrency; readonly quote: RegistryCurrency }; readonly current: RateEntryStateV2 | null }
  | { readonly reason: 'profile_changed'; readonly profile: { readonly id: number; readonly label: string; readonly kind: string }; readonly deactivated: boolean }
  | { readonly reason: 'store_rounding_changed'; readonly currency: RegistryCurrency; readonly bound: number; readonly current: number }
  | { readonly reason: 'quote_changed'; readonly bound: { readonly id: number; readonly karat: number; readonly currency: RegistryCurrency; readonly amountPerGram: string }; readonly current: QuoteStateV2 | null }
  | { readonly reason: 'engine_changed' }

export interface StaleRecovery {
  /** The first guided reason: the notice explains it; every reason stays listed. */
  readonly lead: StaleFacts | null
  /** Every guided reason the approval has, in the catalogue's order. */
  readonly guided: readonly StaleFacts[]
  /** The other reasons (engine v1's), named in words only. */
  readonly others: readonly ApprovalStaleReasonV2[]
  /** The approved gross, and the indicative gross with today's quote, rate and rounding, when a new draft could have one. */
  readonly approvedGrossMinor: string
  /** With its exact terms, for the table by element (« Élément · Approuvé · Nouveau »). */
  readonly preview: { readonly grossMinor: string; readonly quote: QuoteStateV2; readonly rate: RateEntryStateV2 | null; readonly increment: number; readonly evidence: CalculatedDraftEvidenceV2 } | null
}

/** The active quote of the bound quote's chain (same karat and currency). */
export function currentQuoteOf(draft: CalculatedDraftRecordV2, reference: ReferenceStateV2): QuoteStateV2 | null {
  const bound = draft.bindings.quote
  return reference.quotes.find((quote) => !quote.superseded && quote.karat === bound.karat && quote.currency === bound.currency) ?? null
}

/** The bound source's active entry for the bound pair, while the source is active. */
export function currentRateOf(draft: CalculatedDraftRecordV2, reference: ReferenceStateV2): RateEntryStateV2 | null {
  const { profile, rateEntry } = draft.bindings
  if (profile === null || rateEntry === null) return null
  return reference.rates.find((rate) => !rate.superseded && rate.profileId === profile.profileId && rate.base === rateEntry.base && rate.quote === rateEntry.quote) ?? null
}

function profileActive(draft: CalculatedDraftRecordV2, reference: ReferenceStateV2): boolean {
  const bound = draft.bindings.profile
  if (bound === null) return true
  const profile = reference.profiles.find((each) => each.id === bound.profileId)
  return profile !== undefined && !profile.deactivated
}

/**
 * Engine v2 on the draft's stored inputs with today's quote of the same chain, today's entry of the same source and
 * pair, and today's step for the selling currency. Null when one of them is missing (no active quote, a deactivated
 * source, no active entry) or the engine refuses: then a new draft needs the retailer's own choice.
 */
export function previewWithCurrentBasis(draft: CalculatedDraftRecordV2, reference: ReferenceStateV2): StaleRecovery['preview'] {
  const quote = currentQuoteOf(draft, reference)
  if (!quote || reference.storeCurrency !== draft.sellingCurrency) return null
  const converted = draft.mode === 'converted'
  const rate = converted ? currentRateOf(draft, reference) : null
  if (converted && (!rate || !profileActive(draft, reference))) return null
  const increment = currentIncrement(reference.storeRules, draft.sellingCurrency)
  const input = engineInputOfV2(draft)
  const goldQuote = { karat: quote.karat, currency: quote.currency, amountPerGram: quote.amountPerGram }
  try {
    const result = calculatePriceV2({
      ...input,
      gold: rate ? { mode: 'converted', quote: goldQuote, rate: { base: rate.base, quote: rate.quote, rate: rate.rate } } : { mode: 'direct', quote: goldQuote },
      increment,
    })
    return result.ok ? { grossMinor: result.value.grossMinor.toString(), quote, rate, increment, evidence: evidenceOfV2(result.value) } : null
  } catch {
    return null
  }
}

/** The facts of each stale reason of the current draft's live approval. */
export function staleRecoveryOf(draft: CalculatedDraftRecordV2, reasons: readonly ApprovalStaleReasonV2[], approvedGrossMinor: string, reference: ReferenceStateV2): StaleRecovery {
  const facts = (reason: GuidedStaleReason): StaleFacts | null => {
    const { quote, profile, rateEntry, storeRules } = draft.bindings
    switch (reason) {
      case 'rate_changed':
        if (!profile || !rateEntry) return null
        return { reason, profileLabel: profile.label, bound: { id: rateEntry.rateEntryId, rate: rateEntry.rate, base: rateEntry.base, quote: rateEntry.quote }, current: currentRateOf(draft, reference) }
      case 'profile_changed': {
        if (!profile) return null
        const now = reference.profiles.find((each) => each.id === profile.profileId)
        return { reason, profile: { id: profile.profileId, label: profile.label, kind: profile.kind }, deactivated: now === undefined || now.deactivated }
      }
      case 'store_rounding_changed':
        return { reason, currency: draft.sellingCurrency, bound: storeRules.increment, current: currentIncrement(reference.storeRules, draft.sellingCurrency) }
      case 'quote_changed':
        return { reason, bound: { id: quote.quoteId, karat: quote.karat, currency: quote.currency, amountPerGram: quote.amountPerGram }, current: currentQuoteOf(draft, reference) }
      case 'engine_changed':
        return { reason }
    }
  }
  const guided = GUIDED_STALE_REASONS.filter((reason) => reasons.includes(reason)).map(facts).filter((each): each is StaleFacts => each !== null)
  const others = reasons.filter((reason) => !(GUIDED_STALE_REASONS as readonly string[]).includes(reason))
  return { lead: guided[0] ?? null, guided, others, approvedGrossMinor, preview: previewWithCurrentBasis(draft, reference) }
}
