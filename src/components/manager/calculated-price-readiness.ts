// Approval readiness of calculated-price drafts, with the overlap reviews and below-basis
// acknowledgements the owner recorded, and the approvals the owner gave.
//
// An assessment of what a future approval would need. It uses only what the
// calculated-price page loads: the product's draft history, the gold-quote
// history, the store currency, the published selling price, and
// the product's overlap reviews and below-basis acknowledgements. It re-runs
// the calculated-pricing engine on each saved draft's exact inputs and bound quote value,
// and compares the result, the evidence and the SHA-256 calculation digest
// with what was stored.
//
// It writes nothing, approves nothing and publishes nothing. The best level is
// "ready for approval": the tax confirmation is then the only decision left to
// the owner, and it is given in the approval itself. An approval is a
// separate record, assessed here against its draft; nothing here means
// "publishable", and the selling price never changes.
// The approval service runs this same evaluator on the rows it has locked, so
// the approval and the screen cannot disagree.
//
// The rules:
// - Every making charge and itemized charge needs an explicit overlap
//   review, and an unreviewed or unresolved charge blocks approval. A review
//   applies only to the exact draft, revision, digest and line it names; a
//   charge found wholly or partly included in the making charge needs a
//   corrected draft. Nothing is removed or changed automatically.
// - A below-basis price needs an owner acknowledgement bound to the exact
//   draft, revision, calculation digest and quote binding, under the current
//   statement version, before any approval.
// - An unvalidated tax rule is a warning, not a blocker by itself, and is
//   never shown as compliant.
// - Tax: the owner must explicitly
//   confirm the selected tax mode, rate and stated jurisdiction for the exact
//   revision, including 0 %, before any approval. That confirmation is not
//   legal validation, and no jurisdiction is assumed here. It is recorded
//   inside the approval.

import {
  calculatePrice,
  CALCULATED_PRICING_CURRENCY,
  type CalculatedPrice,
  type ChargeCategory,
  type ChargeIdentity,
  type MakingInput,
} from '@/domain/calculated-pricing'
import {
  analyzeCalculatedDraftHistory,
  CALCULATED_DRAFT_ENGINE,
  calculationDigestText,
  draftEngineInput,
  evidenceOf,
  parseRationalText,
  previewOf,
  samePreview,
  type CalculatedDraftEvidence,
  type CalculatedDraftRecord,
} from '@/domain/calculated-price-draft'
import { activePriceMinor } from '@/domain/active-price'
import { isCurrencyCode } from '@/domain/currency'
import { compare, rational, type Rational } from '@/domain/exact-rational'
import { isPricingEngineAcceptedForNewApprovals } from '@/domain/pricing-engine-acceptance'
import { analyzeGoldQuoteHistory, goldQuoteBindingStatus, type GoldQuoteBinding, type GoldQuoteHistory, type GoldQuoteRecord } from '@/domain/gold-quote'
import {
  APPROVAL_STATEMENT_VERSION,
  SELLING_CURRENCIES,
  SELLING_METHODS,
  SELLING_STATUSES,
  approvalStatement,
  approvalStatementText,
  sameSellingFacts,
  type ApprovalRequest,
  type ApprovalStaleReason,
  type CalculatedPriceApprovalRecord,
  type SellingFacts,
} from './calculated-price-approval-contract'
import {
  BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION,
  MAKING_IDENTITY_KEY,
  MAKING_LINE,
  type BasisAcknowledgementRecord,
  type OverlapReviewRecord,
} from './calculated-price-review-contract'

/**
 * One check's result:
 * - satisfied: the system verified the check's own condition;
 * - recorded: a decision of the owner that the check needs is recorded and applies to
 *   this exact calculation ("Décision enregistrée");
 * - warning, owner_decision, blocked: as their names say.
 * Neither "satisfied" nor "recorded" is an approval.
 */
export type ReadinessOutcome = 'satisfied' | 'recorded' | 'warning' | 'owner_decision' | 'blocked'

/**
 * The draft's overall level, worst first:
 * - blocked: something prevents approval: a technical failure, or a review
 *   the owner requires that has not happened or has not resolved the line;
 * - owner_decision: a decision of the owner other than the tax confirmation is
 *   missing (the below-basis acknowledgement);
 * - ready_for_approval: everything is satisfied or recorded; the tax
 *   confirmation is given in the approval itself.
 *   Still not approved, and never publishable here.
 * The former "technical_review" level, which nothing could reach, is retired.
 */
export type ReadinessLevel = 'blocked' | 'owner_decision' | 'ready_for_approval'

/** How many lines are in each review state. */
export interface OverlapCounts {
  readonly total: number
  readonly resolved: number
  readonly notReviewed: number
  readonly unresolved: number
  readonly correctionRequired: number
  readonly inconsistent: number
}

