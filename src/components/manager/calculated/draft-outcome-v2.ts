// The answer of an engine v2 draft save (the route's `v2Answer`, src/app/(manager)/manager/api/products/
// [id]/calculated-price-draft/route.ts): 200 `{ status: 'saved', draftId, revision }`; 400 `invalid`; 404; 409 `{ status }`
// for each named refusal. No history comes back: after a save the page is refreshed and the server reads it again.
// Only an answer that says what happened is believed; anything else is `failed`, which never claims a save. Pure.

import type { CalculatedDraftSaveRequestV2 } from '@/server/modules/calculated-prices/draft-request-v2'
import type { CalculatedDraftSubmitOutcome } from '../calculated-draft-outcome'

export const DRAFT_REFUSALS_V2 = Object.freeze([
  'conflict', 'quote_changed', 'unchanged', 'preview_mismatch', 'currency_unavailable',
  'profile_unavailable', 'rate_unavailable', 'rate_changed', 'store_rules_changed',
] as const)
export type DraftRefusalV2 = (typeof DRAFT_REFUSALS_V2)[number]

export type DraftOutcomeV2 =
  | { readonly status: 'saved'; readonly draftId: number; readonly revision: number }
  | { readonly status: DraftRefusalV2 }
  | { readonly status: 'invalid' }
  | { readonly status: 'not_found' }
  | { readonly status: 'failed' }

export type DraftSubmitterV2 = (request: CalculatedDraftSaveRequestV2) => Promise<DraftOutcomeV2>

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0

export function draftOutcomeV2(status: number, body: unknown): DraftOutcomeV2 {
  const answer = body && typeof body === 'object' ? body as { status?: unknown; draftId?: unknown; revision?: unknown } : null
  if (status === 200 && answer?.status === 'saved' && positive(answer.draftId) && positive(answer.revision)) return { status: 'saved', draftId: answer.draftId, revision: answer.revision }
  const refusal = DRAFT_REFUSALS_V2.find((each) => each === answer?.status)
  if (status === 409 && refusal) return { status: refusal }
  if (status === 400) return { status: 'invalid' }
  if (status === 404) return { status: 'not_found' }
  return { status: 'failed' }
}

/**
 * The readiness section's reaction (readiness-after-save.ts `readinessAfterSave`, engine v1's statuses): engine v2's
 * refusals mean the server's state moved, as `quote_changed` does.
 */
export function saveStatusForReadiness(status: DraftOutcomeV2['status']): CalculatedDraftSubmitOutcome['status'] {
  switch (status) {
    case 'profile_unavailable':
    case 'rate_unavailable':
    case 'rate_changed':
    case 'store_rules_changed':
      return 'quote_changed'
    default:
      return status
  }
}

export async function postDraftV2(productId: number, request: CalculatedDraftSaveRequestV2): Promise<DraftOutcomeV2> {
  try {
    const response = await fetch(`/manager/api/products/${productId}/calculated-price-draft`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) })
    return draftOutcomeV2(response.status, await response.json().catch(() => null))
  } catch {
    return { status: 'failed' }
  }
}
