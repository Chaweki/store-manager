// The shared contract of the owner's calculated-price
// approval: its vocabulary, request and record shapes, limits, and statement
// `calculated-approval-v1`.
//
// Pure: no database, clock, network or Payload. The write service and its
// route (src/cms/calculated-price-approvals.ts), the collection, the
// readiness evaluator and the French dialog all read this module, so the
// request parser, the stored statement digest and the screen cannot drift
// apart.
//
// An approval is a record. It never publishes a product, never changes a
// selling price, a publication status, a gold quote, a review or an
// acknowledgement. Approval and publication stay
// separate operations.

import type { TaxMode } from '@/domain/calculated-pricing'
import type { Karat } from '@/domain/gold-quote'
import type { DecisionAuthor } from './calculated-price-review-contract'

/**
 * The approval statement in force. The record stores this version and
 * the SHA-256 of the exact statement text below, filled with its values.
 * Changing a word requires a new version; what a new version does to existing
 * approvals must be decided before any change.
 */
export const APPROVAL_STATEMENT_VERSION = 'calculated-approval-v1'

/** Same envelope as the draft-save, overlap-review and acknowledgement requests. */
export const MAX_APPROVAL_REQUEST_BYTES = 1_048_576

/** An ISO 3166-1 alpha-2 code typed by the owner, checked for format only. No list, nothing inferred. */
export const STATED_JURISDICTION = /^[A-Z]{2}$/

export const SELLING_STATUSES = Object.freeze(['published', 'draft'] as const)
/** `calculated` since price activation exists: a product that already sells a calculated price can be approved again. */
export const SELLING_METHODS = Object.freeze(['fixed', 'custom', 'calculated'] as const)
export const SELLING_CURRENCIES = Object.freeze(['EUR', 'USD', 'AED', 'DZD'] as const)

/**
 * The product's selling-price facts that an approval binds by value:
 * the main `jewelry_products` row's `_status`, `pricing_method`,
 * `price_minor`, `custom_price_minor`, `calculated_price_minor`
 * and `currency`, raw, nulls included. A never-published product binds
 * `status: 'draft'`.
 */
export interface SellingFacts {
  readonly status: (typeof SELLING_STATUSES)[number] | null
  readonly pricingMethod: (typeof SELLING_METHODS)[number] | null
  readonly priceMinor: number | null
  readonly customPriceMinor: number | null
  readonly calculatedPriceMinor: number | null
  readonly currency: (typeof SELLING_CURRENCIES)[number] | null
}

export function sameSellingFacts(a: SellingFacts, b: SellingFacts): boolean {
  return a.status === b.status && a.pricingMethod === b.pricingMethod && a.priceMinor === b.priceMinor && a.customPriceMinor === b.customPriceMinor
    && a.calculatedPriceMinor === b.calculatedPriceMinor && a.currency === b.currency
}

/** What the owner approves: the exact calculation, its amounts and tax, the decisions that made it approvable, the selling price it leaves in place. */
export interface ApprovalRequest {
  readonly calculation: {
    readonly draftId: number
    readonly draftRevision: number
    readonly calculationDigest: string
    readonly quote: { readonly id: number; readonly revision: number; readonly karat: Karat; readonly usdPerGram: string }
  }
  /** The draft's stored cents, as canonical integer strings. */
  readonly approved: { readonly netMinor: string; readonly taxMinor: string; readonly grossMinor: string }
  /** Mode and rate are the draft's canonical inputs, read-only; the owner types the jurisdiction and confirms. */
  readonly tax: { readonly mode: TaxMode; readonly ratePercent: string; readonly statedJurisdiction: string; readonly confirmed: true }
  /** The live overlap review of each line, index = line (0 = making). */
  readonly overlapReviewIds: readonly number[]
  /** Present exactly when the draft is below its valuation basis. */
  readonly basisAcknowledgementId: number | null
  readonly sellingPrice: SellingFacts
  /** The draft's live approval the owner saw, superseded by this one, or null for the first. */
  readonly expectedApprovalId: number | null
  readonly statementVersion: string
}

