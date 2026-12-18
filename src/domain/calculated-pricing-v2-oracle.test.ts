// Engine v2 against an independent oracle and against engine v1.
//
// The oracle is plain BigInt integer arithmetic over common denominators. It shares no arithmetic code with
// engine v2 (no exact-rational helper, no rounding function); only the input bounds are read, to generate valid
// inputs. Seeds are fixed, as engine v1's oracle does. Every generated amount and rate is fictional.
import { describe, expect, it } from 'vitest'
import { CHARGE_CATEGORIES, SUPPORTED_KARATS, calculatePrice, type CalculatedPricingInput } from './calculated-pricing'
import { calculatePriceV2, type PricingInputV2 } from './calculated-pricing-v2'
import { REGISTRY_CURRENCY_CODES, type RegistryCurrency } from './currency-registry'
import { inputBoundsFor } from './pricing-bounds-v2'

const MAX_MINOR = 9_007_199_254_740_991n
const CASES = 2_000

function mulberry32(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function generator(seed: number) {
  const random = mulberry32(seed)
  const below = (limit: number) => Math.floor(random() * limit)
  function units(min: bigint, max: bigint, digitRange?: readonly [number, number]): bigint {
    const roll = random()
    if (roll < 0.1) return min
    if (roll < 0.15) return max
    const [low, high] = digitRange ?? [1, max.toString().length]
    const digits = low + below(high - low + 1)
    let value = 0n
    for (let index = 0; index < digits; index += 1) value = value * 10n + BigInt(below(10))
    return value < min ? min : value > max ? max : value
  }
  function text(value: bigint, scale: number): string {
    const digits = value.toString().padStart(scale + 1, '0')
    const fixed = `${digits.slice(0, -scale)}.${digits.slice(-scale)}`
    return random() < 0.5 ? fixed : fixed.replace(/\.?0+$/, '')
  }
  return { random, below, units, text }
}

/** Half-up rounding of n / d for n ≥ 0, d > 0, in plain integers: floor((2n + d) / 2d). */
function halfUp(numerator: bigint, denominator: bigint): bigint {
  return (2n * numerator + denominator) / (2n * denominator)
}

const INCREMENTS = [2n, 5n, 10n, 25n, 50n, 100n, 500n, 1_000n, 10_000n, 100_000n, 1_000_000n] as const

describe('independent oracle, 2,000 seeded cases per registry currency', () => {
  for (const [offset, selling] of REGISTRY_CURRENCY_CODES.entries()) {
    it(`matches exact integer arithmetic selling in ${selling}`, () => {
      const g = generator(20_261_129 + offset)
      const sellingBounds = inputBoundsFor(selling)
      const others = REGISTRY_CURRENCY_CODES.filter((code) => code !== selling)
      const seen = new Set<string>()

      for (let iteration = 0; iteration < CASES; iteration += 1) {
        const karat = SUPPORTED_KARATS[g.below(SUPPORTED_KARATS.length)]
        const isConverted = g.random() < 0.5
        const quoteCurrency: RegistryCurrency = isConverted ? others[g.below(others.length)] : selling
        const w = g.units(1n, 1_000_000n) // 10^-3 g
        const q = g.units(1n, inputBoundsFor(quoteCurrency).goldQuotePerGram.max) // 10^-4 of the quote currency
        // Rates mostly between 0.1 and 1000, sometimes anywhere in (0, 10^9] (10^-10 units).
        const r = isConverted ? (g.random() < 0.7 ? g.units(1n, 10n ** 19n, [9, 14]) : g.units(1n, 10n ** 19n)) : 1n
        const fixedMaking = g.random() < 0.5
        const m = fixedMaking ? g.units(0n, sellingBounds.fixedMaking.max) : g.units(0n, sellingBounds.perGramMaking.max)
        const chargeUnits = Array.from({ length: g.below(5) }, () => g.units(0n, sellingBounds.charge.max))
        const costPlus = g.random() < 0.5
        const methodUnits = costPlus ? g.units(0n, 50_000n) : g.units(1n, 1_000n)
        const mode = g.random() < 0.5 ? 'exclusive' : 'inclusive'
        const t = g.units(0n, 1_000_000n) // 10^-4 %
        const roll = g.random()
        const k = roll < 0.6 ? 1n : roll < 0.9 ? INCREMENTS[g.below(INCREMENTS.length)] : g.units(1n, 1_000_000n)

        const quote = { karat, currency: quoteCurrency, amountPerGram: g.text(q, 4) }
        const input: PricingInputV2 = {
          sellingCurrency: selling,
          karat,
          netWeightGrams: g.text(w, 3),
          gold: isConverted
            ? { mode: 'converted', quote, rate: { base: quoteCurrency, quote: selling, rate: g.text(r, 10) } }
            : { mode: 'direct', quote },
          making: fixedMaking ? { kind: 'fixed', amount: g.text(m, 2) } : { kind: 'per_gram', amountPerGram: g.text(m, 4) },
          charges: chargeUnits.map((units, index) => ({
            category: CHARGE_CATEGORIES[g.below(CHARGE_CATEGORIES.length)],
            identity: { kind: 'invoice_line', supplierId: 'SUP-DEMO', invoiceId: `INV-${iteration}`, lineId: String(index) },
            amount: g.text(units, 2),
          })),
          method: costPlus ? { kind: 'cost_plus', markupPercent: g.text(methodUnits, 2) } : { kind: 'gold_multiplier', multiplier: g.text(methodUnits, 2) },
          tax: { mode, ratePercent: g.text(t, 4) },
          increment: Number(k),
        }

        // Everything over D = 10^7 (direct) or 10^17 (converted: the rate adds 10 decimals).
        const S = isConverted ? 10n ** 10n : 1n
        const D = 10n ** 7n * S
        const G = w * q * r
        const M = fixedMaking ? m * 100_000n * S : w * m * S
        const C = chargeUnits.reduce((sum, units) => sum + units, 0n) * 100_000n * S
        const B = G + M + C
        const P = costPlus ? B * (10_000n + methodUnits) : G * methodUnits * 100n + (M + C) * 10_000n // over D · 10^4
        const [netN, netD, grossN, grossD] = mode === 'exclusive'
          ? [P, D * 10_000n, P * (1_000_000n + t), D * 10n ** 10n]
          : [P * 1_000_000n, D * 10_000n * (1_000_000n + t), P, D * 10_000n]
        let net: bigint
        let gross: bigint
        if (k === 1n) {
          net = halfUp(netN * 100n, netD)
          gross = halfUp(grossN * 100n, grossD)
        } else {
          gross = k * halfUp(grossN * 100n, grossD * k)
          net = halfUp(gross * 1_000_000n, 1_000_000n + t)
        }
        const below = netN * D < B * netD || (k > 1n && net * D < B * 100n)

        const result = calculatePriceV2(input)
        if (gross > MAX_MINOR || gross < 1n || net < 1n) {
          expect(result.ok, `case ${iteration}`).toBe(false)
          if (!result.ok) {
            expect(result.errors.every((error) => error.code === 'unrepresentable_amount' || error.code === 'below_minimum_price')).toBe(true)
            expect(result.errors.some((error) => error.code === 'unrepresentable_amount')).toBe(gross > MAX_MINOR)
          }
          seen.add('refused')
          continue
        }
        if (!result.ok) throw new Error(`${selling} case ${iteration} refused: ${JSON.stringify(result.errors)}`)
        const price = result.value
        expect({ net: price.netMinor, tax: price.taxMinor, gross: price.grossMinor, below: price.belowValuationBasis }, `case ${iteration}`)
          .toEqual({ net, tax: gross - net, gross, below })
        // The snapshot's exact terms agree with the oracle (cross-multiplied, denominators positive).
        expect(price.goldValue.numerator * D).toBe(G * price.goldValue.denominator)
        expect(price.valuationBasis.numerator * D).toBe(B * price.valuationBasis.denominator)
        expect(price.grossMinor % k).toBe(0n)
        seen.add(`${isConverted ? 'converted' : 'direct'}:${k === 1n ? 'k1' : 'kN'}`)
        seen.add(below ? 'below' : 'not-below')
      }
      expect([...seen].sort()).toEqual(['below', 'converted:k1', 'converted:kN', 'direct:k1', 'direct:kN', 'not-below', 'refused'])
    })
  }
})

describe('direct USD with k = 1 equals engine v1, 2,000 seeded cases', () => {
  it('gives the same net, tax, gross and below-basis flag, and refuses the same cases', () => {
    const g = generator(20_261_105_02)
    const seen = new Set<string>()
    for (let iteration = 0; iteration < CASES; iteration += 1) {
      const karat = SUPPORTED_KARATS[g.below(SUPPORTED_KARATS.length)]
      const w = g.text(g.units(1n, 1_000_000n), 3)
      const q = g.text(g.units(1n, 1_000_000_000n), 4)
      const fixedMaking = g.random() < 0.5
      const making = fixedMaking ? g.text(g.units(0n, 100_000_000n), 2) : g.text(g.units(0n, 100_000_000n), 4)
      const charges = Array.from({ length: g.below(5) }, (_, index) => ({
        category: CHARGE_CATEGORIES[g.below(CHARGE_CATEGORIES.length)],
        identity: { kind: 'invoice_line' as const, supplierId: 'SUP-DEMO', invoiceId: `INV-${iteration}`, lineId: String(index) },
        amount: g.text(g.units(0n, 100_000_000n), 2),
      }))
      const costPlus = g.random() < 0.5
      const method = costPlus
        ? { kind: 'cost_plus' as const, markupPercent: g.text(g.units(0n, 50_000n), 2) }
        : { kind: 'gold_multiplier' as const, multiplier: g.text(g.units(1n, 1_000n), 2) }
      const tax = { mode: g.random() < 0.5 ? 'exclusive' as const : 'inclusive' as const, ratePercent: g.text(g.units(0n, 1_000_000n), 4) }

      const v1Input: CalculatedPricingInput = {
        pricingCurrency: 'USD',
        karat,
        netWeightGrams: w,
        goldQuote: { karat, currency: 'USD', usdPerGram: q },
        making: fixedMaking ? { kind: 'fixed', amountUsd: making } : { kind: 'per_gram', usdPerGram: making },
        charges: charges.map(({ amount, ...charge }) => ({ ...charge, amountUsd: amount })),
        method,
        tax,
      }
      const v2Input: PricingInputV2 = {
        sellingCurrency: 'USD',
        karat,
        netWeightGrams: w,
        gold: { mode: 'direct', quote: { karat, currency: 'USD', amountPerGram: q } },
        making: fixedMaking ? { kind: 'fixed', amount: making } : { kind: 'per_gram', amountPerGram: making },
        charges,
        method,
        tax,
      }

      const v1 = calculatePrice(v1Input)
      const v2 = calculatePriceV2(v2Input)
      expect(v2.ok, `case ${iteration}`).toBe(v1.ok)
      if (!v1.ok || !v2.ok) {
        if (!v1.ok && !v2.ok) expect(v2.errors.map((error) => error.code)).toEqual(v1.errors.map((error) => error.code))
        seen.add('refused')
        continue
      }
      expect({ net: v2.value.netMinor, tax: v2.value.taxMinor, gross: v2.value.grossMinor, below: v2.value.belowValuationBasis }, `case ${iteration}`)
        .toEqual({ net: v1.value.netMinor, tax: v1.value.taxMinor, gross: v1.value.grossMinor, below: v1.value.belowValuationBasis })
      expect(v2.value.exactGross).toEqual(v1.value.exactGross)
      expect(v2.value.valuationBasis).toEqual(v1.value.valuationBasis)
      // The same canonical decimals, under engine v2's currency-neutral names.
      expect(v2.value.input.netWeightGrams).toBe(v1.value.input.netWeightGrams)
      expect(v2.value.input.gold.quote.amountPerGram).toBe(v1.value.input.goldQuote.usdPerGram)
      expect(v2.value.input.method).toEqual(v1.value.input.method)
      expect(v2.value.input.tax).toEqual(v1.value.input.tax)
      seen.add(v1.value.belowValuationBasis ? 'below' : 'not-below')
    }
    expect([...seen].sort()).toEqual(['below', 'not-below', 'refused'])
  })
})
