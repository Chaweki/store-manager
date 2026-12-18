// Engine v1 tests (the retired calculated-pricing engine). Every amount, supplier,
// invoice and quote below is fictional. F-numbers label a numbered list of worked
// examples; they are working examples, NOT validated golden vectors.
import { describe, expect, it } from 'vitest'
import {
  CALCULATED_PRICING_BOUNDS,
  MAX_IDENTITY_COMPONENT_LENGTH,
  SUPPORTED_KARATS,
  UNSUPPORTED_TAX_RULE,
  calculatePrice,
  isSafeMinorAmount,
  type CalculatedPrice,
  type CalculatedPricingInput,
  type ChargeInput,
  type Karat,
  type PricingError,
} from './calculated-pricing'
import { fromScaled, type Rational } from './exact-rational'

type Method = CalculatedPricingInput['method']
type Making = CalculatedPricingInput['making']
type Tax = CalculatedPricingInput['tax']

const GEMSTONE: ChargeInput = {
  category: 'gemstone',
  identity: { kind: 'invoice_line', supplierId: 'SUP-DEMO-1', invoiceId: 'INV-DEMO-100', lineId: '1' },
  amountUsd: '20.00',
}
const SETTING: ChargeInput = {
  category: 'setting',
  identity: { kind: 'service', serviceId: '3f2b8c1e-5d4a-4c7b-9e6f-0a1b2c3d4e5f' },
  amountUsd: '10.00',
}
const EXCLUSIVE_0: Tax = { mode: 'exclusive', ratePercent: '0' }
const costPlus = (markupPercent: string): Method => ({ kind: 'cost_plus', markupPercent })
const multiplier = (value: string): Method => ({ kind: 'gold_multiplier', multiplier: value })
const exclusive = (ratePercent: string): Tax => ({ mode: 'exclusive', ratePercent })
const inclusive = (ratePercent: string): Tax => ({ mode: 'inclusive', ratePercent })

/** F1 inputs: 18K, 5 g × $70/g, $50 fixed making, $20 + $10 charges, 20% markup, exclusive 0%. */
function input(patch: Partial<CalculatedPricingInput> = {}): CalculatedPricingInput {
  return {
    pricingCurrency: 'USD',
    karat: 18,
    netWeightGrams: '5.000',
    goldQuote: { karat: 18, currency: 'USD', usdPerGram: '70.0000' },
    making: { kind: 'fixed', amountUsd: '50.00' },
    charges: [GEMSTONE, SETTING],
    method: costPlus('20.00'),
    tax: EXCLUSIVE_0,
    ...patch,
  }
}

/** Gold only: no making, no charges. */
function gold(netWeightGrams: string, usdPerGram: string, method: Method, tax: Tax = EXCLUSIVE_0, karat: Karat = 18): CalculatedPricingInput {
  return input({ karat, netWeightGrams, goldQuote: { karat, currency: 'USD', usdPerGram }, making: { kind: 'fixed', amountUsd: '0' }, charges: [], method, tax })
}

function priced(value: CalculatedPricingInput): CalculatedPrice {
  const result = calculatePrice(value)
  if (!result.ok) throw new Error(`Expected a price, got ${JSON.stringify(result.errors)}`)
  return result.value
}

function refused(value: unknown): readonly PricingError[] {
  const result = calculatePrice(value as CalculatedPricingInput)
  if (result.ok) throw new Error('Expected a refusal, got a price')
  return result.errors
}

const amounts = (price: CalculatedPrice) => ({ net: price.netMinor, tax: price.taxMinor, gross: price.grossMinor, below: price.belowValuationBasis })
const expected = (net: bigint, tax: bigint, gross: bigint, below = false) => ({ net, tax, gross, below })
const decimal = (text: string): Rational => fromScaled(BigInt(text.replace('.', '')), text.split('.')[1]?.length ?? 0)

