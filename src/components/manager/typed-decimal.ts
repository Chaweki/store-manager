// The amounts the owner types in a Manager form, read by the form's language.
//
// French: one decimal comma or one decimal point, as the original readers always read it (`readOwnerUsdPerGram`,
// `readOwnerRate`).
// Arabic: the point only. Arabic screens write thousands with a comma (`formatMoney` in `ar-u-nu-latn`: « 44,300 »), so
// a comma typed in Arabic is refused, never guessed; so are the Arabic comma « ، » and the Arabic decimal separator « ٫ ».
// One shared message tells the retailer what to type (FIELD_DECIMAL_MESSAGE).
//
// Every reader here only turns the typed text into the canonical point form and hands it to the existing strict parser
// (`parseAmountPerGram`, `parseRate`, `parseScaledDecimal`), which still decides digits, scale and bounds. Nothing is
// rounded, truncated or clamped. The server is unchanged: it receives and parses only the canonical point form.
// `gold-quote.ts` and `exact-rational.ts` are frozen files; this module sits in front of them.

import { usesDecimalComma, type ManagerLanguage } from './language'
import { currencyEntry, type RegistryCurrency } from '../../domain/currency-registry'
import { parseAmountPerGram, type AmountPerGramFailure } from '../../domain/gold-quote-v2'
import { parseRate, type RateParseFailure } from '../../domain/exchange-rate'
import { parseScaledDecimal } from '../../domain/exact-rational'
import { maxIncrementFor } from '../../domain/pricing-bounds-v2'

export type TypedDecimalFailure = 'not_a_string' | 'empty' | 'malformed' | 'decimal_comma'

export type TypedDecimalResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: TypedDecimalFailure }

/** The marks a point-only field refuses (English, Arabic): the Latin comma, the Arabic comma (U+060C) and the Arabic decimal separator (U+066B). */
const POINT_ONLY_REFUSED_MARKS = /[,،٫]/

/**
 * The typed text in canonical point form, or why it cannot be. Surrounding white space is ignored. At most one decimal
 * mark: in French a comma or a point, in English and Arabic a point only (a comma could be read as a thousands separator). Anything else (digits, signs, inner spaces, grouping) is
 * left to the strict parser that follows, which refuses it.
 */
export function readTypedDecimal(text: unknown, language: ManagerLanguage): TypedDecimalResult {
  if (typeof text !== 'string') return { ok: false, reason: 'not_a_string' }
  const trimmed = text.trim()
  if (!trimmed) return { ok: false, reason: 'empty' }
  if (!usesDecimalComma(language)) {
    if (POINT_ONLY_REFUSED_MARKS.test(trimmed)) return { ok: false, reason: 'decimal_comma' }
    if ((trimmed.match(/\./g) ?? []).length > 1) return { ok: false, reason: 'malformed' }
    return { ok: true, text: trimmed }
  }
  if ((trimmed.match(/[.,]/g) ?? []).length > 1) return { ok: false, reason: 'malformed' }
  return { ok: true, text: trimmed.replace(',', '.') }
}

export type TypedAmountPerGramResult =
  | { readonly ok: true; readonly canonical: string; readonly units: bigint }
  | { readonly ok: false; readonly reason: AmountPerGramFailure | TypedDecimalFailure }

/** A gold price per net gram typed in `currency`: the canonical `e + 2`-decimal form the gold-quote route expects. */
export function readTypedAmountPerGram(text: unknown, currency: RegistryCurrency, language: ManagerLanguage): TypedAmountPerGramResult {
  const typed = readTypedDecimal(text, language)
  if (!typed.ok) return typed
  return parseAmountPerGram(typed.text, currency)
}

export type TypedRateResult =
  | { readonly ok: true; readonly canonical: string; readonly units: bigint }
  | { readonly ok: false; readonly reason: RateParseFailure | TypedDecimalFailure }

/** An exchange rate typed by the owner: the canonical 10-decimal form the rates route expects. */
export function readTypedRate(text: unknown, language: ManagerLanguage): TypedRateResult {
  const typed = readTypedDecimal(text, language)
  if (!typed.ok) return typed
  return parseRate(typed.text)
}

export type RoundingStepFailure = TypedDecimalFailure | 'too_long' | 'excess_scale' | 'below_minimum' | 'above_maximum'

export type TypedRoundingStepResult =
  | { readonly ok: true; readonly minorUnits: number }
  | { readonly ok: false; readonly reason: RoundingStepFailure }

/**
 * A rounding step typed as an amount of `currency` (« 100 » DZD, « 0.05 » EUR), as the store-rules route stores it:
 * a whole number of minor units from 1 to 10^(e + 4). At most `e` decimals; nothing is rounded.
 */
export function readTypedRoundingStep(text: unknown, currency: RegistryCurrency, language: ManagerLanguage): TypedRoundingStepResult {
  const typed = readTypedDecimal(text, language)
  if (!typed.ok) return typed
  const parsed = parseScaledDecimal(typed.text, currencyEntry(currency).exponent)
  if (!parsed.ok) return { ok: false, reason: parsed.reason === 'not_a_string' ? 'malformed' : parsed.reason }
  if (parsed.units < 1n) return { ok: false, reason: 'below_minimum' }
  if (parsed.units > maxIncrementFor(currency)) return { ok: false, reason: 'above_maximum' }
  return { ok: true, minorUnits: Number(parsed.units) }
}

/**
 * The one message every amount field shows for `decimal_comma`, whatever the field: gold price, rate or
 * rounding step. A catalogue key; its Arabic is « استعمل النقطة للكسور العشرية، مثل 152.25 » (not yet proofread).
 */
export const FIELD_DECIMAL_MESSAGE = 'Utilisez le point pour les décimales, par exemple 152.25'
