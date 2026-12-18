// `formatMoney` and the Manager's `formatPrice` take their exponent (and, for `formatMoney`, the per-locale display)
// from the currency registry, and print exactly what they printed before they read the registry.
//
// The two functions below are the implementations from before the registry, copied verbatim (then
// src/domain/money.ts lines 4-23 and src/components/manager/product-list-format.ts lines 16-23), renamed only. They
// are the references: the new functions must equal them byte for byte on fixed edge amounts and on 2,000 seeded
// amounts per currency, in every locale.
import { describe, expect, it } from 'vitest'

import { formatPrice } from '@/components/manager/product-list-format'

import { currencyPrecision, isCurrencyCode, minorToDecimal } from './currency'
import { currencyEntry, REGISTRY_CURRENCY_CODES } from './currency-registry'
import { formatMoney } from './money'
import { LOCALES, type Locale, type Money } from './types'

// ---- pre-registry reference: src/domain/money.ts (verbatim) ----
const formats: Record<Locale, { tag: string; currencyDisplay: 'symbol' | 'name' }> = {
  fr: { tag: 'fr-FR', currencyDisplay: 'symbol' },
  en: { tag: 'en-GB', currencyDisplay: 'symbol' },
  ar: { tag: 'ar-u-nu-latn', currencyDisplay: 'name' },
}

function referenceFormatMoney(money: Money, locale: Locale): string {
  const { tag, currencyDisplay } = formats[locale]
  const digits = currencyPrecision[money.currency]
  const scale = 10 ** digits
  const whole = money.amountMinor % scale === 0
  const formatter = new Intl.NumberFormat(tag, {
    style: 'currency', currency: money.currency, currencyDisplay,
    minimumFractionDigits: whole ? 0 : digits,
    maximumFractionDigits: whole ? 0 : digits,
  })
  // ECMA-402 accepts exact decimal strings; the ES2022 TypeScript library omits that overload.
  const format = formatter.format as (value: number | `${number}`) => string
  return format(minorToDecimal(money.amountMinor, money.currency)).replace(/ /g, ' ')
}

// ---- pre-registry reference: src/components/manager/product-list-format.ts formatPrice (verbatim) ----
/** Format the stored currency without conversion, retaining exact minor units. */
function referenceFormatPrice(priceMinor: number | null | undefined, currency: string | null | undefined): string | null {
  if (typeof priceMinor !== 'number' || !Number.isSafeInteger(priceMinor) || !isCurrencyCode(currency)) return null
  const digits = currencyPrecision[currency]
  const formatter = new Intl.NumberFormat('fr-FR', { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits })
  const format = formatter.format as (value: number | `${number}`) => string
  return format(minorToDecimal(priceMinor, currency))
}
// ---- end of the references ----

/** Unicode bidi controls: ALM, LRM, RLM, the embeddings and overrides, the isolates (none may appear in any output). */
const BIDI_CONTROL = /[؜‎‏‪-‮⁦-⁩]/

const EDGE_AMOUNTS = [1, 99, 100, 290_000, Number.MAX_SAFE_INTEGER] as const
const SEEDED_PER_CURRENCY = 2_000

/** Deterministic seeded amounts in [1, 2^53 − 1]: a uniform digit count, then digits; every fourth one whole. */
function seededAmounts(seed: number, count: number, exponent: number): number[] {
  let state = BigInt(seed)
  const next = () => {
    state = (state * 6364136223846793005n + 1442695040888963407n) & 0xffff_ffff_ffff_ffffn
    return state >> 11n
  }
  const max = BigInt(Number.MAX_SAFE_INTEGER)
  const amounts: number[] = []
  while (amounts.length < count) {
    const digits = Number(next() % 16n) + 1
    let value = next() % 10n ** BigInt(digits)
    if (amounts.length % 4 === 3) value -= value % 10n ** BigInt(exponent)
    if (value < 1n || value > max) continue
    amounts.push(Number(value))
  }
  return amounts
}

