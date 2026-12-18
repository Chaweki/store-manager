// Gold-quote domain tests (v1, USD quotes). Every quote, author and instant below
// is fictional; none is a market price, an acquisition cost or a golden vector.
import { describe, expect, it } from 'vitest'
import { SUPPORTED_KARATS, type CalculatedPricingInput } from './calculated-pricing'
import {
  GOLD_QUOTE_KARATS,
  GOLD_QUOTE_MAX_USD_PER_GRAM,
  analyzeGoldQuoteHistory,
  calculatePriceWithGoldQuote,
  goldQuoteBindingStatus,
  goldQuoteFreshness,
  GOLD_QUOTE_FRESHNESS_DAYS,
  isKarat,
  isStoredUsdPerGram,
  karatFromStored,
  karatToStored,
  parseUsdPerGram,
  quoteChange,
  readOwnerUsdPerGram,
  selectGoldQuoteForPricing,
  type GoldQuoteRecord,
  type Karat,
} from './gold-quote'

const OWNER = { id: 1, label: 'Propriétaire (fictif)' }

function quote(patch: Partial<GoldQuoteRecord> & Pick<GoldQuoteRecord, 'id'>): GoldQuoteRecord {
  return { karat: 18, revision: 1, usdPerGram: '70.0000', createdAt: '2026-11-01T09:00:00.000Z', createdBy: OWNER, supersedes: null, supersededAt: null, ...patch }
}

/** 18K: revision 1 replaced by revision 2 at 2026-11-03 10:30 UTC; 24K: a single active quote. */
function sampleHistory(): GoldQuoteRecord[] {
  return [
    quote({ id: 1, usdPerGram: '70.0000', supersededAt: '2026-11-03T10:30:00.000Z' }),
    quote({ id: 2, revision: 2, usdPerGram: '70.1250', createdAt: '2026-11-03T10:30:00.000Z', supersedes: 1 }),
    quote({ id: 3, karat: 24, usdPerGram: '90.0000', createdAt: '2026-11-02T08:00:00.000Z' }),
  ]
}

describe('freshness', () => {
  const entered = '2026-11-10T09:00:00.000Z'
  it('counts whole days and marks a quote stale only once it is older than seven days', () => {
    expect(GOLD_QUOTE_FRESHNESS_DAYS).toBe(7)
    expect(goldQuoteFreshness(entered, '2026-11-10T20:00:00.000Z')).toEqual({ ageDays: 0, stale: false })
    expect(goldQuoteFreshness(entered, '2026-11-11T09:00:00.000Z')).toEqual({ ageDays: 1, stale: false })
    expect(goldQuoteFreshness(entered, '2026-11-17T09:00:00.000Z')).toEqual({ ageDays: 7, stale: false })
    expect(goldQuoteFreshness(entered, '2026-11-17T09:00:00.001Z')).toEqual({ ageDays: 7, stale: true })
    expect(goldQuoteFreshness(entered, '2026-11-20T09:00:00.000Z')).toEqual({ ageDays: 10, stale: true })
  })
  it('treats a quote entered after the reading instant as new, and refuses unreadable instants', () => {
    expect(goldQuoteFreshness('2026-11-20T09:00:01.000Z', '2026-11-20T09:00:00.000Z')).toEqual({ ageDays: 0, stale: false })
    expect(goldQuoteFreshness('not a date', '2026-11-20T09:00:00.000Z')).toBeNull()
    expect(goldQuoteFreshness(entered, '')).toBeNull()
  })
})

describe('karats', () => {
  it('supports exactly the engine karats, as numbers and as stored enum labels', () => {
    expect(GOLD_QUOTE_KARATS).toBe(SUPPORTED_KARATS)
    expect([...GOLD_QUOTE_KARATS]).toEqual([18, 21, 22, 24])
    for (const karat of GOLD_QUOTE_KARATS) {
      expect(isKarat(karat)).toBe(true)
      expect(karatFromStored(karatToStored(karat))).toBe(karat)
    }
  })

  it.each([0, 9, 14, 19, 20, 23, 25, 18.5, Number.NaN, '18', null, undefined, 18n])('refuses %s as a karat', (value) => {
    expect(isKarat(value)).toBe(false)
  })

  it.each(['14', '19', '018', '18 ', ' 18', '18.0', '1e1', '', 'K18', '٢٤'])('refuses stored label %j', (value) => {
    expect(karatFromStored(value)).toBeNull()
  })

  it('refuses a non-string stored label', () => {
    expect(karatFromStored(18)).toBeNull()
    expect(karatFromStored(null)).toBeNull()
  })
})

