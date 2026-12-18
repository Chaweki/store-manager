// Statement `calculated-approval-v2` and the approval vocabulary of engine v2 drafts.
//
// A new module beside the frozen statement v1 (`calculated-price-approval-contract.ts`), which stays
// the statement of every engine v1 approval: v2 makes no v1 approval stale. What v1's text says word for word
// is taken from v1 itself (paragraphs 4 and 5, the joining, the tax label and rate), never copied.
//
// Pure: no database, clock, network or Node-only module; the write service, its route, the evaluator and the dialog can
// all read it. The record stores the version below and the SHA-256 of the exact text: v1's digest helper
// `calculationDigest` (src/cms/calculated-price-drafts.ts, the SHA-256 hex of the UTF-8 text) applies unchanged to
// `approvalStatementTextV2(approvalStatementV2(values))`. The database checks only the version's form (a check
// constraint, `statement_version ~ '^[a-z0-9][a-z0-9.-]{0,63}$'`), so v2 needs no schema change.

import type { TaxMode } from '@/domain/calculated-pricing'
import { CALCULATED_PRICING_BOUNDS } from '@/domain/calculated-pricing'
import { PROFILE_KINDS, isStoredProfileLabel, type DraftBindingsV2 } from '@/domain/calculated-price-draft-v2'
import { isRegistryCurrency, type RegistryCurrency } from '@/domain/currency-registry'
import { formatScaled, parseScaledDecimal } from '@/domain/exact-rational'
import { maxIncrementFor } from '@/domain/pricing-bounds-v2'
import {
  APPROVAL_STALE_REASONS,
  STATED_JURISDICTION,
  approvalOutcome,
  approvalStatement,
  approvalStatementText,
  type ApprovalOutcome,
  type SellingFacts,
} from './calculated-price-approval-contract'
import {
  StatementV2ValueError,
  checkStatementCalculation,
  isStatementId,
  sellingFactsTextV2,
  statementAmountPerGram,
  statementAmounts,
  statementGoldMode,
  statementIncrement,
  statementProfileKind,
  statementRateText,
  statementUnit,
} from './statement-v2-format'

/**
 * The approval statement of engine v2 drafts. Changing a word requires a new version; the words
 * (« source de taux », « taux n° », « palier d’arrondi », « règles d’arrondi de la boutique », « saisi
 * directement », « converti ») bind the screens.
 */
export const APPROVAL_STATEMENT_VERSION_V2 = 'calculated-approval-v2'

export interface ApprovalStatementValuesV2 {
  /** `{C}`: the draft's selling currency (`pricing_currency`), named by its ISO code. */
  readonly sellingCurrency: RegistryCurrency
  /** `{G}`, `{N}`, `{T}`: the draft's stored minor units, as canonical integer strings. */
  readonly grossMinor: string
  readonly netMinor: string
  readonly taxMinor: string
  /** `{rev}` */
  readonly draftRevision: number
  /** `{digest}`: the draft's calculation digest. */
  readonly calculationDigest: string
  /**
   * The draft's bindings by value, in `DraftBindingsV2`'s shape: the quote (`{qId}`, `{karat}`, `{qAmount}` in the
   * quote's currency), the profile and rate entry (`{pLabel}`, `{pKind}`, `{rId}`, `{rateText}`) — both null in direct
   * mode, both set in converted mode — and the store rules (`{sRev}`, `{k}`).
   */
  readonly bindings: DraftBindingsV2
  /** v1's: the draft's canonical tax mode and rate ("19.0000"), and the jurisdiction the owner typed. */
  readonly taxMode: TaxMode
  readonly taxRatePercent: string
  readonly statedJurisdiction: string
  /** `{ackId}`: the acknowledgement that applies when the draft is below its basis, or null. */
  readonly basisAcknowledgementId: number | null
  /** `{selling}`: the product's selling-price facts the approval binds. */
  readonly selling: SellingFacts
}

/** v1's inert values: they fill v1's paragraphs that v2 discards, and reach no v2 text. */
const V1_INERT = Object.freeze({
  grossMinor: '1', netMinor: '1', taxMinor: '0', draftRevision: 1, calculationDigest: '0'.repeat(64), quoteId: 1, karat: 18 as const,
  selling: Object.freeze({ status: null, pricingMethod: null, priceMinor: null, customPriceMinor: null, calculatedPriceMinor: null, currency: null }),
})