describe('register vectors (fictional, not golden)', () => {
  it.each([
    ['F1 method A', input(), expected(51600n, 0n, 51600n)],
    ['F2 method B ×1.20', input({ method: multiplier('1.20') }), expected(50000n, 0n, 50000n)],
    ['F3 per-gram making', input({ making: { kind: 'per_gram', usdPerGram: '10.0000' } }), expected(51600n, 0n, 51600n)],
    ['F4 22K quote', input({ karat: 22, goldQuote: { karat: 22, currency: 'USD', usdPerGram: '80.0000' } }), expected(57600n, 0n, 57600n)],
    ['F7 method B ×0.80 below basis', input({ method: multiplier('0.80') }), expected(36000n, 0n, 36000n, true)],
    ['F9 $1.004', gold('1', '1.0040', costPlus('0')), expected(100n, 0n, 100n)],
    ['F10 $1.005 half-up', gold('1', '1.0050', costPlus('0')), expected(101n, 0n, 101n)],
    ['F11 exclusive 10%', input({ tax: exclusive('10.0000') }), expected(51600n, 5160n, 56760n)],
    ['F12 inclusive 10%', input({ tax: inclusive('10.0000') }), expected(46909n, 4691n, 51600n)],
    ['F17 multiplier 1 equals basis', gold('5', '70', multiplier('1')), expected(35000n, 0n, 35000n)],
    ['F18 21K', input({ karat: 21, netWeightGrams: '2.000', goldQuote: { karat: 21, currency: 'USD', usdPerGram: '75.0000' }, making: { kind: 'fixed', amountUsd: '20.00' }, charges: [{ ...GEMSTONE, amountUsd: '10.00' }], method: costPlus('25') }), expected(22500n, 0n, 22500n)],
    ['F19 24K', input({ karat: 24, netWeightGrams: '1.250', goldQuote: { karat: 24, currency: 'USD', usdPerGram: '100' }, making: { kind: 'per_gram', usdPerGram: '8' }, charges: [{ ...SETTING, category: 'finishing', amountUsd: '5' }], method: multiplier('1.50') }), expected(20250n, 0n, 20250n)],
    ['F20 exclusive $1.005', gold('1', '1.005', costPlus('0'), exclusive('10')), expected(101n, 10n, 111n)],
    ['F21 inclusive $1.005 (exact net is below basis)', gold('1', '1.005', costPlus('0'), inclusive('10')), expected(91n, 10n, 101n, true)],
    ['F26/F34 inclusive 0%', input({ tax: inclusive('0') }), expected(51600n, 0n, 51600n)],
    ['F35 zero making, charges and markup', gold('5', '70', costPlus('0')), expected(35000n, 0n, 35000n)],
    ['F38 markup 25.75%', gold('2', '100', costPlus('25.75')), expected(25150n, 0n, 25150n)],
    ['F39 multiplier 1.25', gold('2', '100', multiplier('1.25')), expected(25000n, 0n, 25000n)],
    ['F40 default exclusive 0%', gold('1', '100', costPlus('0')), expected(10000n, 0n, 10000n)],
    ['F40 exclusive 10%', gold('1', '100', costPlus('0'), exclusive('10')), expected(10000n, 1000n, 11000n)],
    ['F40 inclusive 10% (A2: must warn)', gold('1', '100', costPlus('0'), inclusive('10')), expected(9091n, 909n, 10000n, true)],
  ])('%s', (_name, value, result) => {
    expect(amounts(priced(value))).toEqual(result)
  })
})

describe('formula variants', () => {
  // 18K, 5 g × $70; making $50 fixed or $12.3456/g (= $61.728); charges $30; A 20% or B ×1.20; 10% tax.
  it.each([
    ['cost_plus', 'fixed', 'exclusive', '430', '516', expected(51600n, 5160n, 56760n)],
    ['cost_plus', 'fixed', 'inclusive', '430', '516', expected(46909n, 4691n, 51600n)],
    ['cost_plus', 'per_gram', 'exclusive', '441.728', '530.0736', expected(53007n, 5301n, 58308n)],
    ['cost_plus', 'per_gram', 'inclusive', '441.728', '530.0736', expected(48189n, 4818n, 53007n)],
    ['gold_multiplier', 'fixed', 'exclusive', '430', '500', expected(50000n, 5000n, 55000n)],
    ['gold_multiplier', 'fixed', 'inclusive', '430', '500', expected(45455n, 4545n, 50000n)],
    ['gold_multiplier', 'per_gram', 'exclusive', '441.728', '511.728', expected(51173n, 5117n, 56290n)],
    ['gold_multiplier', 'per_gram', 'inclusive', '441.728', '511.728', expected(46521n, 4652n, 51173n)],
  ] as const)('%s, %s making, %s tax', (methodKind, makingKind, mode, basis, output, result) => {
    const making: Making = makingKind === 'fixed' ? { kind: 'fixed', amountUsd: '50.00' } : { kind: 'per_gram', usdPerGram: '12.3456' }
    const price = priced(input({
      making,
      method: methodKind === 'cost_plus' ? costPlus('20.00') : multiplier('1.20'),
      tax: { mode, ratePercent: '10.0000' },
    }))
    expect(price.goldValue).toEqual(decimal('350'))
    expect(price.makingCost).toEqual(decimal(makingKind === 'fixed' ? '50' : '61.728'))
    expect(price.chargesTotal).toEqual(decimal('30'))
    expect(price.valuationBasis).toEqual(decimal(basis))
    expect(price.formulaOutput).toEqual(decimal(output))
    expect(mode === 'exclusive' ? price.exactNet : price.exactGross).toEqual(decimal(output))
    expect(amounts(price)).toEqual(result)
  })

  it('accepts every supported karat with its own quote', () => {
    for (const karat of SUPPORTED_KARATS) {
      expect(priced(gold('1', '100', costPlus('0'), EXCLUSIVE_0, karat)).input.karat).toBe(karat)
    }
  })
})

