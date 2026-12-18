// The exact bodies the approval and activation dialogs send for an engine v2 calculation, built from
// the evaluator's binding and the activation target only. The approval names the calculation (its draft, revision and
// digest), never the quote, rate or rounding: the server re-reads them under its locks and refuses any change
// (`rate_changed`, `profile_changed`, `store_rounding_changed`). The check-box label is never sent or hashed: only
// `tax.confirmed: true`. Pure.

import type { ApprovalRequestV2 } from '@/cms/calculated-price-approvals'
import { R29_ENGINE_ID } from '@/domain/calculated-price-draft-v2'
import type { ApprovalBindingV2 } from '@/server/modules/calculated-prices/readiness-v2'
import { ACTIVATION_AMOUNT_BASIS, type ActivationRequest } from '../calculated-price-activation-contract'
import { ACTIVATION_STATEMENT_VERSION_V2 } from '../calculated-price-activation-contract-v2'
import { APPROVAL_STATEMENT_VERSION_V2 } from '../calculated-price-approval-contract-v2'
import type { ActivationTargetV2 } from '../calculated-price-activation-state'

export function approvalRequestV2(binding: ApprovalBindingV2, statedJurisdiction: string): ApprovalRequestV2 {
  return {
    engine: R29_ENGINE_ID,
    calculation: { draftId: binding.calculation.draftId, draftRevision: binding.calculation.draftRevision, calculationDigest: binding.calculation.calculationDigest },
    approved: binding.approved,
    tax: { mode: binding.tax.mode, ratePercent: binding.tax.ratePercent, statedJurisdiction, confirmed: true },
    overlapReviewIds: binding.overlapReviewIds,
    basisAcknowledgementId: binding.basisAcknowledgementId,
    sellingPrice: binding.sellingPrice,
    expectedApprovalId: binding.expectedApprovalId,
    statementVersion: APPROVAL_STATEMENT_VERSION_V2,
  }
}

/** The activation of a v2 approval: engine v1's request shape, with statement v2 (src/writer/operations/calculated.ts). */
export function activationRequestV2(target: ActivationTargetV2): ActivationRequest {
  return {
    approval: { id: target.approvalId, draftId: target.draftId, draftRevision: target.draftRevision, calculationDigest: target.calculationDigest, quote: { id: target.quote.id, revision: target.quote.revision } },
    amount: { basis: ACTIVATION_AMOUNT_BASIS, minor: target.grossMinor },
    replaced: target.replaced,
    latestVersion: { updatedAt: target.latestUpdatedAt },
    statementVersion: ACTIVATION_STATEMENT_VERSION_V2,
  }
}
