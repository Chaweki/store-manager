import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import type { CalculatedPriceActivationRecord } from '@/components/manager/calculated-price-activation-contract'
import type { CalculatedPriceApprovalRecord } from '@/components/manager/calculated-price-approval-contract'
import { calculationDigestText, draftEngineInput, evidenceOf, previewOf, type CalculatedDraftInputs, type CalculatedDraftRecord } from '@/domain/calculated-price-draft'
import { R29_ENGINE_ID, type CalculatedDraftEvidenceV2, type DraftBindingsV2 } from '@/domain/calculated-price-draft-v2'
import { calculatePrice, type Karat } from '@/domain/calculated-pricing'
import type { RegistryCurrency } from '@/domain/currency-registry'
import type { GoldQuoteRecordV2 } from '@/domain/gold-quote-v2'
import type { CalculatedDraftInputsV2 } from '../calculated-prices/draft-request-v2'
import type { CalculatedDraftRecordV2, CalculatedPriceActivationRecordV2, CalculatedPriceApprovalRecordV2 } from '../calculated-prices/any-engine'
import type { ExchangeRateRecord } from './exchange-rates'
import { affectedApprovals, breaksBinding, currentLiveApproval, onSaleApprovalId, referenceStateOf, type ImpactChange, type ImpactProductInput } from './impact'
import type { RateProfileRecord } from './profiles'
import type { StoreRulesRevisionRecord } from './store-rules'

// The pricing-impact read's core, on fictional histories: each change kind, the price on sale
// and the superseded approvals left out, engines v1 and v2 side by side, the rounding step that does not change, the
// order and the cap. The predicates are the evaluator's (readiness-v2.ts); these tests pin how the core applies them.

const author = { id: 1, label: 'proprietaire@example.test' }
const AT = '2026-12-01T09:00:00.000Z'
const LATER = '2026-12-02T09:00:00.000Z'
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
const DIGEST = 'a'.repeat(64)

// ---- Reference records ------------------------------------------------------------------------

function quote(id: number, karat: Karat, currency: RegistryCurrency, revision: number, amountPerGram: string, supersededAt: string | null = null): GoldQuoteRecordV2 {
  return { id, karat, currency, form: currency === 'USD' ? 'legacy' : 'stated', revision, amountPerGram, createdAt: AT, createdBy: author, supersedes: revision > 1 ? id - 1 : null, supersededAt }
}
const quotes: GoldQuoteRecordV2[] = [
  quote(1, 18, 'EUR', 1, '98.2000', LATER),
  quote(2, 18, 'EUR', 2, '100.0000'),
  quote(3, 18, 'DZD', 1, '15200.0000'),
  quote(4, 22, 'EUR', 1, '122.2000'),
  quote(5, 18, 'USD', 1, '60.0000', LATER),
  quote(6, 18, 'USD', 2, '62.0000'),
]
function profile(id: number, label: string, deactivated = false): RateProfileRecord {
  return { id, kind: 'supplier', label, createdAt: AT, createdBy: author, deactivation: deactivated ? { at: LATER, by: author } : null }
}
const profiles = [profile(4, 'Atelier Sud (fictif)'), profile(5, 'Banque A (fictive)'), profile(6, 'Ancienne source (fictive)', true)]
function rate(id: number, profileId: number, revision: number, value: string, supersededAt: string | null = null): ExchangeRateRecord {
  return { id, profileId, base: 'EUR', quote: 'DZD', rate: value, revision, supersedes: revision > 1 ? id - 1 : null, supersededAt, createdAt: AT, createdBy: author }
}
const rates = [rate(7, 4, 1, '150.0000000000', LATER), rate(8, 4, 2, '152.2500000000'), rate(9, 5, 1, '149.0000000000'), rate(10, 6, 1, '148.0000000000')]
const storeRules: StoreRulesRevisionRecord = { id: 2, revision: 2, increments: { DZD: 10000 }, supersedes: 1, supersededAt: null, createdAt: AT, createdBy: author }
const reference = referenceStateOf({ quotes, profiles, rates, storeRules })