describe('rounding', () => {
  it.each([
    ['0.999', '1.0060', 100n], // 1.004994
    ['0.500', '2.0100', 101n], // 1.005 exactly
    ['1.001', '1.0040', 101n], // 1.005004
    ['1', '0.9950', 100n], // carry into the unit
    ['1', '999.9950', 100000n], // carry across digits
    ['0.001', '5.0000', 1n], // smallest accepted price
  ])('%s g × $%s rounds half-up to %s cents', (weight, quote, cents) => {
    expect(amounts(priced(gold(weight, quote, costPlus('0'))))).toEqual(expected(cents, 0n, cents))
  })

  it('derives tax as gross − net and never rounds it on its own', () => {
    // Exclusive 50% on $0.015: net 1.5¢ → 2¢, gross 2.25¢ → 2¢, tax 0¢; the exact tax 0.75¢ alone would round to 1¢.
    expect(amounts(priced(gold('1', '0.0150', costPlus('0'), exclusive('50'))))).toEqual(expected(2n, 0n, 2n))
    // F21 inclusive 10% on $1.005: gross 101¢, net 91.36…¢ → 91¢, tax 10¢; the exact tax 9.14¢ alone would round to 9¢.
    expect(amounts(priced(gold('1', '1.005', costPlus('0'), inclusive('10'))))).toEqual(expected(91n, 10n, 101n, true))
  })

  it('handles 0% and 100% in both modes', () => {
    expect(amounts(priced(input({ tax: exclusive('0') })))).toEqual(expected(51600n, 0n, 51600n))
    expect(amounts(priced(gold('1', '100', costPlus('0'), exclusive('100'))))).toEqual(expected(10000n, 10000n, 20000n))
    expect(amounts(priced(gold('1', '100', costPlus('0'), inclusive('100'))))).toEqual(expected(5000n, 5000n, 10000n, true))
  })

  it('refuses a price that rounds below one cent instead of rounding it up', () => {
    expect(refused(gold('0.001', '4.9999', costPlus('0')))).toEqual([
      { code: 'below_minimum_price', field: 'grossMinor', minimum: '0.01' },
      { code: 'below_minimum_price', field: 'netMinor', minimum: '0.01' },
    ])
    expect(refused(gold('0.001', '0.0001', costPlus('0'))).map((error) => error.field)).toEqual(['grossMinor', 'netMinor'])
    // Inclusive 100%: gross 0.006 → 1 cent but net 0.003 → 0 cents. Refused, not a zero net with all-tax price.
    expect(refused(gold('0.001', '6', costPlus('0'), inclusive('100')))).toEqual([{ code: 'below_minimum_price', field: 'netMinor', minimum: '0.01' }])
  })
})

describe('below-basis warning', () => {
  it('compares the exact pre-tax net with B, before rounding', () => {
    // B = 100; A with 10% markup gives P = 110.
    const at = (rate: string) => priced(gold('1', '100', costPlus('10'), inclusive(rate)))
    expect(amounts(at('10'))).toEqual(expected(10000n, 1000n, 11000n, false)) // net exactly 100
    expect(amounts(at('9.9999'))).toEqual(expected(10000n, 1000n, 11000n, false)) // net just above
    // Net 99.99990909… rounds to $100.00 = B, yet the exact net is below B: warn.
    expect(amounts(at('10.0001'))).toEqual(expected(10000n, 1000n, 11000n, true))
  })

  it('follows the multiplier in method B', () => {
    expect(priced(gold('1', '100', multiplier('1.00'))).belowValuationBasis).toBe(false)
    expect(priced(gold('1', '100', multiplier('0.99'))).belowValuationBasis).toBe(true)
    expect(priced(gold('1', '100', multiplier('10.00'))).belowValuationBasis).toBe(false)
  })

  it('never warns for method A in exclusive mode, since markup is never negative', () => {
    for (const markup of ['0', '0.01', '500']) {
      for (const rate of ['0', '100']) expect(priced(input({ method: costPlus(markup), tax: exclusive(rate) })).belowValuationBasis).toBe(false)
    }
  })
})

describe('large values', () => {
  it('F28: maximum gold, 500% markup, exclusive 100%', () => {
    const price = priced(gold('1000.000', '100000.0000', costPlus('500.00'), exclusive('100.0000')))
    expect(price.goldValue).toEqual(decimal('100000000'))
    expect(amounts(price)).toEqual(expected(60_000_000_000n, 60_000_000_000n, 120_000_000_000n))
  })

  it('every input at its maximum, every category charged', () => {
    const charges = (['gemstone', 'setting', 'finishing', 'certification', 'packaging', 'third_party_production'] as const).map((category, index) => ({
      category,
      identity: { kind: 'invoice_line' as const, supplierId: 'SUP-DEMO-MAX', invoiceId: 'INV-DEMO-MAX', lineId: String(index + 1) },
      amountUsd: '1000000.00',
    }))
    const price = priced(input({
      netWeightGrams: '1000', goldQuote: { karat: 18, currency: 'USD', usdPerGram: '100000' },
      making: { kind: 'per_gram', usdPerGram: '10000' }, charges, method: costPlus('500'), tax: exclusive('100'),
    }))
    // B = 100,000,000 + 10,000,000 + 6,000,000; P = 6 × B; gross = 2 × P.
    expect(price.valuationBasis).toEqual(decimal('116000000'))
    expect(amounts(price)).toEqual(expected(69_600_000_000n, 69_600_000_000n, 139_200_000_000n))
  })

  it('sums 10,000 charges exactly, with no count or aggregate cap', () => {
    const charges = Array.from({ length: 10_000 }, (_, index): ChargeInput => ({
      category: 'third_party_production',
      identity: { kind: 'invoice_line', supplierId: 'SUP-DEMO-BULK', invoiceId: 'INV-DEMO-BULK', lineId: String(index) },
      amountUsd: '999999.99',
    }))
    const flat = priced(input({ netWeightGrams: '0.001', goldQuote: { karat: 18, currency: 'USD', usdPerGram: '0.0001' }, making: { kind: 'fixed', amountUsd: '0' }, charges, method: costPlus('0') }))
    expect(flat.chargesTotal).toEqual(decimal('9999999900.00'))
    expect(flat.grossMinor).toBe(999_999_990_000n)
    const marked = priced(input({ netWeightGrams: '0.001', goldQuote: { karat: 18, currency: 'USD', usdPerGram: '0.0001' }, making: { kind: 'fixed', amountUsd: '0' }, charges, method: costPlus('500'), tax: exclusive('100') }))
    expect(amounts(marked)).toEqual(expected(5_999_999_940_000n, 5_999_999_940_000n, 11_999_999_880_000n))
  })

  it('treats the safe-integer limit as a representation bound (F15/F16 boundary)', () => {
    expect(isSafeMinorAmount(0n)).toBe(true)
    expect(isSafeMinorAmount(9_007_199_254_740_991n)).toBe(true)
    expect(isSafeMinorAmount(9_007_199_254_740_992n)).toBe(false)
    expect(isSafeMinorAmount(-1n)).toBe(false)
  })

  it.each(['90071992547409.91', '90071992547409.92'])('F15/F16: a $%s/g quote is outside the quote bound', (usdPerGram) => {
    expect(refused(gold('1', usdPerGram, costPlus('0')))).toEqual([
      { code: 'out_of_range', field: 'goldQuote.usdPerGram', min: '0.0000', minInclusive: false, max: '100000.0000' },
    ])
  })
})

