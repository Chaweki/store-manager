import { describe, expect, it } from 'vitest'
import { currencyPrecision, isCurrencyCode, minorToDecimal } from './currency'
import { formatMoney } from './money'

describe('currency amounts', () => {
  it.each(['EUR', 'USD', 'AED', 'DZD'] as const)('formats %s using its minor-unit precision', (currency) => {
    expect(currencyPrecision[currency]).toBe(2)
    expect(minorToDecimal(12345, currency)).toBe('123.45')
    expect(formatMoney({ amountMinor: 12345, currency }, 'fr')).toContain('123,45')
  })
  it('preserves the last minor unit at the safe integer limit', () => {
    expect(minorToDecimal(Number.MAX_SAFE_INTEGER, 'EUR')).toBe('90071992547409.91')
    expect(formatMoney({ amountMinor: Number.MAX_SAFE_INTEGER, currency: 'EUR' }, 'fr')).toContain('409,91')
  })
  it('rejects unsafe and unsupported values', () => {
    expect(() => minorToDecimal(Number.MAX_SAFE_INTEGER + 1, 'EUR')).toThrow(RangeError)
    expect(() => minorToDecimal(1.5, 'EUR')).toThrow(RangeError)
    expect(isCurrencyCode('JPY')).toBe(false)
    expect(isCurrencyCode('DZD')).toBe(true)
  })
})
