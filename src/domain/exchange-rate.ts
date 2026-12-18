// Hand-entered exchange rates.
//
// A rate is typed by the owner (no feed, no import) and reads « 1 base = rate quote »: the base is the gold
// reference currency and the quote the selling currency. It is a canonical decimal string at a fixed scale of
// 10 decimals, in (0, 10^9]. No inverse is derived and no cross rate is computed: each pair is its own fact.
//
// Pure: no database, clock or network. Profiles, revisions and storage live in the database layer.

import { formatScaled, parseScaledDecimal, type DecimalParseFailure } from './exact-rational'
import { isRegistryCurrency, type RegistryCurrency } from './currency-registry'

/** Fixed rate scale. */
export const RATE_SCALE = 10

/** (0, 10^9] at scale 10, in units of 10^-10. */
export const RATE_MIN_EXCLUSIVE_UNITS = 0n
export const RATE_MAX_UNITS = 1_000_000_000n * 10n ** BigInt(RATE_SCALE)

/** « 1 base = rate quote »: the reference currency converts into the selling currency. */
export const RATE_DIRECTION = 'reference_to_selling'
export type RateDirection = typeof RATE_DIRECTION

export type RateParseFailure = DecimalParseFailure | 'empty' | 'out_of_range'

export type RateParseResult =
  | { readonly ok: true; readonly units: bigint; readonly canonical: string }
  | { readonly ok: false; readonly reason: RateParseFailure }

/** The canonical stored form: exactly 10 decimals, e.g. 125n × 10^8 is "1.2500000000". */
export function rateText(units: bigint): string {
  return formatScaled(units, RATE_SCALE)
}

/**
 * A rate in canonical decimal form (a point, at most 10 decimals, no sign, exponent, grouping or leading zeros),
 * as the engine and storage receive it. Excess decimals are refused, never rounded.
 */
export function parseRate(text: unknown): RateParseResult {
  const parsed = parseScaledDecimal(text, RATE_SCALE)
  if (!parsed.ok) return { ok: false, reason: parsed.reason }
  if (parsed.units <= RATE_MIN_EXCLUSIVE_UNITS || parsed.units > RATE_MAX_UNITS) return { ok: false, reason: 'out_of_range' }
  return { ok: true, units: parsed.units, canonical: rateText(parsed.units) }
}

/**
 * The owner's typed rate, as a French form allows it (the same rule as the gold quote, `readOwnerUsdPerGram`):
 * surrounding white space is ignored and one decimal comma or point is accepted. Grouping separators, inner
 * spaces, signs and exponents are refused rather than guessed.
 */
export function readOwnerRate(text: unknown): RateParseResult {
  if (typeof text !== 'string') return { ok: false, reason: 'not_a_string' }
  const trimmed = text.trim()
  if (!trimmed) return { ok: false, reason: 'empty' }
  if ((trimmed.match(/[.,]/g) ?? []).length > 1) return { ok: false, reason: 'malformed' }
  return parseRate(trimmed.replace(',', '.'))
}

/** A pair as a draft uses it: base = the quote's (reference) currency, quote = the selling currency. */
export interface RatePair {
  readonly base: RegistryCurrency
  readonly quote: RegistryCurrency
}

export type RatePairFailure = 'unsupported_currency' | 'same_currency'

/** Both sides must be registry currencies, and different: base = quote is direct mode, never a rate. */
export function checkRatePair(base: unknown, quote: unknown): { readonly ok: true; readonly pair: RatePair } | { readonly ok: false; readonly reason: RatePairFailure } {
  if (!isRegistryCurrency(base) || !isRegistryCurrency(quote)) return { ok: false, reason: 'unsupported_currency' }
  if (base === quote) return { ok: false, reason: 'same_currency' }
  return { ok: true, pair: Object.freeze({ base, quote }) }
}