describe('input bounds', () => {
  const at: Record<string, (value: string) => CalculatedPricingInput> = {
    netWeightGrams: (value) => input({ netWeightGrams: value }),
    'goldQuote.usdPerGram': (value) => input({ goldQuote: { karat: 18, currency: 'USD', usdPerGram: value } }),
    'making.amountUsd': (value) => input({ making: { kind: 'fixed', amountUsd: value } }),
    'making.usdPerGram': (value) => input({ making: { kind: 'per_gram', usdPerGram: value } }),
    'charges[0].amountUsd': (value) => input({ charges: [{ ...GEMSTONE, amountUsd: value }] }),
    'method.markupPercent': (value) => input({ method: costPlus(value) }),
    'method.multiplier': (value) => input({ method: multiplier(value) }),
    'tax.ratePercent': (value) => input({ tax: exclusive(value) }),
  }

  it.each([
    ['netWeightGrams', ['0.001', '1000.000', '1000']],
    ['goldQuote.usdPerGram', ['0.0001', '100000.0000']],
    ['making.amountUsd', ['0', '1000000.00']],
    ['making.usdPerGram', ['0', '10000.0000']],
    ['charges[0].amountUsd', ['0', '0.00', '1000000.00']],
    ['method.markupPercent', ['0', '500.00']],
    ['method.multiplier', ['0.01', '10.00']],
    ['tax.ratePercent', ['0', '100.0000']],
  ])('%s accepts its bounds', (field, values) => {
    for (const value of values) expect(calculatePrice(at[field](value)).ok).toBe(true)
  })

  it.each([
    ['netWeightGrams', ['0', '0.000', '1000.001'], 'F29'],
    ['goldQuote.usdPerGram', ['0', '100000.0001'], 'F30'],
    ['making.amountUsd', ['1000000.01'], 'F31'],
    ['making.usdPerGram', ['10000.0001'], 'F32'],
    ['charges[0].amountUsd', ['1000000.01'], 'F37'],
    ['method.markupPercent', ['500.01'], ''],
    ['method.multiplier', ['0', '0.00', '10.01'], ''],
    ['tax.ratePercent', ['100.0001'], 'F33'],
  ])('%s refuses %j as out of range %s', (field, values) => {
    for (const value of values) expect(refused(at[field](value))).toEqual([expect.objectContaining({ code: 'out_of_range', field })])
  })

  it('reports the bound it enforced', () => {
    expect(refused(at.netWeightGrams('1000.001'))).toEqual([{ code: 'out_of_range', field: 'netWeightGrams', min: '0.000', minInclusive: false, max: '1000.000' }])
    expect(refused(at['method.multiplier']('0'))).toEqual([{ code: 'out_of_range', field: 'method.multiplier', min: '0.01', minInclusive: true, max: '10.00' }])
    expect(CALCULATED_PRICING_BOUNDS.taxRatePercent).toEqual({ scale: 4, min: 0n, minInclusive: true, max: 1_000_000n })
    expect(Object.isFrozen(CALCULATED_PRICING_BOUNDS) && Object.isFrozen(CALCULATED_PRICING_BOUNDS.chargeUsd)).toBe(true)
  })

  it.each([
    ['netWeightGrams', '5.0001', 3, 'F29'],
    ['goldQuote.usdPerGram', '70.00001', 4, 'F30'],
    ['making.amountUsd', '50.001', 2, 'F31'],
    ['making.usdPerGram', '8.00001', 4, 'F32'],
    ['charges[0].amountUsd', '0.001', 2, 'F36'],
    ['method.markupPercent', '25.755', 2, 'F38'],
    ['method.multiplier', '1.255', 2, 'F39'],
    ['tax.ratePercent', '10.00001', 4, 'F33'],
    ['charges[0].amountUsd', '20.000', 2, 'trailing zero'],
  ])('%s refuses excess scale %s (%s)', (field, value, maxScale) => {
    expect(refused(at[field](value))).toEqual([{ code: 'invalid_decimal', field, reason: 'excess_scale', maxScale }])
  })

  it.each([
    ['negative making', 'making.amountUsd', '-1.00'],
    ['negative charge', 'charges[0].amountUsd', '-5.00'],
    ['negative tax', 'tax.ratePercent', '-1'],
    ['negative markup', 'method.markupPercent', '-10'],
    ['exponent', 'netWeightGrams', '5e0'],
    ['padded', 'netWeightGrams', ' 5'],
    ['leading zero', 'goldQuote.usdPerGram', '070'],
    ['comma decimal', 'making.amountUsd', '50,00'],
    ['NaN', 'tax.ratePercent', 'NaN'],
    ['Infinity', 'goldQuote.usdPerGram', 'Infinity'],
    ['Arabic-Indic digits', 'netWeightGrams', '\u0665'],
  ])('refuses %s as malformed', (_name, field, value) => {
    expect(refused(at[field](value))).toEqual([expect.objectContaining({ code: 'invalid_decimal', field, reason: 'malformed' })])
  })

  it.each([
    ['a number', 5],
    ['a binary float', 0.1],
    ['NaN', Number.NaN],
    ['a bigint', 5n],
    ['null', null],
    ['undefined', undefined],
  ])('refuses %s where a decimal string is required', (_name, value) => {
    expect(refused({ ...input(), netWeightGrams: value })).toEqual([{ code: 'invalid_decimal', field: 'netWeightGrams', reason: 'not_a_string', maxScale: 3 }])
    expect(refused({ ...input(), tax: { mode: 'exclusive', ratePercent: value } })).toEqual([{ code: 'invalid_decimal', field: 'tax.ratePercent', reason: 'not_a_string', maxScale: 4 }])
  })

  it('refuses an overlong decimal before parsing it', () => {
    expect(refused(input({ netWeightGrams: '1'.repeat(10_000) }))).toEqual([{ code: 'invalid_decimal', field: 'netWeightGrams', reason: 'too_long', maxScale: 3 }])
  })
})

