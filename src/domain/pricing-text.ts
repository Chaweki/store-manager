// Texts of per-gram gold quotations and hand-entered exchange rates.
//
// Pure; the Manager's pricing screens call these functions. Currencies, scales and locale tags come from the
// currency registry only; no currency code, scale or locale tag is written here. Inputs are canonical decimal
// strings, never binary numbers. A malformed or out-of-scale input, an unsupported currency or locale, or an invalid
// rate pair throws a RangeError: it is a programming error, never formatted approximately.
//
// Outputs are plain text with no bidi control character. In Arabic pages, numbers are isolated left to right at
// render time, with the existing <bdi> / <Ltr> / T pattern.

import { currencyEntry, isRegistryCurrency, type CurrencyEntry, type RegistryCurrency } from './currency-registry'
import { formatScaled, parseScaledDecimal } from './exact-rational'
import { checkRatePair, parseRate, RATE_SCALE } from './exchange-rate'
import type { Locale } from './types'

/** A rate shows at least four decimals; zeros after the fourth are dropped, which never changes its value. */
export const RATE_MIN_DISPLAY_DECIMALS = 4

// ECMA-402 formats exact decimal strings; the ES2022 TypeScript library omits that overload (see money.ts).
type ExactFormat = (value: number | `${number}`) => string

/** French groups digits with U+202F; like `formatMoney`, the texts use a no-break space (U+00A0) instead. */
const plain = (text: string) => text.replace(/ /g, ' ')

function displayOf(entry: CurrencyEntry, locale: Locale) {
  if (!Object.prototype.hasOwnProperty.call(entry.display, locale)) throw new RangeError('Not a supported locale')
  return entry.display[locale]
}

/**
 * A per-gram amount (a gold quote, per-gram making) with exactly `e + 2` decimals, in the locale's currency display:
 * the symbol in fr and en, the name in ar. For example « 61,2500 $US » (fr), « US$61.2500 » (en),
 * « 61.2500 دولار أمريكي » (ar). Trailing zeros are kept.
 */
export function formatAmountPerGram(canonical: string, currency: RegistryCurrency, locale: Locale): string {
  if (!isRegistryCurrency(currency)) throw new RangeError('Not a registry currency')
  const entry = currencyEntry(currency)
  const { tag, currencyDisplay } = displayOf(entry, locale)
  const scale = entry.arithmetic.perGramScale
  const parsed = parseScaledDecimal(canonical, scale)
  if (!parsed.ok) throw new RangeError(`Not a canonical per-gram amount (${parsed.reason})`)
  const formatter = new Intl.NumberFormat(tag, { style: 'currency', currency, currencyDisplay, minimumFractionDigits: scale, maximumFractionDigits: scale })
  return plain((formatter.format as ExactFormat)(formatScaled(parsed.units, scale) as `${number}`))
}

/**
 * A hand-entered rate, « 1 base = rate quote »: ISO codes on both sides, the exact stored value with at least
 * four decimals, the locale's separators (fr: decimal comma and no-break-space grouping; en and ar: decimal point and
 * comma grouping, Latin digits). For example « 1 EUR = 1,0850 DZD » (fr) and « 1 EUR = 1.0850 DZD » (en, ar). A
 * no-break space joins each number to its code, so a line never breaks between them.
 */
export function formatExchangeRate(canonical: string, base: RegistryCurrency, quote: RegistryCurrency, locale: Locale): string {
  const pair = checkRatePair(base, quote)
  if (!pair.ok) throw new RangeError(`Not a rate pair (${pair.reason})`)
  const rate = parseRate(canonical)
  if (!rate.ok) throw new RangeError(`Not a canonical rate (${rate.reason})`)
  const { tag } = displayOf(currencyEntry(pair.pair.base), locale)
  const formatter = new Intl.NumberFormat(tag, { minimumFractionDigits: RATE_MIN_DISPLAY_DECIMALS, maximumFractionDigits: RATE_SCALE })
  const value = plain((formatter.format as ExactFormat)(rate.canonical as `${number}`))
  return `1 ${pair.pair.base} = ${value} ${pair.pair.quote}`
}
