// Per-gram and exchange-rate texts; Latin digits in Arabic; no bidi control character in any output. No Arabic
// sentence is added: Arabic shows Latin digits and the currency name of the locale data, which equals the registry's
// « non relu » name in the forms used here (see the last block).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { formatUsdPerGram } from '@/components/manager/gold-quote-view'

import { currencyEntry, REGISTRY_CURRENCY_CODES, type RegistryCurrency } from './currency-registry'
import { RATE_MAX_UNITS, RATE_SCALE, rateText } from './exchange-rate'
import { formatAmountPerGram, formatExchangeRate, RATE_MIN_DISPLAY_DECIMALS } from './pricing-text'
import { LOCALES, type Locale } from './types'

const NBSP = ' '
const BIDI_CONTROL = /[؜‎‏‪-‮⁦-⁩]/
const NON_LATIN_DIGIT = /[٠-٩۰-۹]/

const PER_GRAM: Readonly<Record<Locale, Readonly<Record<RegistryCurrency, string>>>> = {
  fr: { EUR: `61,2500${NBSP}€`, USD: `61,2500${NBSP}$US`, AED: `61,2500${NBSP}AED`, DZD: `61,2500${NBSP}DZD` },
  en: { EUR: '€61.2500', USD: 'US$61.2500', AED: `AED${NBSP}61.2500`, DZD: `DZD${NBSP}61.2500` },
  ar: { EUR: '61.2500 يورو', USD: '61.2500 دولار أمريكي', AED: '61.2500 درهم إماراتي', DZD: '61.2500 دينار جزائري' },
}

/** Deterministic canonical rates (10 decimals) across (0, 10^9]; every fifth one ends in 1 to 10 zeros. */
function seededRates(seed: number, count: number): string[] {
  let state = BigInt(seed)
  const next = () => {
    state = (state * 6364136223846793005n + 1442695040888963407n) & 0xffff_ffff_ffff_ffffn
    return state >> 11n
  }
  const rates: string[] = []
  while (rates.length < count) {
    const digits = Number(next() % 19n) + 1
    let units = next() % 10n ** BigInt(digits)
    if (rates.length % 5 === 4) units -= units % 10n ** (next() % 10n + 1n)
    if (units > 0n && units <= RATE_MAX_UNITS) rates.push(rateText(units))
  }
  return rates
}

/** The value a rate text must show: the canonical decimal, zeros after the fourth decimal dropped. */
function expectedRateDigits(canonical: string): string {
  const [whole, fraction] = canonical.split('.')
  return `${whole}.${fraction.replace(/0+$/, '').padEnd(RATE_MIN_DISPLAY_DECIMALS, '0')}`
}

/** Back from a displayed number to plain digits: fr groups with NBSP and uses a comma; en and ar group with commas. */
function displayedDigits(text: string, locale: Locale): string {
  return locale === 'fr' ? text.split(NBSP).join('').replace(',', '.') : text.split(',').join('')
}