export type ReadinessCheck =
  | { readonly id: 'calculation_valid'; readonly outcome: 'satisfied' | 'blocked'; readonly reason: 'accepted' | 'engine_refused' }
  | { readonly id: 'store_currency'; readonly outcome: 'satisfied' | 'blocked'; readonly reason: 'usd' | 'not_usd'; readonly currency: string }
  | { readonly id: 'quote_current'; readonly outcome: 'satisfied' | 'blocked'; readonly reason: 'current' | 'superseded' | 'no_active_quote' | 'binding_unrecorded'; readonly active: GoldQuoteRecord | null }
  | { readonly id: 'current_revision'; readonly outcome: 'satisfied' | 'blocked'; readonly reason: 'current' | 'superseded'; readonly currentRevision: number }
  | { readonly id: 'server_reproduction'; readonly outcome: 'satisfied' | 'blocked'; readonly reason: 'reproduced' | 'not_reproducible' | 'result_mismatch' | 'evidence_mismatch' | 'digest_mismatch' }
  /**
   * A published price is a warning, not a pass: saving a draft does not record the
   * selling price, so a change since the draft was saved cannot
   * be detected.
   */
  | { readonly id: 'selling_price'; readonly outcome: 'warning' | 'satisfied' | 'blocked'; readonly reason: 'not_recorded' | 'unpublished' | 'unreadable' }
  /**
   * "not_verifiable" when the server did not reproduce the calculation: its stored comparison is not trusted.
   * "acknowledged": below the basis, with an applicable acknowledgement recorded.
   * "acknowledgement_outdated": this draft's acknowledgement was recorded under
   * another statement version. It no longer applies, and the one-per-draft
   * schema cannot record another for the same draft (no re-acknowledgement
   * contract exists): blocked, never an open owner action.
   */
  | { readonly id: 'valuation_basis'; readonly outcome: 'satisfied' | 'recorded' | 'owner_decision' | 'blocked'; readonly reason: 'at_or_above' | 'below' | 'acknowledged' | 'acknowledgement_outdated' | 'not_verifiable' }
  /**
   * "recorded" only when every line has an applicable review that resolves it,
   * and only for a calculation the server reproduced: reviews of a row it does
   * not reproduce are "not_verifiable", like the basis.
   */
  | { readonly id: 'making_overlap'; readonly outcome: 'recorded' | 'blocked'; readonly reason: 'resolved' | 'pending' | 'not_verifiable'; readonly counts: OverlapCounts }
  /**
   * The owner's explicit confirmation of mode, rate and stated jurisdiction
   * for this revision, given in the approval: "at_approval" until a
   * live approval of this draft holds it and still applies; then "confirmed".
   */
  | { readonly id: 'tax_confirmation'; readonly outcome: 'owner_decision'; readonly reason: 'at_approval' }
  | { readonly id: 'tax_confirmation'; readonly outcome: 'recorded'; readonly reason: 'confirmed'; readonly approvalId: number }
  | { readonly id: 'tax_validation'; readonly outcome: 'warning'; readonly reason: 'unsupported' }

export type ReadinessCheckId = ReadinessCheck['id']

/** Checks the system performs, then the owner's items, then disclosures: the order the screen lists them in. */
export const READINESS_CHECK_ORDER: readonly ReadinessCheckId[] = [
  'calculation_valid', 'server_reproduction', 'current_revision', 'quote_current', 'store_currency', 'selling_price',
  'making_overlap', 'valuation_basis', 'tax_confirmation', 'tax_validation',
]

/** The product's selling price as the page reads it from its published version. */
export type SellingPrice =
  | { readonly state: 'published'; readonly minor: number; readonly currency: string; readonly method: 'fixed' | 'custom' | 'calculated' }
  /** Published, but no readable fixed, custom or calculated price. */
  | { readonly state: 'unreadable' }
  | { readonly state: 'unpublished' }

/**
 * The selling-price facts of a product row as Payload or the database
 * returns them (the main row: `draft: false`). Null when one has a form an
 * approval cannot bind; no approval is then offered or accepted.
 */
export function sellingFactsOf(row: { status?: unknown; pricingMethod?: unknown; priceMinor?: unknown; customPriceMinor?: unknown; calculatedPriceMinor?: unknown; currency?: unknown } | null | undefined): SellingFacts | null {
  if (!row) return null
  const pick = <T extends string>(value: unknown, allowed: readonly T[]): T | null | undefined => value === null || value === undefined ? null : (allowed as readonly unknown[]).includes(value) ? value as T : undefined
  const amount = (value: unknown): number | null | undefined => value === null || value === undefined ? null : typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined
  const facts = {
    status: pick(row.status, SELLING_STATUSES), pricingMethod: pick(row.pricingMethod, SELLING_METHODS), priceMinor: amount(row.priceMinor), customPriceMinor: amount(row.customPriceMinor),
    calculatedPriceMinor: amount(row.calculatedPriceMinor), currency: pick(row.currency, SELLING_CURRENCIES),
  }
  return Object.values(facts).some((value) => value === undefined) ? null : facts as SellingFacts
}

/**
 * The selling price on sale, from the main row's facts: the published row's
 * active fixed, custom or calculated price. A calculated price needs the
 * activation the row names (the database guarantees its amount).
 */
export function sellingPriceOf(facts: SellingFacts | null, customPriceReason: unknown, calculatedActivation?: unknown): SellingPrice {
  if (!facts) return { state: 'unreadable' }
  if (facts.status !== 'published') return { state: 'unpublished' }
  const minor = activePriceMinor({
    pricingMethod: facts.pricingMethod ?? undefined, priceMinor: facts.priceMinor ?? undefined, customPriceMinor: facts.customPriceMinor ?? undefined, customPriceReason,
    calculatedPriceMinor: facts.calculatedPriceMinor ?? undefined, calculatedActivation,
  })
  if (minor === null || !isCurrencyCode(facts.currency)) return { state: 'unreadable' }
  return { state: 'published', minor, currency: facts.currency, method: facts.pricingMethod === 'custom' ? 'custom' : facts.pricingMethod === 'calculated' ? 'calculated' : 'fixed' }
}

export type PriceComparison =
  /** Calculated gross − selling price, in cents; both in USD. */
  | { readonly kind: 'difference'; readonly differenceMinor: bigint }
  /** No conversion is authorized, so prices in two currencies are not compared. */
  | { readonly kind: 'other_currency'; readonly currency: string }
  | { readonly kind: 'no_selling_price' }

/**
 * A fact that a reviewer should look at. Never a conclusion: a shared invoice
 * or an equal category does not prove a duplicate.
 */
