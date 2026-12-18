// The shared contract of the calculated-price activation the owner performs:
// its request and record shapes, limits, the statement `calculated-activation-v1`
// and the answers the dialog believes.
//
// Pure: no database, clock, network or Payload. The write service and its
// route (src/cms/calculated-price-activations.ts), the collection, the
// readiness evaluator and the French dialog all read this module.
//
// An activation writes a draft product version; it never publishes.
// The price goes on sale only through the existing publication, which checks
// the approval again.

import type { Karat } from '@/domain/gold-quote'
import { sellingFactsText, statementUsd, type SellingFacts } from './calculated-price-approval-contract'
import type { DecisionAuthor } from './calculated-price-review-contract'

/**
 * The activation statement in force. The record stores this version
 * and the SHA-256 of the exact text below, filled with its values. Changing a
 * word requires a new version; what a new version does to existing records
 * must be decided before any change.
 */
export const ACTIVATION_STATEMENT_VERSION = 'calculated-activation-v1'

/** Same envelope as the draft-save, overlap-review, acknowledgement and approval requests. */
export const MAX_ACTIVATION_REQUEST_BYTES = 1_048_576

/** The amount put on sale is the calculation's gross. */
export const ACTIVATION_AMOUNT_BASIS = 'gross'

/** What the owner activates: one approval, its binding, the amount, and the state the owner saw. */
export interface ActivationRequest {
  readonly approval: {
    readonly id: number
    readonly draftId: number
    readonly draftRevision: number
    readonly calculationDigest: string
    readonly quote: { readonly id: number; readonly revision: number }
  }
  /** The approval's gross cents, as a canonical integer string. */
  readonly amount: { readonly basis: typeof ACTIVATION_AMOUNT_BASIS; readonly minor: string }
  /** The main row's selling facts the owner saw, raw: the price the activation will replace once published. */
  readonly replaced: SellingFacts
  /** The product's latest version the owner saw: the activation writes on top of exactly it. */
  readonly latestVersion: { readonly updatedAt: string }
  readonly statementVersion: string
}

/** One stored activation, as the screen reads it. The session reference is never shown. */
export interface CalculatedPriceActivationRecord {
  readonly id: number
  readonly productId: number
  readonly approvalId: number
  readonly amountBasis: typeof ACTIVATION_AMOUNT_BASIS
  readonly amountMinor: number
  readonly statementVersion: string
  readonly statementDigest: string
  /** The activating session's sign-in time (the authentication freshness rule). */
  readonly authSignedInAt: string
  readonly activatedBy: DecisionAuthor
  /** Database time of the activation. */
  readonly activatedAt: string
}

// ---- Statement calculated-activation-v1 ---------------------------------------------
//
// Formatted by hand with the approval statement's helpers, so its stored
// digest never depends on an ICU version.

export interface ActivationStatementValues {
  readonly approvalId: number
  readonly grossMinor: string
  readonly netMinor: string
  readonly taxMinor: string
  readonly draftRevision: number
  readonly calculationDigest: string
  readonly quoteId: number
  readonly karat: Karat
  /** The main row's facts: the price on sale now, which the activation does not change. */
  readonly selling: SellingFacts
}

/** The three paragraphs of statement `calculated-activation-v1`, filled with the exact values. */
export function activationStatement(values: ActivationStatementValues): readonly string[] {
  return [
    `J’active, pour ce bijou, le prix calculé approuvé n° ${values.approvalId} : ${statementUsd(values.grossMinor)}, montant TTC du calcul (hors taxe : ${statementUsd(values.netMinor)} ; taxe : ${statementUsd(values.taxMinor)}), issu de la révision ${values.draftRevision} (empreinte SHA-256 ${values.calculationDigest}, cours de l’or n° ${values.quoteId}, karat ${values.karat}).`,
    `Ce prix devient le prix de vente du brouillon, dans une nouvelle version. Le prix en vente (${sellingFactsText(values.selling)}) ne change qu’à la publication du bijou, qui vérifiera de nouveau l’approbation et le cours de l’or. Une fois en vente, ce prix ne suit pas le cours de l’or.`,
    'La taxe de ce calcul n’est pas validée juridiquement ; la vitrine affiche ce montant sans mention de taxe.',
  ]
}

/** The exact text whose SHA-256 an activation stores: the paragraphs, separated by one blank line. */
export function activationStatementText(paragraphs: readonly string[]): string {
  return paragraphs.join('\n\n')
}

// ---- The route's answers, as the dialog reads them ----------------------------------

/** The server's state moved since the page was rendered; nothing was written. */
export const ACTIVATION_MOVED = Object.freeze([
  'approval_changed', 'stale_draft', 'quote_changed', 'reviews_changed', 'acknowledgement_changed', 'selling_price_changed', 'product_changed', 'statement_changed',
] as const)
export type ActivationMoved = (typeof ACTIVATION_MOVED)[number]

export type ActivationOutcome =
  | { readonly status: 'activated'; readonly id: number }
  | { readonly status: ActivationMoved }
  /** The approval is not "Approuvé", or the store or the amount cannot be activated; nothing was written. */
  | { readonly status: 'not_activatable' }
  /** The session was not fresh, was already used, or approved: the password is asked again; nothing was written. */
  | { readonly status: 'reauthentication_required' }
  /** The server refused the request itself; nothing was written. */
  | { readonly status: 'invalid' }
  | { readonly status: 'not_found' }
  /** Unknown outcome: the screen claims nothing and asks for a reload. */
  | { readonly status: 'failed' }

/** Only an answer that states what happened is believed. */
export function activationOutcome(status: number, body: unknown): ActivationOutcome {
  const answer = body && typeof body === 'object' ? body as Record<string, unknown> : null
  const id = answer?.activationId
  if (status === 200 && answer?.status === 'activated' && typeof id === 'number' && Number.isSafeInteger(id) && id > 0) return { status: 'activated', id }
  const moved = ACTIVATION_MOVED.find((each) => each === answer?.status)
  if (status === 409 && moved) return { status: moved }
  if (status === 422 && answer?.status === 'not_activatable') return { status: 'not_activatable' }
  if (status === 403 && answer?.status === 'reauthentication_required') return { status: 'reauthentication_required' }
  if (status === 400) return { status: 'invalid' }
  if (status === 404) return { status: 'not_found' }
  return { status: 'failed' }
}

/** The owner-facing refusal of a publication whose calculated price is no longer approved for sale. Stable: the dialog maps it to French. */
export const CALCULATED_PUBLICATION_REFUSAL = 'The calculated price is no longer approved for sale'
/** The owner-facing refusal of a write that sets calculated-price fields outside an activation. */
export const CALCULATED_FIELDS_REFUSAL = 'A calculated price is set only by its activation'