describe('currency and karat (no FX)', () => {
  it.each(['EUR', 'AED', 'DZD', 'usd', '', undefined])('refuses pricing currency %j', (pricingCurrency) => {
    expect(refused({ ...input(), pricingCurrency })).toEqual([{ code: 'unsupported_currency', field: 'pricingCurrency', supported: ['USD'] }])
  })

  it('F8: refuses a non-USD quote instead of converting it', () => {
    expect(refused(input({ goldQuote: { karat: 18, currency: 'EUR', usdPerGram: '70.0000' } }))).toEqual([
      { code: 'unsupported_currency', field: 'goldQuote.currency', supported: ['USD'] },
    ])
  })

  it.each([14, 9, '18', 18.5, Number.NaN, undefined])('refuses karat %j', (karat) => {
    expect(refused({ ...input(), karat })).toEqual([{ code: 'unsupported_karat', field: 'karat', supported: [18, 21, 22, 24] }])
  })

  it('refuses a quote for another karat, with no purity conversion', () => {
    expect(refused(input({ goldQuote: { karat: 22, currency: 'USD', usdPerGram: '70.0000' } }))).toEqual([{ code: 'quote_karat_mismatch', field: 'goldQuote.karat' }])
    expect(refused({ ...input(), goldQuote: { karat: 14, currency: 'USD', usdPerGram: '70' } })).toEqual([
      { code: 'unsupported_karat', field: 'goldQuote.karat', supported: [18, 21, 22, 24] },
    ])
  })
})

describe('structure and options', () => {
  it.each([
    ['input', null],
    ['input', 'F1'],
    ['input', []],
  ])('refuses a non-object %s', (field, value) => {
    expect(refused(value)).toEqual([{ code: 'invalid_type', field, expected: 'object' }])
  })

  it.each([
    ['goldQuote', null, 'object'],
    ['making', undefined, 'object'],
    ['method', [], 'object'],
    ['tax', 'exclusive', 'object'],
    ['charges', {}, 'array'],
    ['charges', undefined, 'array'],
  ])('refuses %s = %j', (field, value, expectedType) => {
    expect(refused({ ...input(), [field]: value })).toEqual([{ code: 'invalid_type', field, expected: expectedType }])
  })

  it.each([
    ['method', { kind: 'markup', markupPercent: '20' }, 'method.kind', ['cost_plus', 'gold_multiplier']],
    ['making', { kind: 'per_piece', amountUsd: '50' }, 'making.kind', ['fixed', 'per_gram']],
    ['tax', { mode: 'gross', ratePercent: '10' }, 'tax.mode', ['exclusive', 'inclusive']],
    ['tax', { mode: 'EXCLUSIVE', ratePercent: '10' }, 'tax.mode', ['exclusive', 'inclusive']],
  ])('refuses an unsupported %s option', (key, value, field, allowed) => {
    expect(refused({ ...input(), [key]: value })).toEqual([{ code: 'unsupported_option', field, allowed }])
  })

  it('validates only the fields of the selected variant', () => {
    expect(refused({ ...input(), making: { kind: 'per_gram', amountUsd: '50.00' } })).toEqual([
      { code: 'invalid_decimal', field: 'making.usdPerGram', reason: 'not_a_string', maxScale: 4 },
    ])
    expect(refused({ ...input(), method: { kind: 'gold_multiplier', markupPercent: '20' } })).toEqual([
      { code: 'invalid_decimal', field: 'method.multiplier', reason: 'not_a_string', maxScale: 2 },
    ])
  })

  it('returns every input error together, in field order, and no partial price', () => {
    const errors = refused({
      ...input(),
      pricingCurrency: 'EUR',
      netWeightGrams: '0',
      goldQuote: { karat: 22, currency: 'EUR', usdPerGram: '70.00001' },
      charges: [GEMSTONE, { ...GEMSTONE, category: 'shipping' }],
      tax: { mode: 'gross', ratePercent: '101' },
    })
    expect(errors.map((error) => `${error.field}:${error.code}`)).toEqual([
      'pricingCurrency:unsupported_currency',
      'netWeightGrams:out_of_range',
      'goldQuote.karat:quote_karat_mismatch',
      'goldQuote.currency:unsupported_currency',
      'goldQuote.usdPerGram:invalid_decimal',
      'charges[1].category:unsupported_charge_category',
      'charges[1].identity:duplicate_charge_identity',
      'tax.mode:unsupported_option',
      'tax.ratePercent:out_of_range',
    ])
    expect(JSON.parse(JSON.stringify(errors))).toEqual(errors)
  })
})

