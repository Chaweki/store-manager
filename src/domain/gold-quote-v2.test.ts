// Gold quotes in a stated currency, beside the frozen USD-only v1 quote domain.
// Pure: fictional records, no database.
import { describe, expect, it } from 'vitest'

import { REGISTRY_CURRENCY_CODES, type RegistryCurrency } from './currency-registry'
import { GOLD_QUOTE_FRESHNESS_DAYS as V1_FRESHNESS_DAYS, analyzeGoldQuoteHistory, goldQuoteFreshness as v1Freshness, parseUsdPerGram, type GoldQuoteRecord } from './gold-quote'
import { GOLD_QUOTE_FORMS, GOLD_QUOTE_FRESHNESS_DAYS, LEGACY_GOLD_QUOTE_CURRENCY, STATED_GOLD_QUOTE_CURRENCIES, activeGoldQuoteV2, analyzeGoldQuoteHistoryV2, goldQuoteFreshness, isGoldQuoteRecordV2, isStoredAmountPerGram, legacyGoldQuoteRecord, parseAmountPerGram, parseGoldQuoteReplacementRequestV2, type GoldQuoteRecordV2 } from './gold-quote-v2'

const author = { id: 7, label: 'owner@example.test' }
const quote = (fields: Partial<GoldQuoteRecordV2> & Pick<GoldQuoteRecordV2, 'id' | 'currency' | 'amountPerGram'>): GoldQuoteRecordV2 => ({
  karat: 18, form: fields.currency === LEGACY_GOLD_QUOTE_CURRENCY ? 'legacy' : 'stated', revision: 1, createdAt: '2026-12-01T09:00:00.000Z',
  createdBy: author, supersedes: null, supersededAt: null, ...fields,
})

/** A mixed history: an 18-carat USD chain of two, an 18-carat EUR chain of one, a 24-carat DZD chain of two. */
const mixed: readonly GoldQuoteRecordV2[] = [
  quote({ id: 1, currency: 'USD', amountPerGram: '61.2500', supersededAt: '2026-12-01T10:00:00.000Z' }),
  quote({ id: 2, currency: 'USD', amountPerGram: '62.0001', revision: 2, supersedes: 1, createdAt: '2026-12-01T10:00:00.000Z' }),
  quote({ id: 3, currency: 'EUR', amountPerGram: '58.1234', createdAt: '2026-12-01T11:00:00.000Z' }),
  quote({ id: 4, karat: 24, currency: 'DZD', amountPerGram: '15000.0000', createdAt: '2026-12-02T09:00:00.000Z', supersededAt: '2026-12-03T09:00:00.000Z' }),
  quote({ id: 5, karat: 24, currency: 'DZD', amountPerGram: '15100.5000', revision: 2, supersedes: 4, createdAt: '2026-12-03T09:00:00.000Z' }),
]

describe('gold-quote currencies and forms', () => {
  it('writes USD only in the legacy form, and EUR, AED and DZD in the stated form', () => {
    expect(LEGACY_GOLD_QUOTE_CURRENCY).toBe('USD')
    expect(STATED_GOLD_QUOTE_CURRENCIES).toEqual(REGISTRY_CURRENCY_CODES.filter((code) => code !== 'USD'))
    expect([...STATED_GOLD_QUOTE_CURRENCIES].sort()).toEqual(['AED', 'DZD', 'EUR'])
    expect(GOLD_QUOTE_FORMS).toEqual(['legacy', 'stated'])
    expect(Object.isFrozen(STATED_GOLD_QUOTE_CURRENCIES)).toBe(true)
  })

  it('keeps « Périmé » after seven days for every currency, as the v1 quote domain does', () => {
    expect(GOLD_QUOTE_FRESHNESS_DAYS).toBe(V1_FRESHNESS_DAYS)
    expect(goldQuoteFreshness).toBe(v1Freshness)
  })
})

