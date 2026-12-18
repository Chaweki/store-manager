import { describe, expect, it } from 'vitest'
import {
  MAX_DECIMAL_INPUT_LENGTH,
  add,
  compare,
  divide,
  formatScaled,
  fromScaled,
  multiply,
  parseScaledDecimal,
  rational,
  roundHalfUpToScale,
} from './exact-rational'

describe('rational', () => {
  it('reduces and keeps the denominator positive', () => {
    expect(rational(6n, -4n)).toEqual({ numerator: -3n, denominator: 2n })
    expect(rational(0n, 5n)).toEqual({ numerator: 0n, denominator: 1n })
    expect(rational(-10n, -15n)).toEqual({ numerator: 2n, denominator: 3n })
    expect(rational(7n)).toEqual({ numerator: 7n, denominator: 1n })
    expect(Object.isFrozen(rational(1n, 2n))).toBe(true)
  })

  it('refuses a zero denominator and non-bigint parts', () => {
    expect(() => rational(1n, 0n)).toThrow(RangeError)
    expect(() => rational(1 as unknown as bigint)).toThrow(TypeError)
    expect(() => divide(rational(1n), rational(0n))).toThrow(RangeError)
  })

  it('adds, multiplies, divides and compares exactly', () => {
    const tenth = fromScaled(1n, 1)
    const fifth = fromScaled(2n, 1)
    // The classic binary-float failure: 0.1 + 0.2 is exactly 0.3 here.
    expect(compare(add(tenth, fifth), fromScaled(3n, 1))).toBe(0)
    expect(multiply(rational(2n, 3n), rational(9n, 4n))).toEqual(rational(3n, 2n))
    expect(divide(rational(516n), fromScaled(110n, 2))).toEqual(rational(51600n, 110n))
    expect(compare(rational(1n, 3n), rational(333n, 1000n))).toBe(1)
    expect(compare(rational(-1n, 2n), rational(1n, 3n))).toBe(-1)
    expect(compare(rational(2n, 4n), rational(1n, 2n))).toBe(0)
  })

  it('keeps values far beyond Number.MAX_SAFE_INTEGER exact', () => {
    const big = rational(9007199254740993n)
    expect(add(big, rational(1n))).toEqual(rational(9007199254740994n))
    // (2^53 + 1)^2 = 2^106 + 2^54 + 1
    expect(multiply(big, big)).toEqual(rational(2n ** 106n + 2n ** 54n + 1n))
  })
})

describe('roundHalfUpToScale', () => {
  it.each([
    ['1.004', 100n],
    ['1.0049999', 100n],
    ['1.005', 101n],
    ['1.0050001', 101n],
    ['0.995', 100n],
    ['999.995', 100000n],
    ['0.005', 1n],
    ['0.0049999', 0n],
    ['0', 0n],
    ['567.60', 56760n],
  ])('rounds %s to %s cents', (text, cents) => {
    const [whole, fraction = ''] = text.split('.')
    expect(roundHalfUpToScale(fromScaled(BigInt(whole + fraction), fraction.length), 2)).toBe(cents)
  })

  it('rounds non-terminating fractions', () => {
    expect(roundHalfUpToScale(rational(2n, 3n), 2)).toBe(67n)
    expect(roundHalfUpToScale(rational(1n, 3n), 2)).toBe(33n)
    expect(roundHalfUpToScale(divide(rational(516n), fromScaled(110n, 2)), 2)).toBe(46909n)
    expect(roundHalfUpToScale(rational(1n, 8n), 2)).toBe(13n)
  })

  it('rounds ties up at any magnitude and scale', () => {
    expect(roundHalfUpToScale(rational(2n * 9007199254740993n + 1n, 200n), 2)).toBe(9007199254740994n)
    expect(roundHalfUpToScale(rational(5n, 2n), 0)).toBe(3n)
    expect(roundHalfUpToScale(fromScaled(12345n, 4), 3)).toBe(1235n)
  })

  it('refuses negative values and invalid scales', () => {
    expect(() => roundHalfUpToScale(rational(-1n, 200n), 2)).toThrow(RangeError)
    expect(() => roundHalfUpToScale(rational(1n), -1)).toThrow(RangeError)
    expect(() => roundHalfUpToScale(rational(1n), 1.5)).toThrow(RangeError)
  })
})

describe('formatScaled', () => {
  it.each([
    [56760n, 2, '567.60'],
    [5n, 2, '0.05'],
    [0n, 4, '0.0000'],
    [-5n, 2, '-0.05'],
    [12n, 0, '12'],
    [9007199254740991n, 2, '90071992547409.91'],
  ])('formats %s at scale %s as %s', (units, scale, text) => {
    expect(formatScaled(units, scale)).toBe(text)
  })
})

describe('parseScaledDecimal', () => {
  it.each([
    ['0', 2, 0n],
    ['0.5', 2, 50n],
    ['0.50', 2, 50n],
    ['5', 3, 5000n],
    ['1000.000', 3, 1000000n],
    ['70.0045', 4, 700045n],
    ['100000', 4, 1000000000n],
  ])('parses %s at scale %s', (text, scale, units) => {
    expect(parseScaledDecimal(text, scale)).toEqual({ ok: true, units })
  })

  it.each([
    ['1.234', 2],
    ['1.000', 2],
    ['0.0001', 3],
    ['1.5', 0],
  ])('refuses %s at scale %s without truncating, even trailing zeros', (text, scale) => {
    expect(parseScaledDecimal(text, scale)).toEqual({ ok: false, reason: 'excess_scale' })
  })

  it.each([
    '', ' 1', '1 ', '\u00a01', '+1', '-1', '-0', '1e3', '1E3', '01', '00', '00.5', '.5', '5.', '1,5', '1_000', '1 000',
    'NaN', 'Infinity', '-Infinity', '0x10', '1.2.3', '1\n', '\u0665', '\uff15', 'abc',
  ])('refuses non-canonical %j', (text) => {
    expect(parseScaledDecimal(text, 4)).toEqual({ ok: false, reason: 'malformed' })
  })

  it.each([
    ['number', 5], ['float', 0.1], ['NaN', Number.NaN], ['Infinity', Number.POSITIVE_INFINITY], ['bigint', 5n],
    ['null', null], ['undefined', undefined], ['object', {}], ['array', ['5']],
  ])('refuses a %s', (_label, value) => {
    expect(parseScaledDecimal(value, 2)).toEqual({ ok: false, reason: 'not_a_string' })
  })

  it('bounds input length before parsing', () => {
    const longest = '9'.repeat(MAX_DECIMAL_INPUT_LENGTH)
    expect(parseScaledDecimal(longest, 0)).toEqual({ ok: true, units: BigInt(longest) })
    expect(parseScaledDecimal(`${longest}9`, 0)).toEqual({ ok: false, reason: 'too_long' })
    expect(parseScaledDecimal('1'.repeat(1_000_000), 0)).toEqual({ ok: false, reason: 'too_long' })
  })

  it('refuses an invalid scale as a programming error', () => {
    expect(() => parseScaledDecimal('1', -1)).toThrow(RangeError)
    expect(() => parseScaledDecimal('1', 0.5)).toThrow(RangeError)
  })
})
