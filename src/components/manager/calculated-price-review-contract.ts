// The shared contract of the two records of decisions the owner takes on a calculation:
// making-charge overlap reviews and below-valuation-basis acknowledgements.
//
// Pure: no database, clock, network or Payload. The write service and its
// routes (src/cms/calculated-price-reviews.ts), the collections, the
// readiness evaluator and the French controls all read this vocabulary, so
// the database enums, the request parsers and the screen cannot drift apart.
//
// Neither record approves, publishes or changes a price. A review never
// changes, removes or merges a charge: a charge found wholly or partly
// included in the making charge needs a corrected draft (a new revision),
// never an automatic adjustment. Both records bind to one exact saved
// calculation; a new revision, calculation or quote makes them inapplicable.

import type { Karat } from '@/domain/gold-quote'

/** The making-charge declaration for one exact revision. */
export const MAKING_SCOPES = Object.freeze(['none', 'specified', 'unknown'] as const)
export type MakingScope = (typeof MAKING_SCOPES)[number]

/** The decision on one itemized charge against the making charge. */
export const CHARGE_DECISIONS = Object.freeze(['distinct', 'included_in_making', 'partially_included'] as const)
export type ChargeDecision = (typeof CHARGE_DECISIONS)[number]

/** French labels of the decisions, shared by the server-rendered section and the controls. */
export const makingScopeText: Record<MakingScope, { title: string; description: string }> = {
  none: { title: 'Ne comprend aucun des frais détaillés', description: 'La façon ne couvre aucun des services listés en frais détaillés.' },
  specified: { title: 'Comprend des services précisés', description: 'Cochez les frais détaillés que la façon comprend déjà, et décrivez son contenu dans le motif.' },
  unknown: { title: 'Contenu inconnu', description: 'Reste non résolu : l’approbation restera bloquée.' },
}

export const chargeDecisionText: Record<ChargeDecision, { title: string; description: string }> = {
  distinct: { title: 'Distinct de la façon', description: 'Service facturé à part, que la façon ne comprend pas.' },
  included_in_making: { title: 'Déjà compris dans la façon', description: 'Compté deux fois : une nouvelle révision du calcul devra le retirer.' },
  partially_included: { title: 'Compris en partie dans la façon', description: 'Une nouvelle révision du calcul devra corriger son montant.' },
}

/** Line 0 is the making charge; lines 1..n are the itemized charges, numbered as the editor numbers them. */
export const MAKING_LINE = 0
export const MAKING_IDENTITY_KEY = 'making'

/** Technical bounds (an engineering choice), counted in UTF-16 code units like the engine's identities. */
export const MAX_EVIDENCE_REFERENCE_LENGTH = 500
export const MAX_REVIEW_REASON_LENGTH = 2000
/** Same envelope as the calculated-draft save request. */
export const MAX_REVIEW_REQUEST_BYTES = 1_048_576

/**
 * The acknowledgement statement in force.
 * The record stores this version with the exact values; the text below is
 * the one shown for it. Changing a word requires a new version, and an
 * acknowledgement recorded under another version no longer applies.
 */
export const BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION = 'below-basis-v1'

export interface BasisStatementValues {
  readonly draftRevision: number
  readonly calculationDigest: string
  readonly quoteId: number
  /** Formatted exact amounts (formatExactUsd), compared before rounding. */
  readonly exactNet: string
  readonly shortfall: string
  readonly valuationBasis: string
}

/** The three paragraphs of statement `below-basis-v1`, filled with the exact binding. */
export function basisAcknowledgementStatement(values: BasisStatementValues): readonly string[] {
  return [
    `Je reconnais que, pour ce bijou, ce brouillon (révision ${values.draftRevision}) et ce calcul (empreinte SHA-256 ${values.calculationDigest}, cours de l’or n° ${values.quoteId}), le prix hors taxe exact (${values.exactNet}) est inférieur de ${values.shortfall} à la base de valorisation or + façon + frais (${values.valuationBasis}), comparés exactement avant arrondi.`,
    'Cette base est une valorisation de vente, pas un coût d’achat : l’écart n’est pas une perte constatée.',
    'Cet accusé de réception n’approuve ni ne publie aucun prix et ne modifie pas le prix de vente. Il ne vaut que pour ce calcul ; toute nouvelle révision ou tout autre cours en exigera un nouveau.',
  ]
}

