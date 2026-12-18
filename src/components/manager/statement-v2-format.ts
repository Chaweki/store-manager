// The hand formatting shared by statements `calculated-approval-v2` and `calculated-activation-v2`.
//
// The stored statement digest must never depend on the ICU version that renders it (v1's rule,
// `calculated-price-approval-contract.ts`), so nothing here uses `Intl`. Every value is formatted by hand from the
// currency registry (`src/domain/currency-registry.ts`). Unit tests require equality with the screens' `Intl` formatters
// (`formatAmountPerGram`, `formatExchangeRate`, `formatMoney`, all in 'fr') wherever both apply.
//
// Pure: no database, clock, network or Node-only module, so the screen can use it too. A value that is not in its exact
// stored form is refused with a `StatementV2ValueError`, never formatted approximately: its message names the field,
// never the value.

import { SUPPORTED_KARATS } from '@/domain/calculated-pricing'
import { MAX_CALCULATED_DRAFT_ID } from '@/domain/calculated-price-draft'
import {
  PROFILE_KINDS,
  type ProfileKind,
  type QuoteBindingV2,
  type RateEntryBindingV2,
} from '@/domain/calculated-price-draft-v2'
import { REGISTRY_MAX_MINOR_AMOUNT, currencyEntry, isRegistryCurrency, type RegistryCurrency } from '@/domain/currency-registry'
import { formatScaled, parseScaledDecimal } from '@/domain/exact-rational'
import { RATE_DIRECTION, checkRatePair, parseRate } from '@/domain/exchange-rate'
import { inputBoundsFor, maxIncrementFor } from '@/domain/pricing-bounds-v2'
import { RATE_MIN_DISPLAY_DECIMALS } from '@/domain/pricing-text'
import type { SellingFacts } from './calculated-price-approval-contract'

/** The values a v2 statement checks. An error names one of them, never the value it refused. */
export type StatementV2Field =
  | 'currency' | 'amount' | 'amountPerGram' | 'rate' | 'profileKind' | 'increment'
  | 'amounts' | 'draftRevision' | 'calculationDigest' | 'quote' | 'goldMode' | 'profile' | 'rateEntry' | 'storeRules'
  | 'tax' | 'jurisdiction' | 'acknowledgement' | 'approvalId'

/** A value outside its exact stored form: the statement is not built (fail closed). */
export class StatementV2ValueError extends Error {
  readonly field: StatementV2Field

  constructor(field: StatementV2Field) {
    super(`Unreadable statement value (${field})`)
    this.name = 'StatementV2ValueError'
    this.field = field
  }
}

const NBSP = ' '
const CANONICAL_MINOR = /^(0|[1-9][0-9]*)$/
const MAX_MINOR_DIGITS = String(REGISTRY_MAX_MINOR_AMOUNT).length
const DIGEST = /^[0-9a-f]{64}$/

/** "1 234 567" with no-break spaces (U+00A0), from canonical digits: v1's grouping. */
function grouped(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP)
}

/** A database id (`serial`, 32-bit) or a revision: a positive integer. */
export function isStatementId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_CALCULATED_DRAFT_ID
}

/**
 * The statement's French display of a currency: `€` for EUR and `$US` for USD, as the screens' 'fr' formatters show
 * them (v1's `statementUsd` prints `$US` too), and the ISO code itself for the others (AED, DZD). A unit test requires
 * it to equal the display `formatAmountPerGram(…, 'fr')` produces for every registry currency.
 */
const SYMBOL_FR: Readonly<Partial<Record<RegistryCurrency, string>>> = Object.freeze({ EUR: '€', USD: '$US' })

export function statementCurrencyDisplay(currency: RegistryCurrency): string {
  if (!isRegistryCurrency(currency)) throw new StatementV2ValueError('currency')
  return SYMBOL_FR[currency] ?? currency
}

/**
 * « 44 300,00 DZD » from minor units stored as a canonical integer string: the integer part grouped by three
 * with U+00A0, a decimal comma, exactly `e` decimals (the registry exponent), U+00A0, the currency's French display.
 * For USD it is byte for byte v1's `statementUsd`.
 */
