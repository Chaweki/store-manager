// The decisions the owner records on an engine v2 draft: the overlap review keeps its request (the same for
// both engines), the below-basis acknowledgement sends engine v2's request (src/cms/calculated-price-reviews.ts
// `BasisAcknowledgementRequestV2`: the quote's currency and amount by value). Both routes may also refuse with engine
// v2's own reasons (409: the rate, the source, the store's rounding or currency changed under the guard); each is read
// here and named, never shown as an unknown outcome.

import type { BasisAcknowledgementRequestV2 } from '@/cms/calculated-price-reviews'
import type { BasisAcknowledgementRequest, OverlapReviewRequest } from '../calculated-price-review-contract'
import { decisionOutcome, type DecisionOutcome } from '../calculated-price-review-requests'

export const ENGINE_V2_MOVED = Object.freeze(['rate_changed', 'profile_changed', 'store_rounding_changed', 'store_currency'] as const)
export type EngineV2Moved = (typeof ENGINE_V2_MOVED)[number]

export type DecisionOutcomeV2 = DecisionOutcome | { readonly status: EngineV2Moved }

/** In the owner's words: nothing was recorded, and what to do next. */
export const ENGINE_V2_MOVED_TEXT: Readonly<Record<EngineV2Moved, string>> = Object.freeze({
  rate_changed: 'Le taux de change de ce calcul a été remplacé : rien n’a été enregistré. Préparez un nouveau brouillon avec le taux actuel.',
  profile_changed: 'La source de taux de ce calcul a été désactivée ou modifiée : rien n’a été enregistré. Préparez un nouveau brouillon avec une source active.',
  store_rounding_changed: 'L’arrondi des prix de la boutique a changé : rien n’a été enregistré. Préparez un nouveau brouillon avec l’arrondi actuel.',
  store_currency: 'La monnaie de vente de la boutique a changé : rien n’a été enregistré. Préparez un nouveau brouillon dans la monnaie actuelle.',
})

export function isEngineV2Moved(status: string): status is EngineV2Moved {
  return (ENGINE_V2_MOVED as readonly string[]).includes(status)
}

/** Engine v1's reading of the answer, plus engine v2's named refusals. */
export function decisionOutcomeV2(status: number, body: unknown, idField: 'reviewId' | 'acknowledgementId'): DecisionOutcomeV2 {
  const stated = body && typeof body === 'object' ? (body as { status?: unknown }).status : undefined
  if (status === 409 && typeof stated === 'string' && isEngineV2Moved(stated)) return { status: stated }
  return decisionOutcome(status, body, idField)
}

async function post(url: string, body: unknown, idField: 'reviewId' | 'acknowledgementId'): Promise<DecisionOutcomeV2> {
  try {
    const response = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return decisionOutcomeV2(response.status, await response.json().catch(() => null), idField)
  } catch {
    return { status: 'failed' }
  }
}

export function postOverlapReviewAnyEngine(productId: number, request: OverlapReviewRequest): Promise<DecisionOutcomeV2> {
  return post(`/manager/api/products/${productId}/calculated-price-draft/overlap-review`, request, 'reviewId')
}

export function postBasisAcknowledgementAnyEngine(productId: number, request: BasisAcknowledgementRequest | BasisAcknowledgementRequestV2): Promise<DecisionOutcomeV2> {
  return post(`/manager/api/products/${productId}/calculated-price-draft/basis-acknowledgement`, request, 'acknowledgementId')
}

/** The readiness section's reaction (readiness-after-save.ts): engine v2's refusals move the state, as `quote_changed` does. */
export function decisionStatusForReadiness(status: DecisionOutcomeV2['status']): DecisionOutcome['status'] {
  return isEngineV2Moved(status) ? 'quote_changed' : status
}