// ---- Histories ---------------------------------------------------------------------------------

type V2Binding = { sellingCurrency: RegistryCurrency; mode: 'direct' | 'converted'; bindings: DraftBindingsV2 }

function binding(quoteId: number, options: { profile?: { id: number; label: string; rateId: number; revision: number; rate: string }; selling?: RegistryCurrency; k?: number } = {}): V2Binding {
  const q = quotes.find((each) => each.id === quoteId)!
  const k = options.k ?? 10000
  const storeRulesBinding: DraftBindingsV2['storeRules'] = k === 1 ? { kind: 'none', increment: 1 } : { kind: 'revision', revisionId: 2, revision: 2, increment: k }
  const quoteBinding = { quoteId: q.id, karat: q.karat, currency: q.currency, revision: q.revision, amountPerGram: q.amountPerGram }
  if (!options.profile) return { sellingCurrency: options.selling ?? q.currency, mode: 'direct', bindings: { quote: quoteBinding, profile: null, rateEntry: null, storeRules: storeRulesBinding } }
  const p = options.profile
  return {
    sellingCurrency: options.selling ?? 'DZD', mode: 'converted',
    bindings: {
      quote: quoteBinding,
      profile: { profileId: p.id, kind: 'supplier', label: p.label },
      rateEntry: { rateEntryId: p.rateId, revision: p.revision, base: 'EUR', quote: options.selling ?? 'DZD', rate: p.rate, direction: 'reference_to_selling' },
      storeRules: storeRulesBinding,
    },
  }
}
const SUD = { id: 4, label: 'Atelier Sud (fictif)', rateId: 8, revision: 2, rate: '152.2500000000' }

function draftV2(productId: number, id: number, revision: number, pricing: V2Binding, supersededAt: string | null = null): CalculatedDraftRecordV2 {
  return {
    pricingEngine: R29_ENGINE_ID, id, productId, revision, supersedes: revision > 1 ? id - 1 : null, supersededAt, createdAt: revision > 1 ? LATER : AT, createdBy: author,
    ...pricing, inputs: {} as CalculatedDraftInputsV2, result: { netMinor: '4430000', taxMinor: '0', grossMinor: '4430000', belowValuationBasis: false },
    evidence: {} as CalculatedDraftEvidenceV2, digest: DIGEST,
  }
}

const v1Inputs: CalculatedDraftInputs = {
  karat: 18, netWeightGrams: '4.2', making: { kind: 'fixed', amountUsd: '50' },
  charges: [], method: { kind: 'cost_plus', markupPercent: '25' }, tax: { mode: 'exclusive', ratePercent: '0' },
}
function draftV1(productId: number, id: number, quoteId: number): CalculatedDraftRecord {
  const q = quotes.find((each) => each.id === quoteId)!
  const result = calculatePrice({ ...draftEngineInput(v1Inputs), goldQuote: { karat: 18, currency: 'USD', usdPerGram: q.amountPerGram } })
  if (!result.ok) throw new Error('fixture inputs must price')
  const bound = { quoteId: q.id, karat: q.karat, revision: q.revision, usdPerGram: q.amountPerGram }
  return {
    id, productId, revision: 1, supersedes: null, supersededAt: null, createdAt: AT, createdBy: author,
    quote: bound, inputs: v1Inputs, result: previewOf(result.value), evidence: evidenceOf(result.value), digest: sha256(calculationDigestText(bound, result.value)),
  }
}