describe('USD per net gram', () => {
  it.each([
    ['0.0001', '0.0001', 1n],
    ['61.25', '61.2500', 612500n],
    ['61', '61.0000', 610000n],
    ['12345.6789', '12345.6789', 123456789n],
    ['99999.9999', '99999.9999', 999999999n],
    ['100000', '100000.0000', 1000000000n],
    ['100000.0000', '100000.0000', 1000000000n],
  ])('keeps %s exactly as %s', (input, canonical, units) => {
    expect(parseUsdPerGram(input)).toEqual({ ok: true, canonical, units })
  })

  it.each([
    ['0', 'not_positive'],
    ['0.0000', 'not_positive'],
    ['100000.0001', 'above_maximum'],
    ['1000000', 'above_maximum'],
    ['1.23456', 'excess_scale'],
    ['1.00000', 'excess_scale'],
    ['061.25', 'malformed'],
    ['-1', 'malformed'],
    ['+1', 'malformed'],
    ['1e3', 'malformed'],
    ['1,25', 'malformed'],
    [' 1.25', 'malformed'],
    ['1.', 'malformed'],
    ['.5', 'malformed'],
    ['NaN', 'malformed'],
    ['Infinity', 'malformed'],
    ['１２', 'malformed'],
    ['', 'malformed'],
    ['9'.repeat(129), 'too_long'],
  ])('refuses %j (%s), never rounding or clamping', (input, reason) => {
    expect(parseUsdPerGram(input)).toEqual({ ok: false, reason })
  })

  it.each([61.25, 61n, null, undefined, { value: '61.25' }])('refuses a non-string %s so a binary float never becomes a quote', (input) => {
    expect(parseUsdPerGram(input)).toEqual({ ok: false, reason: 'not_a_string' })
  })

  it('recognises only the four-decimal stored form', () => {
    expect(isStoredUsdPerGram('61.2500')).toBe(true)
    expect(isStoredUsdPerGram(GOLD_QUOTE_MAX_USD_PER_GRAM)).toBe(true)
    expect(GOLD_QUOTE_MAX_USD_PER_GRAM).toBe('100000.0000')
    for (const value of ['61.25', '61', '0.0000', '100000.0001', '061.2500', '61.25000', 61.25]) expect(isStoredUsdPerGram(value)).toBe(false)
  })

  it('round-trips every stored form across the whole scale without loss', () => {
    // Deterministic walk over many magnitudes and every last digit.
    for (let units = 1n; units <= 1_000_000_000n; units = units * 7n + 3n) {
      const text = `${units / 10_000n}.${String(units % 10_000n).padStart(4, '0')}`
      const parsed = parseUsdPerGram(text)
      expect(parsed).toEqual({ ok: true, canonical: text, units })
      expect(isStoredUsdPerGram(text)).toBe(true)
    }
  })
})

describe('owner entry', () => {
  it.each([
    ['61,25', '61.2500'],
    ['61.25', '61.2500'],
    ['  61,2500  ', '61.2500'],
    ['\u00a061,5\u00a0', '61.5000'],
    ['0,0001', '0.0001'],
    ['100000', '100000.0000'],
  ])('reads %j as %s', (typed, canonical) => {
    const read = readOwnerUsdPerGram(typed)
    expect(read.ok && read.canonical).toBe(canonical)
  })

  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    ['2 450,50', 'malformed'],
    ['2\u202f450,50', 'malformed'],
    ['2.450,50', 'malformed'],
    ['2,450.50', 'malformed'],
    ['61,25,0', 'malformed'],
    [',5', 'malformed'],
    ['5,', 'malformed'],
    ['-61,25', 'malformed'],
    ['61,25 $', 'malformed'],
    ['61,25001', 'excess_scale'],
    ['0', 'not_positive'],
    ['0,0000', 'not_positive'],
    ['100000,0001', 'above_maximum'],
  ])('refuses %j (%s)', (typed, reason) => {
    expect(readOwnerUsdPerGram(typed)).toEqual({ ok: false, reason })
  })

  it('refuses a non-string', () => {
    expect(readOwnerUsdPerGram(61.25)).toEqual({ ok: false, reason: 'not_a_string' })
  })
})