export function statementAmount(minor: string, currency: RegistryCurrency): string {
  if (typeof minor !== 'string' || minor.length > MAX_MINOR_DIGITS || !CANONICAL_MINOR.test(minor) || BigInt(minor) > REGISTRY_MAX_MINOR_AMOUNT) {
    throw new StatementV2ValueError('amount')
  }
  const display = statementCurrencyDisplay(currency)
  const exponent = currencyEntry(currency).exponent
  const padded = minor.padStart(exponent + 1, '0')
  const whole = grouped(padded.slice(0, padded.length - exponent))
  return exponent === 0 ? `${whole}${NBSP}${display}` : `${whole},${padded.slice(-exponent)}${NBSP}${display}`
}

/** `{unit}`: one minor unit as an amount, « 0,01 DZD ». */
export function statementUnit(currency: RegistryCurrency): string {
  return statementAmount('1', currency)
}

/**
 * A per-gram amount in its stored form (exactly `e + 2` decimals, as `gold_quotes.amount_per_gram`, `usd_per_gram` and
 * the binding column `quote_amount_per_gram` hold it), with every decimal kept: « 100,0000 € ». Equals the screens'
 * `formatAmountPerGram(…, 'fr')`.
 */
export function statementAmountPerGram(canonical: string, currency: RegistryCurrency): string {
  const display = statementCurrencyDisplay(currency)
  const scale = currencyEntry(currency).arithmetic.perGramScale
  const parsed = parseScaledDecimal(canonical, scale)
  if (!parsed.ok || formatScaled(parsed.units, scale) !== canonical) throw new StatementV2ValueError('amountPerGram')
  const [whole, fraction] = canonical.split('.')
  return fraction === undefined ? `${grouped(whole)}${NBSP}${display}` : `${grouped(whole)},${fraction}${NBSP}${display}`
}

/**
 * `{rateText}`: « 1 EUR = 150,0000 DZD », from the stored rate (exactly 10 decimals, as the binding column `rate` and
 * the engine's canonical rate hold it). ISO codes on both sides, U+00A0 between each number and its code, at least four
 * decimals, the zeros after the fourth dropped (never changing the value). Equals the screens'
 * `formatExchangeRate(…, 'fr')`.
 */
export function statementRateText(canonical: string, base: RegistryCurrency, quote: RegistryCurrency): string {
  const pair = checkRatePair(base, quote)
  const rate = parseRate(canonical)
  if (!pair.ok || !rate.ok || rate.canonical !== canonical) throw new StatementV2ValueError('rate')
  const [whole, fraction] = canonical.split('.')
  const shown = fraction.slice(0, RATE_MIN_DISPLAY_DECIMALS) + fraction.slice(RATE_MIN_DISPLAY_DECIMALS).replace(/0+$/, '')
  return `1${NBSP}${pair.pair.base} = ${grouped(whole)},${shown}${NBSP}${pair.pair.quote}`
}

/** `{pKind}`: the kind is descriptive only. */
const PROFILE_KIND_FR: Readonly<Record<ProfileKind, string>> = Object.freeze({
  official: 'officiel',
  supplier: 'fournisseur',
  market: 'marché',
  custom: 'personnalisé',
})

export function statementProfileKind(kind: ProfileKind): string {
  if (!(PROFILE_KINDS as readonly unknown[]).includes(kind)) throw new StatementV2ValueError('profileKind')
  return PROFILE_KIND_FR[kind]
}

/** `{k}`: the store increment, in minor units of the selling currency, as an amount: 10 000 → « 100,00 DZD ». */
export function statementIncrement(increment: number, currency: RegistryCurrency): string {
  if (!isRegistryCurrency(currency) || !Number.isSafeInteger(increment) || increment < 1 || BigInt(increment) > maxIncrementFor(currency)) {
    throw new StatementV2ValueError('increment')
  }
  return statementAmount(String(increment), currency)
}

/**
 * `{selling}`: v1's words (`sellingFactsText`) with the v2 amount display. The texts « aucun : bijou non publié »,
 * « prix fixe », « prix personnalisé », « prix calculé » and « aucun prix de vente lisible » are v1's, chosen by v1's
 * rules; only the amount differs, and only for EUR (v1 printed `EUR`, v2 prints `€`). A currency outside the registry
 * is « aucun prix de vente lisible ».
 */