const shared = (productId: number, id: number, draftId: number, draftRevision: number, grossMinor: string, supersededAt: string | null) => ({
  id, productId, draftId, draftRevision, calculationDigest: DIGEST, approved: { netMinor: grossMinor, taxMinor: '0', grossMinor },
  tax: { mode: 'exclusive' as const, ratePercent: '0', statedJurisdiction: 'Juridiction fictive' }, legalTaxRule: 'unsupported' as const, belowValuationBasis: false,
  basisAcknowledgementId: null, overlapReviewIds: [1], selling: { status: null, pricingMethod: null, priceMinor: null, customPriceMinor: null, calculatedPriceMinor: null, currency: null },
  statementVersion: 'statement', statementDigest: DIGEST, authSignedInAt: AT, approvedBy: author, approvedAt: AT, supersedes: null, supersededAt,
})
function approvalV2(draft: CalculatedDraftRecordV2, id: number, grossMinor = '4430000', supersededAt: string | null = null): CalculatedPriceApprovalRecordV2 {
  return { ...shared(draft.productId, id, draft.id, draft.revision, grossMinor, supersededAt), pricingEngine: R29_ENGINE_ID, sellingCurrency: draft.sellingCurrency, mode: draft.mode, bindings: draft.bindings }
}
function approvalV1(draft: CalculatedDraftRecord, id: number): CalculatedPriceApprovalRecord {
  return { ...shared(draft.productId, id, draft.id, draft.revision, draft.result.grossMinor, null), quote: draft.quote }
}
function activation(productId: number, id: number, approvalId: number, v2 = true): CalculatedPriceActivationRecord | CalculatedPriceActivationRecordV2 {
  const base: CalculatedPriceActivationRecord = { id, productId, approvalId, amountBasis: 'gross', amountMinor: 4430000, statementVersion: 'statement', statementDigest: DIGEST, authSignedInAt: AT, activatedBy: author, activatedAt: AT }
  return v2 ? { ...base, pricingEngine: R29_ENGINE_ID, pricingCurrency: 'DZD' } : base
}

/** One product whose only draft is `draft`, approved once (live), never activated. */
function product(productId: number, name: string, draft: CalculatedDraftRecordV2 | CalculatedDraftRecord, approvalId: number, extra: Partial<ImpactProductInput> = {}): ImpactProductInput {
  const approval = 'pricingEngine' in draft ? approvalV2(draft, approvalId) : approvalV1(draft, approvalId)
  return { productId, name, drafts: [draft], approvals: [approval], activations: [], main: null, ...extra }
}

const ids = (change: ImpactChange, products: readonly ImpactProductInput[]) => affectedApprovals(change, products, reference, 'fr').items.map((item) => item.approvalId)

// ---- Tests ---------------------------------------------------------------------------------------

