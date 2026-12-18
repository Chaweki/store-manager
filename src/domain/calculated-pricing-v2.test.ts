// Engine v2: arithmetic, rounding, amount invariants, monotonicity and the below-basis flag.
// Every amount, quote and rate below is fictional test data, not a market figure.
import { describe, expect, it } from 'vitest'
import { calculatePrice, UNSUPPORTED_TAX_RULE } from './calculated-pricing'
import {
  calculatePriceV2,
  roundHalfUpToIncrement,
  type CalculatedPriceV2,
  type PricingErrorV2,
  type PricingInputV2,
  type PricingResultV2,
} from './calculated-pricing-v2'
import { fromScaled, rational, roundHalfUpToScale } from './exact-rational'

const setting = (amount: string, line = '1') => ({
  category: 'setting' as const,
  identity: { kind: 'invoice_line' as const, supplierId: 'Atelier fictif DEMO', invoiceId: 'F-DEMO-1', lineId: line },
  amount,
})

/** RV-1, the reference vector of a fictional ring, « Bague Solène », as an engine v2 direct USD draft. */
function rv1(overrides: Partial<PricingInputV2> = {}): PricingInputV2 {
  return {
    sellingCurrency: 'USD',
    karat: 18,
    netWeightGrams: '4.2',
    gold: { mode: 'direct', quote: { karat: 18, currency: 'USD', amountPerGram: '76.5' } },
    making: { kind: 'fixed', amount: '50' },
    charges: [setting('30')],
    method: { kind: 'cost_plus', markupPercent: '20' },
    tax: { mode: 'exclusive', ratePercent: '5.5' },
    ...overrides,
  }
}

/** A converted draft: a store selling in DZD, a gold quote in EUR, one fictional EUR → DZD rate. */
function converted(overrides: Partial<PricingInputV2> = {}): PricingInputV2 {
  return {
    sellingCurrency: 'DZD',
    karat: 18,
    netWeightGrams: '2',
    gold: { mode: 'converted', quote: { karat: 18, currency: 'EUR', amountPerGram: '100' }, rate: { base: 'EUR', quote: 'DZD', rate: '150' } },
    making: { kind: 'fixed', amount: '1000' },
    charges: [],
    method: { kind: 'cost_plus', markupPercent: '20' },
    tax: { mode: 'exclusive', ratePercent: '19' },
    ...overrides,
  }
}

function priced(input: PricingInputV2): CalculatedPriceV2 {
  const result = calculatePriceV2(input)
  if (!result.ok) throw new Error(`refused: ${JSON.stringify(result.errors)}`)
  return result.value
}

function refusal(result: PricingResultV2): readonly PricingErrorV2[] {
  if (result.ok) throw new Error('expected a refusal')
  return result.errors
}

const amounts = (price: CalculatedPriceV2) => ({ net: price.netMinor, tax: price.taxMinor, gross: price.grossMinor, below: price.belowValuationBasis })