/** One stored approval, as the screen and the evaluator read it. The session reference is never shown. */
export interface CalculatedPriceApprovalRecord {
  readonly id: number
  readonly productId: number
  readonly draftId: number
  readonly draftRevision: number
  readonly calculationDigest: string
  readonly quote: { readonly quoteId: number; readonly karat: Karat; readonly revision: number; readonly usdPerGram: string }
  readonly approved: { readonly netMinor: string; readonly taxMinor: string; readonly grossMinor: string }
  readonly tax: { readonly mode: TaxMode; readonly ratePercent: string; readonly statedJurisdiction: string }
  readonly legalTaxRule: 'unsupported'
  readonly belowValuationBasis: boolean
  readonly basisAcknowledgementId: number | null
  readonly overlapReviewIds: readonly number[]
  readonly selling: SellingFacts
  readonly statementVersion: string
  readonly statementDigest: string
  /** The approving session's sign-in time (the authentication freshness rule). */
  readonly authSignedInAt: string
  readonly approvedBy: DecisionAuthor
  /** Database time of the approval. */
  readonly approvedAt: string
  readonly supersedes: number | null
  /** Null while it is the draft's live approval. */
  readonly supersededAt: string | null
}

// ---- Statement calculated-approval-v1 ----------------------------------------------
//
// Formatted by hand, not with Intl: the stored digest is of the exact text,
// so it must not depend on the ICU version of whichever server or browser
// renders it. The output equals the screen's French formatting
// (calculated-price-draft-view.ts), which a unit test checks.

const NBSP = '\u00a0'

/** "1 234 567" with no-break spaces, from a canonical non-negative integer string. */
function grouped(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP)
}

/** "1 234,56 $US" from cents stored as a canonical integer string. */
export function statementUsd(minor: string): string {
  if (!/^(0|[1-9][0-9]*)$/.test(minor)) throw new Error('Unreadable amount')
  const padded = minor.padStart(3, '0')
  return `${grouped(padded.slice(0, -2))},${padded.slice(-2)}${NBSP}$US`
}

/** "10", "5,5" or "0" from the engine's canonical rate "10.0000". */
export function statementRate(canonical: string): string {
  const match = /^(0|[1-9][0-9]*)\.([0-9]{4})$/.exec(canonical)
  if (!match) throw new Error('Unreadable tax rate')
  const fraction = match[2].replace(/0+$/, '')
  return fraction ? `${match[1]},${fraction}` : match[1]
}

export function taxModeLabel(mode: TaxMode): string {
  return mode === 'exclusive' ? 'hors taxe' : 'taxe comprise'
}

/** The selling price an approval leaves in place, as the statement and the summary name it. */
export function sellingFactsText(facts: SellingFacts): string {
  if (facts.status !== 'published') return 'aucun : bijou non publié'
  const method = facts.pricingMethod
  // A calculated price on sale reads "prix calculé"; the fixed, custom and unpublished texts are unchanged.
  const minor = method === 'custom' ? facts.customPriceMinor : method === 'calculated' ? facts.calculatedPriceMinor : facts.priceMinor
  if (minor === null || !Number.isSafeInteger(minor) || minor < 0 || facts.currency === null) return 'aucun prix de vente lisible'
  const amount = facts.currency === 'USD' ? statementUsd(String(minor)) : `${statementUsd(String(minor)).slice(0, -4)}${NBSP}${facts.currency}`
  return `${amount}, ${method === 'custom' ? 'prix personnalisé' : method === 'calculated' ? 'prix calculé' : 'prix fixe'}`
}

export interface ApprovalStatementValues {
  readonly grossMinor: string
  readonly netMinor: string
  readonly taxMinor: string
  readonly draftRevision: number
  readonly calculationDigest: string
  readonly quoteId: number
  readonly karat: Karat
  readonly taxMode: TaxMode
  /** Canonical, "10.0000". */
  readonly taxRatePercent: string
  readonly statedJurisdiction: string
  /** The acknowledgement that applies, when the draft is below its basis. */
  readonly basisAcknowledgementId: number | null
  readonly selling: SellingFacts
}

