import { describe, expect, it } from 'vitest'

import { CALCULATED_DRAFT_ENGINE, analyzeCalculatedDraftHistory, calculationDigestText, draftEngineInput, canonicalJson, evidenceOf, isCalculatedDraftEvidence, isStoredMinor, parseRationalText, previewOf, rationalText, samePreview, type CalculatedDraftInputs, type CalculatedDraftRecord } from './calculated-price-draft'
import { rational } from './exact-rational'
import { calculatePriceWithGoldQuote, type GoldQuoteRecord } from './gold-quote'

// Fictional working examples only, not approved golden vectors.

const quote: GoldQuoteRecord = { id: 7, karat: 18, revision: 3, usdPerGram: '50.0000', createdAt: '2026-11-05T10:00:00.000Z', createdBy: { id: 1, label: 'owner@example.test' }, supersedes: 6, supersededAt: null }

const inputs: CalculatedDraftInputs = {
  karat: 18,
  netWeightGrams: '10',
  making: { kind: 'fixed', amountUsd: '100' },
  charges: [{ category: 'gemstone', identity: { kind: 'invoice_line', supplierId: ' SUP-1 ', invoiceId: 'INV-9', lineId: '2' }, amountUsd: '20.00' }],
  method: { kind: 'cost_plus', markupPercent: '10' },
  tax: { mode: 'exclusive', ratePercent: '5' },
}

/** Engine v1's draft calculation, as its retired save path ran it: builds engine v1 records for the reader-side checks. */
const calculateDraft = (draftInputs: CalculatedDraftInputs, bound: GoldQuoteRecord) => calculatePriceWithGoldQuote(draftEngineInput(draftInputs), bound)

describe('stored amounts', () => {
  it('reads stored cents only in canonical integer form within the safe range', () => {
    expect(['0', '1', '71610', '9007199254740991'].every(isStoredMinor)).toBe(true)
    expect(['', '01', '-1', '1.0', '1e3', ' 1', '9007199254740992', '12345678901234567'].some(isStoredMinor)).toBe(false)
    expect(isStoredMinor(1)).toBe(false)
  })
})

describe('the retired engine’s binding and evidence', () => {
  it('prices through the Phase 1 engine on the active quote and keeps its binding', () => {
    const result = calculateDraft(inputs, quote)
    expect(result.ok).toBe(true)
    if (!result.ok || !result.result.ok) throw new Error('expected a price')
    // G = 10 × 50 = 500; M = 100; C = 20; B = 620; P = 620 × 1.1 = 682; gross = 682 × 1.05 = 716.10.
    expect(previewOf(result.result.value)).toEqual({ netMinor: '68200', taxMinor: '3410', grossMinor: '71610', belowValuationBasis: false })
    expect(result.binding).toEqual({ quoteId: 7, karat: 18, revision: 3, usdPerGram: '50.0000' })
    expect(result.result.value.input.pricingCurrency).toBe('USD')
  })

  it('refuses a superseded quote or another karat’s quote instead of pricing with it', () => {
    expect(calculateDraft(inputs, { ...quote, supersededAt: '2026-11-05T11:00:00.000Z' })).toEqual({ ok: false, reason: 'superseded' })
    expect(calculateDraft({ ...inputs, karat: 22 }, quote)).toEqual({ ok: false, reason: 'karat_mismatch' })
  })

  it('returns the engine’s errors for invalid values', () => {
    const result = calculateDraft({ ...inputs, netWeightGrams: '10,5', charges: [...inputs.charges, inputs.charges[0]] }, quote)
    if (!result.ok) throw new Error('expected an engine result')
    expect(result.result.ok).toBe(false)
    if (result.result.ok) return
    expect(result.result.errors.map((error) => [error.code, error.field])).toEqual([
      ['invalid_decimal', 'netWeightGrams'],
      ['duplicate_charge_identity', 'charges[1].identity'],
    ])
  })

  it('stores exact intermediates as reduced fractions and reads only that form back', () => {
    const result = calculateDraft({ ...inputs, tax: { mode: 'inclusive', ratePercent: '3' } }, quote)
    if (!result.ok || !result.result.ok) throw new Error('expected a price')
    const evidence = evidenceOf(result.result.value)
    expect(evidence.engine).toBe(CALCULATED_DRAFT_ENGINE)
    expect(evidence.legalTaxRule).toBe('unsupported')
    // 682 / 1.03 never terminates; it is kept exact.
    expect(evidence.exactNet).toBe('68200/103')
    expect(isCalculatedDraftEvidence(evidence)).toBe(true)
    expect(parseRationalText('68200/103')).toEqual(rational(68200n, 103n))
    for (const text of ['2/4', '-1/2', '1/0', '01/2', '1/2 ', '1.5/2', 3]) expect(parseRationalText(text)).toBeNull()
    expect(rationalText(rational(10n, 4n))).toBe('5/2')
    expect(isCalculatedDraftEvidence({ ...evidence, legalTaxRule: 'validated' })).toBe(false)
    expect(isCalculatedDraftEvidence({ ...evidence, extra: '1/1' })).toBe(false)
    expect(isCalculatedDraftEvidence({ ...evidence, goldValue: '2/4' })).toBe(false)
  })

  it('compares previews field by field', () => {
    const preview = { netMinor: '1', taxMinor: '0', grossMinor: '1', belowValuationBasis: true }
    expect(samePreview(preview, { ...preview })).toBe(true)
    expect(samePreview(preview, { ...preview, belowValuationBasis: false })).toBe(false)
    expect(samePreview(preview, { ...preview, grossMinor: '2' })).toBe(false)
  })

  it('produces one canonical text per calculation, whatever the key order, and a different one for another quote', () => {
    expect(canonicalJson({ b: 1, a: [true, null, 'x'] })).toBe('{"a":[true,null,"x"],"b":1}')
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }))
    expect(() => canonicalJson({ a: 1.5 })).toThrow()
    expect(() => canonicalJson({ a: undefined })).toThrow()
    expect(() => canonicalJson({ a: 1n })).toThrow()
    const first = calculateDraft(inputs, quote)
    const again = calculateDraft(JSON.parse(JSON.stringify(inputs)) as CalculatedDraftInputs, quote)
    const later = calculateDraft(inputs, { ...quote, id: 8, revision: 4, supersedes: 7 })
    if (!first.ok || !first.result.ok || !again.ok || !again.result.ok || !later.ok || !later.result.ok) throw new Error('expected prices')
    expect(calculationDigestText(first.binding, first.result.value)).toBe(calculationDigestText(again.binding, again.result.value))
    expect(calculationDigestText(first.binding, first.result.value)).not.toBe(calculationDigestText(later.binding, later.result.value))
  })
})

