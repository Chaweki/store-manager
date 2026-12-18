// The activation state of one product, for the screen. Pure: derived on
// the server at render from the page's own reads (the product's latest
// version, its main row, its activations) and the readiness assessment of
// its current draft. The service checks everything again under its locks.

import type { SellingFacts } from './calculated-price-approval-contract'
import type { CalculatedPriceActivationRecord } from './calculated-price-activation-contract'
import type { DraftReadiness } from './calculated-price-readiness'
import type { DraftBindingsV2 } from '@/domain/calculated-price-draft-v2'
import type { RegistryCurrency } from '@/domain/currency-registry'
import type { DraftReadinessV2 } from '@/server/modules/calculated-prices/readiness-v2'

/** The pricing facts of one product version, as the page reads them. */
export interface VersionPricing {
  readonly pricingMethod: unknown
  readonly calculatedPriceMinor: unknown
  readonly calculatedActivation: unknown
}

export type ActivationState =
  /** The latest version names no activation. */
  | { readonly kind: 'none' }
  /** The latest version names this activation, and its approval is still valid: "Publier" will put it on sale. */
  | { readonly kind: 'draft'; readonly activation: CalculatedPriceActivationRecord }
  /** The latest version names this activation, but its approval no longer holds: publication would be refused. */
  | { readonly kind: 'draft_refused'; readonly activation: CalculatedPriceActivationRecord; readonly reasons: readonly string[] }
  /** The main row sells this activation's price; `pending` when the latest version says something else. */
  | { readonly kind: 'on_sale'; readonly activation: CalculatedPriceActivationRecord; readonly pending: boolean; readonly notes: readonly ActivationNote[] }

/** What changed since a price on sale was activated: facts, never a change to the price on sale. */
export type ActivationNote = 'calculation_changed' | 'quote_replaced'

/** What the activation dialog sends, and shows, for the current draft's live, valid approval. */
export interface ActivationTarget {
  readonly approvalId: number
  readonly draftId: number
  readonly draftRevision: number
  readonly calculationDigest: string
  readonly quote: { readonly id: number; readonly revision: number; readonly karat: number }
  readonly grossMinor: string
  readonly netMinor: string
  readonly taxMinor: string
  readonly tax: { readonly mode: 'exclusive' | 'inclusive'; readonly ratePercent: string; readonly statedJurisdiction: string }
  readonly replaced: SellingFacts
  readonly latestUpdatedAt: string
}

export interface ActivationAssessment {
  readonly state: ActivationState
  /** Present when "Activer le prix calculé…" may be offered. */
  readonly target: ActivationTarget | null
}

function idOf(value: unknown): number | null {
  const id = value && typeof value === 'object' ? (value as { id?: unknown }).id : value
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null
}

/** What the activation needs from either engine's approval of the current draft. */
interface ApprovalView {
  readonly state: 'none' | 'approved' | 'stale'
  readonly live: { readonly id: number } | null
  readonly staleReasons: readonly string[]
}

type Versions = {
  readonly latest: VersionPricing & { readonly updatedAt: unknown } | null
  readonly main: VersionPricing & { readonly status: unknown } | null
  readonly activations: readonly CalculatedPriceActivationRecord[]
}

/**
 * - latest version names activation V, main row published with V: on sale
 *   (pending when the latest version and the main row disagree);
 * - latest version names V, main row not selling V: activated as a draft,
 *   valid while V's approval is the current draft's live, valid approval;
 * - main row selling V while the latest version moved on: on sale, pending;
 * - otherwise none.
 * Shared by both engines: `approval` is null when no current draft is assessed.
 */