describe('parseAmountPerGram: the per-gram amount in its currency, within the database CHECK bounds', () => {
  it('reads USD exactly as the v1 parseUsdPerGram', () => {
    for (const input of ['61.25', '61.2500', '0.0001', '100000', '100000.0001', '0', '0.0000', '1.00001', '01.0000', ' 1', '1e3', '', 1, null]) {
      expect(parseAmountPerGram(input, 'USD'), String(input)).toEqual(parseUsdPerGram(input))
    }
  })

  it('reads a stated amount at four decimals, in (0, the currency’s maximum]', () => {
    const maxima: Readonly<Record<string, string>> = { EUR: '100000.0000', AED: '1000000.0000', DZD: '100000000.0000' }
    for (const currency of STATED_GOLD_QUOTE_CURRENCIES) {
      const max = maxima[currency]
      expect(parseAmountPerGram(max, currency)).toMatchObject({ ok: true, canonical: max })
      expect(parseAmountPerGram(`${max.slice(0, -1)}1`, currency)).toEqual({ ok: false, reason: 'above_maximum' })
      expect(parseAmountPerGram('58.1', currency)).toMatchObject({ ok: true, canonical: '58.1000' })
      expect(parseAmountPerGram('0.0001', currency)).toMatchObject({ ok: true, canonical: '0.0001' })
      expect(parseAmountPerGram('0', currency)).toEqual({ ok: false, reason: 'not_positive' })
      expect(parseAmountPerGram('1.00001', currency)).toEqual({ ok: false, reason: 'excess_scale' })
      expect(parseAmountPerGram('01.0000', currency)).toEqual({ ok: false, reason: 'malformed' })
      expect(parseAmountPerGram(58.1, currency)).toEqual({ ok: false, reason: 'not_a_string' })
      expect(isStoredAmountPerGram('58.1000', currency)).toBe(true)
      expect(isStoredAmountPerGram('58.1', currency)).toBe(false)
    }
    expect(parseAmountPerGram('150000.0000', 'DZD')).toMatchObject({ ok: true })
    expect(parseAmountPerGram('150000.0000', 'EUR')).toEqual({ ok: false, reason: 'above_maximum' })
  })

  it('treats a currency outside the registry as a programming error', () => {
    expect(() => parseAmountPerGram('1.0000', 'GBP' as RegistryCurrency)).toThrow(RangeError)
    expect(isStoredAmountPerGram('1.0000', 'GBP' as RegistryCurrency)).toBe(false)
  })
})

describe('GoldQuoteRecordV2 and the frozen v1 record', () => {
  it('gives a legacy row exactly today’s record, fields in today’s order', () => {
    const legacy = legacyGoldQuoteRecord(mixed[1])
    const expected: GoldQuoteRecord = {
      id: 2, karat: 18, revision: 2, usdPerGram: '62.0001', createdAt: '2026-12-01T10:00:00.000Z',
      createdBy: { id: 7, label: 'owner@example.test' }, supersedes: 1, supersededAt: null,
    }
    expect(legacy).toStrictEqual(expected)
    expect(JSON.stringify(legacy)).toBe(JSON.stringify(expected))
    expect(Object.keys(legacy ?? {})).toEqual(['id', 'karat', 'revision', 'usdPerGram', 'createdAt', 'createdBy', 'supersedes', 'supersededAt'])
  })

  it('never gives a stated row a v1 record: it is never seen as USD', () => {
    for (const record of mixed.filter((each) => each.form === 'stated')) expect(legacyGoldQuoteRecord(record)).toBeNull()
  })

  it('refuses a record whose form and currency disagree, or whose amount is not in its stored form', () => {
    const bad: readonly unknown[] = [
      { ...mixed[2], form: 'legacy' }, { ...mixed[1], form: 'stated' }, { ...mixed[2], currency: 'GBP' }, { ...mixed[2], amountPerGram: '58.12' },
      { ...mixed[4], amountPerGram: '100000000.0001' }, { ...mixed[1], amountPerGram: '100000.0001' }, { ...mixed[1], createdAt: '2026-12-01 10:00' },
      { ...mixed[1], supersedes: 0 }, { ...mixed[1], createdBy: { id: 7 } }, { ...mixed[1], karat: 9 }, null, 'quote',
    ]
    for (const value of bad) {
      expect(isGoldQuoteRecordV2(value), JSON.stringify(value)).toBe(false)
      if (value && typeof value === 'object') expect(legacyGoldQuoteRecord(value as GoldQuoteRecordV2)).toBeNull()
    }
    for (const record of mixed) expect(isGoldQuoteRecordV2(record)).toBe(true)
  })
})

