// Input bounds for engine v2.
//
// Two kinds of limit, kept apart:
// - technical safety limits, the same rule for every store: the representation bound and the scales, from the
//   currency registry's arithmetic rules; the shop-increment ceiling;
// - business maxima, typing-error guards per currency: the USD maxima of engine v1's input contract
//   (`CALCULATED_PRICING_BOUNDS`, unchanged) times a fixed power of ten per currency.
// The headroom factors are constants of this table. They are never recomputed from a rate and never enter a price.
// Raising a maximum later keeps every draft valid; lowering one needs a new engine version.

import { CALCULATED_PRICING_BOUNDS, type DecimalBound } from './calculated-pricing'
import { currencyEntry, type RegistryCurrency } from './currency-registry'

/**
 * The headroom factor per currency: h = h_min × b. EUR 1 and AED 10 (h_min only); DZD 1,000
 * (h_min 100 × business headroom 10, for market-rate profiles and depreciation); USD unchanged.
 */
export const BUSINESS_HEADROOM: Readonly<Record<RegistryCurrency, bigint>> = Object.freeze({
  EUR: 1n,
  USD: 1n,
  AED: 10n,
  DZD: 1_000n,
})

/** Bounds of the inputs expressed in a currency, at that currency's scales. */
export interface CurrencyInputBounds {
  /** Gold quote per net gram, at scale `e + 2`. */
  readonly goldQuotePerGram: DecimalBound
  /** Fixed making, at scale `e`. */
  readonly fixedMaking: DecimalBound
  /** Making per net gram, at scale `e + 2`. */
  readonly perGramMaking: DecimalBound
  /** Each charge, at scale `e`. */
  readonly charge: DecimalBound
}

/** Inputs with no currency: the same bounds as engine v1 for every currency. */
export const UNITLESS_BOUNDS = Object.freeze({
  netWeightGrams: CALCULATED_PRICING_BOUNDS.netWeightGrams,
  markupPercent: CALCULATED_PRICING_BOUNDS.markupPercent,
  multiplier: CALCULATED_PRICING_BOUNDS.multiplier,
  taxRatePercent: CALCULATED_PRICING_BOUNDS.taxRatePercent,
})

/**
 * A USD bound rescaled to `scale` and multiplied by `factor`, exactly: max = usd.max × factor × 10^(scale − usd.scale).
 * For a smaller scale the division must be exact, or the bound would silently move; that is a programming error.
 */
function rescaled(usd: DecimalBound, factor: bigint, scale: number): DecimalBound {
  const shift = scale - usd.scale
  const multiplied = usd.max * factor
  let max: bigint
  if (shift >= 0) max = multiplied * 10n ** BigInt(shift)
  else {
    const divisor = 10n ** BigInt(-shift)
    if (multiplied % divisor !== 0n) throw new RangeError('A business maximum does not fit the currency scale')
    max = multiplied / divisor
  }
  if (usd.min !== 0n) throw new RangeError('Only bounds with a zero minimum are rescaled')
  return Object.freeze({ scale, min: 0n, minInclusive: usd.minInclusive, max })
}

/** The business maxima of one currency, at its registry scales. */
export function inputBoundsFor(currency: RegistryCurrency): CurrencyInputBounds {
  const { amountScale, perGramScale } = currencyEntry(currency).arithmetic
  const factor = BUSINESS_HEADROOM[currency]
  const usd = CALCULATED_PRICING_BOUNDS
  return Object.freeze({
    goldQuotePerGram: rescaled(usd.goldQuoteUsdPerGram, factor, perGramScale),
    fixedMaking: rescaled(usd.fixedMakingUsd, factor, amountScale),
    perGramMaking: rescaled(usd.perGramMakingUsdPerGram, factor, perGramScale),
    charge: rescaled(usd.chargeUsd, factor, amountScale),
  })
}

/** Technical ceiling of a shop increment `k`, in minor units: 10^(e + 4). The default is 1, no increment. */
export function maxIncrementFor(currency: RegistryCurrency): bigint {
  return 10n ** BigInt(currencyEntry(currency).exponent + 4)
}
