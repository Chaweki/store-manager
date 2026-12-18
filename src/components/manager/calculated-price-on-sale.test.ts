// The one presentation rule every reader of a calculated-price approval shares. The live
// approval whose activation the product sells is stale only through its own publication; it reads « en vente », and
// every other stale reason still shows.
import { describe, expect, it } from 'vitest'

import type { CalculatedPriceActivationRecord } from './calculated-price-activation-contract'
import { assessCalculatedPriceActivation } from './calculated-price-activation-state'
import { APPROVAL_STALE_REASONS, type ApprovalStaleReason, type CalculatedPriceApprovalRecord, type SellingFacts } from './calculated-price-approval-contract'
import { onSaleApproval } from './calculated-price-on-sale'
import type { DraftApproval, DraftReadiness } from './calculated-price-readiness'

// Bague Solène: the approval bound the never-published product's facts; the main row now sells activation 1.
const boundAtApproval: SellingFacts = { status: 'draft', pricingMethod: 'fixed', priceMinor: null, customPriceMinor: null, calculatedPriceMinor: null, currency: 'USD' }
const sellingNow: SellingFacts = { status: 'published', pricingMethod: 'calculated', priceMinor: null, customPriceMinor: null, calculatedPriceMinor: 50_805, currency: 'USD' }

function approval(id: number): CalculatedPriceApprovalRecord {
  return {
    id, productId: 1, draftId: 1, draftRevision: 1, calculationDigest: 'a'.repeat(64), quote: { quoteId: 11, karat: 18, revision: 1, usdPerGram: '60.0000' },
    approved: { netMinor: '48156', taxMinor: '2649', grossMinor: '50805' }, tax: { mode: 'exclusive', ratePercent: '5.5000', statedJurisdiction: 'AE' },
    legalTaxRule: 'unsupported', belowValuationBasis: false, basisAcknowledgementId: null, overlapReviewIds: [], selling: boundAtApproval,
    statementVersion: 'calculated-approval-v1', statementDigest: 'b'.repeat(64), authSignedInAt: '2026-11-28T11:00:00.000Z', approvedBy: { id: 1, label: 'owner@example.test' },
    approvedAt: '2026-11-28T11:00:00.000Z', supersedes: null, supersededAt: null,
  }
}

function activation(id: number, approvalId: number): CalculatedPriceActivationRecord {
  return { id, productId: 1, approvalId, amountBasis: 'gross', amountMinor: 50_805, statementVersion: 'calculated-activation-v1', statementDigest: 'c'.repeat(64), authSignedInAt: '2026-11-28T11:01:00.000Z', activatedBy: { id: 1, label: 'owner@example.test' }, activatedAt: '2026-11-28T11:01:00.000Z' }
}

function draftApproval(state: DraftApproval['state'], live: CalculatedPriceApprovalRecord | null, staleReasons: readonly ApprovalStaleReason[]): DraftApproval {
  return { state, live, staleReasons, superseded: 0, binding: null } as unknown as DraftApproval
}

/** Only what the activation state reads of the readiness assessment. */
function readiness(approvalState: DraftApproval, quoteBlocked = false): DraftReadiness {
  return { draft: { id: 1 }, approval: approvalState, checks: [{ id: 'quote_current', outcome: quoteBlocked ? 'blocked' : 'satisfied' }] } as unknown as DraftReadiness
}

const fixedVersion = { pricingMethod: 'fixed', calculatedPriceMinor: null, calculatedActivation: null, updatedAt: '2026-11-28T11:02:24.500Z' }
const calculatedVersion = (activationId: number) => ({ pricingMethod: 'calculated', calculatedPriceMinor: 50_805, calculatedActivation: activationId, updatedAt: '2026-11-28T11:02:24.500Z' })

/** The activation state the calculated-price page and the dashboard compute, for one approval and the given rows. */
function assessed(approvalState: DraftApproval, rows: { latest: object; main: object | null; activations: CalculatedPriceActivationRecord[] }) {
  return assessCalculatedPriceActivation({
    readiness: readiness(approvalState), latest: rows.latest as never, main: rows.main as never, sellingFacts: sellingNow, activations: rows.activations, storeCurrency: 'USD',
  })
}

const published = (activationId: number) => ({ latest: calculatedVersion(activationId), main: { status: 'published', ...calculatedVersion(activationId) }, activations: [activation(activationId, 1)] })

describe('the approval of the price on sale (presentation only)', () => {
  it('Bague Solène: on sale, the activation\'s own approval, stale only through its publication, reads « en vente »', () => {
    const solene = draftApproval('stale', approval(1), ['selling_price_changed'])
    const state = assessed(solene, published(1))
    expect(state.state).toMatchObject({ kind: 'on_sale', activation: { id: 1, approvalId: 1 }, notes: [] })
    // The approval can never be activated again: no target, whatever the reading.
    expect(state.target).toBeNull()
    expect(onSaleApproval(solene, state)).toBe(true)
  })

  it('every other stale reason, alone or with the publication, still shows', () => {
    for (const reason of APPROVAL_STALE_REASONS.filter((each) => each !== 'selling_price_changed')) {
      for (const reasons of [[reason], ['selling_price_changed', reason], [reason, 'selling_price_changed']] as ApprovalStaleReason[][]) {
        const stale = draftApproval('stale', approval(1), reasons)
        expect(onSaleApproval(stale, assessed(stale, published(1))), reasons.join(' + ')).toBe(false)
      }
    }
  })

  it('another approval than the activation\'s own (a correction, a new revision) still shows', () => {
    const corrected = draftApproval('stale', approval(2), ['selling_price_changed'])
    const state = assessed(corrected, published(1))
    expect(state.state).toMatchObject({ kind: 'on_sale', notes: ['calculation_changed'] })
    expect(onSaleApproval(corrected, state)).toBe(false)
    // No live approval (a new draft revision starts unapproved).
    const none = draftApproval('none', null, [])
    expect(onSaleApproval(none, assessed(none, published(1)))).toBe(false)
  })

  it('only the on-sale state: activated in the draft, refused there, nothing activated, or no assessment', () => {
    const solene = draftApproval('stale', approval(1), ['selling_price_changed'])
    const refused = assessed(solene, { latest: calculatedVersion(1), main: { status: 'published', ...fixedVersion }, activations: [activation(1, 1)] })
    expect(refused.state.kind).toBe('draft_refused')
    expect(onSaleApproval(solene, refused)).toBe(false)
    const approved = draftApproval('approved', approval(1), [])
    const draft = assessed(approved, { latest: calculatedVersion(1), main: { status: 'published', ...fixedVersion }, activations: [activation(1, 1)] })
    expect(draft.state.kind).toBe('draft')
    expect(onSaleApproval(approved, draft)).toBe(false)
    const nothing = assessed(solene, { latest: fixedVersion, main: { status: 'published', ...fixedVersion }, activations: [] })
    expect(nothing.state.kind).toBe('none')
    expect(onSaleApproval(solene, nothing)).toBe(false)
    expect(onSaleApproval(solene, null)).toBe(false)
    // A main row that is not published sells nothing.
    const unpublished = assessed(solene, { latest: calculatedVersion(1), main: { status: 'draft', ...calculatedVersion(1) }, activations: [activation(1, 1)] })
    expect(unpublished.state.kind).not.toBe('on_sale')
    expect(onSaleApproval(solene, unpublished)).toBe(false)
  })
})