/**
 * Paragraphs 4 and 5 are v1's paragraphs 2 and 3, word for word: v1's own function writes them, so they cannot
 * drift from v1. Only the declaration (mode, rate, jurisdiction) and the acknowledgement reach them; v1's other
 * paragraphs, filled with the inert values above, are discarded.
 */
function v1DeclarationParagraphs(values: ApprovalStatementValuesV2): readonly [string, string] {
  if (values.taxMode !== 'exclusive' && values.taxMode !== 'inclusive') throw new StatementV2ValueError('tax')
  const bound = CALCULATED_PRICING_BOUNDS.taxRatePercent
  const rate = parseScaledDecimal(values.taxRatePercent, bound.scale)
  if (!rate.ok || formatScaled(rate.units, bound.scale) !== values.taxRatePercent || rate.units < bound.min || rate.units > bound.max) {
    throw new StatementV2ValueError('tax')
  }
  if (typeof values.statedJurisdiction !== 'string' || !STATED_JURISDICTION.test(values.statedJurisdiction)) throw new StatementV2ValueError('jurisdiction')
  if (!(values.basisAcknowledgementId === null || isStatementId(values.basisAcknowledgementId))) throw new StatementV2ValueError('acknowledgement')
  const v1 = approvalStatement({
    ...V1_INERT,
    taxMode: values.taxMode,
    taxRatePercent: values.taxRatePercent,
    statedJurisdiction: values.statedJurisdiction,
    basisAcknowledgementId: values.basisAcknowledgementId,
  })
  return [v1[1], v1[2]]
}

/** Paragraph 3: the rounding the engine applied, as engine v2 does it. */
function roundingParagraph(bindings: DraftBindingsV2, currency: RegistryCurrency): string {
  const rules = bindings.storeRules
  const unit = statementUnit(currency)
  const separately = `Arrondi : le hors taxe exact et le TTC exact sont arrondis chacun une seule fois, séparément, à ${unit} près (au plus proche ; à mi-chemin, vers le haut) ; la taxe est la différence entre ces deux montants arrondis.`
  if (typeof rules !== 'object' || rules === null) throw new StatementV2ValueError('storeRules')
  if (rules.kind === 'none') {
    if (rules.increment !== 1) throw new StatementV2ValueError('storeRules')
    return `${separately} Aucune règle d’arrondi de la boutique n’est enregistrée.`
  }
  if (rules.kind !== 'revision' || !isStatementId(rules.revisionId) || !isStatementId(rules.revision)
    || !Number.isSafeInteger(rules.increment) || rules.increment < 1 || BigInt(rules.increment) > maxIncrementFor(currency)) {
    throw new StatementV2ValueError('storeRules')
  }
  if (rules.increment === 1) return `${separately} Les règles d’arrondi de la boutique (révision ${rules.revision}) ne fixent aucun palier pour ${currency}.`
  return `Arrondi : selon les règles d’arrondi de la boutique (révision ${rules.revision}), le TTC exact est d’abord arrondi au multiple de ${statementIncrement(rules.increment, currency)} le plus proche (à mi-chemin, vers le haut) ; le hors taxe est ensuite ce TTC arrondi divisé par (1 + taux de taxe), arrondi à ${unit} près (au plus proche ; à mi-chemin, vers le haut) ; la taxe est la différence entre ces deux montants arrondis.`
}

/**
 * The six paragraphs of statement `calculated-approval-v2`, filled with the exact values. Every value is checked
 * in its stored form first; a value that is not is refused with a `StatementV2ValueError` and no text is returned.
 */