describe('itemized charges', () => {
  const line = (supplierId: string, invoiceId: string, lineId: string, patch: Partial<ChargeInput> = {}): ChargeInput => ({
    ...GEMSTONE, identity: { kind: 'invoice_line', supplierId, invoiceId, lineId }, ...patch,
  })
  const service = (serviceId: string, patch: Partial<ChargeInput> = {}): ChargeInput => ({ ...SETTING, identity: { kind: 'service', serviceId }, ...patch })
  const UUID = '3f2b8c1e-5d4a-4c7b-9e6f-0a1b2c3d4e5f'

  it('F37: accepts distinct charges in the same category and amount', () => {
    const price = priced(input({ charges: [line('SUP-A', 'INV-1', '1'), line('SUP-A', 'INV-1', '2'), line('SUP-B', 'INV-1', '1'), service(UUID)] }))
    expect(price.chargesTotal).toEqual(decimal('70'))
    expect(price.input.charges.map((charge) => charge.identityKey)).toEqual([
      '["invoice_line","SUP-A","INV-1","1"]',
      '["invoice_line","SUP-A","INV-1","2"]',
      '["invoice_line","SUP-B","INV-1","1"]',
      `["service","${UUID}"]`,
    ])
  })

  it('accepts no charges and zero-amount charges', () => {
    expect(priced(input({ charges: [] })).chargesTotal).toEqual(decimal('0'))
    expect(priced(input({ charges: [line('SUP-A', 'INV-1', '1', { amountUsd: '0' })] })).chargesTotal).toEqual(decimal('0'))
  })

  it.each(['making', 'shipping', 'tax', 'GEMSTONE', 'other', 7, undefined])('refuses category %j', (category) => {
    expect(refused({ ...input(), charges: [{ ...GEMSTONE, category }] })).toEqual([
      { code: 'unsupported_charge_category', field: 'charges[0].category', allowed: ['gemstone', 'setting', 'finishing', 'certification', 'packaging', 'third_party_production'] },
    ])
  })

  it('refuses an exact duplicate identity even with another category and amount', () => {
    const charges = [line('SUP-A', 'INV-1', '1'), line('SUP-B', 'INV-2', '1'), line('SUP-A', 'INV-1', '1', { category: 'setting', amountUsd: '99.00' }), line('SUP-A', 'INV-1', '1')]
    expect(refused(input({ charges }))).toEqual([
      { code: 'duplicate_charge_identity', field: 'charges[2].identity', duplicateOf: 0 },
      { code: 'duplicate_charge_identity', field: 'charges[3].identity', duplicateOf: 0 },
    ])
  })

  it('compares identities after NFC and trimming surrounding Unicode white space', () => {
    const composed = line('Atelier\u00e9', 'INV-1', '1')
    const decomposed = line('\u00a0Ateliere\u0301\u3000', ' INV-1\t', '1\n')
    expect(refused(input({ charges: [composed, decomposed] }))).toEqual([{ code: 'duplicate_charge_identity', field: 'charges[1].identity', duplicateOf: 0 }])
    expect(priced(input({ charges: [decomposed] })).input.charges[0].identity).toEqual({ kind: 'invoice_line', supplierId: 'Atelier\u00e9', invoiceId: 'INV-1', lineId: '1' })
  })

  it('keeps case for external identifiers but not for UUID service IDs', () => {
    expect(priced(input({ charges: [line('SUP-A', 'INV-1', '1'), line('SUP-A', 'inv-1', '1')] })).input.charges).toHaveLength(2)
    expect(refused(input({ charges: [service(UUID), service(UUID.toUpperCase())] }))).toEqual([{ code: 'duplicate_charge_identity', field: 'charges[1].identity', duplicateOf: 0 }])
    expect(priced(input({ charges: [service(` ${UUID.toUpperCase()} `)] })).input.charges[0].identity).toEqual({ kind: 'service', serviceId: UUID })
  })

  it('does not merge an invoice line into a service, or split ambiguous parts', () => {
    // JSON keys keep components apart: "A|B" + "C" differs from "A" + "B|C".
    expect(priced(input({ charges: [line('A|B', 'C', '1'), line('A', 'B|C', '1'), line('A","B', 'C', '1'), line('A', 'B","C', '1')] })).input.charges).toHaveLength(4)
  })

  it.each([
    ['missing line ID', { kind: 'invoice_line', supplierId: 'SUP-A', invoiceId: 'INV-1' }, 'lineId', 'not_a_string'],
    ['numeric line ID', { kind: 'invoice_line', supplierId: 'SUP-A', invoiceId: 'INV-1', lineId: 1 }, 'lineId', 'not_a_string'],
    ['blank supplier', { kind: 'invoice_line', supplierId: ' \u2003 ', invoiceId: 'INV-1', lineId: '1' }, 'supplierId', 'empty'],
    ['zero-width space', { kind: 'invoice_line', supplierId: 'SUP-A', invoiceId: 'INV\u200b-1', lineId: '1' }, 'invoiceId', 'invalid_character'],
    ['right-to-left mark', { kind: 'invoice_line', supplierId: '\u200fSUP-A', invoiceId: 'INV-1', lineId: '1' }, 'supplierId', 'invalid_character'],
    ['byte order mark', { kind: 'invoice_line', supplierId: 'SUP-A\ufeff', invoiceId: 'INV-1', lineId: '1' }, 'supplierId', 'invalid_character'],
    ['interior tab', { kind: 'invoice_line', supplierId: 'SUP\tA', invoiceId: 'INV-1', lineId: '1' }, 'supplierId', 'invalid_character'],
    ['lone surrogate', { kind: 'invoice_line', supplierId: 'SUP-A', invoiceId: 'INV-\ud800', lineId: '1' }, 'invoiceId', 'invalid_character'],
    ['overlong part', { kind: 'invoice_line', supplierId: 'S'.repeat(MAX_IDENTITY_COMPONENT_LENGTH + 1), invoiceId: 'INV-1', lineId: '1' }, 'supplierId', 'too_long'],
    ['huge part', { kind: 'invoice_line', supplierId: 'S'.repeat(1_000_000), invoiceId: 'INV-1', lineId: '1' }, 'supplierId', 'too_long'],
    ['service ID that is not a UUID', { kind: 'service', serviceId: 'SERVICE-42' }, 'serviceId', 'not_a_uuid'],
    ['service ID without dashes', { kind: 'service', serviceId: '3f2b8c1e5d4a4c7b9e6f0a1b2c3d4e5f' }, 'serviceId', 'not_a_uuid'],
  ])('refuses an identity with a %s', (_name, identity, part, reason) => {
    expect(refused({ ...input(), charges: [{ ...GEMSTONE, identity }] })).toEqual([{ code: 'invalid_charge_identity', field: `charges[0].identity.${part}`, reason }])
  })

  it('accepts an identity part at the length limit', () => {
    expect(calculatePrice(input({ charges: [line('S'.repeat(MAX_IDENTITY_COMPONENT_LENGTH), 'INV-1', '1')] })).ok).toBe(true)
  })

  it('refuses an unknown identity kind and malformed charge entries', () => {
    expect(refused({ ...input(), charges: [{ ...GEMSTONE, identity: { kind: 'invoice', invoiceId: 'INV-1' } }] })).toEqual([
      { code: 'unsupported_option', field: 'charges[0].identity.kind', allowed: ['invoice_line', 'service'] },
    ])
    expect(refused({ ...input(), charges: [{ ...GEMSTONE, identity: 'INV-1' }] })).toEqual([{ code: 'invalid_type', field: 'charges[0].identity', expected: 'object' }])
    const entries: unknown[] = [GEMSTONE, null]
    entries[3] = 'x' // index 2 stays a hole, refused like any other non-object entry
    expect(refused({ ...input(), charges: entries }).map((error) => error.field)).toEqual(['charges[1]', 'charges[2]', 'charges[3]'])
  })
})

