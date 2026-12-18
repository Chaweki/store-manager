// Statement `calculated-activation-v2` and the activation answers of engine v2 approvals.
//
// A new module beside statement `calculated-activation-v1` (`calculated-price-activation-contract.ts`, unchanged),
// which stays the statement of every engine v1 approval; v1 printed every amount with `statementUsd`, so a v2 approval
// in another currency needs this one. Paragraph 3 is v1's third paragraph, taken from v1 itself.
//
// Pure: no database, clock, network or Node-only module. The record stores the version below and the SHA-256 of the
// exact text: v1's digest helper `calculationDigest` (src/cms/calculated-price-drafts.ts) applies unchanged to
// `activationStatementTextV2(activationStatementV2(values))`. The statement describes no rounding: it restates the
// approval's stored amounts, and names the store increment only as a binding publication checks again.

import type { DraftBindingsV2 } from '@/domain/calculated-price-draft-v2'
import { isRegistryCurrency, type RegistryCurrency } from '@/domain/currency-registry'
import {
  ACTIVATION_MOVED,
  activationOutcome,
  activationStatement,
  activationStatementText,
  type ActivationOutcome,
} from './calculated-price-activation-contract'
import type { SellingFacts } from './calculated-price-approval-contract'
import { APPROVAL_STALE_REASONS_ADDED_V2, type ApprovalStaleReasonAddedV2 } from './calculated-price-approval-contract-v2'
import {
  StatementV2ValueError,
  checkStatementCalculation,
  isStatementId,
  sellingFactsTextV2,
  statementAmounts,
  statementGoldMode,
  statementRateText,
} from './statement-v2-format'

/** The activation statement of engine v2 approvals. Changing a word requires a new version. */
export const ACTIVATION_STATEMENT_VERSION_V2 = 'calculated-activation-v2'

export interface ActivationStatementValuesV2 {
  /** `{approvalId}` */
  readonly approvalId: number
  /** `{C}`: the approval's selling currency (`pricing_currency`), named by its ISO code. */
  readonly sellingCurrency: RegistryCurrency
  /** `{G}`, `{N}`, `{T}`: the approval's stored minor units, as canonical integer strings (`{G}` is the amount activated). */
  readonly grossMinor: string
  readonly netMinor: string
  readonly taxMinor: string
  /** `{rev}` and `{digest}`: the approved draft's revision and calculation digest. */
  readonly draftRevision: number
  readonly calculationDigest: string
  /**
   * The approval's quote (`{qId}`, `{karat}`) and, for a converted approval, its rate entry (`{rId}`, `{rateText}`),
   * by value, in `DraftBindingsV2`'s shapes. A null rate entry is direct mode.
   */
  readonly bindings: Pick<DraftBindingsV2, 'quote' | 'rateEntry'>
  /** `{selling}`: the main row's facts, the price on sale now, which the activation does not change. */
  readonly selling: SellingFacts
}

/** v1's inert values: they fill v1's paragraphs that v2 discards, and reach no v2 text. */
const V1_INERT = Object.freeze({
  approvalId: 1, grossMinor: '1', netMinor: '1', taxMinor: '0', draftRevision: 1, calculationDigest: '0'.repeat(64), quoteId: 1, karat: 18 as const,
  selling: Object.freeze({ status: null, pricingMethod: null, priceMinor: null, customPriceMinor: null, calculatedPriceMinor: null, currency: null }),
})

/** Paragraph 3 is v1's third paragraph, word for word, written by v1's own function. */
const V1_TAX_PARAGRAPH = activationStatement(V1_INERT)[2]

/**
 * The three paragraphs of statement `calculated-activation-v2`, filled with the exact values. Every value is
 * checked in its stored form first; a value that is not is refused with a `StatementV2ValueError`.
 */
export function activationStatementV2(values: ActivationStatementValuesV2): readonly string[] {
  if (!isStatementId(values.approvalId)) throw new StatementV2ValueError('approvalId')
  const currency = values.sellingCurrency
  if (!isRegistryCurrency(currency)) throw new StatementV2ValueError('currency')
  const amounts = statementAmounts(values.grossMinor, values.netMinor, values.taxMinor, currency)
  checkStatementCalculation(values.draftRevision, values.calculationDigest)
  const bindings = values.bindings
  if (typeof bindings !== 'object' || bindings === null) throw new StatementV2ValueError('quote')
  const { quote, rateEntry } = bindings
  const mode = statementGoldMode(currency, quote, rateEntry)
  const rate = mode === 'converted' && rateEntry !== null
    ? `, taux n° ${rateEntry.rateEntryId} : ${statementRateText(rateEntry.rate, rateEntry.base, rateEntry.quote)}`
    : ''
  const selling = sellingFactsTextV2(values.selling)
  return [
    `J’active, pour ce bijou, le prix calculé approuvé n° ${values.approvalId} : ${amounts.gross}, montant TTC du calcul (hors taxe : ${amounts.net} ; taxe : ${amounts.tax}), dans la monnaie de vente ${currency}, issu de la révision ${values.draftRevision} (empreinte SHA-256 ${values.calculationDigest}, cours de l’or n° ${quote.quoteId}, karat ${quote.karat}${rate}).`,
    mode === 'converted'
      ? `Ce prix devient le prix de vente du brouillon, dans une nouvelle version. Le prix en vente (${selling}) ne change qu’à la publication du bijou, qui vérifiera de nouveau l’approbation, le cours de l’or, le taux, la source de taux et le palier d’arrondi de la boutique. Une fois en vente, ce prix ne suit ni le cours de l’or ni le taux de change.`
      : `Ce prix devient le prix de vente du brouillon, dans une nouvelle version. Le prix en vente (${selling}) ne change qu’à la publication du bijou, qui vérifiera de nouveau l’approbation, le cours de l’or et le palier d’arrondi de la boutique. Une fois en vente, ce prix ne suit pas le cours de l’or.`,
    V1_TAX_PARAGRAPH,
  ]
}

/** The exact text whose SHA-256 an activation stores: v1's joining (the paragraphs, separated by one blank line). */
export const activationStatementTextV2: (paragraphs: readonly string[]) => string = activationStatementText

// ---- The route's answers, as the dialog reads them ----------------------------------------------------------------

/**
 * The server's state moved since the page was rendered; nothing was written: v1's answers, then the reasons engine v2
 * adds. 070 answers the first three (`activation-rate-changed`, `-profile-changed`, `-store-rounding-changed`);
 * `engine_changed` comes from the application's engine-acceptance check only.
 */
export const ACTIVATION_MOVED_V2 = Object.freeze([...ACTIVATION_MOVED, ...APPROVAL_STALE_REASONS_ADDED_V2] as const)
export type ActivationMovedV2 = (typeof ACTIVATION_MOVED_V2)[number]

export type ActivationOutcomeV2 = ActivationOutcome | { readonly status: ApprovalStaleReasonAddedV2 }

/** Only an answer that states what happened is believed; every v1 answer is read exactly as v1 reads it. */
export function activationOutcomeV2(status: number, body: unknown): ActivationOutcomeV2 {
  const answer = body && typeof body === 'object' ? body as Record<string, unknown> : null
  const added = APPROVAL_STALE_REASONS_ADDED_V2.find((each) => each === answer?.status)
  if (status === 409 && added) return { status: added }
  return activationOutcome(status, body)
}