describe('vectors', () => {
  it('reproduces RV-1 in direct USD: 48156 / 2649 / 50805, not below basis', () => {
    const price = priced(rv1())
    expect(amounts(price)).toEqual({ net: 48156n, tax: 2649n, gross: 50805n, below: false })
    expect(price.goldValue).toEqual(rational(3213n, 10n))
    expect(price.goldValueReference).toEqual(price.goldValue)
    expect(price.rate).toBeNull()
    expect(price.valuationBasis).toEqual(rational(4013n, 10n))
    expect(price.exactGross).toEqual(rational(2540229n, 5000n))
    expect(price.incrementAdjustment).toEqual(rational(21n, 5000n)) // 508.05 − 508.0458
    expect(price.rule).toEqual({ currency: 'USD', exponent: 2, mode: 'half-up', increment: 1 })
    expect(price.legalTaxRule).toBe(UNSUPPORTED_TAX_RULE)
  })

  it('records the canonical input, with the increment explicit', () => {
    expect(priced(rv1()).input).toEqual({
      sellingCurrency: 'USD',
      karat: 18,
      netWeightGrams: '4.200',
      gold: { mode: 'direct', quote: { karat: 18, currency: 'USD', amountPerGram: '76.5000' } },
      making: { kind: 'fixed', amount: '50.00' },
      charges: [{ ...setting('30.00'), identityKey: '["invoice_line","Atelier fictif DEMO","F-DEMO-1","1"]' }],
      method: { kind: 'cost_plus', markupPercent: '20.00' },
      tax: { mode: 'exclusive', ratePercent: '5.5000' },
      increment: 1,
    })
  })

  it('gives engine v1’s amounts for RV-1 (direct USD, k = 1)', () => {
    const v1 = calculatePrice({
      pricingCurrency: 'USD', karat: 18, netWeightGrams: '4.2', goldQuote: { karat: 18, currency: 'USD', usdPerGram: '76.5' },
      making: { kind: 'fixed', amountUsd: '50' }, charges: [{ category: 'setting', identity: setting('30').identity, amountUsd: '30' }],
      method: { kind: 'cost_plus', markupPercent: '20' }, tax: { mode: 'exclusive', ratePercent: '5.5' },
    })
    expect(v1.ok).toBe(true)
    if (!v1.ok) return
    expect(amounts(priced(rv1()))).toEqual({ net: v1.value.netMinor, tax: v1.value.taxMinor, gross: v1.value.grossMinor, below: v1.value.belowValuationBasis })
  })

  it('converts the gold value only: G = 2 g × 100 EUR × 150 = 30000 DZD, then the formula in DZD', () => {
    const price = priced(converted())
    expect(price.goldValueReference).toEqual(rational(200n))
    expect(price.rate).toEqual(rational(150n))
    expect(price.goldValue).toEqual(rational(30_000n))
    expect(price.makingCost).toEqual(rational(1_000n))
    expect(price.valuationBasis).toEqual(rational(31_000n))
    expect(price.formulaOutput).toEqual(rational(37_200n))
    expect(amounts(price)).toEqual({ net: 3_720_000n, tax: 706_800n, gross: 4_426_800n, below: false })
    expect(price.input.gold).toEqual({
      mode: 'converted',
      quote: { karat: 18, currency: 'EUR', amountPerGram: '100.0000' },
      rate: { base: 'EUR', quote: 'DZD', rate: '150.0000000000', direction: 'reference_to_selling' },
    })
    expect(price.rule).toEqual({ currency: 'DZD', exponent: 2, mode: 'half-up', increment: 1 })
  })

  it('applies a shop increment to gross only, and extracts the net from it (k = 10000 minor units, 100 DZD)', () => {
    const price = priced(converted({ increment: 10_000 }))
    // Exact gross 44268.00 DZD → 442.68 increments → 443 → 44300.00; net = 44300 / 1.19 = 37226.890… → 37226.89.
    expect(amounts(price)).toEqual({ net: 3_722_689n, tax: 707_311n, gross: 4_430_000n, below: false })
    expect(price.incrementAdjustment).toEqual(rational(32n))
    expect(price.rule.increment).toBe(10_000)
    expect(price.input.increment).toBe(10_000)
  })
})

describe('no intermediate rounding', () => {
  it('multiplies weight, quote and rate exactly before the single final rounding', () => {
    const input = converted({
      sellingCurrency: 'USD',
      netWeightGrams: '1000',
      gold: { mode: 'converted', quote: { karat: 18, currency: 'EUR', amountPerGram: '1.0001' }, rate: { base: 'EUR', quote: 'USD', rate: '1.005' } },
      making: { kind: 'fixed', amount: '0' },
      method: { kind: 'cost_plus', markupPercent: '0' },
      tax: { mode: 'exclusive', ratePercent: '0' },
    })
    const price = priced(input)
    // Exact: 1000 × 1.0001 × 1.005 = 1005.1005 → 1005.10. Rounding the converted per-gram figure first
    // (1.0051005 → 1.01) would give 1010.00.
    expect(price.goldValue).toEqual(rational(2_010_201n, 2_000n))
    expect(price.grossMinor).toBe(100_510n)
    expect(price.grossMinor).not.toBe(roundHalfUpToScale(rational(1_010n), 2))
  })
})