describe('the retired engine’s draft history invariants', () => {
  const price = (() => { const result = calculateDraft(inputs, quote); if (!result.ok || !result.result.ok) throw new Error('price'); return result.result.value })()
  function record(id: number, revision: number, supersedes: number | null, createdAt: string, supersededAt: string | null, productId = 5): CalculatedDraftRecord {
    return { id, productId, revision, supersedes, supersededAt, createdAt, createdBy: { id: 1, label: 'owner@example.test' }, quote: { quoteId: 7, karat: 18, revision: 3, usdPerGram: '50.0000' }, inputs, result: previewOf(price), evidence: evidenceOf(price), digest: 'a'.repeat(64) }
  }
  const t1 = '2026-11-05T10:00:00.000Z', t2 = '2026-11-05T11:00:00.000Z', t3 = '2026-11-05T12:00:00.000Z'
  const chain = [record(10, 1, null, t1, t2), record(11, 2, 10, t2, t3), record(12, 3, 11, t3, null)]

  it('accepts an unbroken chain, newest first, with exactly the newest current', () => {
    const result = analyzeCalculatedDraftHistory([chain[2], chain[0], chain[1]], 5)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.history.current?.id).toBe(12)
    expect(result.history.revisions.map((each) => each.revision)).toEqual([3, 2, 1])
    expect(analyzeCalculatedDraftHistory([], 5)).toEqual({ ok: true, history: { current: null, revisions: [] } })
  })

  it('fails closed on any broken invariant', () => {
    const broken: Array<[string, CalculatedDraftRecord[]]> = [
      ['other product', [record(10, 1, null, t1, null, 6)]],
      ['gap', [chain[0], record(12, 3, 10, t2, null)]],
      ['two current', [record(10, 1, null, t1, null), record(11, 2, 10, t2, null)]],
      ['none current', [chain[0], record(11, 2, 10, t2, t3)]],
      ['broken chain', [chain[0], record(11, 2, 99, t2, null)]],
      ['superseded at another instant', [record(10, 1, null, t1, t3), record(11, 2, 10, t2, null)]],
      ['duplicate id', [chain[0], { ...chain[1], id: 10 }]],
      ['gross is not net + tax', [{ ...record(10, 1, null, t1, null), result: { ...previewOf(price), taxMinor: '1' } }]],
      ['inputs of another karat than the quote', [{ ...record(10, 1, null, t1, null), inputs: { ...inputs, karat: 22 } }]],
      ['inputs with an extra field', [{ ...record(10, 1, null, t1, null), inputs: { ...inputs, note: 'x' } as unknown as CalculatedDraftInputs }]],
      ['evidence of another engine', [{ ...record(10, 1, null, t1, null), evidence: { ...evidenceOf(price), engine: 'other' } }]],
      ['malformed digest', [{ ...record(10, 1, null, t1, null), digest: 'A'.repeat(64) }]],
    ]
    for (const [name, records] of broken) expect([name, analyzeCalculatedDraftHistory(records, 5).ok]).toEqual([name, false])
  })
})
