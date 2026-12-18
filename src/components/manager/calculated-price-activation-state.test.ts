// The pure pieces the screens share: the activation state of a product, the
// resolver's third (calculated-price) branch, the product page's price-change
// line and the editor's rule that an activated price needs no fixed price.
import { describe, expect, it } from 'vitest'

import { activePriceMinor } from '@/domain/active-price'
import type { CalculatedPriceActivationRecord } from './calculated-price-activation-contract'
import { assessCalculatedPriceActivation } from './calculated-price-activation-state'
import type { CalculatedPriceApprovalRecord, SellingFacts } from './calculated-price-approval-contract'
import type { DraftReadiness } from './calculated-price-readiness'
import { productDetailView } from './product-detail-view'
import { activeMinorOf, emptyProductValues, pricingMethodLabel, validateProductValues } from './product-editor-model'

const facts: SellingFacts = { status: 'published', pricingMethod: 'fixed', priceMinor: 150_000, customPriceMinor: null, calculatedPriceMinor: null, currency: 'USD' }

function approval(id: number, draftId = 101): CalculatedPriceApprovalRecord {
  return {
    id, productId: 1, draftId, draftRevision: 2, calculationDigest: 'a'.repeat(64), quote: { quoteId: 11, karat: 18, revision: 3, usdPerGram: '60.0000' },
    approved: { netMinor: '45000', taxMinor: '2475', grossMinor: '47475' }, tax: { mode: 'exclusive', ratePercent: '5.5000', statedJurisdiction: 'AE' },
    legalTaxRule: 'unsupported', belowValuationBasis: false, basisAcknowledgementId: null, overlapReviewIds: [1, 2], selling: facts,
    statementVersion: 'calculated-approval-v1', statementDigest: 'b'.repeat(64), authSignedInAt: '2026-11-06T19:00:00.000Z', approvedBy: { id: 1, label: 'owner@example.test' },
    approvedAt: '2026-11-06T19:00:00.000Z', supersedes: null, supersededAt: null,
  }
}

function activation(id: number, approvalId: number): CalculatedPriceActivationRecord {
  return { id, productId: 1, approvalId, amountBasis: 'gross', amountMinor: 47_475, statementVersion: 'calculated-activation-v1', statementDigest: 'c'.repeat(64), authSignedInAt: '2026-11-06T19:01:00.000Z', activatedBy: { id: 1, label: 'owner@example.test' }, activatedAt: '2026-11-06T19:01:00.000Z' }
}

/** Only what the activation state reads of the readiness assessment. */
function readiness(state: 'none' | 'approved' | 'stale', live: CalculatedPriceApprovalRecord | null, staleReasons: string[] = [], quoteBlocked = false): DraftReadiness {
  return { draft: { id: 101 }, approval: { state, live, staleReasons, superseded: 0, binding: null }, checks: [{ id: 'quote_current', outcome: quoteBlocked ? 'blocked' : 'satisfied' }] } as unknown as DraftReadiness
}

const fixedVersion = { pricingMethod: 'fixed', calculatedPriceMinor: null, calculatedActivation: null, updatedAt: '2026-11-06T19:02:00.000Z' }
const calculatedVersion = (activationId: number) => ({ pricingMethod: 'calculated', calculatedPriceMinor: 47_475, calculatedActivation: activationId, updatedAt: '2026-11-06T19:02:00.000Z' })

describe('activation state', () => {
  it('offers the activation only for the current draft\'s live, valid approval, in a USD store, once', () => {
    const live = approval(7)
    const offered = assessCalculatedPriceActivation({ readiness: readiness('approved', live), latest: fixedVersion, main: { status: 'published', ...fixedVersion }, sellingFacts: facts, activations: [], storeCurrency: 'USD' })
    expect(offered.state).toEqual({ kind: 'none' })
    expect(offered.target).toMatchObject({ approvalId: 7, grossMinor: '47475', replaced: facts, latestUpdatedAt: '2026-11-06T19:02:00.000Z', tax: { statedJurisdiction: 'AE' } })
    expect(assessCalculatedPriceActivation({ readiness: readiness('approved', live), latest: fixedVersion, main: null, sellingFacts: facts, activations: [], storeCurrency: 'EUR' }).target).toBeNull()
    expect(assessCalculatedPriceActivation({ readiness: readiness('stale', live, ['quote_changed']), latest: fixedVersion, main: null, sellingFacts: facts, activations: [], storeCurrency: 'USD' }).target).toBeNull()
    expect(assessCalculatedPriceActivation({ readiness: readiness('none', null), latest: fixedVersion, main: null, sellingFacts: facts, activations: [], storeCurrency: 'USD' }).target).toBeNull()
  })

  it('activated as a draft: valid while its approval holds; refused, with the reasons, once it does not', () => {
    const live = approval(7)
    const draft = assessCalculatedPriceActivation({ readiness: readiness('approved', live), latest: calculatedVersion(3), main: { status: 'published', ...fixedVersion }, sellingFacts: facts, activations: [activation(3, 7)], storeCurrency: 'USD' })
    expect(draft.state).toMatchObject({ kind: 'draft', activation: { id: 3 } })
    expect(draft.target).toBeNull()
    expect(assessCalculatedPriceActivation({ readiness: readiness('stale', live, ['quote_changed']), latest: calculatedVersion(3), main: null, sellingFacts: facts, activations: [activation(3, 7)], storeCurrency: 'USD' }).state)
      .toMatchObject({ kind: 'draft_refused', reasons: ['quote_changed'] })
    expect(assessCalculatedPriceActivation({ readiness: readiness('approved', approval(8)), latest: calculatedVersion(3), main: null, sellingFacts: facts, activations: [activation(3, 7)], storeCurrency: 'USD' }).state)
      .toMatchObject({ kind: 'draft_refused', reasons: ['approval_replaced'] })
  })

  it('on sale: the main row sells the activation; pending when the latest version says something else; notes, never a price change', () => {
    const live = approval(7)
    const onSale = { status: 'published', ...calculatedVersion(3) }
    expect(assessCalculatedPriceActivation({ readiness: readiness('stale', live, ['selling_price_changed']), latest: calculatedVersion(3), main: onSale, sellingFacts: facts, activations: [activation(3, 7)], storeCurrency: 'USD' }).state)
      .toEqual({ kind: 'on_sale', activation: activation(3, 7), pending: false, notes: [] })
    expect(assessCalculatedPriceActivation({ readiness: readiness('approved', approval(9, 102), [], true), latest: fixedVersion, main: onSale, sellingFacts: facts, activations: [activation(3, 7)], storeCurrency: 'USD' }).state)
      .toMatchObject({ kind: 'on_sale', pending: true, notes: ['calculation_changed', 'quote_replaced'] })
  })
})

