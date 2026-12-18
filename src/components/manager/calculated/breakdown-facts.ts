// What the breakdown of an engine v2 calculation shows (DraftBreakdown.tsx), from a saved draft
// or from the editor's live preview. Pure, and outside the client module so that the server-rendered readiness section
// can call it.

import type { CalculatedDraftEvidenceV2, CalculatedDraftPreviewV2 } from '@/domain/calculated-price-draft-v2'
import type { RegistryCurrency } from '@/domain/currency-registry'
import type { CalculatedDraftRecordV2 } from '@/server/modules/calculated-prices/any-engine'
import type { CalculatedDraftInputsV2 } from '@/server/modules/calculated-prices/draft-request-v2'

export interface BreakdownFacts {
  readonly currency: RegistryCurrency
  readonly inputs: CalculatedDraftInputsV2
  readonly quote: { readonly amountPerGram: string; readonly currency: RegistryCurrency }
  readonly rate: { readonly id: number; readonly rate: string; readonly base: RegistryCurrency; readonly quote: RegistryCurrency } | null
  readonly increment: number
  readonly evidence: CalculatedDraftEvidenceV2
  readonly result: CalculatedDraftPreviewV2
}

export function breakdownOfDraft(draft: CalculatedDraftRecordV2): BreakdownFacts {
  const { quote, rateEntry, storeRules } = draft.bindings
  return {
    currency: draft.sellingCurrency, inputs: draft.inputs, evidence: draft.evidence, result: draft.result, increment: storeRules.increment,
    quote: { amountPerGram: quote.amountPerGram, currency: quote.currency },
    rate: rateEntry ? { id: rateEntry.rateEntryId, rate: rateEntry.rate, base: rateEntry.base, quote: rateEntry.quote } : null,
  }
}