describe('purity and canonical form', () => {
  function deepFreeze<T>(value: T): T {
    if (typeof value === 'object' && value !== null) {
      for (const child of Object.values(value)) deepFreeze(child)
      Object.freeze(value)
    }
    return value
  }

  it('does not mutate its input and is deterministic', () => {
    const frozen = deepFreeze(input({ tax: inclusive('10') }))
    const first = calculatePrice(frozen)
    expect(first).toEqual(calculatePrice(frozen))
    expect(first.ok).toBe(true)
  })

  it('returns canonical inputs at contract scale, which price identically', () => {
    const price = priced(input({ netWeightGrams: '5', making: { kind: 'per_gram', usdPerGram: '12.3456' }, method: multiplier('1.2'), tax: inclusive('10') }))
    expect(price.input).toEqual({
      pricingCurrency: 'USD',
      karat: 18,
      netWeightGrams: '5.000',
      goldQuote: { karat: 18, currency: 'USD', usdPerGram: '70.0000' },
      making: { kind: 'per_gram', usdPerGram: '12.3456' },
      charges: [
        { ...GEMSTONE, identityKey: '["invoice_line","SUP-DEMO-1","INV-DEMO-100","1"]' },
        { ...SETTING, identityKey: '["service","3f2b8c1e-5d4a-4c7b-9e6f-0a1b2c3d4e5f"]' },
      ],
      method: { kind: 'gold_multiplier', multiplier: '1.20' },
      tax: { mode: 'inclusive', ratePercent: '10.0000' },
    })
    expect(priced(price.input)).toEqual(price)
  })

  it('marks every result as having no legally validated tax rule', () => {
    expect(priced(input()).legalTaxRule).toBe(UNSUPPORTED_TAX_RULE)
    expect(priced(input({ tax: inclusive('5') })).legalTaxRule).toEqual({ status: 'unsupported', reason: 'no_legally_validated_rule' })
    expect(Object.isFrozen(UNSUPPORTED_TAX_RULE)).toBe(true)
  })
})