describe('impact core · each change kind', () => {
  it('quote: the v2 approvals bound to the active quote of that karat and currency, as bound', () => {
    const products = [
      product(1, 'Bague Lune (fictive)', draftV2(1, 11, 1, binding(2, { profile: SUD })), 101), // EUR 18 active, converted to DZD
      product(2, 'Créoles Soleil (fictives)', draftV2(2, 21, 1, binding(1, { profile: SUD })), 201), // EUR 18 superseded: already stale
      product(3, 'Pendentif Goutte (fictif)', draftV2(3, 31, 1, binding(3)), 301), // DZD 18
      product(4, 'Chaîne Maille fine (fictive)', draftV2(4, 41, 1, binding(4, { profile: SUD })), 401), // EUR 22
    ]
    expect(ids({ kind: 'quote', karat: 18, currency: 'EUR' }, products)).toEqual([101])
    expect(ids({ kind: 'quote', karat: 18, currency: 'DZD' }, products)).toEqual([301])
    expect(ids({ kind: 'quote', karat: 22, currency: 'EUR' }, products)).toEqual([401])
    expect(ids({ kind: 'quote', karat: 21, currency: 'EUR' }, products)).toEqual([])
  })

  it('quote in USD: engine v1 approvals bound to the active USD quote, beside v2 approvals of the legacy quote', () => {
    const products = [
      product(1, 'Bague v1 (fictive)', draftV1(1, 11, 6), 101), // active USD 18
      product(2, 'Bague v1 ancienne (fictive)', draftV1(2, 21, 5), 201), // superseded USD 18: already stale
      product(3, 'Bague v2 USD (fictive)', draftV2(3, 31, 1, binding(6)), 301), // v2 direct, USD legacy quote
      product(4, 'Bague v2 EUR (fictive)', draftV2(4, 41, 1, binding(2, { profile: SUD })), 401),
    ]
    expect(ids({ kind: 'quote', karat: 18, currency: 'USD' }, products)).toEqual([101, 301])
    // Engine v1 binds only a USD quote: no other currency, rate, source or rounding step reaches it.
    expect(ids({ kind: 'quote', karat: 18, currency: 'EUR' }, products)).toEqual([401])
    const v1 = products[0].approvals[0]
    for (const change of [{ kind: 'rate', profileId: 4, base: 'EUR', quote: 'DZD' }, { kind: 'deactivation', profileId: 4 }, { kind: 'rounding', currency: 'USD', increment: 100 }] as const) {
      expect(breaksBinding(v1, change, reference), change.kind).toBe(false)
    }
  })

  it('rate: v2 converted approvals bound to that source and pair, the bound entry still active', () => {
    const products = [
      product(1, 'A (fictif)', draftV2(1, 11, 1, binding(2, { profile: SUD })), 101),
      product(2, 'B (fictif)', draftV2(2, 21, 1, binding(2, { profile: { ...SUD, rateId: 7, revision: 1, rate: '150.0000000000' } })), 201), // superseded entry
      product(3, 'C (fictif)', draftV2(3, 31, 1, binding(2, { profile: { id: 5, label: 'Banque A (fictive)', rateId: 9, revision: 1, rate: '149.0000000000' } })), 301),
      product(4, 'D (fictif)', draftV2(4, 41, 1, binding(3)), 401), // direct
    ]
    expect(ids({ kind: 'rate', profileId: 4, base: 'EUR', quote: 'DZD' }, products)).toEqual([101])
    expect(ids({ kind: 'rate', profileId: 5, base: 'EUR', quote: 'DZD' }, products)).toEqual([301])
    expect(ids({ kind: 'rate', profileId: 4, base: 'EUR', quote: 'AED' }, products)).toEqual([])
  })

  it('deactivation: v2 converted approvals bound to that source, still active as bound', () => {
    const products = [
      product(1, 'A (fictif)', draftV2(1, 11, 1, binding(2, { profile: SUD })), 101),
      product(2, 'B (fictif)', draftV2(2, 21, 1, binding(2, { profile: { ...SUD, label: 'Ancien nom (fictif)' } })), 201), // not as bound
      product(3, 'C (fictif)', draftV2(3, 31, 1, binding(2, { profile: { id: 6, label: 'Ancienne source (fictive)', rateId: 10, revision: 1, rate: '148.0000000000' } })), 301), // already deactivated
      product(4, 'D (fictif)', draftV2(4, 41, 1, binding(3)), 401),
    ]
    expect(ids({ kind: 'deactivation', profileId: 4 }, products)).toEqual([101])
    expect(ids({ kind: 'deactivation', profileId: 6 }, products)).toEqual([])
  })

  it('rounding: only the selling currency’s k counts, and only when the proposed k differs from the current one', () => {
    const products = [
      product(1, 'A (fictif)', draftV2(1, 11, 1, binding(2, { profile: SUD, k: 10000 })), 101), // DZD, current k
      product(2, 'B (fictif)', draftV2(2, 21, 1, binding(2, { profile: SUD, k: 100 })), 201), // DZD, outdated k: already stale
      product(3, 'C (fictif)', draftV2(3, 31, 1, binding(4, { k: 1 })), 301), // sells EUR, k = 1 as the rules give EUR none
    ]
    expect(ids({ kind: 'rounding', currency: 'DZD', increment: 100000 }, products)).toEqual([101])
    // The same k as today: nothing becomes stale (only the selling currency's k counts, and only when it changes).
    expect(ids({ kind: 'rounding', currency: 'DZD', increment: 10000 }, products)).toEqual([])
    // Another currency's step never touches a DZD approval; EUR has k = 1 today (omitted from the revision).
    expect(ids({ kind: 'rounding', currency: 'EUR', increment: 500 }, products)).toEqual([301])
    expect(ids({ kind: 'rounding', currency: 'EUR', increment: 1 }, products)).toEqual([])
    // No revision at all: k = 1 everywhere.
    const none = referenceStateOf({ storeRules: null })
    const bare = product(5, 'E (fictif)', draftV2(5, 51, 1, binding(3, { k: 1 })), 501)
    expect(affectedApprovals({ kind: 'rounding', currency: 'DZD', increment: 100 }, [bare], none, 'fr').items.map((item) => item.approvalId)).toEqual([501])
  })
})

