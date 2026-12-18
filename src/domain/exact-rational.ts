// Exact decimal and rational arithmetic for calculated pricing (both engines).
// Everything is BigInt: decimal inputs are canonical strings parsed into scaled
// integers, and every intermediate is a reduced fraction n/d with d > 0. No
// JavaScript number, floating point or implicit decimal precision is involved.

export interface Rational {
  readonly numerator: bigint
  /** Always positive; gcd(|numerator|, denominator) = 1. */
  readonly denominator: bigint
}

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a
  let y = b < 0n ? -b : b
  while (y !== 0n) [x, y] = [y, x % y]
  return x
}

function checkScale(scale: number): bigint {
  if (!Number.isSafeInteger(scale) || scale < 0) throw new RangeError('Decimal scale must be a non-negative integer')
  return 10n ** BigInt(scale)
}

/** A reduced fraction. Throws on a zero denominator: that is a programming error, not user input. */
export function rational(numerator: bigint, denominator: bigint = 1n): Rational {
  if (typeof numerator !== 'bigint' || typeof denominator !== 'bigint') throw new TypeError('Rational parts must be bigint')
  if (denominator === 0n) throw new RangeError('Rational denominator must not be zero')
  const sign = denominator < 0n ? -1n : 1n
  const divisor = gcd(numerator, denominator)
  return Object.freeze({ numerator: (sign * numerator) / divisor, denominator: (sign * denominator) / divisor })
}

/** `units / 10^scale`, e.g. (51600n, 2) is 516.00. */
export function fromScaled(units: bigint, scale: number): Rational {
  return rational(units, checkScale(scale))
}

export function add(a: Rational, b: Rational): Rational {
  return rational(a.numerator * b.denominator + b.numerator * a.denominator, a.denominator * b.denominator)
}

export function multiply(a: Rational, b: Rational): Rational {
  return rational(a.numerator * b.numerator, a.denominator * b.denominator)
}

export function divide(a: Rational, b: Rational): Rational {
  if (b.numerator === 0n) throw new RangeError('Division by zero')
  return rational(a.numerator * b.denominator, a.denominator * b.numerator)
}

/** Exact comparison by cross multiplication (denominators are positive). */
export function compare(a: Rational, b: Rational): -1 | 0 | 1 {
  const left = a.numerator * b.denominator
  const right = b.numerator * a.denominator
  return left < right ? -1 : left > right ? 1 : 0
}

/**
 * Round a non-negative value to `scale` decimals, ties up, returning scaled
 * units: R(n/d) = floor((2·n·10^scale + d) / (2·d)). With scale 2 this is the
 * half-up cent rule. Negative values are refused rather than given a
 * tie rule nobody specified.
 */
export function roundHalfUpToScale(value: Rational, scale: number): bigint {
  if (value.numerator < 0n) throw new RangeError('Half-up rounding is defined here only for non-negative values')
  const factor = checkScale(scale)
  return (2n * value.numerator * factor + value.denominator) / (2n * value.denominator)
}

/** Scaled integer units as a plain decimal string, e.g. (56760n, 2) is "567.60". */
export function formatScaled(units: bigint, scale: number): string {
  const factor = checkScale(scale)
  const absolute = units < 0n ? -units : units
  const fraction = scale > 0 ? `.${String(absolute % factor).padStart(scale, '0')}` : ''
  return `${units < 0n ? '-' : ''}${absolute / factor}${fraction}`
}

/** Longest decimal string considered; longer input is refused before parsing. */
export const MAX_DECIMAL_INPUT_LENGTH = 128

export type DecimalParseFailure = 'not_a_string' | 'too_long' | 'malformed' | 'excess_scale'
export type DecimalParseResult =
  | { readonly ok: true; readonly units: bigint }
  | { readonly ok: false; readonly reason: DecimalParseFailure }

// ASCII digits only, no sign, exponent, whitespace, grouping or leading zeros;
// a fraction needs at least one digit on each side of the point.
const CANONICAL_UNSIGNED_DECIMAL = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/

/**
 * Parse a canonical unsigned base-10 string into units of 10^-scale. Excess
 * fractional digits are refused, even zeros: input is never truncated or
 * rounded. Numbers (including bigint) are refused so a binary float can never
 * become a price.
 */
export function parseScaledDecimal(input: unknown, scale: number): DecimalParseResult {
  checkScale(scale)
  if (typeof input !== 'string') return { ok: false, reason: 'not_a_string' }
  if (input.length > MAX_DECIMAL_INPUT_LENGTH) return { ok: false, reason: 'too_long' }
  const match = CANONICAL_UNSIGNED_DECIMAL.exec(input)
  if (!match) return { ok: false, reason: 'malformed' }
  const fraction = match[2] ?? ''
  if (fraction.length > scale) return { ok: false, reason: 'excess_scale' }
  return { ok: true, units: BigInt(match[1] + fraction.padEnd(scale, '0')) }
}