describe('independent oracle (seeded random valid inputs)', () => {
  // Plain BigInt integer arithmetic over common denominators; it shares no code with the engine.
  function mulberry32(seed: number): () => number {
    let state = seed
    return () => {
      state = (state + 0x6d2b79f5) | 0
      let t = Math.imul(state ^ (state >>> 15), 1 | state)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  const random = mulberry32(20261105)
  const below = (limit: number) => Math.floor(random() * limit)
  function units(min: bigint, max: bigint): bigint {
    const roll = random()
    if (roll < 0.1) return min
    if (roll < 0.15) return max
    const digits = 1 + below(max.toString().length)
    let value = 0n
    for (let index = 0; index < digits; index += 1) value = value * 10n + BigInt(below(10))
    return value < min ? min : value > max ? max : value
  }
  function text(value: bigint, scale: number): string {
    const digits = value.toString().padStart(scale + 1, '0')
    const fixed = `${digits.slice(0, -scale)}.${digits.slice(-scale)}`
    return random() < 0.5 ? fixed : fixed.replace(/\.?0+$/, '')
  }
  function halfUpCents(numerator: bigint, denominator: bigint): bigint {
    const quotient = (numerator * 100n) / denominator
    const remainder = (numerator * 100n) % denominator
    return 2n * remainder >= denominator ? quotient + 1n : quotient
  }

  it('matches exact integer arithmetic on 2,000 cases', () => {
    const seen = new Set<string>()
    for (let iteration = 0; iteration < 2_000; iteration += 1) {
      const karat = SUPPORTED_KARATS[below(SUPPORTED_KARATS.length)]
      const w = units(1n, 1_000_000n) // 0.001 g
      const q = units(1n, 1_000_000_000n) // 0.0001 USD/g
      const fixedMaking = random() < 0.5
      const makingUnits = units(0n, 100_000_000n)
      const chargeCents = Array.from({ length: below(5) }, () => units(0n, 100_000_000n))
      const costPlusMethod = random() < 0.5
      const methodUnits = costPlusMethod ? units(0n, 50_000n) : units(1n, 1_000n)
      const mode = random() < 0.5 ? 'exclusive' : 'inclusive'
      const rate = units(0n, 1_000_000n)

      const value: CalculatedPricingInput = {
        pricingCurrency: 'USD',
        karat,
        netWeightGrams: text(w, 3),
        goldQuote: { karat, currency: 'USD', usdPerGram: text(q, 4) },
        making: fixedMaking ? { kind: 'fixed', amountUsd: text(makingUnits, 2) } : { kind: 'per_gram', usdPerGram: text(makingUnits, 4) },
        charges: chargeCents.map((cents, index) => ({
          category: (['gemstone', 'setting', 'finishing', 'certification', 'packaging', 'third_party_production'] as const)[below(6)],
          identity: { kind: 'invoice_line', supplierId: 'SUP-DEMO', invoiceId: `INV-${iteration}`, lineId: String(index) },
          amountUsd: text(cents, 2),
        })),
        method: costPlusMethod ? costPlus(text(methodUnits, 2)) : multiplier(text(methodUnits, 2)),
        tax: { mode, ratePercent: text(rate, 4) },
      }

      // Everything at 10^-7 USD, then the formula output at 10^-11 USD.
      const g7 = w * q
      const m7 = fixedMaking ? makingUnits * 100_000n : w * makingUnits
      const c7 = chargeCents.reduce((sum, cents) => sum + cents, 0n) * 100_000n
      const b7 = g7 + m7 + c7
      const p11 = costPlusMethod ? b7 * (10_000n + methodUnits) : g7 * methodUnits * 100n + (m7 + c7) * 10_000n
      const d11 = 10n ** 11n
      const [netN, netD, grossN, grossD] = mode === 'exclusive'
        ? [p11, d11, p11 * (1_000_000n + rate), d11 * 1_000_000n]
        : [p11 * 1_000_000n, d11 * (1_000_000n + rate), p11, d11]
      const net = halfUpCents(netN, netD)
      const gross = halfUpCents(grossN, grossD)
      const warn = netN * 10n ** 7n < b7 * netD

      const result = calculatePrice(value)
      if (net < 1n || gross < 1n) {
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.errors.every((error) => error.code === 'below_minimum_price')).toBe(true)
        seen.add('refused')
        continue
      }
      if (!result.ok) throw new Error(`Case ${iteration} refused: ${JSON.stringify(result.errors)}`)
      expect(amounts(result.value)).toEqual(expected(net, gross - net, gross, warn))
      expect(result.value.taxMinor).toBeGreaterThanOrEqual(0n)
      expect(isSafeMinorAmount(result.value.grossMinor)).toBe(true)
      if (costPlusMethod && mode === 'exclusive') expect(warn).toBe(false)
      seen.add(`${mode}:${warn}`)
    }
    expect([...seen].sort()).toEqual(['exclusive:false', 'exclusive:true', 'inclusive:false', 'inclusive:true', 'refused'])
  })
})