describe('impact core · approvals not yet active only', () => {
  const change: ImpactChange = { kind: 'quote', karat: 18, currency: 'EUR' }
  const draft = draftV2(1, 11, 1, binding(2, { profile: SUD }))
  const main = (activationId: number | null, pricingMethod = 'calculated', status = 'published') => ({ status, pricingMethod, calculatedActivation: activationId })

  it('never lists the approval whose price is on sale', () => {
    const onSale = product(1, 'Bague Lune (fictive)', draft, 101, { activations: [activation(1, 61, 101)], main: main(61) })
    expect(onSaleApprovalId(onSale.main, onSale.activations)).toBe(101)
    expect(ids(change, [onSale])).toEqual([])
    // A relation object as Payload populated it reads the same.
    expect(ids(change, [{ ...onSale, main: { ...main(null), calculatedActivation: { id: 61 } } }])).toEqual([])
  })

  it('never lists an approval already activated, even into the draft only (« not yet active »)', () => {
    const inDraft = product(1, 'Bague Lune (fictive)', draft, 101, { activations: [activation(1, 61, 101)], main: null })
    expect(ids(change, [inDraft])).toEqual([])
    expect(ids(change, [{ ...inDraft, main: main(61, 'fixed') }])).toEqual([])
    expect(ids(change, [{ ...inDraft, main: main(61, 'calculated', 'draft') }])).toEqual([])
  })

  it('lists a live approval never activated, whose product sells an earlier approval', () => {
    const inDraft = product(1, 'Bague Lune (fictive)', draft, 101, { activations: [activation(1, 61, 101)], main: null })
    // The main row sells an earlier approval's activation: the new, live approval is not on sale.
    expect(ids(change, [{ ...inDraft, approvals: [approvalV2(draft, 100, '4000000', AT), approvalV2(draft, 101)], activations: [activation(1, 60, 100)], main: main(60) }])).toEqual([101])
  })

  it('lists only the live approval: never a superseded one, nor one of a replaced draft', () => {
    expect(ids(change, [product(1, 'A (fictif)', draft, 101, { approvals: [approvalV2(draft, 100, '4000000', AT), approvalV2(draft, 101)] })])).toEqual([101])
    expect(ids(change, [product(1, 'A (fictif)', draft, 101, { approvals: [approvalV2(draft, 100, '4000000', AT)] })])).toEqual([])
    // Draft 1 replaced by draft 2: draft 1's approval is already stale (draft_replaced); draft 2's is the current one.
    const first = draftV2(1, 11, 1, binding(2, { profile: SUD }), LATER)
    const second = draftV2(1, 12, 2, binding(2, { profile: SUD }))
    const history = { productId: 1, drafts: [first, second] }
    expect(currentLiveApproval({ ...history, approvals: [approvalV2(first, 100)] })).toBeNull()
    expect(ids(change, [{ ...history, name: 'A (fictif)', approvals: [approvalV2(first, 100), approvalV2(second, 102)], activations: [], main: null }])).toEqual([102])
  })

  it('lists nothing for a broken draft chain or an approval of another engine than its draft', () => {
    const broken = draftV2(1, 11, 2, binding(2, { profile: SUD }))
    expect(ids(change, [product(1, 'A (fictif)', broken, 101)])).toEqual([])
    const v1 = draftV1(1, 11, 6)
    const mismatched: ImpactProductInput = { productId: 1, name: 'A (fictif)', drafts: [v1], approvals: [{ ...approvalV2(draft, 101), draftId: v1.id }], activations: [], main: null }
    expect(currentLiveApproval(mismatched)).toBeNull()
  })
})

