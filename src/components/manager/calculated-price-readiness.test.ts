import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { calculatePrice } from '@/domain/calculated-pricing'
import { calculationDigestText, draftEngineInput, evidenceOf, previewOf, type CalculatedDraftInputs, type CalculatedDraftRecord } from '@/domain/calculated-price-draft'
import { rational } from '@/domain/exact-rational'
import type { GoldQuoteRecord } from '@/domain/gold-quote'
import {
  READINESS_CHECK_ORDER,
  assessCalculatedPriceReadiness,
  readinessLevel,
  type DraftReadiness,
  type ReadinessCheck,
  type ReadinessInput,
  type SellingPrice,
} from './calculated-price-readiness'

// Readiness with no decision recorded (recorded reviews and acknowledgements
// are covered by calculated-price-review-readiness.test.ts). Fictional
// working values only; nothing here is a golden vector, a real price or an
// approval policy.

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
const PRODUCT = 7
const author = { id: 1, label: 'proprietaire@example.test' }

function quote(id: number, revision: number, usdPerGram: string, createdAt: string, supersedes: number | null, supersededAt: string | null): GoldQuoteRecord {
  return { id, karat: 18, revision, usdPerGram, createdAt, createdBy: author, supersedes, supersededAt }
}

const Q1_AT = '2026-11-05T08:00:00.000Z'
const Q2_AT = '2026-11-05T09:00:00.000Z'
/** One 18-carat quote, active. */
const activeQ1 = quote(11, 1, '60.0000', Q1_AT, null, null)
/** The same quote after a replacement, and its successor. */
const replacedQ1 = quote(11, 1, '60.0000', Q1_AT, null, Q2_AT)
const activeQ2 = quote(12, 2, '62.5000', Q2_AT, 11, null)

const inputs: CalculatedDraftInputs = {
  karat: 18,
  netWeightGrams: '4.2',
  making: { kind: 'fixed', amountUsd: '50' },
  charges: [
    { category: 'setting', identity: { kind: 'invoice_line', supplierId: ' Atelier Fictif ', invoiceId: 'F-1', lineId: '1' }, amountUsd: '20' },
    { category: 'gemstone', identity: { kind: 'invoice_line', supplierId: 'Atelier Fictif', invoiceId: 'F-1', lineId: '2' }, amountUsd: '30' },
    { category: 'gemstone', identity: { kind: 'service', serviceId: 'A1B2C3D4-0000-4000-8000-00000000000F' }, amountUsd: '10' },
  ],
  method: { kind: 'cost_plus', markupPercent: '25' },
  tax: { mode: 'exclusive', ratePercent: '0' },
}

/** Inclusive tax with no markup: the extracted net is B / 1.1, below the basis. */
const belowInputs: CalculatedDraftInputs = { ...inputs, method: { kind: 'cost_plus', markupPercent: '0' }, tax: { mode: 'inclusive', ratePercent: '10' } }

const T1 = '2026-11-05T10:00:00.000Z'
const T2 = '2026-11-05T11:00:00.000Z'

/** A stored draft built the way the save path builds it: the engine on the bound quote value, then the digest. */
function stored(id: number, revision: number, draftInputs: CalculatedDraftInputs, bound: GoldQuoteRecord, chain: { supersedes?: number | null; supersededAt?: string | null; createdAt?: string } = {}): CalculatedDraftRecord {
  const result = calculatePrice({ ...draftEngineInput(draftInputs), goldQuote: { karat: bound.karat, currency: 'USD', usdPerGram: bound.usdPerGram } })
  if (!result.ok) throw new Error('fixture inputs must price')
  const binding = { quoteId: bound.id, karat: bound.karat, revision: bound.revision, usdPerGram: bound.usdPerGram }
  return {
    id, productId: PRODUCT, revision, supersedes: chain.supersedes ?? null, supersededAt: chain.supersededAt ?? null, createdAt: chain.createdAt ?? T1, createdBy: author,
    quote: binding, inputs: draftInputs, result: previewOf(result.value), evidence: evidenceOf(result.value), digest: sha256(calculationDigestText(binding, result.value)),
  }
}

const usdPrice: SellingPrice = { state: 'published', minor: 50_000, currency: 'USD', method: 'fixed' }

function assess(overrides: Partial<ReadinessInput> = {}) {
  return assessCalculatedPriceReadiness({ productId: PRODUCT, drafts: [stored(101, 1, inputs, activeQ1)], quotes: [activeQ1], storeCurrency: 'USD', selling: usdPrice, digest: sha256, ...overrides })
}