export function approvalStatementV2(values: ApprovalStatementValuesV2): readonly string[] {
  const currency = values.sellingCurrency
  if (!isRegistryCurrency(currency)) throw new StatementV2ValueError('currency')
  const amounts = statementAmounts(values.grossMinor, values.netMinor, values.taxMinor, currency)
  checkStatementCalculation(values.draftRevision, values.calculationDigest)
  const bindings = values.bindings
  if (typeof bindings !== 'object' || bindings === null) throw new StatementV2ValueError('quote')
  const { quote, profile, rateEntry } = bindings
  const mode = statementGoldMode(currency, quote, rateEntry)
  if (mode === 'direct' && profile !== null) throw new StatementV2ValueError('profile')
  if (mode === 'converted' && (typeof profile !== 'object' || profile === null || !isStatementId(profile.profileId)
    || !(PROFILE_KINDS as readonly unknown[]).includes(profile.kind) || !isStoredProfileLabel(profile.label))) {
    throw new StatementV2ValueError('profile')
  }
  const [declaration, reviews] = v1DeclarationParagraphs(values)
  const qAmount = statementAmountPerGram(quote.amountPerGram, quote.currency)
  const gold = mode === 'direct' || rateEntry === null || profile === null
    ? `Prix de l’or : cours de l’or n° ${quote.quoteId}, karat ${quote.karat}, ${qAmount} par gramme, saisi directement dans la monnaie de vente ; aucun taux de change n’est utilisé.`
    : `Prix de l’or : cours de l’or n° ${quote.quoteId}, karat ${quote.karat}, ${qAmount} par gramme, converti en ${currency} avec le taux n° ${rateEntry.rateEntryId} de la source de taux « ${profile.label} » (type : ${statementProfileKind(profile.kind)}) : ${statementRateText(rateEntry.rate, rateEntry.base, rateEntry.quote)}. Seule la valeur de l’or est convertie ; la façon et les frais sont saisis en ${currency}.`
  const converted = mode === 'converted' && rateEntry !== null && profile !== null
    ? `, ainsi que si le taux n° ${rateEntry.rateEntryId} est remplacé ou si la source de taux « ${profile.label} » est désactivée`
    : ''
  return [
    `J’approuve, pour ce bijou, le prix calculé de ${amounts.gross} TTC (hors taxe : ${amounts.net} ; taxe : ${amounts.tax}), dans la monnaie de vente ${currency}, issu de ce brouillon (révision ${values.draftRevision}) et de ce calcul (empreinte SHA-256 ${values.calculationDigest}).`,
    gold,
    roundingParagraph(bindings, currency),
    declaration,
    reviews,
    `Cette approbation ne publie aucun prix et ne modifie pas le prix de vente actuel (${sellingFactsTextV2(values.selling)}). Elle devient périmée si la révision, le cours de l’or, un examen ou le prix de vente change, si la monnaie de la boutique change ou si le palier d’arrondi de la boutique pour ${currency} change${converted} ; la publication reste une opération distincte.`,
  ]
}

/** The exact text whose SHA-256 an approval stores: v1's joining (the paragraphs, separated by one blank line). */
export const approvalStatementTextV2: (paragraphs: readonly string[]) => string = approvalStatementText

// ---- Approval state, for the screen, the verdict and the routes ----------------------------------------------------

/**
 * The reasons engine v2 adds, in a fixed order. `engine_changed` is applied by the evaluator, the verdict, the
 * publication check and the routes only, from `PRICING_ENGINES_ACCEPTED_FOR_NEW_APPROVALS`
 * (src/domain/pricing-engine-acceptance.ts): no database guard enforces it.
 */
export const APPROVAL_STALE_REASONS_ADDED_V2 = Object.freeze(['rate_changed', 'profile_changed', 'store_rounding_changed', 'engine_changed'] as const)
export type ApprovalStaleReasonAddedV2 = (typeof APPROVAL_STALE_REASONS_ADDED_V2)[number]

/** Why a live approval no longer matches its draft: v1's reasons, in v1's order (unchanged), then engine v2's. */
export const APPROVAL_STALE_REASONS_V2 = Object.freeze([...APPROVAL_STALE_REASONS, ...APPROVAL_STALE_REASONS_ADDED_V2] as const)
export type ApprovalStaleReasonV2 = (typeof APPROVAL_STALE_REASONS_V2)[number]

/** The approval route's answers for an engine v2 draft: v1's, and a 409 naming one of the reasons engine v2 adds. */
export type ApprovalOutcomeV2 = ApprovalOutcome | { readonly status: ApprovalStaleReasonAddedV2 }

/** Only an answer that states what happened is believed; every v1 answer is read exactly as v1 reads it. */
export function approvalOutcomeV2(status: number, body: unknown): ApprovalOutcomeV2 {
  const answer = body && typeof body === 'object' ? body as Record<string, unknown> : null
  const added = APPROVAL_STALE_REASONS_ADDED_V2.find((each) => each === answer?.status)
  if (status === 409 && added) return { status: added }
  return approvalOutcome(status, body)
}