export type OverlapSignal =
  /** No applicable declaration of what the making charge includes exists. */
  | { readonly code: 'making_scope_undeclared' }
  /** Other lines of the same supplier invoice: the same source document. */
  | { readonly code: 'shared_invoice'; readonly lines: readonly number[] }
  | { readonly code: 'same_category'; readonly lines: readonly number[] }

/**
 * A line's review state for one draft:
 * - not_reviewed: no live review applies to this exact draft, revision, digest and line;
 * - resolved: the making scope is declared ("none" or "specified"), or the charge is distinct, consistently;
 * - unresolved: the making scope is "unknown";
 * - correction_required: the charge is wholly or partly included in the making charge; only a new revision corrects it;
 * - inconsistent: the charge's decision contradicts the making declaration.
 */
export type OverlapReviewState = 'not_reviewed' | 'resolved' | 'unresolved' | 'correction_required' | 'inconsistent'

interface LineReview {
  readonly review: OverlapReviewState
  /** The live review that applies to this line of this draft, if any. */
  readonly live: OverlapReviewRecord | null
  /** Earlier reviews of this line of this draft, superseded by a later one. */
  readonly superseded: number
}

export type OverlapLine = LineReview & (
  | {
    readonly line: 0
    readonly kind: 'making'
    readonly making: MakingInput
    /** The making cost M from the stored evidence, "n/d". */
    readonly cost: string
    /** The charge lines the live making declaration says it includes. */
    readonly includedLines: readonly number[]
    readonly signals: readonly OverlapSignal[]
  }
  | {
    /** 1 for "Frais 1", as the editor numbers charges. */
    readonly line: number
    readonly kind: 'charge'
    readonly category: ChargeCategory
    readonly identity: ChargeIdentity
    /** The engine's identity key; null when the engine refused the stored inputs. */
    readonly identityKey: string | null
    readonly amountUsd: string
    readonly signals: readonly OverlapSignal[]
  })

export interface BasisComparison {
  readonly valuationBasis: Rational
  /** The exact pre-tax net: the formula output (exclusive) or the extracted net (inclusive). */
  readonly exactNet: Rational
  readonly below: boolean
  /** Basis − net when below, otherwise null. */
  readonly shortfall: Rational | null
}

/**
 * What a below-basis acknowledgement binds to. Any change to one of these keys
 * requires a new acknowledgement.
 */
export interface BelowBasisAcknowledgementBinding {
  readonly productId: number
  readonly draftId: number
  readonly draftRevision: number
  readonly calculationDigest: string
  readonly quote: GoldQuoteBinding
  /** Stored evidence, "n/d". */
  readonly valuationBasis: string
  readonly exactNet: string
}

/** Decisions recorded for this product that do not apply to the assessed draft. */
export interface InapplicableDecisions {
  /** Live reviews recorded for another revision of the product. */
  readonly reviews: number
  readonly acknowledgements: number
  /** Live approvals of another revision of the product. */
  readonly approvals: number
}

/** What a new approval of the draft binds; the dialog sends it with the owner's jurisdiction and confirmation. */
export interface ApprovalBinding {
  readonly calculation: ApprovalRequest['calculation']
  readonly approved: ApprovalRequest['approved']
  /** The draft's canonical tax inputs, as the engine normalized them. */
  readonly tax: { readonly mode: ApprovalRequest['tax']['mode']; readonly ratePercent: string }
  readonly overlapReviewIds: readonly number[]
  readonly basisAcknowledgementId: number | null
  readonly sellingPrice: SellingFacts
  /** The draft's live approval, superseded by a new one. */
  readonly expectedApprovalId: number | null
}

/**
 * The draft's approval:
 * - none: no live approval of this draft;
 * - approved: a live approval that still matches every binding;
 * - stale: a live approval that no longer matches, with the reasons. Nothing
 *   is deleted or revoked; the owner may approve again once the draft is
 *   ready.
 */
export interface DraftApproval {
  readonly state: 'none' | 'approved' | 'stale'
  readonly live: CalculatedPriceApprovalRecord | null
  readonly staleReasons: readonly ApprovalStaleReason[]
  /** Earlier approvals of this draft, superseded by a re-approval; they stay in the history. */
  readonly superseded: number
  /** Set only when the draft can be approved now: its current revision, ready, with readable selling facts. */
  readonly binding: ApprovalBinding | null
}

export interface DraftReadiness {
  readonly draft: CalculatedDraftRecord
  readonly level: ReadinessLevel
  readonly checks: readonly ReadinessCheck[]
  readonly comparison: PriceComparison
  readonly basis: BasisComparison
  readonly overlap: readonly OverlapLine[]
  /** The binding a below-basis acknowledgement needs; null when none is needed or the calculation is not verified. */
  readonly acknowledgement: BelowBasisAcknowledgementBinding | null
  /** The acknowledgement recorded for exactly this binding and the current statement, if any. */
  readonly acknowledgementRecord: BasisAcknowledgementRecord | null
  /** An acknowledgement of this draft recorded under an earlier statement version: it no longer applies. */
  readonly outdatedAcknowledgement: BasisAcknowledgementRecord | null
  /**
   * True when decisions can be recorded for this draft: it is the current
   * revision, the server reproduced it, and its quote is still active.
   */
  readonly recordable: boolean
  readonly inapplicable: InapplicableDecisions
  readonly approval: DraftApproval
}

export type ProductReadiness =
  /** A history failed its invariant check: nothing can be assessed, and approval is blocked. */
  | { readonly kind: 'unverifiable'; readonly history: 'drafts' | 'quotes' | 'decisions' }
  | { readonly kind: 'none' }
  | { readonly kind: 'assessed'; readonly current: DraftReadiness; readonly earlier: readonly DraftReadiness[] }

