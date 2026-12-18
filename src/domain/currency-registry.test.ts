// The currency registry (its SQL side, every database list of currencies, is multi-currency-sql-lists.test.ts).
import { describe, expect, it } from 'vitest'
import { currencyPrecision } from './currency'
import {
  REGISTRY_CURRENCY_CODES,
  REGISTRY_MAX_MINOR_AMOUNT,
  REGISTRY_ROUNDING_MODE,
  currencyEntry,
  isRegistryCurrency,
  registryEntries,
  type RegistryCurrency,
} from './currency-registry'

describe('currency registry', () => {
  it('pins every entry: code, exponent and arithmetic rules', () => {
    const pinned = registryEntries().map((entry) => ({
      code: entry.code,
      exponent: entry.exponent,
      arithmetic: entry.arithmetic,
    }))
    const rules = { rounding: 'half-up', amountScale: 2, perGramScale: 4, maxMinorAmount: 9_007_199_254_740_991n }
    expect(pinned).toEqual([
      { code: 'EUR', exponent: 2, arithmetic: rules },
      { code: 'USD', exponent: 2, arithmetic: rules },
      { code: 'AED', exponent: 2, arithmetic: rules },
      { code: 'DZD', exponent: 2, arithmetic: rules },
    ])
    expect(REGISTRY_ROUNDING_MODE).toBe('half-up')
    expect(REGISTRY_MAX_MINOR_AMOUNT).toBe(BigInt(Number.MAX_SAFE_INTEGER))
  })

  it('pins the names in French, Arabic and English', () => {
    expect(Object.fromEntries(registryEntries().map((entry) => [entry.code, entry.names]))).toEqual({
      EUR: { fr: 'Euro', ar: 'يورو', en: 'Euro' },
      USD: { fr: 'Dollar américain', ar: 'دولار أمريكي', en: 'US dollar' },
      AED: { fr: 'Dirham des Émirats arabes unis', ar: 'درهم إماراتي', en: 'UAE dirham' },
      DZD: { fr: 'Dinar algérien', ar: 'دينار جزائري', en: 'Algerian dinar' },
    })
  })

  it('carries the formatting metadata formatMoney uses today', () => {
    for (const entry of registryEntries()) {
      expect(entry.display).toEqual({
        fr: { tag: 'fr-FR', currencyDisplay: 'symbol' },
        en: { tag: 'en-GB', currencyDisplay: 'symbol' },
        ar: { tag: 'ar-u-nu-latn', currencyDisplay: 'name' },
      })
    }
  })

  it('has the same codes and exponents as the store currency list (currency.ts)', () => {
    const fromRegistry = Object.fromEntries(registryEntries().map((entry) => [entry.code, entry.exponent]))
    expect(fromRegistry).toEqual({ ...currencyPrecision })
    expect([...REGISTRY_CURRENCY_CODES].sort()).toEqual(Object.keys(currencyPrecision).sort())
  })

  it('holds no shop increment, country or market field', () => {
    for (const entry of registryEntries()) {
      expect(Object.keys(entry).sort()).toEqual(['arithmetic', 'code', 'display', 'exponent', 'names'])
      expect(Object.keys(entry.arithmetic).sort()).toEqual(['amountScale', 'maxMinorAmount', 'perGramScale', 'rounding'])
    }
  })

  it('is frozen', () => {
    expect(Object.isFrozen(REGISTRY_CURRENCY_CODES)).toBe(true)
    for (const entry of registryEntries()) {
      expect(Object.isFrozen(entry)).toBe(true)
      expect(Object.isFrozen(entry.names)).toBe(true)
      expect(Object.isFrozen(entry.arithmetic)).toBe(true)
      expect(Object.isFrozen(entry.display)).toBe(true)
    }
    expect(() => {
      ;(currencyEntry('USD') as { exponent: number }).exponent = 3
    }).toThrow(TypeError)
    expect(currencyEntry('USD').exponent).toBe(2)
  })

  it('recognizes only registry codes', () => {
    for (const code of REGISTRY_CURRENCY_CODES) expect(isRegistryCurrency(code)).toBe(true)
    for (const value of ['usd', 'GBP', 'JPY', '', ' USD', 'USD ', 840, null, undefined, {}]) expect(isRegistryCurrency(value)).toBe(false)
    expect(() => currencyEntry('GBP' as RegistryCurrency)).toThrow(RangeError)
  })
})