describe('formatAmountPerGram (exactly e + 2 decimals)', () => {
  it('prints every registry currency in fr, en and ar', () => {
    for (const locale of LOCALES) {
      for (const currency of REGISTRY_CURRENCY_CODES) expect(formatAmountPerGram('61.2500', currency, locale), `${currency} ${locale}`).toBe(PER_GRAM[locale][currency])
    }
  })

  it('keeps every decimal of the scale, trailing zeros included, and groups thousands', () => {
    expect(formatAmountPerGram('61.2', 'USD', 'fr')).toBe(`61,2000${NBSP}$US`)
    expect(formatAmountPerGram('61', 'EUR', 'en')).toBe('€61.0000')
    expect(formatAmountPerGram('0.0001', 'EUR', 'fr')).toBe(`0,0001${NBSP}€`)
    expect(formatAmountPerGram('12345.6789', 'EUR', 'fr')).toBe(`12${NBSP}345,6789${NBSP}€`)
    expect(formatAmountPerGram('12345.6789', 'DZD', 'en')).toBe(`DZD${NBSP}12,345.6789`)
    expect(formatAmountPerGram('12345.6789', 'AED', 'ar')).toBe('12,345.6789 درهم إماراتي')
  })

  it('is exact on long amounts (no binary rounding)', () => {
    expect(formatAmountPerGram('9007199254740993.0001', 'EUR', 'fr')).toBe(`9${NBSP}007${NBSP}199${NBSP}254${NBSP}740${NBSP}993,0001${NBSP}€`)
    expect(formatAmountPerGram('123456789012345678901234567890.1234', 'USD', 'en')).toBe('US$123,456,789,012,345,678,901,234,567,890.1234')
  })

  it('equals the gold-rate page of today in French for USD (formatUsdPerGram, engine v1, unchanged)', () => {
    for (const stored of ['61.2500', '0.0001', '1234.5000', '99999.9999', '75.0000', '1000000.0000']) {
      expect(formatAmountPerGram(stored, 'USD', 'fr'), stored).toBe(formatUsdPerGram(stored))
    }
  })

  it('refuses a non-canonical text, a binary number, an excess scale, an unsupported currency or locale', () => {
    for (const text of ['61.25001', '61,2500', ' 61.25', '61.25 ', '-61.25', '+61.25', '6.1e1', '061.25', '61.', '.25', '', '1 000.00']) {
      expect(() => formatAmountPerGram(text, 'USD', 'fr'), JSON.stringify(text)).toThrow(RangeError)
    }
    expect(() => formatAmountPerGram(61.25 as unknown as string, 'USD', 'fr')).toThrow(RangeError)
    expect(() => formatAmountPerGram('61.25', 'JPY' as RegistryCurrency, 'fr')).toThrow(RangeError)
    expect(() => formatAmountPerGram('61.25', 'USD', 'de' as Locale)).toThrow(RangeError)
    expect(() => formatAmountPerGram('61.25', 'USD', 'toString' as Locale)).toThrow(RangeError)
  })
})

describe('formatExchangeRate (« 1 base = rate quote », ISO codes, at least 4 decimals)', () => {
  it('prints the stored value with the locale separators', () => {
    expect(formatExchangeRate('1.0850000000', 'EUR', 'DZD', 'fr')).toBe(`1${NBSP}EUR = 1,0850${NBSP}DZD`)
    expect(formatExchangeRate('1.0850000000', 'EUR', 'DZD', 'en')).toBe(`1${NBSP}EUR = 1.0850${NBSP}DZD`)
    expect(formatExchangeRate('1.0850000000', 'EUR', 'DZD', 'ar')).toBe(`1${NBSP}EUR = 1.0850${NBSP}DZD`)
    expect(formatExchangeRate('146.2345678900', 'USD', 'DZD', 'fr')).toBe(`1${NBSP}USD = 146,23456789${NBSP}DZD`)
    expect(formatExchangeRate('1300.5', 'EUR', 'DZD', 'fr')).toBe(`1${NBSP}EUR = 1${NBSP}300,5000${NBSP}DZD`)
    expect(formatExchangeRate('1300.5', 'EUR', 'DZD', 'en')).toBe(`1${NBSP}EUR = 1,300.5000${NBSP}DZD`)
    expect(formatExchangeRate('1300.5', 'EUR', 'DZD', 'ar')).toBe(`1${NBSP}EUR = 1,300.5000${NBSP}DZD`)
    expect(formatExchangeRate('3.6725', 'USD', 'AED', 'en')).toBe(`1${NBSP}USD = 3.6725${NBSP}AED`)
    expect(formatExchangeRate('0.0000000001', 'AED', 'EUR', 'fr')).toBe(`1${NBSP}AED = 0,0000000001${NBSP}EUR`)
    expect(formatExchangeRate('1000000000', 'DZD', 'USD', 'fr')).toBe(`1${NBSP}DZD = 1${NBSP}000${NBSP}000${NBSP}000,0000${NBSP}USD`)
  })

  it('shows the exact value of 2,000 seeded rates in every locale: zeros dropped after the fourth decimal only', () => {
    const rates = seededRates(20261129, 2_000)
    expect(rates.filter((rate) => rate.endsWith('000000')).length).toBeGreaterThan(50)
    expect(rates.filter((rate) => /\.\d{4}[1-9]/.test(rate)).length).toBeGreaterThan(500)
    expect(rates.some((rate) => rate.startsWith('0.'))).toBe(true)
    for (const rate of rates) {
      const expected = expectedRateDigits(rate)
      for (const locale of LOCALES) {
        const text = formatExchangeRate(rate, 'EUR', 'DZD', locale)
        const match = new RegExp(`^1${NBSP}EUR = (.+)${NBSP}DZD$`).exec(text)
        if (!match || displayedDigits(match[1], locale) !== expected) expect(text, `${rate} ${locale}`).toBe(`… ${expected} …`)
      }
    }
  })

  it('refuses an invalid pair or a rate that is not canonical or out of range', () => {
    expect(() => formatExchangeRate('1.0850000000', 'EUR', 'EUR', 'fr')).toThrow(RangeError)
    expect(() => formatExchangeRate('1.0850000000', 'JPY' as RegistryCurrency, 'EUR', 'fr')).toThrow(RangeError)
    expect(() => formatExchangeRate('1.0850000000', 'EUR', 'JPY' as RegistryCurrency, 'fr')).toThrow(RangeError)
    expect(() => formatExchangeRate('1.0850000000', 'EUR', 'DZD', 'de' as Locale)).toThrow(RangeError)
    for (const text of ['0', '0.0000000000', '1000000000.0000000001', '1.12345678901', '1,0850', ' 1.0850', '-1.0850', '1e3', '01.0850', '']) {
      expect(() => formatExchangeRate(text, 'EUR', 'DZD', 'fr'), JSON.stringify(text)).toThrow(RangeError)
    }
    expect(() => formatExchangeRate(1.085 as unknown as string, 'EUR', 'DZD', 'fr')).toThrow(RangeError)
    expect(RATE_SCALE).toBe(10)
  })
})

