// The amounts of the calculated-price page, in the one shared amount format of the interface.
//
// Every amount goes through the shared formatters: `formatMoney` (src/domain/money.ts) for money, `formatAmountPerGram`
// and `formatExchangeRate` (src/domain/pricing-text.ts) for per-gram prices and rates. Nothing here formats a number on
// its own: these helpers only choose the formatter and turn the stored texts into its arguments. Statements v2 keep
// their own hand formatting (statement-v2-format.ts), unchanged.
//
// An exact calculation term (a rational of the evidence) is shown at the currency's minor units: as it is when it is
// exactly representable there, otherwise rounded half-up and marked « ≈ ». Nothing is stored or sent from these texts.
// Pure: no React, no clock.

import type { RegistryCurrency } from '@/domain/currency-registry'
import { currencyEntry } from '@/domain/currency-registry'
import { compare, formatScaled, fromScaled, roundHalfUpToScale, type Rational } from '@/domain/exact-rational'
import { formatMoney } from '@/domain/money'
import { formatAmountPerGram, formatExchangeRate } from '@/domain/pricing-text'
import type { Locale } from '@/domain/types'

/** Minor units as the records store them (a decimal string), or as the engine returns them. */
export type MinorAmount = string | bigint | number

/** Money in minor units of `currency`, through `formatMoney`; an amount outside the safe-integer range shows its exact digits and code. */
export function moneyText(minor: MinorAmount, currency: RegistryCurrency, locale: Locale): string {
  const units = BigInt(minor)
  if (units >= BigInt(Number.MIN_SAFE_INTEGER) && units <= BigInt(Number.MAX_SAFE_INTEGER)) return formatMoney({ amountMinor: Number(units), currency }, locale)
  return `${formatScaled(units, currencyEntry(currency).exponent)} ${currency}`
}

export type ExactMoney = { readonly text: string; readonly exact: boolean }

/** An exact calculation term at the currency's minor units: exact, or rounded half-up and marked « ≈ ». */
export function exactMoneyText(value: Rational, currency: RegistryCurrency, locale: Locale): ExactMoney {
  const exponent = currencyEntry(currency).exponent
  const negative = value.numerator < 0n
  const magnitude: Rational = negative ? { numerator: -value.numerator, denominator: value.denominator } : value
  const units = roundHalfUpToScale(magnitude, exponent)
  const exact = compare(fromScaled(units, exponent), magnitude) === 0
  const text = moneyText(negative ? -units : units, currency, locale)
  return { text: exact ? text : `≈ ${text}`, exact }
}

/** A gold price per gram (or per-gram making) at the currency's per-gram scale. */
export function perGramText(canonical: string, currency: RegistryCurrency, locale: Locale): string {
  return formatAmountPerGram(canonical, currency, locale)
}

/** « 1 base = rate quote ». */
export function rateText(canonical: string, base: RegistryCurrency, quote: RegistryCurrency, locale: Locale): string {
  return formatExchangeRate(canonical, base, quote, locale)
}