/** The four paragraphs of statement `calculated-approval-v1`, filled with the exact values. */
export function approvalStatement(values: ApprovalStatementValues): readonly string[] {
  const acknowledgement = values.basisAcknowledgementId === null
    ? ''
    : ` L’accusé de réception n° ${values.basisAcknowledgementId} du prix inférieur à la base de valorisation s’applique à ce calcul.`
  return [
    `J’approuve, pour ce bijou, le prix calculé de ${statementUsd(values.grossMinor)} TTC (hors taxe : ${statementUsd(values.netMinor)} ; taxe : ${statementUsd(values.taxMinor)}), issu de ce brouillon (révision ${values.draftRevision}) et de ce calcul (empreinte SHA-256 ${values.calculationDigest}, cours de l’or n° ${values.quoteId}, karat ${values.karat}).`,
    `Je confirme pour cette révision le mode de taxe « ${taxModeLabel(values.taxMode)} », le taux de ${statementRate(values.taxRatePercent)} % et la juridiction déclarée « ${values.statedJurisdiction} ». Cette confirmation est ma déclaration ; elle n’est pas une validation juridique, et la taxe de ce calcul n’est pas validée juridiquement.`,
    `J’ai examiné les examens de chevauchement liés à cette révision et leurs références de justificatifs.${acknowledgement}`,
    `Cette approbation ne publie aucun prix et ne modifie pas le prix de vente actuel (${sellingFactsText(values.selling)}). Elle devient périmée si la révision, le cours de l’or, un examen ou le prix de vente change ; la publication reste une opération distincte.`,
  ]
}

/** The exact text whose SHA-256 an approval stores: the paragraphs, separated by one blank line. */
export function approvalStatementText(paragraphs: readonly string[]): string {
  return paragraphs.join('\n\n')
}

// ---- Approval state, for the screen --------------------------------------------------

/**
 * Why a live approval no longer matches its draft. Nothing is
 * deleted or revoked: the record stays, and the owner may approve again when
 * the draft is ready.
 */
export const APPROVAL_STALE_REASONS = Object.freeze([
  'draft_replaced', 'not_reproduced', 'quote_changed', 'reviews_changed', 'acknowledgement_changed', 'selling_price_changed', 'store_currency', 'statement_changed',
] as const)
export type ApprovalStaleReason = (typeof APPROVAL_STALE_REASONS)[number]

// ---- The route's answers, as the dialog reads them ----------------------------------

/** The answers of the approval route. Only an answer that states what happened is believed. */
export type ApprovalOutcome =
  | { readonly status: 'recorded'; readonly id: number }
  /** The server's state moved since the page was rendered; nothing was recorded. */
  | { readonly status: 'stale_draft' | 'quote_changed' | 'reviews_changed' | 'acknowledgement_changed' | 'selling_price_changed' | 'conflict' | 'statement_changed' }
  /** The readiness check refused; nothing was recorded. */
  | { readonly status: 'not_approvable' }
  /** The session was not fresh or was already used: the password is asked again; nothing was recorded. */
  | { readonly status: 'reauthentication_required' }
  /** The server refused the request itself; nothing was recorded. */
  | { readonly status: 'invalid' }
  | { readonly status: 'not_found' }
  /** Unknown outcome: the screen claims nothing and asks for a reload. */
  | { readonly status: 'failed' }

const MOVED = ['stale_draft', 'quote_changed', 'reviews_changed', 'acknowledgement_changed', 'selling_price_changed', 'conflict', 'statement_changed'] as const

export function approvalOutcome(status: number, body: unknown): ApprovalOutcome {
  const answer = body && typeof body === 'object' ? body as Record<string, unknown> : null
  const id = answer?.approvalId
  if (status === 200 && answer?.status === 'recorded' && typeof id === 'number' && Number.isSafeInteger(id) && id > 0) return { status: 'recorded', id }
  const moved = MOVED.find((each) => each === answer?.status)
  if (status === 409 && moved) return { status: moved }
  if (status === 422 && answer?.status === 'not_approvable') return { status: 'not_approvable' }
  if (status === 403 && answer?.status === 'reauthentication_required') return { status: 'reauthentication_required' }
  if (status === 400) return { status: 'invalid' }
  if (status === 404) return { status: 'not_found' }
  return { status: 'failed' }
}