export interface ReadinessInput {
  readonly productId: number
  readonly drafts: readonly CalculatedDraftRecord[]
  readonly quotes: readonly GoldQuoteRecord[]
  readonly storeCurrency: string
  readonly selling: SellingPrice
  /** The product's overlap reviews and acknowledgements; empty when none was recorded. */
  readonly reviews?: readonly OverlapReviewRecord[]
  readonly acknowledgements?: readonly BasisAcknowledgementRecord[]
  /** The product's approvals; empty when none was recorded. */
  readonly approvals?: readonly CalculatedPriceApprovalRecord[]
  /**
   * The main product row's selling-price facts. Without them no
   * approval can be offered, and a live approval cannot be shown as valid.
   */
  readonly sellingFacts?: SellingFacts | null
  /** Test seam only, like currentStatementVersion: the approval statement version in force. */
  readonly currentApprovalStatementVersion?: string
  /**
   * The acknowledgement statement version in force; defaults to
   * BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION. The page never passes it: it lets
   * a test show what a later statement version does to an existing record.
   */
  readonly currentStatementVersion?: string
  /** SHA-256 in lower-case hex of a UTF-8 text: the save path's own digest function. */
  readonly digest: (text: string) => string
}

export function readinessLevel(checks: readonly ReadinessCheck[]): ReadinessLevel {
  if (checks.some((check) => check.outcome === 'blocked')) return 'blocked'
  // The tax confirmation is given in the approval itself: it never holds the draft back from it.
  if (checks.some((check) => check.outcome === 'owner_decision' && check.id !== 'tax_confirmation')) return 'owner_decision'
  return 'ready_for_approval'
}

const EVIDENCE_KEYS: readonly (keyof CalculatedDraftEvidence)[] = ['engine', 'goldValue', 'makingCost', 'chargesTotal', 'valuationBasis', 'formulaOutput', 'exactNet', 'exactGross', 'legalTaxRule']

function sameEvidence(a: CalculatedDraftEvidence, b: CalculatedDraftEvidence): boolean {
  return EVIDENCE_KEYS.every((key) => a[key] === b[key])
}

type Reproduction =
  | { readonly ok: true; readonly price: CalculatedPrice; readonly reason: 'reproduced' | 'result_mismatch' | 'evidence_mismatch' | 'digest_mismatch' }
  | { readonly ok: false }

/**
 * Re-runs the engine on the stored inputs with the stored quote value. This
 * goes around the quote lifecycle on purpose: a draft bound to a quote that
 * was replaced since is still reproducible from its own binding. Any thrown
 * error reads as "not reproducible", never as a pass.
 */
function reproduce(draft: CalculatedDraftRecord, digest: (text: string) => string): Reproduction {
  try {
    const result = calculatePrice({ ...draftEngineInput(draft.inputs), goldQuote: { karat: draft.quote.karat, currency: CALCULATED_PRICING_CURRENCY, usdPerGram: draft.quote.usdPerGram } })
    if (!result.ok) return { ok: false }
    const price = result.value
    if (!samePreview(previewOf(price), draft.result)) return { ok: true, price, reason: 'result_mismatch' }
    if (!sameEvidence(evidenceOf(price), draft.evidence)) return { ok: true, price, reason: 'evidence_mismatch' }
    const binding: GoldQuoteBinding = { quoteId: draft.quote.quoteId, karat: draft.quote.karat, revision: draft.quote.revision, usdPerGram: draft.quote.usdPerGram }
    if (digest(calculationDigestText(binding, price)) !== draft.digest) return { ok: true, price, reason: 'digest_mismatch' }
    return { ok: true, price, reason: 'reproduced' }
  } catch {
    return { ok: false }
  }
}

function quoteCheck(draft: CalculatedDraftRecord, quotes: GoldQuoteHistory): ReadinessCheck {
  const binding = draft.quote
  const active = quotes.active[binding.karat]
  const recorded = quotes.byKarat[binding.karat].find((quote) => quote.id === binding.quoteId)
  if (!recorded || recorded.revision !== binding.revision || recorded.usdPerGram !== binding.usdPerGram) return { id: 'quote_current', outcome: 'blocked', reason: 'binding_unrecorded', active }
  const status = goldQuoteBindingStatus(binding, active)
  return status === 'current' ? { id: 'quote_current', outcome: 'satisfied', reason: 'current', active } : { id: 'quote_current', outcome: 'blocked', reason: status, active }
}

function sellingCheck(selling: SellingPrice): ReadinessCheck {
  if (selling.state === 'published') return { id: 'selling_price', outcome: 'warning', reason: 'not_recorded' }
  if (selling.state === 'unpublished') return { id: 'selling_price', outcome: 'satisfied', reason: 'unpublished' }
  return { id: 'selling_price', outcome: 'blocked', reason: 'unreadable' }
}

function comparisonOf(draft: CalculatedDraftRecord, selling: SellingPrice): PriceComparison {
  if (selling.state !== 'published') return { kind: 'no_selling_price' }
  if (selling.currency !== CALCULATED_PRICING_CURRENCY) return { kind: 'other_currency', currency: selling.currency }
  return { kind: 'difference', differenceMinor: BigInt(draft.result.grossMinor) - BigInt(selling.minor) }
}

/** From the stored evidence, compared exactly; trusted only when the server reproduced the calculation. */
function basisOf(draft: CalculatedDraftRecord): BasisComparison {
  // The history check has already read every evidence fraction.
  const valuationBasis = parseRationalText(draft.evidence.valuationBasis)!
  const exactNet = parseRationalText(draft.evidence.exactNet)!
  const below = compare(exactNet, valuationBasis) < 0
  const shortfall = below
    ? rational(valuationBasis.numerator * exactNet.denominator - exactNet.numerator * valuationBasis.denominator, valuationBasis.denominator * exactNet.denominator)
    : null
  return { valuationBasis, exactNet, below, shortfall }
}

