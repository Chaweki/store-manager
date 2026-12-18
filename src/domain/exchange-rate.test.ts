// The strict rate parser: rate form, canonical input, the typed form, and pairs without inverse or cross rate.
import { describe, expect, it } from 'vitest'
import * as rateModule from './exchange-rate'
import {
  RATE_DIRECTION,
  RATE_MAX_UNITS,
  RATE_SCALE,
  checkRatePair,
  parseRate,
  rateText,
  readOwnerRate,
} from './exchange-rate'

describe('rate form', () => {
  it('is « 1 reference = r selling » at a fixed scale of 10, in (0, 10^9]', () => {
    expect(RATE_DIRECTION).toBe('reference_to_selling')
    expect(RATE_SCALE).toBe(10)
    expect(RATE_MAX_UNITS).toBe(10n ** 19n)
    expect(rateText(RATE_MAX_UNITS)).toBe('1000000000.0000000000')
  })
})

describe('parseRate, canonical input', () => {
  it('accepts canonical decimals and pads them to 10 decimals', () => {
    expect(parseRate('1')).toEqual({ ok: true, units: 10_000_000_000n, canonical: '1.0000000000' })
    expect(parseRate('0.0075120000')).toEqual({ ok: true, units: 75_120_000n, canonical: '0.0075120000' })
    expect(parseRate('0.0000000001')).toEqual({ ok: true, units: 1n, canonical: '0.0000000001' })
    expect(parseRate('1000000000')).toEqual({ ok: true, units: RATE_MAX_UNITS, canonical: '1000000000.0000000000' })
    expect(parseRate('3.6725')).toEqual({ ok: true, units: 36_725_000_000n, canonical: '3.6725000000' })
  })

  it('refuses zero and anything above 10^9', () => {
    expect(parseRate('0')).toEqual({ ok: false, reason: 'out_of_range' })
    expect(parseRate('0.0000000000')).toEqual({ ok: false, reason: 'out_of_range' })
    expect(parseRate('1000000000.0000000001')).toEqual({ ok: false, reason: 'out_of_range' })
    expect(parseRate('1000000001')).toEqual({ ok: false, reason: 'out_of_range' })
  })

  it('refuses excess scale, even zeros, without rounding', () => {
    expect(parseRate('1.00000000001')).toEqual({ ok: false, reason: 'excess_scale' })
    expect(parseRate('1.00000000000')).toEqual({ ok: false, reason: 'excess_scale' })
  })

  it('refuses signs, exponents, grouping, spaces, commas, leading zeros and non-strings', () => {
    for (const text of ['-1', '+1', '1e3', '1E-2', '1 000', '1,5', ' 1', '1 ', '01', '1.', '.5', '', '١']) {
      expect(parseRate(text), text).toEqual({ ok: false, reason: 'malformed' })
    }
    for (const value of [1, 1n, null, undefined, {}, ['1']]) expect(parseRate(value)).toEqual({ ok: false, reason: 'not_a_string' })
    expect(parseRate('1'.repeat(129))).toEqual({ ok: false, reason: 'too_long' })
  })
})

describe('readOwnerRate, the typed form', () => {
  it('accepts one decimal comma or point and surrounding white space', () => {
    expect(readOwnerRate(' 1,085 ')).toEqual({ ok: true, units: 10_850_000_000n, canonical: '1.0850000000' })
    expect(readOwnerRate('1.085')).toEqual(readOwnerRate('1,085'))
    expect(readOwnerRate('146')).toEqual({ ok: true, units: 1_460_000_000_000n, canonical: '146.0000000000' })
  })

  it('refuses more than one separator, grouping, inner spaces and empty text', () => {
    expect(readOwnerRate('1.000,5')).toEqual({ ok: false, reason: 'malformed' })
    expect(readOwnerRate('1,000,5')).toEqual({ ok: false, reason: 'malformed' })
    expect(readOwnerRate('1 000')).toEqual({ ok: false, reason: 'malformed' })
    expect(readOwnerRate('   ')).toEqual({ ok: false, reason: 'empty' })
    expect(readOwnerRate(12)).toEqual({ ok: false, reason: 'not_a_string' })
    expect(readOwnerRate('0,0')).toEqual({ ok: false, reason: 'out_of_range' })
  })
})

describe('rate pairs: no inverse, no cross rate', () => {
  it('needs two different registry currencies', () => {
    expect(checkRatePair('EUR', 'USD')).toEqual({ ok: true, pair: { base: 'EUR', quote: 'USD' } })
    expect(checkRatePair('USD', 'EUR')).toEqual({ ok: true, pair: { base: 'USD', quote: 'EUR' } })
    expect(checkRatePair('USD', 'USD')).toEqual({ ok: false, reason: 'same_currency' })
    expect(checkRatePair('GBP', 'USD')).toEqual({ ok: false, reason: 'unsupported_currency' })
    expect(checkRatePair('USD', 'usd')).toEqual({ ok: false, reason: 'unsupported_currency' })
  })

  it('treats a pair and its reverse as two independent facts (nothing derives one from the other)', () => {
    const forward = parseRate('1.25')
    const reverse = parseRate('0.8')
    expect(forward.ok && reverse.ok).toBe(true)
    if (!forward.ok || !reverse.ok) return
    // 1.25 × 0.8 = 1 exactly here, but the module exposes no function that inverts or chains rates.
    expect(forward.units * reverse.units).toBe(10n ** 20n)
    const exported = Object.keys(rateModule)
    expect(exported.filter((name) => /invers|cross|chain|derive/i.test(name))).toEqual([])
  })
})
