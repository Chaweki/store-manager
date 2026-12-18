import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { calculatePrice } from '@/domain/calculated-pricing'
import { calculationDigestText, draftEngineInput, evidenceOf, previewOf, type CalculatedDraftInputs, type CalculatedDraftRecord } from '@/domain/calculated-price-draft'
import type { GoldQuoteRecord } from '@/domain/gold-quote'
import { assessCalculatedPriceReadiness, type DraftReadiness, type ReadinessCheck, type ReadinessInput } from './calculated-price-readiness'
import {
  BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION,
  type BasisAcknowledgementRecord,
  type ChargeDecision,
  type MakingScope,
  type OverlapReviewRecord,
} from './calculated-price-review-contract'

// How recorded overlap reviews and below-basis
// acknowledgements enter the readiness assessment. Fictional working values
// only; nothing here is a golden vector, a real price or an approval policy.

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
const PRODUCT = 7
const author = { id: 1, label: 'proprietaire@example.test' }
const Q1_AT = '2026-11-05T08:00:00.000Z'
const Q2_AT = '2026-11-05T09:00:00.000Z'
const T1 = '2026-11-05T10:00:00.000Z'
const T2 = '2026-11-05T11:00:00.000Z'
const R1 = '2026-11-06T09:00:00.000Z'
const R2 = '2026-11-06T09:30:00.000Z'

function quote(id: number, revision: number, usdPerGram: string, createdAt: string, supersedes: number | null, supersededAt: string | null): GoldQuoteRecord {
  return { id, karat: 18, revision, usdPerGram, createdAt, createdBy: author, supersedes, supersededAt }
}
const activeQ1 = quote(11, 1, '60.0000', Q1_AT, null, null)
const replacedQ1 = quote(11, 1, '60.0000', Q1_AT, null, Q2_AT)
const activeQ2 = quote(12, 2, '62.5000', Q2_AT, 11, null)

const inputs: CalculatedDraftInputs = {
  karat: 18,
  netWeightGrams: '4.2',
  making: { kind: 'fixed', amountUsd: '50' },
  charges: [
    { category: 'setting', identity: { kind: 'invoice_line', supplierId: 'Atelier Fictif', invoiceId: 'F-1', lineId: '1' }, amountUsd: '20' },
    { category: 'gemstone', identity: { kind: 'service', serviceId: 'a1b2c3d4-0000-4000-8000-00000000000f' }, amountUsd: '0' },
  ],
  method: { kind: 'cost_plus', markupPercent: '25' },
  tax: { mode: 'exclusive', ratePercent: '0' },
}
/** Inclusive 10 % with no markup: the extracted net is below the basis. */
const belowInputs: CalculatedDraftInputs = { ...inputs, method: { kind: 'cost_plus', markupPercent: '0' }, tax: { mode: 'inclusive', ratePercent: '10' } }
/** A zero making charge: still a line the owner must review. */
const zeroMakingInputs: CalculatedDraftInputs = { ...inputs, making: { kind: 'fixed', amountUsd: '0' } }

function stored(id: number, revision: number, draftInputs: CalculatedDraftInputs, bound: GoldQuoteRecord, chain: { supersedes?: number | null; supersededAt?: string | null; createdAt?: string } = {}): CalculatedDraftRecord {
  const result = calculatePrice({ ...draftEngineInput(draftInputs), goldQuote: { karat: bound.karat, currency: 'USD', usdPerGram: bound.usdPerGram } })
  if (!result.ok) throw new Error('fixture inputs must price')
  const binding = { quoteId: bound.id, karat: bound.karat, revision: bound.revision, usdPerGram: bound.usdPerGram }
  return {
    id, productId: PRODUCT, revision, supersedes: chain.supersedes ?? null, supersededAt: chain.supersededAt ?? null, createdAt: chain.createdAt ?? T1, createdBy: author,
    quote: binding, inputs: draftInputs, result: previewOf(result.value), evidence: evidenceOf(result.value), digest: sha256(calculationDigestText(binding, result.value)),
  }
}

/** The engine's canonical identity keys of a draft's charges, as the save path stores them. */
function keys(draft: CalculatedDraftRecord): string[] {
  const result = calculatePrice({ ...draftEngineInput(draft.inputs), goldQuote: { karat: draft.quote.karat, currency: 'USD', usdPerGram: draft.quote.usdPerGram } })
  if (!result.ok) throw new Error('fixture inputs must price')
  return result.value.input.charges.map((charge) => charge.identityKey)
}