function othersWith(lines: readonly number[], line: number): number[] {
  return lines.filter((each) => each !== line)
}

// ---- Recorded decisions ----------------------------------------------------------------

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/

function bindsTo(record: { draftId: number; draftRevision: number; calculationDigest: string }, draft: CalculatedDraftRecord): boolean {
  return record.draftId === draft.id && record.draftRevision === draft.revision && record.calculationDigest === draft.digest
}

function sameQuote(a: { quoteId: number; karat: number; revision: number; usdPerGram: string }, b: GoldQuoteBinding): boolean {
  return a.quoteId === b.quoteId && a.karat === b.karat && a.revision === b.revision && a.usdPerGram === b.usdPerGram
}

/**
 * The database's rules, checked again on what was read, so a broken history
 * can never read as resolved: every record belongs to this product and binds
 * to one of its drafts exactly; per draft and line, one unbroken chain with
 * one live review; at most one acknowledgement per draft, only below its
 * basis, with its exact values.
 */
function decisionHistoryOk(productId: number, drafts: readonly CalculatedDraftRecord[], reviews: readonly OverlapReviewRecord[], acknowledgements: readonly BasisAcknowledgementRecord[], approvals: readonly CalculatedPriceApprovalRecord[]): boolean {
  const byId = new Map(drafts.map((draft) => [draft.id, draft]))
  const chains = new Map<string, OverlapReviewRecord[]>()
  for (const review of reviews) {
    const draft = byId.get(review.draftId)
    if (review.productId !== productId || !draft || !bindsTo(review, draft) || !ISO_INSTANT.test(review.reviewedAt)) return false
    if (review.supersededAt !== null && !ISO_INSTANT.test(review.supersededAt)) return false
    const making = review.line === MAKING_LINE
    if (!Number.isSafeInteger(review.line) || review.line < 0 || making !== (review.identityKey === MAKING_IDENTITY_KEY) || making !== (review.review.kind === 'making')) return false
    if (review.review.kind === 'making' && review.review.makingScope !== 'specified' && review.review.makingIncludedKeys.length > 0) return false
    const key = `${review.draftId}:${review.line}`
    chains.set(key, [...(chains.get(key) ?? []), review])
  }
  for (const chain of chains.values()) {
    const ordered = [...chain].sort((a, b) => a.id - b.id)
    for (let index = 0; index < ordered.length; index += 1) {
      const review = ordered[index]
      const last = index === ordered.length - 1
      if (review.supersedes !== (index === 0 ? null : ordered[index - 1].id)) return false
      if (last !== (review.supersededAt === null)) return false
    }
  }
  const acknowledged = new Set<number>()
  for (const acknowledgement of acknowledgements) {
    const draft = byId.get(acknowledgement.draftId)
    if (acknowledgement.productId !== productId || !draft || !bindsTo(acknowledgement, draft) || !sameQuote(acknowledgement.quote, draft.quote)) return false
    if (!draft.result.belowValuationBasis || acknowledgement.valuationBasis !== draft.evidence.valuationBasis || acknowledgement.exactNet !== draft.evidence.exactNet) return false
    if (!ISO_INSTANT.test(acknowledgement.acknowledgedAt) || acknowledged.has(acknowledgement.draftId)) return false
    acknowledged.add(acknowledgement.draftId)
  }
  return approvalHistoryOk(productId, byId, reviews, acknowledgements, approvals)
}

/**
 * The approval guard's rules, checked again on what was read:
 * each approval binds one of the product's drafts exactly, with its amounts,
 * basis flag and quote; it names that draft's acknowledgement exactly when
 * below the basis, and one review of that draft for each line, in line
 * order; per draft, one unbroken supersession chain ending in its live
 * approval.
 */
function approvalHistoryOk(productId: number, drafts: ReadonlyMap<number, CalculatedDraftRecord>, reviews: readonly OverlapReviewRecord[], acknowledgements: readonly BasisAcknowledgementRecord[], approvals: readonly CalculatedPriceApprovalRecord[]): boolean {
  const reviewsById = new Map(reviews.map((review) => [review.id, review]))
  const chains = new Map<number, CalculatedPriceApprovalRecord[]>()
  for (const approval of approvals) {
    const draft = drafts.get(approval.draftId)
    if (approval.productId !== productId || !draft || !bindsTo(approval, draft) || !sameQuote(approval.quote, draft.quote)) return false
    if (approval.approved.netMinor !== draft.result.netMinor || approval.approved.taxMinor !== draft.result.taxMinor || approval.approved.grossMinor !== draft.result.grossMinor) return false
    if (approval.belowValuationBasis !== draft.result.belowValuationBasis || approval.tax.mode !== draft.inputs.tax.mode || approval.legalTaxRule !== 'unsupported') return false
    if ((approval.basisAcknowledgementId !== null) !== approval.belowValuationBasis) return false
    if (approval.basisAcknowledgementId !== null && !acknowledgements.some((each) => each.id === approval.basisAcknowledgementId && each.draftId === draft.id)) return false
    if (approval.overlapReviewIds.length !== draft.inputs.charges.length + 1) return false
    if (approval.overlapReviewIds.some((id, line) => { const review = reviewsById.get(id); return !review || review.draftId !== draft.id || review.line !== line })) return false
    if (!ISO_INSTANT.test(approval.approvedAt) || !ISO_INSTANT.test(approval.authSignedInAt) || (approval.supersededAt !== null && !ISO_INSTANT.test(approval.supersededAt))) return false
    chains.set(approval.draftId, [...(chains.get(approval.draftId) ?? []), approval])
  }
  for (const chain of chains.values()) {
    const ordered = [...chain].sort((a, b) => a.id - b.id)
    for (let index = 0; index < ordered.length; index += 1) {
      const approval = ordered[index]
      if (approval.supersedes !== (index === 0 ? null : ordered[index - 1].id)) return false
      if ((index === ordered.length - 1) !== (approval.supersededAt === null)) return false
    }
  }
  return true
}

