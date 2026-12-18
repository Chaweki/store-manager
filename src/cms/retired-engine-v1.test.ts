import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { calculatePrice } from '@/domain/calculated-pricing'
import { CALCULATED_DRAFT_ENGINE, calculationDigestText, draftEngineInput, evidenceOf, previewOf, type CalculatedDraftInputs, type CalculatedDraftRecord } from '@/domain/calculated-price-draft'
import type { GoldQuoteRecord } from '@/domain/gold-quote'
import { PRICING_ENGINES_ACCEPTED_FOR_NEW_APPROVALS, RETIRED_PRICING_ENGINES } from '@/domain/pricing-engine-acceptance'
import { APPROVAL_STATEMENT_VERSION, approvalStatement, approvalStatementText, type CalculatedPriceApprovalRecord, type SellingFacts } from '@/components/manager/calculated-price-approval-contract'
import type { OverlapReviewRecord } from '@/components/manager/calculated-price-review-contract'
import { assessAnyEngineReadiness } from '@/server/modules/calculated-prices/readiness-v2'
import type { ProductRow } from './calculated-price-approvals'
import { approvalVerdictOf } from './calculated-price-verdict'

// Engine v1 is retired: no route accepts a new engine v1 draft, acknowledgement or approval (multi-currency-services
// integration suite). The database constraints still admit engine v1 rows, so a database could hold some, written
// before the retirement or below the application. These tests prove such a row can never become active through the
// application: the activation and publication verdict refuses an otherwise valid v1 approval with `engine_changed`,
// and the readiness evaluator offers no review, approval or activation for a v1 current draft.
//
// The control re-accepts engine v1 through a test seam only, to show that the engine is the one reason for the refusal.
const acceptance = vi.hoisted(() => ({ reacceptV1: false }))
vi.mock('@/domain/pricing-engine-acceptance', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/domain/pricing-engine-acceptance')>()
  const { CALCULATED_DRAFT_ENGINE: v1 } = await import('@/domain/calculated-price-draft')
  return { ...real, isPricingEngineAcceptedForNewApprovals: (engine: unknown) => (acceptance.reacceptV1 && engine === v1) || real.isPricingEngineAcceptedForNewApprovals(engine) }
})

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
const PRODUCT = 7
const author = { id: 1, label: 'owner@maison-ondaine.invalid' }
const T1 = '2026-11-05T10:00:00.000Z'
const R1 = '2026-11-06T09:00:00.000Z'
const A1 = '2026-11-06T10:00:00.000Z'

function quote(id: number, revision: number, usdPerGram: string, createdAt: string, supersedes: number | null, supersededAt: string | null): GoldQuoteRecord {
  return { id, karat: 18, revision, usdPerGram, createdAt, createdBy: author, supersedes, supersededAt }
}
const activeQ1 = quote(11, 1, '60.0000', '2026-11-05T08:00:00.000Z', null, null)

const inputs: CalculatedDraftInputs = {
  karat: 18,
  netWeightGrams: '4.2',
  making: { kind: 'fixed', amountUsd: '50' },
  charges: [{ category: 'setting', identity: { kind: 'invoice_line', supplierId: 'Fictional Workshop', invoiceId: 'F-1', lineId: '1' }, amountUsd: '20' }],
  method: { kind: 'cost_plus', markupPercent: '25' },
  tax: { mode: 'exclusive', ratePercent: '5.5' },
}

function stored(id: number, revision: number, draftInputs: CalculatedDraftInputs, bound: GoldQuoteRecord): CalculatedDraftRecord {
  const result = calculatePrice({ ...draftEngineInput(draftInputs), goldQuote: { karat: bound.karat, currency: 'USD', usdPerGram: bound.usdPerGram } })
  if (!result.ok) throw new Error('fixture inputs must price')
  const binding = { quoteId: bound.id, karat: bound.karat, revision: bound.revision, usdPerGram: bound.usdPerGram }
  return {
    id, productId: PRODUCT, revision, supersedes: null, supersededAt: null, createdAt: T1, createdBy: author,
    quote: binding, inputs: draftInputs, result: previewOf(result.value), evidence: evidenceOf(result.value), digest: sha256(calculationDigestText(binding, result.value)),
  }
}

function canonical(draft: CalculatedDraftRecord) {
  const result = calculatePrice({ ...draftEngineInput(draft.inputs), goldQuote: { karat: draft.quote.karat, currency: 'USD', usdPerGram: draft.quote.usdPerGram } })
  if (!result.ok) throw new Error('fixture inputs must price')
  return result.value.input
}

let reviewId = 700
/** Every line resolved: making "none", every charge "distinct". */
function resolvedReviews(draft: CalculatedDraftRecord): OverlapReviewRecord[] {
  const keys = canonical(draft).charges.map((charge) => charge.identityKey)
  return [
    { id: ++reviewId, productId: PRODUCT, draftId: draft.id, draftRevision: draft.revision, calculationDigest: draft.digest, line: 0, identityKey: 'making', review: { kind: 'making', makingScope: 'none', makingIncludedKeys: [] }, evidenceReference: 'Devis fictif', reason: 'Motif fictif', reviewedBy: author, reviewedAt: R1, supersedes: null, supersededAt: null },
    ...keys.map((identityKey, index): OverlapReviewRecord => ({ id: ++reviewId, productId: PRODUCT, draftId: draft.id, draftRevision: draft.revision, calculationDigest: draft.digest, line: index + 1, identityKey, review: { kind: 'charge', decision: 'distinct' }, evidenceReference: `Facture fictive ${index + 1}`, reason: 'Motif fictif', reviewedBy: author, reviewedAt: R1, supersedes: null, supersededAt: null })),
  ]
}