describe('analyzeGoldQuoteHistoryV2: one chain per (karat, currency)', () => {
  it('finds each chain’s head as its active quote, in a mixed history', () => {
    const result = analyzeGoldQuoteHistoryV2(mixed)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.history.chains.map((chain) => [chain.karat, chain.currency, chain.active.id, chain.quotes.map((each) => each.id)])).toEqual([
      [18, 'USD', 2, [2, 1]], [18, 'EUR', 3, [3]], [24, 'DZD', 5, [5, 4]],
    ].sort((a, b) => Number(a[0]) - Number(b[0]) || REGISTRY_CURRENCY_CODES.indexOf(a[1] as RegistryCurrency) - REGISTRY_CURRENCY_CODES.indexOf(b[1] as RegistryCurrency)))
    expect(activeGoldQuoteV2(result.history, 18, 'USD')?.id).toBe(2)
    expect(activeGoldQuoteV2(result.history, 18, 'EUR')?.id).toBe(3)
    expect(activeGoldQuoteV2(result.history, 24, 'DZD')?.id).toBe(5)
    expect(activeGoldQuoteV2(result.history, 18, 'DZD')).toBeNull()
    expect(activeGoldQuoteV2(result.history, 24, 'USD')).toBeNull()
    expect([...result.history.supersededBy]).toEqual([[1, 2], [4, 5]])
  })

  it('agrees with the v1 analysis on the USD chains', () => {
    const v1 = analyzeGoldQuoteHistory(mixed.map(legacyGoldQuoteRecord).filter((record): record is GoldQuoteRecord => record !== null))
    const v2 = analyzeGoldQuoteHistoryV2(mixed)
    expect(v1.ok && v2.ok).toBe(true)
    if (!v1.ok || !v2.ok) return
    expect(v1.history.active[18]).toStrictEqual(legacyGoldQuoteRecord(activeGoldQuoteV2(v2.history, 18, 'USD')!))
    expect(v1.history.active[24]).toBeNull()
  })

  it('fails closed on every broken invariant', () => {
    const cases: readonly [readonly unknown[], string][] = [
      [[...mixed, { ...mixed[2], form: 'legacy' }], 'invalid_record'],
      [[...mixed, mixed[2]], 'duplicate_id'],
      [[mixed[0], mixed[1], quote({ id: 9, currency: 'EUR', amountPerGram: '1.0000', revision: 2 })], 'revision_sequence'],
      [[{ ...mixed[0], supersededAt: null }, mixed[1]], 'active_count'],
      [[mixed[0], mixed[1], quote({ id: 9, currency: 'EUR', amountPerGram: '1.0000', supersedes: 1 })], 'broken_chain'],
      [[mixed[0], { ...mixed[1], createdAt: '2026-12-01T10:00:00.001Z' }], 'supersession_time'],
      // A chain never continues in another currency: a EUR revision 2 superseding a USD quote is two broken chains.
      [[mixed[0], quote({ id: 9, currency: 'EUR', amountPerGram: '1.0000', revision: 2, supersedes: 1, createdAt: '2026-12-01T10:00:00.000Z' })], 'revision_sequence'],
    ]
    for (const [records, code] of cases) {
      const result = analyzeGoldQuoteHistoryV2(records as GoldQuoteRecordV2[])
      expect(result.ok, code).toBe(false)
      if (!result.ok) expect(result.problems.map((problem) => problem.code), code).toContain(code)
    }
  })
})