type ChargeLine = { category: ChargeCategory; identity: ChargeIdentity; identityKey: string | null; amountUsd: string }

/** The live review that applies to this line of this draft, and how many earlier reviews of it were superseded. */
function lineReviews(draft: CalculatedDraftRecord, line: number, identityKey: string | null, reviews: readonly OverlapReviewRecord[]): { live: OverlapReviewRecord | null; superseded: number } {
  const ofLine = reviews.filter((review) => review.draftId === draft.id && review.line === line)
  const live = ofLine.find((review) => review.supersededAt === null) ?? null
  const applies = live !== null && identityKey !== null && live.identityKey === identityKey && bindsTo(live, draft)
  return { live: applies ? live : null, superseded: ofLine.filter((review) => review.supersededAt !== null).length }
}

/** Every charge line, canonical when the engine accepted the inputs, with the facts a reviewer should look at and its review state. */
function overlapLines(draft: CalculatedDraftRecord, price: CalculatedPrice | null, reviews: readonly OverlapReviewRecord[]): OverlapLine[] {
  const making = price?.input.making ?? draft.inputs.making
  const charges: ChargeLine[] = price
    ? price.input.charges.map((charge) => ({ category: charge.category, identity: charge.identity, identityKey: charge.identityKey, amountUsd: charge.amountUsd }))
    : draft.inputs.charges.map((charge) => ({ category: charge.category, identity: charge.identity, identityKey: null, amountUsd: charge.amountUsd }))
  const byInvoice = new Map<string, number[]>()
  const byCategory = new Map<string, number[]>()
  charges.forEach((charge, index) => {
    const line = index + 1
    if (charge.identity.kind === 'invoice_line') {
      const invoice = JSON.stringify([charge.identity.supplierId, charge.identity.invoiceId])
      byInvoice.set(invoice, [...(byInvoice.get(invoice) ?? []), line])
    }
    byCategory.set(charge.category, [...(byCategory.get(charge.category) ?? []), line])
  })

  // The making declaration: an identity key only exists when the engine accepted the stored inputs.
  const makingReview = lineReviews(draft, MAKING_LINE, price ? MAKING_IDENTITY_KEY : null, reviews)
  const declaration = makingReview.live?.review.kind === 'making' ? makingReview.live.review : null
  const includedKeys = new Set(declaration?.makingIncludedKeys ?? [])
  const makingState: OverlapReviewState = !declaration ? 'not_reviewed' : declaration.makingScope === 'unknown' ? 'unresolved' : 'resolved'
  const includedLines = charges.flatMap((charge, index) => (charge.identityKey !== null && includedKeys.has(charge.identityKey) ? [index + 1] : []))

  const lines: OverlapLine[] = [{
    line: 0, kind: 'making', making, cost: draft.evidence.makingCost, includedLines,
    review: makingState, live: makingReview.live, superseded: makingReview.superseded,
    signals: declaration && declaration.makingScope !== 'unknown' ? [] : [{ code: 'making_scope_undeclared' }],
  }]
  charges.forEach((charge, index) => {
    const line = index + 1
    const signals: OverlapSignal[] = []
    if (charge.identity.kind === 'invoice_line') {
      const shared = othersWith(byInvoice.get(JSON.stringify([charge.identity.supplierId, charge.identity.invoiceId])) ?? [], line)
      if (shared.length) signals.push({ code: 'shared_invoice', lines: shared })
    }
    const sameCategory = othersWith(byCategory.get(charge.category) ?? [], line)
    if (sameCategory.length) signals.push({ code: 'same_category', lines: sameCategory })
    const { live, superseded } = lineReviews(draft, line, charge.identityKey, reviews)
    const decision = live?.review.kind === 'charge' ? live.review.decision : null
    let review: OverlapReviewState = 'not_reviewed'
    if (decision) {
      const included = charge.identityKey !== null && includedKeys.has(charge.identityKey)
      // Consistency is judged only against a declared scope; an undeclared or unknown scope blocks on the making line itself.
      const declared = declaration !== null && declaration.makingScope !== 'unknown'
      if (decision === 'distinct') review = declared && included ? 'inconsistent' : 'resolved'
      else review = declared && !included ? 'inconsistent' : 'correction_required'
    }
    lines.push({ line, kind: 'charge', ...charge, review, live, superseded, signals })
  })
  return lines
}

function countsOf(lines: readonly OverlapLine[]): OverlapCounts {
  const count = (state: OverlapReviewState) => lines.filter((line) => line.review === state).length
  return { total: lines.length, resolved: count('resolved'), notReviewed: count('not_reviewed'), unresolved: count('unresolved'), correctionRequired: count('correction_required'), inconsistent: count('inconsistent') }
}