export function sellingFactsTextV2(facts: SellingFacts): string {
  if (facts.status !== 'published') return 'aucun : bijou non publié'
  const method = facts.pricingMethod
  const minor = method === 'custom' ? facts.customPriceMinor : method === 'calculated' ? facts.calculatedPriceMinor : facts.priceMinor
  if (minor === null || !Number.isSafeInteger(minor) || minor < 0 || !isRegistryCurrency(facts.currency)) return 'aucun prix de vente lisible'
  return `${statementAmount(String(minor), facts.currency)}, ${method === 'custom' ? 'prix personnalisé' : method === 'calculated' ? 'prix calculé' : 'prix fixe'}`
}

// ---- Checks shared by both statements ----------------------------------------------------------------------------

export interface StatementAmountTexts {
  readonly gross: string
  readonly net: string
  readonly tax: string
}

/**
 * `{G}`, `{N}`, `{T}`: the stored gross, net and tax, as canonical minor-unit strings, with gross = net + tax and
 * net, gross ≥ 1 (the tables' CHECKs). Anything else is refused.
 */
export function statementAmounts(grossMinor: string, netMinor: string, taxMinor: string, currency: RegistryCurrency): StatementAmountTexts {
  if (!isRegistryCurrency(currency)) throw new StatementV2ValueError('currency')
  for (const minor of [grossMinor, netMinor, taxMinor]) {
    if (typeof minor !== 'string' || minor.length > MAX_MINOR_DIGITS || !CANONICAL_MINOR.test(minor)) throw new StatementV2ValueError('amounts')
  }
  const [gross, net, tax] = [BigInt(grossMinor), BigInt(netMinor), BigInt(taxMinor)]
  if (gross !== net + tax || net < 1n || gross < 1n || gross > REGISTRY_MAX_MINOR_AMOUNT) throw new StatementV2ValueError('amounts')
  return { gross: statementAmount(grossMinor, currency), net: statementAmount(netMinor, currency), tax: statementAmount(taxMinor, currency) }
}

/** `{rev}` and `{digest}`: a positive revision and a lower-case SHA-256 hex digest. */
export function checkStatementCalculation(draftRevision: number, calculationDigest: string): void {
  if (!isStatementId(draftRevision)) throw new StatementV2ValueError('draftRevision')
  if (typeof calculationDigest !== 'string' || !DIGEST.test(calculationDigest)) throw new StatementV2ValueError('calculationDigest')
}

export type StatementGoldMode = 'direct' | 'converted'

/**
 * The gold mode of a v2 binding, checked: the quote binding in its stored form, within its
 * currency's business bound; « direct » when there is no rate entry and the quote is in the selling currency;
 * « converted » when the rate entry converts the quote's currency into the selling currency (« 1 base = rate quote »,
 * the stored rate form). Anything else is refused.
 */
export function statementGoldMode(sellingCurrency: RegistryCurrency, quote: QuoteBindingV2, rateEntry: RateEntryBindingV2 | null): StatementGoldMode {
  if (!isRegistryCurrency(sellingCurrency)) throw new StatementV2ValueError('currency')
  if (typeof quote !== 'object' || quote === null || !isStatementId(quote.quoteId) || !isStatementId(quote.revision)
    || !(SUPPORTED_KARATS as readonly unknown[]).includes(quote.karat) || !isRegistryCurrency(quote.currency)) {
    throw new StatementV2ValueError('quote')
  }
  const bound = inputBoundsFor(quote.currency).goldQuotePerGram
  const amount = parseScaledDecimal(quote.amountPerGram, bound.scale)
  if (!amount.ok || formatScaled(amount.units, bound.scale) !== quote.amountPerGram
    || (bound.minInclusive ? amount.units < bound.min : amount.units <= bound.min) || amount.units > bound.max) {
    throw new StatementV2ValueError('quote')
  }
  if (rateEntry === null) {
    if (quote.currency !== sellingCurrency) throw new StatementV2ValueError('goldMode')
    return 'direct'
  }
  if (typeof rateEntry !== 'object' || !isStatementId(rateEntry.rateEntryId) || !isStatementId(rateEntry.revision)
    || rateEntry.direction !== RATE_DIRECTION || rateEntry.base !== quote.currency || rateEntry.quote !== sellingCurrency) {
    throw new StatementV2ValueError('rateEntry')
  }
  // The rate's own form and pair are checked when its text is built (`statementRateText`).
  statementRateText(rateEntry.rate, rateEntry.base, rateEntry.quote)
  return 'converted'
}