describe('impact core · the answer', () => {
  it('gives each item its name, approval, approved gross price and selling currency (USD for engine v1)', () => {
    const result = affectedApprovals({ kind: 'quote', karat: 18, currency: 'USD' }, [
      product(1, 'Bague v1 (fictive)', draftV1(1, 11, 6), 101),
      product(2, 'Bague v2 (fictive)', draftV2(2, 21, 1, binding(6)), 201),
    ], reference, 'fr')
    const v1Gross = Number(draftV1(1, 11, 6).result.grossMinor)
    expect(result).toEqual({ total: 2, items: [
      { productId: 1, name: 'Bague v1 (fictive)', approvalId: 101, amountMinor: v1Gross, currency: 'USD' },
      { productId: 2, name: 'Bague v2 (fictive)', approvalId: 201, amountMinor: 4430000, currency: 'USD' },
    ] })
  })

  it('sorts by product name in the language’s collation, then approval number', () => {
    const named = (productId: number, name: string, approvalId: number) => product(productId, name, draftV2(productId, productId * 10, 1, binding(2, { profile: SUD })), approvalId)
    const products = [named(1, 'Créoles Soleil (fictives)', 101), named(2, 'Bague Lune (fictive)', 201), named(3, 'Écrin (fictif)', 301), named(4, 'Bague Lune (fictive)', 151), named(5, 'Chaîne Maille fine (fictive)', 501)]
    const names = affectedApprovals({ kind: 'quote', karat: 18, currency: 'EUR' }, products, reference, 'fr').items.map((item) => `${item.name}#${item.approvalId}`)
    expect(names).toEqual(['Bague Lune (fictive)#151', 'Bague Lune (fictive)#201', 'Chaîne Maille fine (fictive)#501', 'Créoles Soleil (fictives)#101', 'Écrin (fictif)#301'])
  })

  it('returns at most 200 items and the full count', () => {
    const many = Array.from({ length: 205 }, (_, index) => product(index + 1, `Bijou ${String(index + 1).padStart(3, '0')} (fictif)`, draftV2(index + 1, 1000 + index, 1, binding(2, { profile: SUD })), 5000 + index))
    const result = affectedApprovals({ kind: 'quote', karat: 18, currency: 'EUR' }, many, reference, 'fr')
    expect(result.total).toBe(205)
    expect(result.items).toHaveLength(200)
    expect(result.items[199].name).toBe('Bijou 200 (fictif)')
  })

  it('fails closed on an approved amount outside the registry’s safe range', () => {
    const draft = draftV2(1, 11, 1, binding(2, { profile: SUD }))
    expect(() => affectedApprovals({ kind: 'quote', karat: 18, currency: 'EUR' }, [product(1, 'A (fictif)', draft, 101, { approvals: [approvalV2(draft, 101, '9007199254740993')] })], reference, 'fr')).toThrow(RangeError)
  })

  it('maps the readers’ records to the evaluator’s reference state', () => {
    expect(reference.storeRules).toEqual({ id: 2, revision: 2, increments: { DZD: 10000 } })
    expect(reference.quotes.find((each) => each.id === 1)).toEqual({ id: 1, karat: 18, currency: 'EUR', revision: 1, amountPerGram: '98.2000', superseded: true })
    expect(reference.profiles.find((each) => each.id === 6)).toEqual({ id: 6, kind: 'supplier', label: 'Ancienne source (fictive)', deactivated: true })
    expect(reference.rates.find((each) => each.id === 8)).toEqual({ id: 8, profileId: 4, base: 'EUR', quote: 'DZD', rate: '152.2500000000', revision: 2, superseded: false })
    expect(referenceStateOf({})).toEqual({ storeCurrency: null, storeRules: null, quotes: [], profiles: [], rates: [] })
  })
})