describe('quote change', () => {
  it('is exact in both directions', () => {
    expect(quoteChange('70.0000', '70.1250')).toEqual({ direction: 'up', magnitude: '0.1250' })
    expect(quoteChange('70.1250', '70.0000')).toEqual({ direction: 'down', magnitude: '0.1250' })
    expect(quoteChange('0.0001', '100000.0000')).toEqual({ direction: 'up', magnitude: '99999.9999' })
    expect(quoteChange('61.2500', '61.2500')).toEqual({ direction: 'same', magnitude: '0.0000' })
  })

  it('refuses an invalid quote rather than guessing', () => {
    expect(() => quoteChange('61.25x', '1.0000')).toThrow(RangeError)
  })
})

describe('history invariants', () => {
  it('derives the active quote of each karat and the supersession links', () => {
    const result = analyzeGoldQuoteHistory(sampleHistory())
    if (!result.ok) throw new Error(JSON.stringify(result.problems))
    expect(result.history.active[18]?.id).toBe(2)
    expect(result.history.active[24]?.id).toBe(3)
    expect(result.history.active[21]).toBeNull()
    expect(result.history.active[22]).toBeNull()
    expect(result.history.byKarat[18].map((record) => record.revision)).toEqual([2, 1])
    expect([...result.history.supersededBy]).toEqual([[1, 2]])
  })

  it('accepts an empty history: no karat has a quote yet', () => {
    const result = analyzeGoldQuoteHistory([])
    expect(result.ok && Object.values(result.history.active)).toEqual([null, null, null, null])
  })

  it('does not depend on the order the rows arrive in', () => {
    const result = analyzeGoldQuoteHistory(sampleHistory().reverse())
    expect(result.ok && result.history.active[18]?.id).toBe(2)
  })

  const broken: [string, (rows: GoldQuoteRecord[]) => GoldQuoteRecord[], string][] = [
    ['two active quotes for one karat', (rows) => rows.map((row) => (row.id === 1 ? { ...row, supersededAt: null } : row)), 'active_count'],
    ['no active quote although the karat has quotes', (rows) => rows.map((row) => (row.id === 2 ? { ...row, supersededAt: '2026-11-04T00:00:00.000Z' } : row)), 'active_count'],
    ['an older revision active instead of the newest', (rows) => rows.map((row) => (row.id === 1 ? { ...row, supersededAt: null } : row.id === 2 ? { ...row, supersededAt: '2026-11-04T00:00:00.000Z' } : row)), 'active_count'],
    ['a revision gap', (rows) => rows.map((row) => (row.id === 2 ? { ...row, revision: 3 } : row)), 'revision_sequence'],
    ['a duplicate revision', (rows) => [...rows, quote({ id: 9, revision: 2, supersedes: 1, createdAt: '2026-11-03T10:30:00.000Z' })], 'revision_sequence'],
    ['a replacement pointing at the wrong quote', (rows) => rows.map((row) => (row.id === 2 ? { ...row, supersedes: 3 } : row)), 'broken_chain'],
    ['a first quote that claims to replace another', (rows) => rows.map((row) => (row.id === 3 ? { ...row, supersedes: 1 } : row)), 'broken_chain'],
    ['superseded at another instant than its successor was entered', (rows) => rows.map((row) => (row.id === 1 ? { ...row, supersededAt: '2026-11-03T10:30:00.001Z' } : row)), 'supersession_time'],
    ['replaced before it was entered', (rows) => rows.map((row) => (row.id === 1 ? { ...row, createdAt: '2026-11-03T10:30:00.001Z' } : row)), 'supersession_time'],
    ['a duplicate id', (rows) => [...rows, { ...rows[2] }], 'duplicate_id'],
    ['an unsupported karat', (rows) => rows.map((row) => (row.id === 3 ? { ...row, karat: 14 as Karat } : row)), 'invalid_record'],
    ['a rounded amount', (rows) => rows.map((row) => (row.id === 3 ? { ...row, usdPerGram: '90' } : row)), 'invalid_record'],
    ['a malformed instant', (rows) => rows.map((row) => (row.id === 3 ? { ...row, createdAt: 'yesterday' } : row)), 'invalid_record'],
    ['a missing author', (rows) => rows.map((row) => (row.id === 3 ? ({ ...row, createdBy: null } as unknown as GoldQuoteRecord) : row)), 'invalid_record'],
  ]

  it.each(broken)('fails closed on %s', (_name, mutate, code) => {
    const result = analyzeGoldQuoteHistory(mutate(sampleHistory()))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.problems.map((problem) => problem.code)).toContain(code)
  })
})