describe('half-up rounding at exponents 0, 2 and 3 and at each increment', () => {
  it('rounds ties up at the exponent', () => {
    expect(roundHalfUpToIncrement(rational(5n, 2n), 0, 1n)).toBe(3n)
    expect(roundHalfUpToIncrement(rational(249n, 100n), 0, 1n)).toBe(2n)
    expect(roundHalfUpToIncrement(rational(1n, 8n), 2, 1n)).toBe(13n) // 0.125 → 0.13
    expect(roundHalfUpToIncrement(rational(1249n, 10_000n), 2, 1n)).toBe(12n)
    expect(roundHalfUpToIncrement(rational(1n, 80n), 3, 1n)).toBe(13n) // 0.0125 → 0.013
    expect(roundHalfUpToIncrement(rational(12_499n, 1_000_000n), 3, 1n)).toBe(12n)
  })

  it('rounds ties up to a multiple of the increment', () => {
    expect(roundHalfUpToIncrement(fromScaled(25n, 3), 2, 5n)).toBe(5n) // 2.5 minor = 0.5 increment → 1
    expect(roundHalfUpToIncrement(fromScaled(249n, 4), 2, 5n)).toBe(0n)
    expect(roundHalfUpToIncrement(fromScaled(150n, 2), 2, 100n)).toBe(200n) // 1.50 → 2.00
    expect(roundHalfUpToIncrement(fromScaled(149n, 2), 2, 100n)).toBe(100n)
    expect(roundHalfUpToIncrement(fromScaled(5n, 0), 0, 10n)).toBe(10n) // e = 0: 5 → 10
    expect(roundHalfUpToIncrement(fromScaled(4_999n, 3), 0, 10n)).toBe(0n)
    expect(roundHalfUpToIncrement(fromScaled(2_500n, 3), 3, 5_000n)).toBe(5_000n) // e = 3: 2.500 → 5.000
  })

  it('equals roundHalfUpToScale with an increment of 1', () => {
    for (const [n, d] of [[1n, 3n], [2n, 3n], [5n, 8n], [12_345n, 1_000n], [7n, 2n], [0n, 1n]] as const) {
      for (const exponent of [0, 2, 3]) expect(roundHalfUpToIncrement(rational(n, d), exponent, 1n)).toBe(roundHalfUpToScale(rational(n, d), exponent))
    }
  })

  it('refuses an increment below one and a negative value', () => {
    expect(() => roundHalfUpToIncrement(rational(1n), 2, 0n)).toThrow(RangeError)
    expect(() => roundHalfUpToIncrement(rational(-1n), 2, 1n)).toThrow(RangeError)
    expect(() => roundHalfUpToIncrement(rational(1n), -1, 1n)).toThrow(RangeError)
  })
})

describe('amount invariants', () => {
  it('keeps gross = net + tax and tax ≥ 0, with and without an increment, in both tax modes', () => {
    for (const increment of [1, 5, 100, 10_000, 1_000_000]) {
      for (const mode of ['exclusive', 'inclusive'] as const) {
        const price = priced(converted({ increment, tax: { mode, ratePercent: '7.7' } }))
        expect(price.grossMinor).toBe(price.netMinor + price.taxMinor)
        expect(price.taxMinor >= 0n).toBe(true)
        expect(price.grossMinor % BigInt(increment)).toBe(0n)
      }
    }
  })

  it('refuses a net or gross below one minor unit, and a gross that rounds to zero increments', () => {
    const tiny = rv1({ netWeightGrams: '0.001', gold: { mode: 'direct', quote: { karat: 18, currency: 'USD', amountPerGram: '0.0001' } }, making: { kind: 'fixed', amount: '0' }, charges: [] })
    expect(refusal(calculatePriceV2(tiny)).map((error) => error.code)).toEqual(['below_minimum_price', 'below_minimum_price'])
    const small = rv1({ increment: 1_000_000 }) // 508.05 USD → 0 increments of 10 000 USD
    expect(refusal(calculatePriceV2(small))).toEqual([
      { code: 'below_minimum_price', field: 'grossMinor', minimum: '10000.00' },
      { code: 'below_minimum_price', field: 'netMinor', minimum: '0.01' },
    ])
  })

  it('refuses a gross above 2^53 − 1 minor units instead of rounding it (DZD, 7 396 maximal charges)', () => {
    const maximal = (charges: number): PricingInputV2 => ({
      sellingCurrency: 'DZD',
      karat: 24,
      netWeightGrams: '1000',
      gold: { mode: 'direct', quote: { karat: 24, currency: 'DZD', amountPerGram: '100000000' } },
      making: { kind: 'per_gram', amountPerGram: '10000000' },
      charges: Array.from({ length: charges }, (_, index) => setting('1000000000', String(index))),
      method: { kind: 'cost_plus', markupPercent: '500' },
      tax: { mode: 'exclusive', ratePercent: '100' },
    })
    const edge = priced(maximal(7_395))
    expect(edge.grossMinor <= 9_007_199_254_740_991n).toBe(true)
    expect(refusal(calculatePriceV2(maximal(7_396)))).toEqual([
      { code: 'unrepresentable_amount', field: 'grossMinor', maximum: '90071992547409.91' },
    ])
  })
})