/** True when the stored digest is the SHA-256 of the statement rebuilt from the approval's own values with this code. */
function statementMatches(approval: CalculatedPriceApprovalRecord, digest: (text: string) => string): boolean {
  try {
    const paragraphs = approvalStatement({
      grossMinor: approval.approved.grossMinor, netMinor: approval.approved.netMinor, taxMinor: approval.approved.taxMinor,
      draftRevision: approval.draftRevision, calculationDigest: approval.calculationDigest, quoteId: approval.quote.quoteId, karat: approval.quote.karat,
      taxMode: approval.tax.mode, taxRatePercent: approval.tax.ratePercent, statedJurisdiction: approval.tax.statedJurisdiction,
      basisAcknowledgementId: approval.basisAcknowledgementId, selling: approval.selling,
    })
    return digest(approvalStatementText(paragraphs)) === approval.statementDigest
  } catch {
    return false
  }
}

interface ApprovalContext {
  readonly draft: CalculatedDraftRecord
  readonly isCurrent: boolean
  readonly verified: boolean
  readonly price: CalculatedPrice | null
  readonly quoteCurrent: boolean
  readonly storeUsd: boolean
  readonly basis: BasisComparison
  readonly acknowledgementRecord: BasisAcknowledgementRecord | null
  readonly overlap: readonly OverlapLine[]
  readonly level: ReadinessLevel
  readonly approvals: readonly CalculatedPriceApprovalRecord[]
  readonly input: ReadinessInput
}

/**
 * The draft's live approval against every binding, and
 * the binding a new approval would need. A live approval is "approved" only
 * while every binding still holds; otherwise it is "stale", with each reason.
 */
function assessApproval(context: ApprovalContext): DraftApproval {
  const { draft, isCurrent, verified, price, basis, acknowledgementRecord, overlap, level, input } = context
  const ofDraft = context.approvals.filter((approval) => approval.draftId === draft.id)
  const live = ofDraft.find((approval) => approval.supersededAt === null) ?? null
  const superseded = ofDraft.filter((approval) => approval.supersededAt !== null).length
  const sellingFacts = input.sellingFacts ?? null
  const reasons: ApprovalStaleReason[] = []
  if (live) {
    if (!isCurrent) reasons.push('draft_replaced')
    if (!verified) reasons.push('not_reproduced')
    if (!context.quoteCurrent) reasons.push('quote_changed')
    if (verified) {
      // Reviews and the acknowledgement apply only to a reproduced calculation; without one they are not compared.
      const liveIds = overlap.map((line) => line.live?.id ?? null)
      if (overlap.some((line) => line.review !== 'resolved') || live.overlapReviewIds.length !== liveIds.length || live.overlapReviewIds.some((id, line) => id !== liveIds[line])) reasons.push('reviews_changed')
      const applicable = basis.below ? acknowledgementRecord?.id ?? null : null
      if (live.basisAcknowledgementId !== applicable || (basis.below && applicable === null)) reasons.push('acknowledgement_changed')
    }
    if (!sellingFacts || !sameSellingFacts(live.selling, sellingFacts)) reasons.push('selling_price_changed')
    if (!context.storeUsd) reasons.push('store_currency')
    if (live.statementVersion !== (input.currentApprovalStatementVersion ?? APPROVAL_STATEMENT_VERSION) || !statementMatches(live, input.digest)) reasons.push('statement_changed')
  }
  const binding: ApprovalBinding | null = isCurrent && verified && price && level === 'ready_for_approval' && sellingFacts && overlap.every((line) => line.live !== null)
    && (!basis.below || acknowledgementRecord !== null)
    ? {
      calculation: { draftId: draft.id, draftRevision: draft.revision, calculationDigest: draft.digest, quote: { id: draft.quote.quoteId, revision: draft.quote.revision, karat: draft.quote.karat, usdPerGram: draft.quote.usdPerGram } },
      approved: { netMinor: draft.result.netMinor, taxMinor: draft.result.taxMinor, grossMinor: draft.result.grossMinor },
      tax: { mode: price.input.tax.mode, ratePercent: price.input.tax.ratePercent },
      overlapReviewIds: overlap.map((line) => line.live!.id),
      basisAcknowledgementId: basis.below ? acknowledgementRecord!.id : null,
      sellingPrice: sellingFacts,
      expectedApprovalId: live?.id ?? null,
    }
    : null
  return { state: !live ? 'none' : reasons.length ? 'stale' : 'approved', live, staleReasons: reasons, superseded, binding }
}