describe('parseGoldQuoteReplacementRequestV2', () => {
  it('refuses every request without a currency, the retired USD-only form included', () => {
    const bodies: readonly unknown[] = [
      { karat: 18, usdPerGram: '61.25', expectedActiveQuoteId: null },
      { karat: 24, usdPerGram: '100000', expectedActiveQuoteId: 2147483647 },
      { karat: 18, amountPerGram: '1.0000', expectedActiveQuoteId: null },
    ]
    for (const body of bodies) expect(parseGoldQuoteReplacementRequestV2(body), JSON.stringify(body)).toEqual({ ok: false, errors: [{ code: 'invalid_currency' }] })
    for (const body of [null, [], 'text', 18, Object.create(null)]) expect(parseGoldQuoteReplacementRequestV2(body).ok, JSON.stringify(body)).toBe(false)
  })

  it('reads a request with a currency strictly', () => {
    expect(parseGoldQuoteReplacementRequestV2({ karat: 18, currency: 'EUR', amountPerGram: '58.1', expectedActiveQuoteId: null })).toStrictEqual({
      ok: true, request: { karat: 18, currency: 'EUR', amountPerGram: '58.1000', expectedActiveQuoteId: null },
    })
    expect(parseGoldQuoteReplacementRequestV2({ karat: 24, currency: 'DZD', amountPerGram: '15100.5', expectedActiveQuoteId: 4 })).toMatchObject({
      ok: true, request: { karat: 24, currency: 'DZD', amountPerGram: '15100.5000', expectedActiveQuoteId: 4 },
    })
    // USD named explicitly is a v2 request, written in the legacy form by the service.
    expect(parseGoldQuoteReplacementRequestV2({ karat: 18, currency: 'USD', amountPerGram: '61.25', expectedActiveQuoteId: 2 })).toMatchObject({
      ok: true, request: { currency: 'USD', amountPerGram: '61.2500' },
    })
  })

  it('refuses each malformed field of a request with a currency, naming no value', () => {
    const valid = { karat: 18, currency: 'EUR', amountPerGram: '58.1000', expectedActiveQuoteId: null }
    const cases: readonly [Record<string, unknown>, unknown][] = [
      [{ ...valid, currency: 'GBP' }, { code: 'invalid_currency' }],
      [{ ...valid, currency: 'eur' }, { code: 'invalid_currency' }],
      [{ ...valid, currency: null }, { code: 'invalid_currency' }],
      [{ ...valid, amountPerGram: '100000.0001' }, { code: 'invalid_amount_per_gram', reason: 'above_maximum' }],
      [{ ...valid, amountPerGram: '58.10001' }, { code: 'invalid_amount_per_gram', reason: 'excess_scale' }],
      [{ ...valid, amountPerGram: 58.1 }, { code: 'invalid_amount_per_gram', reason: 'not_a_string' }],
      [{ ...valid, amountPerGram: '0' }, { code: 'invalid_amount_per_gram', reason: 'not_positive' }],
      [{ ...valid, karat: '18' }, { code: 'invalid_karat' }],
      [{ ...valid, expectedActiveQuoteId: 0 }, { code: 'invalid_expected_quote' }],
      [{ ...valid, expectedActiveQuoteId: 2147483648 }, { code: 'invalid_expected_quote' }],
      [{ ...valid, expectedActiveQuoteId: undefined }, { code: 'invalid_expected_quote' }],
      [{ ...valid, usdPerGram: '58.1000' }, { code: 'unexpected_field', field: 'usdPerGram' }],
    ]
    for (const [body, error] of cases) {
      const parsed = parseGoldQuoteReplacementRequestV2(body)
      expect(parsed.ok, JSON.stringify(body)).toBe(false)
      if (!parsed.ok) expect(parsed.errors, JSON.stringify(body)).toContainEqual(error)
    }
    // The amount is read in the request's own currency: a DZD amount is not a EUR amount.
    expect(parseGoldQuoteReplacementRequestV2({ ...valid, amountPerGram: '15000000.0000' }).ok).toBe(false)
    expect(parseGoldQuoteReplacementRequestV2({ ...valid, currency: 'DZD', amountPerGram: '15000000.0000' }).ok).toBe(true)
  })
})