describe('the resolver\'s calculated branch', () => {
  it('gives the activated amount only with an activation; no fixed reference is needed', () => {
    expect(activePriceMinor({ pricingMethod: 'calculated', calculatedPriceMinor: 47_475, calculatedActivation: 3 })).toBe(47_475)
    expect(activePriceMinor({ pricingMethod: 'calculated', calculatedPriceMinor: 47_475, calculatedActivation: { id: 3 } })).toBe(47_475)
    expect(activePriceMinor({ pricingMethod: 'calculated', calculatedPriceMinor: 47_475, calculatedActivation: null })).toBeNull()
    expect(activePriceMinor({ pricingMethod: 'calculated', calculatedPriceMinor: 0, calculatedActivation: 3 })).toBeNull()
    expect(activePriceMinor({ pricingMethod: 'calculated', calculatedPriceMinor: 2.5, calculatedActivation: 3 })).toBeNull()
    // Fixed and custom are unchanged: a retained calculated amount is ignored.
    expect(activePriceMinor({ pricingMethod: 'fixed', priceMinor: 12_000, calculatedPriceMinor: 47_475, calculatedActivation: 3 })).toBe(12_000)
    expect(activePriceMinor({ pricingMethod: 'custom', priceMinor: 12_000, customPriceMinor: 9_000, customPriceReason: 'Ajustement', calculatedPriceMinor: 47_475, calculatedActivation: 3 })).toBe(9_000)
  })

  it('the editor shows the activated price, labels the method, and needs no fixed price for it', () => {
    const values = { ...emptyProductValues, pricingMethod: 'calculated' }
    expect(activeMinorOf(values, { amountMinor: 47_475, activationId: 3 })).toBe(47_475)
    expect(activeMinorOf(values, null)).toBeNull()
    expect(pricingMethodLabel('calculated')).toBe('prix calculé')
    expect(validateProductValues(values).price).toBeUndefined()
    expect(validateProductValues({ ...values, price: '0' }).price).toBeDefined()
    expect(validateProductValues({ ...emptyProductValues, pricingMethod: 'fixed' }).price).toBeDefined()
  })
})

describe('the product page\'s price change', () => {
  const now = new Date('2026-11-06T20:00:00Z')
  const base = { name: 'Bague', slug: 'bague', currency: 'USD', priceMinor: 150_000, pricingMethod: 'fixed' }
  it('names the change a publication makes with a calculated price, and nothing otherwise', () => {
    const latest = { ...base, pricingMethod: 'calculated', calculatedPriceMinor: 47_475, calculatedActivation: 3, _status: 'draft' }
    const view = productDetailView(1, latest, latest, { ...base, _status: 'published' }, now)
    expect(view.priceMethod).toBe('Prix calculé · activation n° 3')
    expect(view.priceChange?.split(String.fromCharCode(160)).join(' ').split(String.fromCharCode(8239)).join(' ')).toMatch(/^Prix de vente : .+ \(prix fixe\) → .+ \(prix calculé, activation n° 3\)$/)
    expect(productDetailView(1, latest, latest, null, now).priceChange).toMatch(/^Prix de vente à la publication : /)
    expect(productDetailView(1, { ...base, _status: 'draft' }, { ...base }, { ...base, _status: 'published' }, now).priceChange).toBeNull()
    const onSale = { ...latest, _status: 'published' }
    expect(productDetailView(1, onSale, onSale, onSale, now).priceChange).toBeNull()
  })
})
