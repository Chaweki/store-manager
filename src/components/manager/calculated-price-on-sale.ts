import type { ActivationAssessment } from './calculated-price-activation-state'

/** Either engine's approval of the current draft (engine v1's `DraftApproval`, engine v2's `DraftApprovalV2`). */
export interface OnSaleApprovalView {
  readonly live: { readonly id: number } | null
  readonly staleReasons: readonly string[]
}

/**
 * The live approval whose activation the product now sells. Its stale reason "selling price changed" is its own
 * publication, so it reads "en vente"; any other stale reason still shows.
 *
 * Moved here unchanged from `CalculatedPriceReadiness.tsx`, so that every reader of the
 * approval applies the same rule: the page's approval row and verdict line, and the dashboard's next step.
 *
 * Presentation only. It never makes an approval valid: `assessApproval` still marks it stale, the activation target
 * stays absent (the approval can never be activated again), and the server's `approvalVerdictOf`
 * (`src/cms/calculated-price-verdict.ts`) still refuses it.
 */
export function onSaleApproval(approval: OnSaleApprovalView, activation: Pick<ActivationAssessment, 'state'> | null): boolean {
  const state = activation?.state
  return state?.kind === 'on_sale' && approval.live?.id === state.activation.approvalId && approval.staleReasons.every((reason) => reason === 'selling_price_changed')
}