describe('formatMoney and formatPrice read the registry and print what they printed before it', () => {
  it('the registry and the store-currency list agree on the exponents (the registry test keeps them equal)', () => {
    for (const code of REGISTRY_CURRENCY_CODES) expect(currencyEntry(code).exponent, code).toBe(currencyPrecision[code])
  })

  it('equals the references on the fixed edge amounts, for every registry currency and locale', () => {
    for (const currency of REGISTRY_CURRENCY_CODES) {
      for (const amountMinor of EDGE_AMOUNTS) {
        for (const locale of LOCALES) {
          expect(formatMoney({ amountMinor, currency }, locale), `${currency} ${amountMinor} ${locale}`).toBe(referenceFormatMoney({ amountMinor, currency }, locale))
        }
        expect(formatPrice(amountMinor, currency), `${currency} ${amountMinor}`).toBe(referenceFormatPrice(amountMinor, currency))
      }
    }
  })

  it(`equals the references on ${SEEDED_PER_CURRENCY} seeded amounts per currency, in every locale`, () => {
    let compared = 0
    REGISTRY_CURRENCY_CODES.forEach((currency, index) => {
      const amounts = seededAmounts(20261129 + index, SEEDED_PER_CURRENCY, currencyEntry(currency).exponent)
      // Short digit counts repeat (there are only nine one-digit amounts); the generator must not be degenerate.
      expect(new Set(amounts).size, currency).toBeGreaterThan(SEEDED_PER_CURRENCY * 0.8)
      expect(amounts.some((amount) => amount % 100 === 0), `${currency} whole amounts`).toBe(true)
      expect(amounts.some((amount) => amount > 2 ** 52), `${currency} amounts near the bound`).toBe(true)
      for (const amountMinor of amounts) {
        for (const locale of LOCALES) {
          const actual = formatMoney({ amountMinor, currency }, locale)
          const expected = referenceFormatMoney({ amountMinor, currency }, locale)
          if (actual !== expected) expect(actual, `${currency} ${amountMinor} ${locale}`).toBe(expected)
          compared += 1
        }
        const price = formatPrice(amountMinor, currency)
        if (price !== referenceFormatPrice(amountMinor, currency)) expect(price, `${currency} ${amountMinor}`).toBe(referenceFormatPrice(amountMinor, currency))
        compared += 1
      }
    })
    expect(compared).toBe(REGISTRY_CURRENCY_CODES.length * SEEDED_PER_CURRENCY * (LOCALES.length + 1))
  }, 60_000)

  it('keeps the pre-registry results outside the stored range: zero, negative, unsafe and invalid inputs', () => {
    for (const currency of REGISTRY_CURRENCY_CODES) {
      for (const amountMinor of [0, -0, -1, -290_000, -Number.MAX_SAFE_INTEGER]) {
        for (const locale of LOCALES) expect(formatMoney({ amountMinor, currency }, locale), `${currency} ${amountMinor} ${locale}`).toBe(referenceFormatMoney({ amountMinor, currency }, locale))
        expect(formatPrice(amountMinor, currency), `${currency} ${amountMinor}`).toBe(referenceFormatPrice(amountMinor, currency))
      }
      for (const amountMinor of [1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
        for (const locale of LOCALES) {
          expect(() => referenceFormatMoney({ amountMinor, currency }, locale)).toThrow(new RangeError('Money amount must be a safe integer'))
          expect(() => formatMoney({ amountMinor, currency }, locale)).toThrow(new RangeError('Money amount must be a safe integer'))
        }
        expect(formatPrice(amountMinor, currency)).toBeNull()
        expect(referenceFormatPrice(amountMinor, currency)).toBeNull()
      }
    }
    for (const [amount, currency] of [[null, 'EUR'], [undefined, 'EUR'], [1000, null], [1000, undefined], [1000, 'JPY'], [1000, 'eur'], [1000, '']] as const) {
      expect(formatPrice(amount, currency), `${amount} ${currency}`).toBe(referenceFormatPrice(amount, currency))
      expect(formatPrice(amount, currency)).toBeNull()
    }
  })

  it('keeps the pinned texts', () => {
    expect(formatMoney({ amountMinor: 290_000, currency: 'EUR' }, 'fr')).toBe('2 900 €')
    expect(formatMoney({ amountMinor: 290_000, currency: 'EUR' }, 'en')).toBe('€2,900')
    expect(formatMoney({ amountMinor: 290_000, currency: 'EUR' }, 'ar')).toBe('2,900 يورو')
    expect(formatMoney({ amountMinor: 50_805, currency: 'USD' }, 'fr')).toBe('508,05 $US')
    expect(formatPrice(290_000, 'EUR')).toBe('2 900,00 €')
  })

  it('emits no bidi control character, in any locale', () => {
    for (const currency of REGISTRY_CURRENCY_CODES) {
      for (const amountMinor of [...EDGE_AMOUNTS, ...seededAmounts(7 + currency.length, 200, 2)]) {
        for (const locale of LOCALES) expect(formatMoney({ amountMinor, currency }, locale), `${currency} ${amountMinor} ${locale}`).not.toMatch(BIDI_CONTROL)
        expect(formatPrice(amountMinor, currency)).not.toMatch(BIDI_CONTROL)
      }
    }
  })
})