let reviewId = 500
function making(draft: CalculatedDraftRecord, makingScope: MakingScope, makingIncludedKeys: string[] = [], chain: Partial<OverlapReviewRecord> = {}): OverlapReviewRecord {
  return {
    id: ++reviewId, productId: PRODUCT, draftId: draft.id, draftRevision: draft.revision, calculationDigest: draft.digest, line: 0, identityKey: 'making',
    review: { kind: 'making', makingScope, makingIncludedKeys }, evidenceReference: 'Devis fictif 001', reason: 'Motif fictif', reviewedBy: author, reviewedAt: R1,
    supersedes: null, supersededAt: null, ...chain,
  }
}
function charge(draft: CalculatedDraftRecord, line: number, decision: ChargeDecision, chain: Partial<OverlapReviewRecord> = {}): OverlapReviewRecord {
  return {
    id: ++reviewId, productId: PRODUCT, draftId: draft.id, draftRevision: draft.revision, calculationDigest: draft.digest, line, identityKey: keys(draft)[line - 1],
    review: { kind: 'charge', decision }, evidenceReference: `Facture fictive ${line}`, reason: 'Motif fictif', reviewedBy: author, reviewedAt: R1,
    supersedes: null, supersededAt: null, ...chain,
  }
}
function acknowledgement(draft: CalculatedDraftRecord, overrides: Partial<BasisAcknowledgementRecord> = {}): BasisAcknowledgementRecord {
  return {
    id: 900 + draft.id, productId: PRODUCT, draftId: draft.id, draftRevision: draft.revision, calculationDigest: draft.digest, quote: draft.quote,
    valuationBasis: draft.evidence.valuationBasis, exactNet: draft.evidence.exactNet, statementVersion: BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION,
    acknowledgedBy: author, acknowledgedAt: R2, ...overrides,
  }
}

const base = (draft: CalculatedDraftRecord): ReadinessInput => ({ productId: PRODUCT, drafts: [draft], quotes: [activeQ1], storeCurrency: 'USD', selling: { state: 'unpublished' }, digest: sha256 })

function assessed(input: ReadinessInput): { current: DraftReadiness; earlier: readonly DraftReadiness[] } {
  const readiness = assessCalculatedPriceReadiness(input)
  if (readiness.kind !== 'assessed') throw new Error(`expected an assessment, got ${readiness.kind}`)
  return readiness
}

function check<I extends ReadinessCheck['id']>(draft: DraftReadiness, id: I): Extract<ReadinessCheck, { id: I }> {
  return draft.checks.find((each) => each.id === id) as Extract<ReadinessCheck, { id: I }>
}

const states = (readiness: DraftReadiness) => readiness.overlap.map((line) => line.review)