describe('monotonic in rate, quote and weight', () => {
  it('never lowers the gross when one of them rises', () => {
    let previous = 0n
    for (const rate of ['0.5', '1', '1.0000000001', '2.5', '150', '150.0000000001', '999999999']) {
      const result = calculatePriceV2(converted({ gold: { mode: 'converted', quote: { karat: 18, currency: 'EUR', amountPerGram: '100' }, rate: { base: 'EUR', quote: 'DZD', rate } } }))
      if (!result.ok) continue
      expect(result.value.grossMinor >= previous).toBe(true)
      previous = result.value.grossMinor
    }
    previous = 0n
    for (const amountPerGram of ['0.0001', '1', '76.5', '76.5001', '99999.9999']) {
      const gross = priced(rv1({ gold: { mode: 'direct', quote: { karat: 18, currency: 'USD', amountPerGram } } })).grossMinor
      expect(gross >= previous).toBe(true)
      previous = gross
    }
    previous = 0n
    for (const netWeightGrams of ['0.001', '1', '4.2', '4.201', '1000']) {
      const gross = priced(rv1({ netWeightGrams, increment: 500 })).grossMinor
      expect(gross >= previous).toBe(true)
      previous = gross
    }
  })
})

describe('below-basis flag', () => {
  const atBasis = (increment: number) => rv1({
    netWeightGrams: '1', gold: { mode: 'direct', quote: { karat: 18, currency: 'USD', amountPerGram: '10.4' } },
    making: { kind: 'fixed', amount: '0' }, charges: [], method: { kind: 'cost_plus', markupPercent: '0' },
    tax: { mode: 'exclusive', ratePercent: '0' }, increment,
  })

  it('compares the exact net, as engine v1 does, when k = 1', () => {
    expect(amounts(priced(atBasis(1)))).toEqual({ net: 1_040n, tax: 0n, gross: 1_040n, below: false })
  })

  it('also compares the final net when k > 1: rounding gross down below the basis is flagged', () => {
    // B = 10.40; gross 10.40 rounded to whole units (k = 100) is 10.00; the final net 10.00 is below B.
    expect(amounts(priced(atBasis(100)))).toEqual({ net: 1_000n, tax: 0n, gross: 1_000n, below: true })
  })

  it('flags an exact net below the basis whatever k is', () => {
    const below = rv1({ method: { kind: 'gold_multiplier', multiplier: '0.01' } })
    expect(priced(below).belowValuationBasis).toBe(true)
    expect(priced({ ...below, increment: 5 }).belowValuationBasis).toBe(true)
  })
})

