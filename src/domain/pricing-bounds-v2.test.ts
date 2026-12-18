// Engine v2 bounds: USD unchanged, business maxima per currency, technical limits.
import { describe, expect, it } from 'vitest'
import { CALCULATED_PRICING_BOUNDS } from './calculated-pricing'
import { REGISTRY_CURRENCY_CODES, REGISTRY_MAX_MINOR_AMOUNT, type RegistryCurrency } from './currency-registry'
import { formatScaled } from './exact-rational'
import { BUSINESS_HEADROOM, UNITLESS_BOUNDS, inputBoundsFor, maxIncrementFor } from './pricing-bounds-v2'

describe('USD bounds unchanged', () => {
  it('equal engine v1’s CALCULATED_PRICING_BOUNDS exactly', () => {
    const usd = inputBoundsFor('USD')
    expect(usd.goldQuotePerGram).toEqual(CALCULATED_PRICING_BOUNDS.goldQuoteUsdPerGram)
    expect(usd.fixedMaking).toEqual(CALCULATED_PRICING_BOUNDS.fixedMakingUsd)
    expect(usd.perGramMaking).toEqual(CALCULATED_PRICING_BOUNDS.perGramMakingUsdPerGram)
    expect(usd.charge).toEqual(CALCULATED_PRICING_BOUNDS.chargeUsd)
  })

  it('keep the unitless bounds of engine v1 for every currency', () => {
    expect(UNITLESS_BOUNDS).toEqual({
      netWeightGrams: CALCULATED_PRICING_BOUNDS.netWeightGrams,
      markupPercent: CALCULATED_PRICING_BOUNDS.markupPercent,
      multiplier: CALCULATED_PRICING_BOUNDS.multiplier,
      taxRatePercent: CALCULATED_PRICING_BOUNDS.taxRatePercent,
    })
  })
})

describe('the business maxima per currency', () => {
  it('apply the headroom factors EUR ×1, USD ×1, AED ×10, DZD ×1,000', () => {
    expect(BUSINESS_HEADROOM).toEqual({ EUR: 1n, USD: 1n, AED: 10n, DZD: 1_000n })
    expect(Object.isFrozen(BUSINESS_HEADROOM)).toBe(true)
  })

  it('match the package table, in each currency’s units', () => {
    const table = Object.fromEntries(REGISTRY_CURRENCY_CODES.map((currency) => {
      const bounds = inputBoundsFor(currency)
      return [currency, {
        goldQuotePerGram: formatScaled(bounds.goldQuotePerGram.max, bounds.goldQuotePerGram.scale),
        fixedMaking: formatScaled(bounds.fixedMaking.max, bounds.fixedMaking.scale),
        perGramMaking: formatScaled(bounds.perGramMaking.max, bounds.perGramMaking.scale),
        charge: formatScaled(bounds.charge.max, bounds.charge.scale),
      }]
    }))
    expect(table).toEqual({
      EUR: { goldQuotePerGram: '100000.0000', fixedMaking: '1000000.00', perGramMaking: '10000.0000', charge: '1000000.00' },
      USD: { goldQuotePerGram: '100000.0000', fixedMaking: '1000000.00', perGramMaking: '10000.0000', charge: '1000000.00' },
      AED: { goldQuotePerGram: '1000000.0000', fixedMaking: '10000000.00', perGramMaking: '100000.0000', charge: '10000000.00' },
      DZD: { goldQuotePerGram: '100000000.0000', fixedMaking: '1000000000.00', perGramMaking: '10000000.0000', charge: '1000000000.00' },
    })
  })

  it('keep the minimums of engine v1: a quote above 0, making and charges from 0', () => {
    for (const currency of REGISTRY_CURRENCY_CODES) {
      const bounds = inputBoundsFor(currency)
      expect(bounds.goldQuotePerGram).toMatchObject({ min: 0n, minInclusive: false })
      for (const bound of [bounds.fixedMaking, bounds.perGramMaking, bounds.charge]) expect(bound).toMatchObject({ min: 0n, minInclusive: true })
    }
  })
})

describe('technical limits', () => {
  // Worst-case gross, computed here independently of the engine, in minor units at exponent 2: every input at
  // its maximum, one charge, a 100 % tax, and the larger of gold multiplier 10.00 and cost plus 500 %.
  function worstCaseGrossMinor(currency: RegistryCurrency, charges: bigint): bigint {
    const bounds = inputBoundsFor(currency)
    const weight = 1_000n // g, at most (0, 1000.000]
    const gold = weight * bounds.goldQuotePerGram.max / 10_000n // major units: the quote is at scale 4
    const making = [bounds.fixedMaking.max / 100n, weight * bounds.perGramMaking.max / 10_000n].reduce((a, b) => (a > b ? a : b))
    const chargeTotal = charges * (bounds.charge.max / 100n)
    const multiplier = 10n * gold + making + chargeTotal
    const costPlus = 6n * (gold + making + chargeTotal)
    const formula = multiplier > costPlus ? multiplier : costPlus
    return 2n * formula * 100n
  }

  it('keep the worst-case gross with one charge below 2^53 − 1 in every currency', () => {
    const worst = Object.fromEntries(REGISTRY_CURRENCY_CODES.map((currency) => [currency, worstCaseGrossMinor(currency, 1n)]))
    expect(worst).toEqual({ EUR: 202_200_000_000n, USD: 202_200_000_000n, AED: 2_022_000_000_000n, DZD: 202_200_000_000_000n })
    for (const value of Object.values(worst)) expect(value < REGISTRY_MAX_MINOR_AMOUNT).toBe(true)
  })

  it('leave the representation bound reachable only through many charges at their maximum (the package figures)', () => {
    // Under cost plus 500 % and a 100 % tax: the smallest number of maximal charges that exceeds 2^53 − 1.
    function chargesToExceed(currency: RegistryCurrency): bigint {
      const bounds = inputBoundsFor(currency)
      const gold = 1_000n * bounds.goldQuotePerGram.max / 10_000n
      const making = 1_000n * bounds.perGramMaking.max / 10_000n
      const charge = bounds.charge.max / 100n
      return (REGISTRY_MAX_MINOR_AMOUNT / 1_200n - gold - making) / charge + 1n
    }
    expect(Object.fromEntries(REGISTRY_CURRENCY_CODES.map((currency) => [currency, chargesToExceed(currency)]))).toEqual({
      EUR: 7_505_890n, USD: 7_505_890n, AED: 750_490n, DZD: 7_396n,
    })
    expect(worstCaseGrossMinor('DZD', 7_396n) > REGISTRY_MAX_MINOR_AMOUNT).toBe(true)
    expect(worstCaseGrossMinor('DZD', 7_395n) <= REGISTRY_MAX_MINOR_AMOUNT).toBe(true)
  })

  it('cap a shop increment at 10^(e + 4) minor units', () => {
    for (const currency of REGISTRY_CURRENCY_CODES) expect(maxIncrementFor(currency)).toBe(1_000_000n)
  })
})