describe('recorded decisions in the readiness assessment', () => {
  it('records the overlap check once every line has an applicable review that resolves it, and stops at the tax confirmation', () => {
    const draft = stored(101, 1, inputs, activeQ1)
    const reviews = [making(draft, 'none'), charge(draft, 1, 'distinct'), charge(draft, 2, 'distinct')]
    const { current } = assessed({ ...base(draft), reviews })
    expect(states(current)).toEqual(['resolved', 'resolved', 'resolved'])
    expect(check(current, 'making_overlap')).toEqual({ id: 'making_overlap', outcome: 'recorded', reason: 'resolved', counts: { total: 3, resolved: 3, notReviewed: 0, unresolved: 0, correctionRequired: 0, inconsistent: 0 } })
    // The tax confirmation is given in the approval itself, so the draft is ready for approval.
    // That is still not an approval: none is recorded, and nothing can be offered without the selling facts.
    expect(current.level).toBe('ready_for_approval')
    expect(current.approval).toMatchObject({ state: 'none', live: null, binding: null })
    expect(current.recordable).toBe(true)
    expect(current.overlap.map((line) => line.live?.id)).toEqual(reviews.map((review) => review.id))
    // A declared scope removes the "undeclared" signal; facts about the charges stay.
    expect(current.overlap[0].signals).toEqual([])
  })

  it('keeps every unreviewed line blocking, including a zero-amount making charge', () => {
    const draft = stored(102, 1, zeroMakingInputs, activeQ1)
    const partial = assessed({ ...base(draft), reviews: [charge(draft, 1, 'distinct'), charge(draft, 2, 'distinct')] }).current
    expect(partial.overlap[0]).toMatchObject({ kind: 'making', cost: '0/1', review: 'not_reviewed' })
    expect(check(partial, 'making_overlap')).toMatchObject({ outcome: 'blocked', reason: 'pending', counts: { notReviewed: 1, resolved: 2 } })
    expect(partial.level).toBe('blocked')
    // The zero charge 2 and the zero making line both resolve only through their own review.
    const full = assessed({ ...base(draft), reviews: [making(draft, 'none'), charge(draft, 1, 'distinct'), charge(draft, 2, 'distinct')] }).current
    expect(check(full, 'making_overlap').outcome).toBe('recorded')
  })

  it('leaves an unknown making scope unresolved, whatever the charges say', () => {
    const draft = stored(103, 1, inputs, activeQ1)
    const { current } = assessed({ ...base(draft), reviews: [making(draft, 'unknown'), charge(draft, 1, 'distinct'), charge(draft, 2, 'distinct')] })
    expect(states(current)).toEqual(['unresolved', 'resolved', 'resolved'])
    expect(current.overlap[0].signals).toEqual([{ code: 'making_scope_undeclared' }])
    expect(check(current, 'making_overlap')).toMatchObject({ outcome: 'blocked', counts: { unresolved: 1 } })
  })

  it('requires a corrected draft for a charge wholly or partly included in the making charge, and never adjusts it', () => {
    const draft = stored(104, 1, inputs, activeQ1)
    const [setting, service] = keys(draft)
    const { current } = assessed({ ...base(draft), reviews: [making(draft, 'specified', [setting, service]), charge(draft, 1, 'included_in_making'), charge(draft, 2, 'partially_included')] })
    expect(states(current)).toEqual(['resolved', 'correction_required', 'correction_required'])
    expect(current.overlap[0].kind === 'making' && current.overlap[0].includedLines).toEqual([1, 2])
    expect(check(current, 'making_overlap')).toMatchObject({ outcome: 'blocked', counts: { correctionRequired: 2 } })
    // The draft's amounts are what they were: a review changes no charge.
    expect(current.draft.inputs.charges.map((each) => each.amountUsd)).toEqual(['20', '0'])
    expect(current.overlap.slice(1).map((line) => line.kind === 'charge' && line.amountUsd)).toEqual(['20.00', '0.00'])
  })

  it('flags a charge decision that contradicts the making declaration', () => {
    const draft = stored(105, 1, inputs, activeQ1)
    const [setting] = keys(draft)
    // "None" but a charge said included; "specified" with charge 1 included but charge 1 said distinct.
    expect(states(assessed({ ...base(draft), reviews: [making(draft, 'none'), charge(draft, 1, 'included_in_making'), charge(draft, 2, 'distinct')] }).current)).toEqual(['resolved', 'inconsistent', 'resolved'])
    expect(states(assessed({ ...base(draft), reviews: [making(draft, 'specified', [setting]), charge(draft, 1, 'distinct'), charge(draft, 2, 'partially_included')] }).current)).toEqual(['resolved', 'inconsistent', 'inconsistent'])
    // "Specified" with no itemized charge included, every charge distinct: resolved.
    expect(states(assessed({ ...base(draft), reviews: [making(draft, 'specified'), charge(draft, 1, 'distinct'), charge(draft, 2, 'distinct')] }).current)).toEqual(['resolved', 'resolved', 'resolved'])
  })

  it('applies only the live review of each line, and counts the superseded ones as history', () => {
    const draft = stored(106, 1, inputs, activeQ1)
    const first = charge(draft, 1, 'included_in_making', { supersededAt: R2 })
    const second = charge(draft, 1, 'distinct', { supersedes: first.id, reviewedAt: R2 })
    const { current } = assessed({ ...base(draft), reviews: [making(draft, 'none'), first, second, charge(draft, 2, 'distinct')] })
    expect(current.overlap[1]).toMatchObject({ review: 'resolved', superseded: 1 })
    expect(current.overlap[1].live?.id).toBe(second.id)
  })

  it('never applies a decision recorded for an earlier revision; the new revision needs its own', () => {
    const first = stored(110, 1, belowInputs, activeQ1, { createdAt: T1, supersededAt: T2 })
    const second = stored(111, 2, { ...belowInputs, netWeightGrams: '4.3' }, activeQ1, { createdAt: T2, supersedes: 110 })
    const reviews = [making(first, 'none'), charge(first, 1, 'distinct'), charge(first, 2, 'distinct')]
    const { current, earlier } = assessed({ ...base(second), drafts: [first, second], reviews, acknowledgements: [acknowledgement(first)] })
    expect(current.draft.id).toBe(111)
    expect(states(current)).toEqual(['not_reviewed', 'not_reviewed', 'not_reviewed'])
    expect(check(current, 'valuation_basis')).toEqual({ id: 'valuation_basis', outcome: 'owner_decision', reason: 'below' })
    expect(current.acknowledgementRecord).toBeNull()
    expect(current.inapplicable).toEqual({ reviews: 3, acknowledgements: 1, approvals: 0 })
    // The earlier revision keeps its records as history, and stays blocked as a replaced revision.
    expect(earlier[0].acknowledgementRecord?.draftId).toBe(110)
    expect(check(earlier[0], 'current_revision').outcome).toBe('blocked')
    expect(earlier[0].recordable).toBe(false)
  })

  it('records the below-basis check only for an acknowledgement of exactly this binding under the current statement', () => {
    const draft = stored(120, 1, belowInputs, activeQ1)
    const { current } = assessed({ ...base(draft), acknowledgements: [acknowledgement(draft)] })
    expect(check(current, 'valuation_basis')).toEqual({ id: 'valuation_basis', outcome: 'recorded', reason: 'acknowledged' })
    expect(current.acknowledgementRecord?.id).toBe(1020)
    // Still the binding for audit, and still not approved: overlap and the tax confirmation remain.
    expect(current.acknowledgement?.calculationDigest).toBe(draft.digest)
    expect(current.level).toBe('blocked')

    const outdated = assessed({ ...base(draft), acknowledgements: [acknowledgement(draft, { statementVersion: 'below-basis-v0' })] }).current
    expect(check(outdated, 'valuation_basis')).toEqual({ id: 'valuation_basis', outcome: 'blocked', reason: 'acknowledgement_outdated' })
    expect(outdated.outdatedAcknowledgement?.statementVersion).toBe('below-basis-v0')
    expect(outdated.acknowledgementRecord).toBeNull()
  })

  it('a statement change strands the draft: its acknowledgement stops applying and readiness fails closed', () => {
    const draft = stored(121, 1, belowInputs, activeQ1, { createdAt: T1 })
    const recorded = acknowledgement(draft)
    const reviews = [making(draft, 'none'), charge(draft, 1, 'distinct'), charge(draft, 2, 'distinct')]
    // 1. Under the statement in force when it was recorded, it applies.
    const before = assessed({ ...base(draft), reviews, acknowledgements: [recorded] }).current
    expect(check(before, 'valuation_basis')).toEqual({ id: 'valuation_basis', outcome: 'recorded', reason: 'acknowledged' })
    expect(before.level).toBe('ready_for_approval')
    // 2. The statement changes (a later version is in force): the same record no longer applies.
    const after = assessed({ ...base(draft), reviews, acknowledgements: [recorded], currentStatementVersion: 'below-basis-v2' }).current
    expect(check(after, 'valuation_basis')).toEqual({ id: 'valuation_basis', outcome: 'blocked', reason: 'acknowledgement_outdated' })
    expect(after.acknowledgementRecord).toBeNull()
    expect(after.outdatedAcknowledgement?.id).toBe(recorded.id)
    // Blocked, not a decision the screen could offer the owner: the level is "blocked", whatever else is recorded.
    expect(after.level).toBe('blocked')
    expect(check(after, 'making_overlap').outcome).toBe('recorded')
    // The binding a new acknowledgement would need is unchanged; nothing is re-bound or replaced.
    expect(after.acknowledgement).toEqual(before.acknowledgement)
  })

  it('offers decisions only for the current revision, reproduced by the server, with an active quote', () => {
    const draft = stored(130, 1, inputs, activeQ1)
    expect(assessed(base(draft)).current.recordable).toBe(true)
    const replaced = stored(131, 1, inputs, replacedQ1)
    expect(assessed({ ...base(replaced), quotes: [replacedQ1, activeQ2] }).current.recordable).toBe(false)
    const tampered = { ...stored(132, 1, inputs, activeQ1), digest: 'e'.repeat(64) }
    expect(assessed(base(tampered)).current.recordable).toBe(false)
  })

  it('never records the overlap check for a calculation the server does not reproduce, even with every line reviewed', () => {
    const tampered = { ...stored(135, 1, inputs, activeQ1), digest: 'd'.repeat(64) }
    const reviews = [making(tampered, 'none'), charge(tampered, 1, 'distinct'), charge(tampered, 2, 'distinct')]
    const { current } = assessed({ ...base(tampered), reviews })
    expect(check(current, 'server_reproduction').outcome).toBe('blocked')
    expect(check(current, 'making_overlap')).toMatchObject({ outcome: 'blocked', reason: 'not_verifiable' })
    expect(current.recordable).toBe(false)
    expect(current.level).toBe('blocked')
  })

  it('treats a review whose identity is not the line\'s as no review', () => {
    const draft = stored(140, 1, inputs, activeQ1)
    const forged = { ...charge(draft, 1, 'distinct'), identityKey: keys(draft)[1] }
    expect(assessed({ ...base(draft), reviews: [forged] }).current.overlap[1].review).toBe('not_reviewed')
  })

  it('fails closed on a decision history the database could not have produced', () => {
    const draft = stored(150, 1, belowInputs, activeQ1)
    const at = stored(151, 1, inputs, activeQ1)
    const live = making(draft, 'none')
    const unverifiable = { kind: 'unverifiable', history: 'decisions' }
    const cases: Array<[string, Partial<ReadinessInput>]> = [
      ['two live reviews of one line', { reviews: [live, making(draft, 'unknown')] }],
      ['another product', { reviews: [{ ...live, productId: PRODUCT + 1 }] }],
      ['an unknown draft', { reviews: [{ ...live, draftId: 999 }] }],
      ['another digest', { reviews: [{ ...live, calculationDigest: 'a'.repeat(64) }] }],
      ['another revision', { reviews: [{ ...live, draftRevision: 2 }] }],
      ['a broken chain', { reviews: [{ ...making(draft, 'none'), supersededAt: R2 }, { ...making(draft, 'unknown'), supersedes: 1 }] }],
      ['a superseded last review', { reviews: [{ ...live, supersededAt: R2 }] }],
      ['a making line shaped as a charge', { reviews: [{ ...live, review: { kind: 'charge', decision: 'distinct' } }] }],
      ['an included key without a specified scope', { reviews: [making(draft, 'none', ['x'])] }],
      ['two acknowledgements of one draft', { acknowledgements: [acknowledgement(draft), { ...acknowledgement(draft), id: 1 }] }],
      ['an acknowledgement with another net', { acknowledgements: [acknowledgement(draft, { exactNet: '1/1' })] }],
      ['an acknowledgement with another quote', { acknowledgements: [acknowledgement(draft, { quote: { ...draft.quote, revision: 2 } })] }],
    ]
    for (const [name, overrides] of cases) expect([name, assessCalculatedPriceReadiness({ ...base(draft), ...overrides })]).toEqual([name, unverifiable])
    // An acknowledgement of a draft at or above its basis cannot exist either.
    expect(assessCalculatedPriceReadiness({ ...base(at), acknowledgements: [acknowledgement(at)] })).toEqual(unverifiable)
  })

  it('never changes what it reads', () => {
    const draft = stored(160, 1, belowInputs, activeQ1)
    const reviews = [making(draft, 'specified', [keys(draft)[0]]), charge(draft, 1, 'included_in_making')]
    const acknowledgements = [acknowledgement(draft)]
    const before = JSON.stringify({ draft, reviews, acknowledgements })
    const deepFreeze = <T>(value: T): T => { if (value && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value) } return value }
    expect(() => assessCalculatedPriceReadiness({ ...base(deepFreeze(draft)), reviews: deepFreeze(reviews), acknowledgements: deepFreeze(acknowledgements) })).not.toThrow()
    expect(JSON.stringify({ draft, reviews, acknowledgements })).toBe(before)
  })
})