describe('refusals', () => {
  it('refuses a selling currency outside the registry, and reads the other fields', () => {
    expect(refusal(calculatePriceV2(rv1({ sellingCurrency: 'GBP', karat: 19 as never })))).toEqual([
      { code: 'unsupported_currency', field: 'sellingCurrency', supported: ['EUR', 'USD', 'AED', 'DZD'] },
      { code: 'unsupported_karat', field: 'karat', supported: [18, 21, 22, 24] },
    ])
  })

  it('needs, in direct mode, a quote in the selling currency and no rate', () => {
    expect(refusal(calculatePriceV2(rv1({ gold: { mode: 'direct', quote: { karat: 18, currency: 'EUR', amountPerGram: '76.5' } } })))).toEqual([
      { code: 'quote_currency_mismatch', field: 'gold.quote.currency', expected: 'selling_currency' },
    ])
    const withRate = { mode: 'direct', quote: { karat: 18, currency: 'USD', amountPerGram: '76.5' }, rate: { base: 'USD', quote: 'USD', rate: '1' } }
    expect(refusal(calculatePriceV2(rv1({ gold: withRate as never })))).toEqual([{ code: 'rate_not_allowed', field: 'gold.rate' }])
  })

  it('needs, in converted mode, a quote in another currency and exactly the rate quote currency → selling currency', () => {
    const quote = { karat: 18, currency: 'EUR', amountPerGram: '100' } as const
    // A « rate » DZD → DZD in a DZD store is direct mode in disguise: refused through the quote's currency.
    expect(refusal(calculatePriceV2(converted({ gold: { mode: 'converted', quote: { ...quote, currency: 'DZD' }, rate: { base: 'DZD', quote: 'DZD', rate: '1' } } })))).toEqual([
      { code: 'quote_currency_mismatch', field: 'gold.quote.currency', expected: 'another_currency' },
    ])
    expect(refusal(calculatePriceV2(converted({ gold: { mode: 'converted', quote } as never })))).toEqual([{ code: 'rate_required', field: 'gold.rate' }])
    // The inverse pair (DZD → EUR) is not derived into EUR → DZD.
    expect(refusal(calculatePriceV2(converted({ gold: { mode: 'converted', quote, rate: { base: 'DZD', quote: 'EUR', rate: '0.0066666667' } } })))).toEqual([
      { code: 'rate_pair_mismatch', field: 'gold.rate.base' },
      { code: 'rate_pair_mismatch', field: 'gold.rate.quote' },
    ])
    // A cross rate through a third currency is not computed: an EUR → USD rate does not price a DZD store.
    expect(refusal(calculatePriceV2(converted({ gold: { mode: 'converted', quote, rate: { base: 'EUR', quote: 'USD', rate: '1.1' } } })))).toEqual([
      { code: 'rate_pair_mismatch', field: 'gold.rate.quote' },
    ])
    expect(refusal(calculatePriceV2(converted({ gold: { mode: 'converted', quote, rate: { base: 'EUR', quote: 'DZD', rate: '0' } } })))).toEqual([
      { code: 'out_of_range', field: 'gold.rate.rate', min: '0.0000000000', minInclusive: false, max: '1000000000.0000000000' },
    ])
  })

  it('refuses an unknown gold mode', () => {
    expect(refusal(calculatePriceV2(rv1({ gold: { mode: 'default', quote: { karat: 18, currency: 'USD', amountPerGram: '76.5' } } as never })))).toEqual([
      { code: 'unsupported_option', field: 'gold.mode', allowed: ['direct', 'converted'] },
    ])
  })

  it('refuses an increment that is not an integer from 1 to 10^(e+4)', () => {
    for (const increment of [0, -5, 1.5, 1_000_001, Number.NaN]) {
      expect(refusal(calculatePriceV2(rv1({ increment })))).toEqual([{ code: 'invalid_increment', field: 'increment', min: '1', max: '1000000' }])
    }
    expect(refusal(calculatePriceV2({ ...rv1(), increment: '5' as never }))[0].code).toBe('invalid_increment')
  })

  it('bounds each amount in its own currency', () => {
    const quote = (currency: string, amountPerGram: string) => ({ mode: 'direct' as const, quote: { karat: 18 as const, currency, amountPerGram } })
    expect(calculatePriceV2(rv1({ gold: quote('USD', '100000.0001') })).ok).toBe(false)
    expect(calculatePriceV2(rv1({ sellingCurrency: 'EUR', gold: quote('EUR', '100000.0001') })).ok).toBe(false)
    expect(calculatePriceV2(rv1({ sellingCurrency: 'AED', gold: quote('AED', '1000000') })).ok).toBe(true)
    expect(calculatePriceV2(rv1({ sellingCurrency: 'AED', gold: quote('AED', '1000000.0001') })).ok).toBe(false)
    expect(calculatePriceV2(rv1({ sellingCurrency: 'DZD', gold: quote('DZD', '100000000') })).ok).toBe(true)
    expect(refusal(calculatePriceV2(rv1({ sellingCurrency: 'DZD', gold: quote('DZD', '100000000.0001') })))).toEqual([
      { code: 'out_of_range', field: 'gold.quote.amountPerGram', min: '0.0000', minInclusive: false, max: '100000000.0000' },
    ])
    expect(calculatePriceV2(rv1({ sellingCurrency: 'DZD', gold: quote('DZD', '1'), charges: [setting('1000000000')] })).ok).toBe(true)
    expect(calculatePriceV2(rv1({ sellingCurrency: 'DZD', gold: quote('DZD', '1'), charges: [setting('1000000000.01')] })).ok).toBe(false)
    expect(calculatePriceV2(rv1({ charges: [setting('1000000.01')] })).ok).toBe(false)
  })

  it('keeps engine v1’s charge identity rules', () => {
    const duplicate = rv1({ charges: [setting('1'), setting('2')] })
    expect(refusal(calculatePriceV2(duplicate))).toEqual([{ code: 'duplicate_charge_identity', field: 'charges[1].identity', duplicateOf: 0 }])
    const service = { category: 'packaging' as const, identity: { kind: 'service' as const, serviceId: 'not-a-uuid' }, amount: '1' }
    expect(refusal(calculatePriceV2(rv1({ charges: [service] })))).toEqual([{ code: 'invalid_charge_identity', field: 'charges[0].identity.serviceId', reason: 'not_a_uuid' }])
  })
})

describe('purity', () => {
  it('returns the same result for the same input and leaves the input unchanged', () => {
    const input = converted({ increment: 25 })
    const copy = JSON.parse(JSON.stringify(input)) as unknown
    expect(calculatePriceV2(input)).toEqual(calculatePriceV2(input))
    expect(input).toEqual(copy)
  })

  it('refuses a non-object input', () => {
    expect(calculatePriceV2(null as never)).toEqual({ ok: false, errors: [{ code: 'invalid_type', field: 'input', expected: 'object' }] })
  })
})