/** The exact calculation a decision binds to: the draft, its revision, its digest and its gold-quote binding. */
export interface ReviewedCalculation {
  readonly draftId: number
  readonly draftRevision: number
  readonly calculationDigest: string
  readonly quote: { readonly id: number; readonly revision: number }
}

export type ReviewDecision =
  | { readonly kind: 'making'; readonly makingScope: MakingScope; readonly makingIncludedKeys: readonly string[] }
  | { readonly kind: 'charge'; readonly decision: ChargeDecision }

export interface OverlapReviewRequest {
  readonly calculation: ReviewedCalculation
  readonly line: number
  readonly identityKey: string
  /** The line's live review the owner saw, or null when none was recorded: a compare-and-set. */
  readonly expectedReviewId: number | null
  readonly review: ReviewDecision
  readonly evidenceReference: string
  readonly reason: string
}

export interface BasisAcknowledgementRequest {
  readonly calculation: ReviewedCalculation & { readonly quote: { readonly id: number; readonly revision: number; readonly karat: Karat; readonly usdPerGram: string } }
  /** The stored evidence, "n/d", exactly as the draft holds it. */
  readonly valuationBasis: string
  readonly exactNet: string
  readonly statementVersion: string
}

export interface DecisionAuthor {
  readonly id: number
  /** The account e-mail, as for gold quotes and drafts. */
  readonly label: string
}

/** One stored overlap review, as the screen and the evaluator read it. */
export interface OverlapReviewRecord {
  readonly id: number
  readonly productId: number
  readonly draftId: number
  readonly draftRevision: number
  readonly calculationDigest: string
  readonly line: number
  readonly identityKey: string
  readonly review: ReviewDecision
  readonly evidenceReference: string
  readonly reason: string
  readonly reviewedBy: DecisionAuthor
  /** Database time of the review. */
  readonly reviewedAt: string
  readonly supersedes: number | null
  /** Null while it is the line's live review. */
  readonly supersededAt: string | null
}

/** One stored below-basis acknowledgement. */
export interface BasisAcknowledgementRecord {
  readonly id: number
  readonly productId: number
  readonly draftId: number
  readonly draftRevision: number
  readonly calculationDigest: string
  readonly quote: { readonly quoteId: number; readonly karat: Karat; readonly revision: number; readonly usdPerGram: string }
  readonly valuationBasis: string
  readonly exactNet: string
  readonly statementVersion: string
  readonly acknowledgedBy: DecisionAuthor
  /** Database time of the acknowledgement. */
  readonly acknowledgedAt: string
}

/**
 * Something visible: a character that is neither white space nor a control
 * nor a format character (zero-width and bidirectional marks). Evidence made
 * only of invisible characters would read as blank.
 */
const VISIBLE = /[^\p{White_Space}\p{Cc}\p{Cf}]/u

/**
 * Refused anywhere in the text: control characters other than tab, line feed
 * and carriage return (PostgreSQL refuses NUL, so it would surface as a
 * failure, not a refusal), and lone surrogates (they would not be stored as
 * sent). The engine's identities follow the same idea.
 */
const REFUSED = /(?![\t\n\r])\p{Cc}|\p{Cs}/u

/** Why free text is refused, so the dialog can say so. */
export type FreeTextProblem = 'too_long' | 'refused_character' | 'nothing_visible'

/** The reason free text is refused, or null when it is accepted: more than `max` code units, a refused character, or nothing visible. */
export function freeTextProblem(value: string, max: number): FreeTextProblem | null {
  if (value.length > max) return 'too_long'
  if (REFUSED.test(value)) return 'refused_character'
  if (!VISIBLE.test(value)) return 'nothing_visible'
  return null
}

/** True for free text with at least one visible character, no refused character, within `max` code units. */
export function isBoundedText(value: unknown, max: number): value is string {
  return typeof value === 'string' && freeTextProblem(value, max) === null
}