describe('plain texts: Latin digits, no bidi control, no Arabic sentence', () => {
  const outputs = (): { label: string; text: string }[] => {
    const all: { label: string; text: string }[] = []
    for (const locale of LOCALES) {
      for (const currency of REGISTRY_CURRENCY_CODES) {
        for (const amount of ['0', '0.0001', '1', '2', '3', '11', '61.2500', '12345.6789', '9007199254740991.0000']) all.push({ label: `${currency} ${amount} ${locale}`, text: formatAmountPerGram(amount, currency, locale) })
        for (const quote of REGISTRY_CURRENCY_CODES) {
          if (quote !== currency) for (const rate of ['1.0850000000', '146.2345678900', '1000000000']) all.push({ label: `${currency}/${quote} ${rate} ${locale}`, text: formatExchangeRate(rate, currency, quote, locale) })
        }
      }
    }
    return all
  }

  it('prints Latin digits only and no bidi control character', () => {
    for (const { label, text } of outputs()) {
      expect(text, label).not.toMatch(BIDI_CONTROL)
      expect(text, label).not.toMatch(NON_LATIN_DIGIT)
    }
  })

  it('in Arabic, adds nothing but Latin digits, separators and the currency name (the registry’s, for these amounts)', () => {
    for (const currency of REGISTRY_CURRENCY_CODES) {
      const name = currencyEntry(currency).names.ar
      expect(formatAmountPerGram('61.2500', currency, 'ar')).toBe(`61.2500 ${name}`)
      expect(formatAmountPerGram('12345.6789', currency, 'ar')).toBe(`12,345.6789 ${name}`)
    }
    // Rates carry no currency name, in any locale: the ISO codes only.
    for (const locale of LOCALES) expect(formatExchangeRate('1.0850000000', 'EUR', 'DZD', locale)).toMatch(/^[0-9A-Z.,=  ]+$/)
  })

  it('names no currency code, scale or locale tag in its own source (the registry is the only source)', () => {
    const source = readFileSync(join(__dirname, 'pricing-text.ts'), 'utf8')
    expect(source.match(/(['"`])[A-Z]{3}\1/g) ?? []).toEqual([])
    expect(source).not.toMatch(/['"`](fr-FR|en-GB|ar-u-nu-latn)['"`]/)
    expect(source).not.toMatch(/(minimum|maximum)FractionDigits: [0-9]/)
  })
})