describe('engine v1 binding', () => {
  const engineInput: Omit<CalculatedPricingInput, 'goldQuote'> = {
    pricingCurrency: 'USD', karat: 18, netWeightGrams: '5.000', making: { kind: 'fixed', amountUsd: '50.00' }, charges: [],
    method: { kind: 'cost_plus', markupPercent: '20.00' }, tax: { mode: 'exclusive', ratePercent: '0' },
  }
  const active = quote({ id: 2, revision: 2, usdPerGram: '70.0000', createdAt: '2026-11-03T10:30:00.000Z', supersedes: 1 })

  it('prices with the exact quote and keeps its identity and revision', () => {
    const priced = calculatePriceWithGoldQuote(engineInput, active)
    if (!priced.ok || !priced.result.ok) throw new Error('expected a price')
    expect(priced.binding).toEqual({ quoteId: 2, karat: 18, revision: 2, usdPerGram: '70.0000' })
    // (5 g × 70 + 50) × 1.20 = 480.00, fictional working example
    expect(priced.result.value.netMinor).toBe(48000n)
    expect(priced.result.value.input.goldQuote).toEqual({ karat: 18, currency: 'USD', usdPerGram: '70.0000' })
    expect(Object.isFrozen(priced.binding)).toBe(true)
  })

  it('refuses a superseded quote before any calculation', () => {
    expect(calculatePriceWithGoldQuote(engineInput, { ...active, supersededAt: '2026-11-04T00:00:00.000Z' })).toEqual({ ok: false, reason: 'superseded' })
  })

  it('refuses the quote of another karat', () => {
    expect(calculatePriceWithGoldQuote({ ...engineInput, karat: 22 }, active)).toEqual({ ok: false, reason: 'karat_mismatch' })
    expect(selectGoldQuoteForPricing(active, 21)).toEqual({ ok: false, reason: 'karat_mismatch' })
  })

  it('refuses a malformed quote record', () => {
    expect(selectGoldQuoteForPricing({ ...active, usdPerGram: '70' }, 18)).toEqual({ ok: false, reason: 'invalid_quote' })
    expect(selectGoldQuoteForPricing({ ...active, karat: 14 as Karat }, 18)).toEqual({ ok: false, reason: 'invalid_quote' })
  })

  it('passes engine validation failures through with the binding', () => {
    const priced = calculatePriceWithGoldQuote({ ...engineInput, netWeightGrams: '0' }, active)
    expect(priced.ok && priced.result.ok).toBe(false)
    expect(priced.ok && priced.binding.quoteId).toBe(2)
  })

  it('detects a superseded binding', () => {
    const binding = { quoteId: 2, karat: 18 as Karat, revision: 2, usdPerGram: '70.0000' }
    expect(goldQuoteBindingStatus(binding, active)).toBe('current')
    const next = quote({ id: 7, revision: 3, usdPerGram: '71.0000', createdAt: '2026-11-04T00:00:00.000Z', supersedes: 2 })
    expect(goldQuoteBindingStatus(binding, next)).toBe('superseded')
    expect(goldQuoteBindingStatus(binding, { ...active, usdPerGram: '70.0001' })).toBe('superseded')
    expect(goldQuoteBindingStatus(binding, { ...active, supersededAt: '2026-11-04T00:00:00.000Z' })).toBe('superseded')
    expect(goldQuoteBindingStatus(binding, null)).toBe('no_active_quote')
    expect(goldQuoteBindingStatus(binding, { ...active, karat: 24 })).toBe('no_active_quote')
  })
})