function assessDraft(draft: CalculatedDraftRecord, current: CalculatedDraftRecord, quotes: GoldQuoteHistory, input: ReadinessInput, reviews: readonly OverlapReviewRecord[], acknowledgements: readonly BasisAcknowledgementRecord[], approvals: readonly CalculatedPriceApprovalRecord[]): DraftReadiness {
  const reproduction = reproduce(draft, input.digest)
  const price = reproduction.ok ? reproduction.price : null
  const basis = basisOf(draft)
  const verified = reproduction.ok && reproduction.reason === 'reproduced'
  // A review applies to a line only for a calculation the server reproduced.
  const overlap = overlapLines(draft, price, verified ? reviews : [])
  const counts = countsOf(overlap)
  const isCurrent = draft.supersededAt === null && draft.id === current.id
  const binding: BelowBasisAcknowledgementBinding | null = verified && basis.below
    ? { productId: draft.productId, draftId: draft.id, draftRevision: draft.revision, calculationDigest: draft.digest, quote: draft.quote, valuationBasis: draft.evidence.valuationBasis, exactNet: draft.evidence.exactNet }
    : null
  const ofDraft = acknowledgements.find((acknowledgement) => acknowledgement.draftId === draft.id) ?? null
  const matches = binding !== null && ofDraft !== null && bindsTo(ofDraft, draft) && sameQuote(ofDraft.quote, draft.quote)
    && ofDraft.valuationBasis === binding.valuationBasis && ofDraft.exactNet === binding.exactNet
  const statementVersion = input.currentStatementVersion ?? BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION
  const acknowledgementRecord = matches && ofDraft.statementVersion === statementVersion ? ofDraft : null
  const outdatedAcknowledgement = matches && acknowledgementRecord === null ? ofDraft : null
  const quote = quoteCheck(draft, quotes)
  const storeUsd = input.storeCurrency === CALCULATED_PRICING_CURRENCY
  const assessed: ReadinessCheck[] = [
    reproduction.ok ? { id: 'calculation_valid', outcome: 'satisfied', reason: 'accepted' } : { id: 'calculation_valid', outcome: 'blocked', reason: 'engine_refused' },
    !reproduction.ok ? { id: 'server_reproduction', outcome: 'blocked', reason: 'not_reproducible' }
      : reproduction.reason === 'reproduced' ? { id: 'server_reproduction', outcome: 'satisfied', reason: 'reproduced' }
        : { id: 'server_reproduction', outcome: 'blocked', reason: reproduction.reason },
    isCurrent ? { id: 'current_revision', outcome: 'satisfied', reason: 'current', currentRevision: current.revision } : { id: 'current_revision', outcome: 'blocked', reason: 'superseded', currentRevision: current.revision },
    quote,
    storeUsd ? { id: 'store_currency', outcome: 'satisfied', reason: 'usd', currency: input.storeCurrency } : { id: 'store_currency', outcome: 'blocked', reason: 'not_usd', currency: input.storeCurrency },
    sellingCheck(input.selling),
    !verified ? { id: 'making_overlap', outcome: 'blocked', reason: 'not_verifiable', counts }
      : counts.resolved === counts.total ? { id: 'making_overlap', outcome: 'recorded', reason: 'resolved', counts } : { id: 'making_overlap', outcome: 'blocked', reason: 'pending', counts },
    !verified ? { id: 'valuation_basis', outcome: 'blocked', reason: 'not_verifiable' }
      : !basis.below ? { id: 'valuation_basis', outcome: 'satisfied', reason: 'at_or_above' }
        : acknowledgementRecord ? { id: 'valuation_basis', outcome: 'recorded', reason: 'acknowledged' }
          // Fails closed: a stranded draft is blocked, not offered as an owner action it cannot take.
          : outdatedAcknowledgement ? { id: 'valuation_basis', outcome: 'blocked', reason: 'acknowledgement_outdated' }
            : { id: 'valuation_basis', outcome: 'owner_decision', reason: 'below' },
  ]
  // The tax confirmation never changes the level (readinessLevel), so the level is known before the approval is assessed.
  const level = readinessLevel(assessed)
  const approval = assessApproval({ draft, isCurrent, verified, price, quoteCurrent: quote.outcome === 'satisfied', storeUsd, basis, acknowledgementRecord, overlap, level, approvals, input })
  const checks: ReadinessCheck[] = [
    ...assessed,
    approval.state === 'approved' && approval.live
      ? { id: 'tax_confirmation', outcome: 'recorded', reason: 'confirmed', approvalId: approval.live.id }
      : { id: 'tax_confirmation', outcome: 'owner_decision', reason: 'at_approval' },
    { id: 'tax_validation', outcome: 'warning', reason: 'unsupported' },
  ]
  return {
    draft,
    level,
    checks,
    comparison: comparisonOf(draft, input.selling),
    basis,
    overlap,
    acknowledgement: binding,
    acknowledgementRecord,
    outdatedAcknowledgement,
    recordable: isCurrent && verified && quote.outcome === 'satisfied',
    inapplicable: {
      reviews: reviews.filter((review) => review.supersededAt === null && review.draftId !== draft.id).length,
      acknowledgements: acknowledgements.filter((acknowledgement) => acknowledgement.draftId !== draft.id).length,
      approvals: approvals.filter((each) => each.supersededAt === null && each.draftId !== draft.id).length,
    },
    approval,
  }
}

/**
 * Assesses every saved revision of one product, the current one first. Fails
 * closed: a draft, quote or decision history that does not pass its
 * invariant check is "unverifiable" and nothing is assessed.
 */
/**
 * Whether engine v1 may still receive new approvals, read from the one constant
 * (src/domain/pricing-engine-acceptance.ts), never decided here. The server applies the same constant itself (the
 * approval route, the verdict of the activation and of the publication), so `assessCalculatedPriceReadiness` keeps its
 * result byte for byte; the screen reads this beside it and offers no approval or activation when it is false
 * (`engine_changed`: always the case now that engine v1 is retired). `accepted` is a test seam only.
 */
export function engineV1AcceptedForNewApprovals(accepted: (engine: string) => boolean = isPricingEngineAcceptedForNewApprovals): boolean {
  return accepted(CALCULATED_DRAFT_ENGINE)
}

export function assessCalculatedPriceReadiness(input: ReadinessInput): ProductReadiness {
  const drafts = analyzeCalculatedDraftHistory(input.drafts, input.productId)
  if (!drafts.ok) return { kind: 'unverifiable', history: 'drafts' }
  const quotes = analyzeGoldQuoteHistory(input.quotes)
  if (!quotes.ok) return { kind: 'unverifiable', history: 'quotes' }
  const reviews = input.reviews ?? []
  const acknowledgements = input.acknowledgements ?? []
  const approvals = input.approvals ?? []
  if (!decisionHistoryOk(input.productId, drafts.history.revisions, reviews, acknowledgements, approvals)) return { kind: 'unverifiable', history: 'decisions' }
  const current = drafts.history.current
  if (!current) return { kind: 'none' }
  const [first, ...earlier] = drafts.history.revisions.map((draft) => assessDraft(draft, current, quotes.history, input, reviews, acknowledgements, approvals))
  return { kind: 'assessed', current: first, earlier }
}