const unpublished: SellingFacts = { status: 'draft', pricingMethod: 'fixed', priceMinor: null, customPriceMinor: null, calculatedPriceMinor: null, currency: 'USD' }

/** A stored engine v1 approval of `draft`, consistent with its statement digest, as the retired service recorded it. */
function approval(id: number, draft: CalculatedDraftRecord, reviews: readonly OverlapReviewRecord[], overrides: Partial<CalculatedPriceApprovalRecord> = {}, acknowledgementId: number | null = null): CalculatedPriceApprovalRecord {
  const tax = canonical(draft).tax
  const record: CalculatedPriceApprovalRecord = {
    id, productId: PRODUCT, draftId: draft.id, draftRevision: draft.revision, calculationDigest: draft.digest, quote: draft.quote,
    approved: { netMinor: draft.result.netMinor, taxMinor: draft.result.taxMinor, grossMinor: draft.result.grossMinor },
    tax: { mode: tax.mode, ratePercent: tax.ratePercent, statedJurisdiction: 'AE' }, legalTaxRule: 'unsupported', belowValuationBasis: draft.result.belowValuationBasis,
    basisAcknowledgementId: acknowledgementId, overlapReviewIds: reviews.filter((review) => review.draftId === draft.id && review.supersededAt === null).sort((a, b) => a.line - b.line).map((review) => review.id),
    selling: unpublished, statementVersion: APPROVAL_STATEMENT_VERSION, statementDigest: '', authSignedInAt: A1, approvedBy: author, approvedAt: A1, supersedes: null, supersededAt: null,
    ...overrides,
  }
  if (overrides.statementDigest !== undefined) return record
  const statement = approvalStatementText(approvalStatement({
    grossMinor: record.approved.grossMinor, netMinor: record.approved.netMinor, taxMinor: record.approved.taxMinor, draftRevision: record.draftRevision, calculationDigest: record.calculationDigest,
    quoteId: record.quote.quoteId, karat: record.quote.karat, taxMode: record.tax.mode, taxRatePercent: record.tax.ratePercent, statedJurisdiction: record.tax.statedJurisdiction,
    basisAcknowledgementId: record.basisAcknowledgementId, selling: record.selling,
  }))
  return { ...record, statementDigest: sha256(statement) }
}


const product: ProductRow = { status: 'draft', pricing_method: 'fixed', price_minor: null, custom_price_minor: null, custom_price_reason: null, calculated_price_minor: null, calculated_activation_id: null, currency: 'USD' }

describe('the retired engine v1: an existing v1 row never becomes active through the application', () => {
  afterEach(() => { acceptance.reacceptV1 = false })
  const draft = stored(140, 1, inputs, activeQ1)
  const reviews = resolvedReviews(draft)
  const live = approval(81, draft, reviews)
  const state = { drafts: [draft], quotes: [activeQ1], reviews, acknowledgements: [], approvals: [live] }

  it('engine v1 is retired and engine v2 is the only engine accepted for new approvals', () => {
    expect([...RETIRED_PRICING_ENGINES]).toEqual([CALCULATED_DRAFT_ENGINE])
    expect(PRICING_ENGINES_ACCEPTED_FOR_NEW_APPROVALS).not.toContain(CALCULATED_DRAFT_ENGINE)
  })

  it('the activation and publication verdict refuses an otherwise valid v1 approval with `engine_changed`, and only for its engine', () => {
    expect(approvalVerdictOf(PRODUCT, product, 81, 'USD', state)).toEqual({ reasons: ['engine_changed'] })
    // A stale or replaced v1 approval keeps its own reasons, with the engine's beside them.
    expect(approvalVerdictOf(PRODUCT, product, 81, 'EUR', state)).toEqual({ reasons: ['store_currency', 'engine_changed'] })
    expect(approvalVerdictOf(PRODUCT, product, 82, 'USD', state)).toEqual({ reasons: ['approval_replaced'] })
    // Control (test seam only): with engine v1 accepted again, the same approval would pass. The engine is the only reason.
    acceptance.reacceptV1 = true
    expect(approvalVerdictOf(PRODUCT, product, 81, 'USD', state)).toBeNull()
  })

  it('the readiness evaluator assesses no v1 current draft: no review, acknowledgement, approval or activation is offered', () => {
    const reference = { quotes: [], profiles: [], rates: [], storeRules: null } as unknown as Parameters<typeof assessAnyEngineReadiness>[0]['reference']
    const readiness = assessAnyEngineReadiness({ productId: PRODUCT, drafts: [draft], reviews, acknowledgements: [], approvals: [live], reference, selling: { state: 'unpublished' }, sellingFacts: unpublished, digest: sha256 })
    expect(readiness).toEqual({ kind: 'unverifiable', history: 'engine' })
  })
})