function activationStateOf(input: Versions & { readonly approval: ApprovalView | null; readonly quoteReplaced: boolean }): { readonly state: ActivationState; readonly alreadyActivated: boolean; readonly updatedAt: string | null } {
  const byId = new Map(input.activations.map((each) => [each.id, each]))
  const latestId = input.latest?.pricingMethod === 'calculated' ? idOf(input.latest.calculatedActivation) : null
  const mainId = input.main?.status === 'published' && input.main.pricingMethod === 'calculated' ? idOf(input.main.calculatedActivation) : null
  const approval = input.approval
  const live = approval?.live ?? null
  const valid = (activation: CalculatedPriceActivationRecord) => approval?.state === 'approved' && live?.id === activation.approvalId

  let state: ActivationState = { kind: 'none' }
  const onSale = mainId !== null ? byId.get(mainId) : undefined
  if (onSale) {
    const notes: ActivationNote[] = []
    if (approval && live?.id !== onSale.approvalId) notes.push('calculation_changed')
    if (input.quoteReplaced) notes.push('quote_replaced')
    state = { kind: 'on_sale', activation: onSale, pending: latestId !== mainId || input.latest?.pricingMethod !== 'calculated', notes }
  } else if (latestId !== null) {
    const activation = byId.get(latestId)
    if (activation) {
      state = valid(activation)
        ? { kind: 'draft', activation }
        : { kind: 'draft_refused', activation, reasons: live?.id !== activation.approvalId ? ['approval_replaced'] : approval?.staleReasons ?? ['approval_replaced'] }
    }
  }

  const alreadyActivated = live !== null && latestId !== null && byId.get(latestId)?.approvalId === live.id
  const updatedAt = typeof input.latest?.updatedAt === 'string' ? input.latest.updatedAt : null
  return { state, alreadyActivated, updatedAt }
}

/**
 * Engine v1: the target exists while the current draft's live approval is
 * valid, in a USD store, and no version already carries an activation of
 * exactly that approval.
 */
export function assessCalculatedPriceActivation(input: Versions & {
  readonly readiness: DraftReadiness | null
  readonly sellingFacts: SellingFacts | null
  readonly storeCurrency: string
}): ActivationAssessment {
  const approval = input.readiness?.approval ?? null
  const live = approval?.live ?? null
  const quoteReplaced = input.readiness?.checks.some((check) => check.id === 'quote_current' && check.outcome === 'blocked') ?? false
  const { state, alreadyActivated, updatedAt } = activationStateOf({ ...input, approval, quoteReplaced })
  const target: ActivationTarget | null = live && approval?.state === 'approved' && !alreadyActivated && input.storeCurrency === 'USD' && input.sellingFacts && updatedAt
    ? {
      approvalId: live.id, draftId: live.draftId, draftRevision: live.draftRevision, calculationDigest: live.calculationDigest,
      quote: { id: live.quote.quoteId, revision: live.quote.revision, karat: live.quote.karat },
      grossMinor: live.approved.grossMinor, netMinor: live.approved.netMinor, taxMinor: live.approved.taxMinor,
      tax: { mode: live.tax.mode, ratePercent: live.tax.ratePercent, statedJurisdiction: live.tax.statedJurisdiction },
      replaced: input.sellingFacts, latestUpdatedAt: updatedAt,
    }
    : null
  return { state, target }
}

/** What the activation dialog sends, and shows, for an engine v2 approval (statement v2). */
export interface ActivationTargetV2 {
  readonly approvalId: number
  readonly draftId: number
  readonly draftRevision: number
  readonly calculationDigest: string
  readonly quote: { readonly id: number; readonly revision: number }
  readonly sellingCurrency: RegistryCurrency
  readonly bindings: DraftBindingsV2
  readonly grossMinor: string
  readonly netMinor: string
  readonly taxMinor: string
  readonly replaced: SellingFacts
  readonly latestUpdatedAt: string
}

/**
 * Engine v2: the same states; the target exists while the current v2 draft's live approval is valid
 * (its evaluator already requires the store to sell in the draft's currency) and no version carries an activation of
 * exactly that approval. Any selling currency of the registry.
 */
export function assessCalculatedPriceActivationV2(input: Versions & {
  readonly readiness: DraftReadinessV2 | null
  readonly sellingFacts: SellingFacts | null
}): { readonly state: ActivationState; readonly target: ActivationTargetV2 | null } {
  const approval = input.readiness?.approval ?? null
  const live = approval?.live ?? null
  const quoteReplaced = input.readiness?.checks.some((check) => check.id === 'quote_current' && check.outcome === 'blocked') ?? false
  const { state, alreadyActivated, updatedAt } = activationStateOf({ ...input, approval, quoteReplaced })
  const target: ActivationTargetV2 | null = live && approval?.state === 'approved' && !alreadyActivated && input.sellingFacts && updatedAt
    ? {
      approvalId: live.id, draftId: live.draftId, draftRevision: live.draftRevision, calculationDigest: live.calculationDigest,
      quote: { id: live.bindings.quote.quoteId, revision: live.bindings.quote.revision },
      sellingCurrency: live.sellingCurrency, bindings: live.bindings,
      grossMinor: live.approved.grossMinor, netMinor: live.approved.netMinor, taxMinor: live.approved.taxMinor,
      replaced: input.sellingFacts, latestUpdatedAt: updatedAt,
    }
    : null
  return { state, target }
}