function assessed(overrides: Partial<ReadinessInput> = {}): { current: DraftReadiness; earlier: readonly DraftReadiness[] } {
  const readiness = assess(overrides)
  if (readiness.kind !== 'assessed') throw new Error(`expected an assessment, got ${readiness.kind}`)
  return readiness
}

function check<I extends ReadinessCheck['id']>(draft: DraftReadiness, id: I): Extract<ReadinessCheck, { id: I }> {
  const found = draft.checks.find((each) => each.id === id)
  if (!found) throw new Error(`no ${id} check`)
  return found as Extract<ReadinessCheck, { id: I }>
}

function outcomes(draft: DraftReadiness) {
  return Object.fromEntries(draft.checks.map((each) => [each.id, `${each.outcome}:${each.reason}`]))
}

describe('calculated-price approval readiness', () => {
  it('reproduces a current draft and, with no review recorded, leaves it blocked by the overlap review', () => {
    const { current, earlier } = assessed()
    expect(earlier).toEqual([])
    expect(current.checks.map((each) => each.id)).toEqual(READINESS_CHECK_ORDER)
    expect(outcomes(current)).toEqual({
      calculation_valid: 'satisfied:accepted',
      server_reproduction: 'satisfied:reproduced',
      current_revision: 'satisfied:current',
      quote_current: 'satisfied:current',
      store_currency: 'satisfied:usd',
      // Published: the draft records no selling price at save time, so a change since then is not detectable.
      selling_price: 'warning:not_recorded',
      making_overlap: 'blocked:pending',
      valuation_basis: 'satisfied:at_or_above',
      // The owner must confirm mode, rate and stated jurisdiction for this exact revision.
      tax_confirmation: 'owner_decision:at_approval',
      // Unvalidated tax is disclosed, never a pass and never a blocker on its own.
      tax_validation: 'warning:unsupported',
    })
    expect(current.level).toBe('blocked')
    expect(current.acknowledgement).toBeNull()
  })

  it('lists every making and itemized line as not reviewed, canonical, with factual signals only', () => {
    const { current } = assessed()
    expect(check(current, 'making_overlap').counts).toEqual({ total: 4, resolved: 0, notReviewed: 4, unresolved: 0, correctionRequired: 0, inconsistent: 0 })
    expect(current.overlap.every((line) => line.review === 'not_reviewed')).toBe(true)
    const [making, setting, gemstone, service] = current.overlap
    expect(making).toEqual({ line: 0, kind: 'making', making: { kind: 'fixed', amountUsd: '50.00' }, cost: '50/1', includedLines: [], review: 'not_reviewed', live: null, superseded: 0, signals: [{ code: 'making_scope_undeclared' }] })
    // The engine's canonical identities: trimmed supplier, lower-case UUID; amounts at their contract scale.
    expect(setting).toMatchObject({ line: 1, kind: 'charge', category: 'setting', identity: { kind: 'invoice_line', supplierId: 'Atelier Fictif', invoiceId: 'F-1', lineId: '1' }, amountUsd: '20.00' })
    expect(setting.kind === 'charge' && setting.identityKey).toBeTruthy()
    expect(setting.signals).toEqual([{ code: 'shared_invoice', lines: [2] }])
    expect(gemstone.signals).toEqual([{ code: 'shared_invoice', lines: [1] }, { code: 'same_category', lines: [3] }])
    expect(service).toMatchObject({ line: 3, identity: { kind: 'service', serviceId: 'a1b2c3d4-0000-4000-8000-00000000000f' }, signals: [{ code: 'same_category', lines: [2] }] })
  })

  it('asks for an acknowledgement bound to the exact draft, revision, digest and quote when the net is below the basis', () => {
    const draft = stored(102, 1, belowInputs, activeQ1)
    const { current } = assessed({ drafts: [draft] })
    expect(check(current, 'valuation_basis')).toEqual({ id: 'valuation_basis', outcome: 'owner_decision', reason: 'below' })
    expect(current.level).toBe('blocked')
    expect(current.acknowledgement).toEqual({
      productId: PRODUCT, draftId: 102, draftRevision: 1, calculationDigest: draft.digest,
      quote: { quoteId: 11, karat: 18, revision: 1, usdPerGram: '60.0000' },
      valuationBasis: draft.evidence.valuationBasis, exactNet: draft.evidence.exactNet,
    })
    // B = 4.2 × 60 + 50 + 60 = 362; inclusive 10 %: net = 362 / 1.1, shortfall = 362 / 11, all exact.
    expect(current.basis).toEqual({ valuationBasis: rational(362n), exactNet: rational(3620n, 11n), below: true, shortfall: rational(362n, 11n) })
  })

  it('orders levels blocked, then owner_decision, then ready for approval, and never anything that reads as approved', () => {
    const satisfied: ReadinessCheck = { id: 'calculation_valid', outcome: 'satisfied', reason: 'accepted' }
    const warning: ReadinessCheck = { id: 'tax_validation', outcome: 'warning', reason: 'unsupported' }
    const owner: ReadinessCheck = { id: 'valuation_basis', outcome: 'owner_decision', reason: 'below' }
    const blocked: ReadinessCheck = { id: 'making_overlap', outcome: 'blocked', reason: 'pending', counts: { total: 1, resolved: 0, notReviewed: 1, unresolved: 0, correctionRequired: 0, inconsistent: 0 } }
    // A recorded decision of the owner does not block, and is not a pass either: the level is set by what remains.
    const recorded: ReadinessCheck = { id: 'valuation_basis', outcome: 'recorded', reason: 'acknowledged' }
    expect(readinessLevel([satisfied, recorded, warning])).toBe('ready_for_approval')
    expect(readinessLevel([recorded, owner])).toBe('owner_decision')
    expect(readinessLevel([satisfied, warning])).toBe('ready_for_approval')
    expect(readinessLevel([satisfied, warning, owner])).toBe('owner_decision')
    // The tax confirmation is given in the approval itself, so alone it does not hold the draft back;
    // the level is still not an approval.
    expect(readinessLevel([satisfied, warning, { id: 'tax_confirmation', outcome: 'owner_decision', reason: 'at_approval' }])).toBe('ready_for_approval')
    expect(readinessLevel([owner, { id: 'tax_confirmation', outcome: 'owner_decision', reason: 'at_approval' }])).toBe('owner_decision')
    expect(readinessLevel([owner, blocked, warning])).toBe('blocked')
    expect(readinessLevel([])).toBe('ready_for_approval')
  })

  it('blocks a draft whose quote was replaced, and still reproduces it from its own binding', () => {
    const { current } = assessed({ drafts: [stored(103, 1, inputs, replacedQ1)], quotes: [replacedQ1, activeQ2] })
    expect(check(current, 'quote_current')).toEqual({ id: 'quote_current', outcome: 'blocked', reason: 'superseded', active: activeQ2 })
    expect(check(current, 'server_reproduction').outcome).toBe('satisfied')
  })

  it('blocks a binding that the quote history does not record exactly', () => {
    const unknown = { ...stored(104, 1, inputs, activeQ1), quote: { quoteId: 99, karat: 18 as const, revision: 1, usdPerGram: '60.0000' } }
    expect(check(assessed({ drafts: [unknown] }).current, 'quote_current')).toMatchObject({ outcome: 'blocked', reason: 'binding_unrecorded' })
    // Same id, another value: the stored binding is not what the history holds.
    const otherValue = stored(105, 1, inputs, { ...activeQ1, usdPerGram: '61.0000' })
    expect(check(assessed({ drafts: [otherValue] }).current, 'quote_current')).toMatchObject({ outcome: 'blocked', reason: 'binding_unrecorded' })
  })

  it('blocks when the store is not in USD, with no conversion', () => {
    expect(check(assessed({ storeCurrency: 'EUR' }).current, 'store_currency')).toEqual({ id: 'store_currency', outcome: 'blocked', reason: 'not_usd', currency: 'EUR' })
  })

  it('assesses every revision, newest first, and blocks the ones that were replaced', () => {
    const first = stored(110, 1, inputs, activeQ1, { createdAt: T1, supersededAt: T2 })
    const second = stored(111, 2, { ...inputs, method: { kind: 'cost_plus', markupPercent: '30' } }, activeQ1, { createdAt: T2, supersedes: 110 })
    const { current, earlier } = assessed({ drafts: [first, second] })
    expect(current.draft.id).toBe(111)
    expect(check(current, 'current_revision').outcome).toBe('satisfied')
    expect(earlier.map((each) => each.draft.id)).toEqual([110])
    expect(check(earlier[0], 'current_revision')).toEqual({ id: 'current_revision', outcome: 'blocked', reason: 'superseded', currentRevision: 2 })
    expect(earlier[0].level).toBe('blocked')
  })

  it('refuses a stored result, evidence or digest that the engine does not reproduce', () => {
    const draft = stored(120, 1, inputs, activeQ1)
    const result = { ...draft, result: { ...draft.result, netMinor: String(BigInt(draft.result.netMinor) + 1n), grossMinor: String(BigInt(draft.result.grossMinor) + 1n) } }
    const evidence = { ...draft, evidence: { ...draft.evidence, goldValue: '253/1' } }
    const digest = { ...draft, digest: 'f'.repeat(64) }
    for (const [tampered, reason] of [[result, 'result_mismatch'], [evidence, 'evidence_mismatch'], [digest, 'digest_mismatch']] as const) {
      const { current } = assessed({ drafts: [tampered] })
      expect(check(current, 'server_reproduction')).toEqual({ id: 'server_reproduction', outcome: 'blocked', reason })
      // Nothing else is reported as verified from a row the server did not reproduce.
      expect(check(current, 'valuation_basis')).toEqual({ id: 'valuation_basis', outcome: 'blocked', reason: 'not_verifiable' })
      expect(current.level).toBe('blocked')
    }
  })

  it('offers no acknowledgement keys for a below-basis row the server did not reproduce', () => {
    const below = stored(125, 1, belowInputs, activeQ1)
    const { current } = assessed({ drafts: [{ ...below, digest: '0'.repeat(64) }] })
    expect(current.basis.below).toBe(true)
    expect(check(current, 'valuation_basis')).toEqual({ id: 'valuation_basis', outcome: 'blocked', reason: 'not_verifiable' })
    expect(current.acknowledgement).toBeNull()
  })

  it('fails closed when the engine refuses the stored inputs or the digest cannot be computed', () => {
    // A markup above the engine's 500 % passes transport (a string) but not the engine.
    const refused = { ...stored(130, 1, inputs, activeQ1), inputs: { ...inputs, method: { kind: 'cost_plus' as const, markupPercent: '600' } } }
    const { current } = assessed({ drafts: [refused] })
    expect(check(current, 'calculation_valid')).toEqual({ id: 'calculation_valid', outcome: 'blocked', reason: 'engine_refused' })
    expect(check(current, 'server_reproduction')).toEqual({ id: 'server_reproduction', outcome: 'blocked', reason: 'not_reproducible' })
    // The lines are then the submitted ones, with no engine identity key.
    expect(current.overlap[1]).toMatchObject({ identity: { supplierId: ' Atelier Fictif ' }, identityKey: null })
    expect(check(current, 'valuation_basis').reason).toBe('not_verifiable')
    const broken = assessed({ digest: () => { throw new Error('no hash') } }).current
    expect(check(broken, 'server_reproduction').reason).toBe('not_reproducible')
  })

  it('compares the selling price only in USD and says what it cannot compare', () => {
    expect(assessed().current.comparison).toEqual({ kind: 'difference', differenceMinor: BigInt(assessed().current.draft.result.grossMinor) - 50_000n })
    const eur = assessed({ selling: { state: 'published', minor: 50_000, currency: 'EUR', method: 'custom' } }).current
    expect(eur.comparison).toEqual({ kind: 'other_currency', currency: 'EUR' })
    expect(check(eur, 'selling_price')).toEqual({ id: 'selling_price', outcome: 'warning', reason: 'not_recorded' })
    const unpublished = assessed({ selling: { state: 'unpublished' } }).current
    expect(unpublished.comparison).toEqual({ kind: 'no_selling_price' })
    expect(check(unpublished, 'selling_price')).toEqual({ id: 'selling_price', outcome: 'satisfied', reason: 'unpublished' })
    expect(check(assessed({ selling: { state: 'unreadable' } }).current, 'selling_price')).toEqual({ id: 'selling_price', outcome: 'blocked', reason: 'unreadable' })
  })

  it('assesses nothing when a history fails its check or no draft exists', () => {
    expect(assess({ drafts: [] })).toEqual({ kind: 'none' })
    expect(assess({ drafts: [{ ...stored(140, 1, inputs, activeQ1), productId: PRODUCT + 1 }] })).toEqual({ kind: 'unverifiable', history: 'drafts' })
    expect(assess({ quotes: [activeQ1, activeQ1] })).toEqual({ kind: 'unverifiable', history: 'quotes' })
  })

  it('never changes what it reads', () => {
    const drafts = [stored(150, 1, belowInputs, activeQ1)]
    const quotes = [activeQ1]
    const before = JSON.stringify({ drafts, quotes })
    const deepFreeze = <T>(value: T): T => { if (value && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value) } return value }
    expect(() => assess({ drafts: deepFreeze(drafts), quotes: deepFreeze(quotes) })).not.toThrow()
    expect(JSON.stringify({ drafts, quotes })).toBe(before)
  })
})
