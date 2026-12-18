import type { CalculatedDraftSubmitOutcome } from './calculated-draft-outcome'
import type { ActivationOutcome } from './calculated-price-activation-contract'
import type { ApprovalOutcome } from './calculated-price-approval-contract'
import type { DecisionOutcome } from './calculated-price-review-requests'

/**
 * What a save answer does to the server-rendered approval-readiness section:
 * - "refresh" only after a confirmed save that returned the new current
 *   draft, when the form holds exactly the saved values, so a refresh that
 *   fails loses nothing unsaved;
 * - "stale" after every other answer that may mean the server's state moved
 *   (conflict, quote changed, unchanged, preview mismatch, currency
 *   unavailable, not found, or an unconfirmed outcome). The form may hold
 *   unsaved edits, so nothing is refreshed; the owner reloads when ready;
 * - "unchanged" when the server refused the request and saved nothing.
 */
export type ReadinessAfterSave = 'refresh' | 'stale' | 'unchanged'

/** Every answer a decision control reports: an overlap review, an acknowledgement or an approval. */
/** The activation's answers, under the same rule. */
export type DecisionStatus = DecisionOutcome['status'] | ApprovalOutcome['status'] | ActivationOutcome['status']

/**
 * The same decision after a decision of the owner (an overlap review, a
 * below-basis acknowledgement or an approval), with the same rule:
 * - "refresh" only after a decision was recorded and the draft form holds no
 *   unsaved edit, so a refresh that fails loses nothing;
 * - "stale" after a recorded decision while the form holds unsaved edits, and
 *   after every answer that may mean the server's state moved;
 * - "unchanged" when the server refused the request and recorded nothing,
 *   including an approval that needs the password again.
 */
export function readinessAfterDecision(status: DecisionStatus, formHasUnsavedEdits: boolean): ReadinessAfterSave {
  switch (status) {
    case 'recorded':
    case 'activated':
      return formHasUnsavedEdits ? 'stale' : 'refresh'
    case 'invalid':
    case 'reauthentication_required':
      return 'unchanged'
    case 'stale_draft':
    case 'quote_changed':
    case 'conflict':
    case 'already_acknowledged':
    case 'statement_changed':
    case 'reviews_changed':
    case 'acknowledgement_changed':
    case 'selling_price_changed':
    case 'not_approvable':
    case 'approval_changed':
    case 'product_changed':
    case 'not_activatable':
    case 'not_found':
    case 'failed':
      return 'stale'
  }
}

export function readinessAfterSave(status: CalculatedDraftSubmitOutcome['status'], savedCurrentDraft: boolean): ReadinessAfterSave {
  switch (status) {
    case 'saved': return savedCurrentDraft ? 'refresh' : 'stale'
    case 'invalid': return 'unchanged'
    case 'conflict':
    case 'quote_changed':
    case 'unchanged':
    case 'preview_mismatch':
    case 'currency_unavailable':
    case 'not_found':
    case 'failed':
      return 'stale'
  }
}
