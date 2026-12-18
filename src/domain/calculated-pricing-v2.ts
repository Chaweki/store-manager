// Engine v2, the current multi-currency pricing engine: gold pricing in any registry currency.
//
// A new module beside engine v1 (`calculated-pricing.ts`, kept frozen), never a replacement.
// - The selling currency is the store's, any registry currency.
// - The gold value is either direct, from a quote already in the selling currency, or converted, from a
//   quote in another currency times one hand-entered rate the caller selected explicitly. Only the gold
//   value is converted: making and charges are in the selling currency. No inverse or cross rate.
// - Exact BigInt arithmetic (`exact-rational.ts`), one final rounding, no intermediate rounding.
// - Rounding half-up at the selling currency's exponent; an optional shop increment k applies to gross only.
//   k comes from the caller (the store pricing rules); default 1.
// - Bounds per currency (`pricing-bounds-v2.ts`).
//
// Pure: no database, clock, network or wiring; the caller supplies every input.

import {
  CHARGE_CATEGORIES,
  MAX_IDENTITY_COMPONENT_LENGTH,
  SUPPORTED_KARATS,
  UNSUPPORTED_TAX_RULE,
  type ChargeCategory,
  type ChargeIdentity,
  type ChargeIdentityFailure,
  type DecimalBound,
  type Karat,
  type MethodInput,
  type TaxMode,
  type TaxRuleResolution,
} from './calculated-pricing'
import {
  REGISTRY_CURRENCY_CODES,
  REGISTRY_MAX_MINOR_AMOUNT,
  REGISTRY_ROUNDING_MODE,
  currencyEntry,
  isRegistryCurrency,
  type RegistryCurrency,
} from './currency-registry'
import {
  add,
  compare,
  divide,
  formatScaled,
  fromScaled,
  multiply,
  parseScaledDecimal,
  rational,
  roundHalfUpToScale,
  type DecimalParseFailure,
  type Rational,
} from './exact-rational'
import { RATE_DIRECTION, RATE_MAX_UNITS, RATE_SCALE, type RateDirection } from './exchange-rate'
import { UNITLESS_BOUNDS, inputBoundsFor, maxIncrementFor } from './pricing-bounds-v2'

export const GOLD_MODES = Object.freeze(['direct', 'converted'] as const)
export type GoldMode = (typeof GOLD_MODES)[number]

export interface GoldQuoteValueV2 {
  readonly karat: Karat
  /** The quote's reference currency. */
  readonly currency: string
  /** Per net gram, at the reference currency's per-gram scale. */
  readonly amountPerGram: string
}

/** « 1 base = rate quote »: base = the quote's currency, quote = the selling currency. */
export interface RateValueV2 {
  readonly base: string
  readonly quote: string
  readonly rate: string
}

export type GoldBasisV2 =
  | { readonly mode: 'direct'; readonly quote: GoldQuoteValueV2 }
  | { readonly mode: 'converted'; readonly quote: GoldQuoteValueV2; readonly rate: RateValueV2 }

export type MakingInputV2 =
  | { readonly kind: 'fixed'; readonly amount: string }
  | { readonly kind: 'per_gram'; readonly amountPerGram: string }

export interface ChargeInputV2 {
  readonly category: ChargeCategory
  readonly identity: ChargeIdentity
  readonly amount: string
}

export interface PricingInputV2 {
  /** The store's selling currency. */
  readonly sellingCurrency: string
  readonly karat: Karat
  readonly netWeightGrams: string
  readonly gold: GoldBasisV2
  readonly making: MakingInputV2
  readonly charges: readonly ChargeInputV2[]
  readonly method: MethodInput
  readonly tax: { readonly mode: TaxMode; readonly ratePercent: string }
  /** The shop increment k in minor units, from the store pricing rules; omitted means 1 (no increment). */
  readonly increment?: number
}

export interface CanonicalChargeV2 extends ChargeInputV2 {
  /** Injective key over the normalized identity (engine v1's rule). */
  readonly identityKey: string
}

export type CanonicalGoldBasisV2 =
  | { readonly mode: 'direct'; readonly quote: { readonly karat: Karat; readonly currency: RegistryCurrency; readonly amountPerGram: string } }
  | {
    readonly mode: 'converted'
    readonly quote: { readonly karat: Karat; readonly currency: RegistryCurrency; readonly amountPerGram: string }
    readonly rate: { readonly base: RegistryCurrency; readonly quote: RegistryCurrency; readonly rate: string; readonly direction: RateDirection }
  }

/** Accepted input at one canonical form: decimals padded to their scales, identities normalized, k explicit. */
export interface CanonicalPricingInputV2 {
  readonly sellingCurrency: RegistryCurrency
  readonly karat: Karat
  readonly netWeightGrams: string
  readonly gold: CanonicalGoldBasisV2
  readonly making: MakingInputV2
  readonly charges: readonly CanonicalChargeV2[]
  readonly method: MethodInput
  readonly tax: { readonly mode: TaxMode; readonly ratePercent: string }
  readonly increment: number
}

/** The rule applied, recorded by value: the registry's exponent and mode, and the store's k. */
export interface RoundingRuleV2 {
  readonly currency: RegistryCurrency
  readonly exponent: number
  readonly mode: typeof REGISTRY_ROUNDING_MODE
  readonly increment: number
}

/** The conversion snapshot's arithmetic: every exact term, the rounded amounts and the rule. */
export interface CalculatedPriceV2 {
  readonly input: CanonicalPricingInputV2
  readonly rule: RoundingRuleV2
  /** G before conversion, in the reference currency (equal to `goldValue` in direct mode). */
  readonly goldValueReference: Rational
  /** The rate used, or null in direct mode. */
  readonly rate: Rational | null
  /** G in the selling currency. */
  readonly goldValue: Rational
  readonly makingCost: Rational
  readonly chargesTotal: Rational
  /** B = G + M + C, a valuation basis, not a verified acquisition cost. */
  readonly valuationBasis: Rational
  readonly formulaOutput: Rational
  readonly exactNet: Rational
  readonly exactGross: Rational
  /** Minor units of the selling currency. */
  readonly netMinor: bigint
  /** grossMinor − netMinor, never independently rounded. */
  readonly taxMinor: bigint
  readonly grossMinor: bigint
  /** Rounded gross − exact gross, in the selling currency (zero only when the exact gross was already on the grid). */
  readonly incrementAdjustment: Rational
  readonly belowValuationBasis: boolean
  readonly legalTaxRule: TaxRuleResolution
}

export type PricingErrorV2 =
  | { readonly code: 'invalid_type'; readonly field: string; readonly expected: 'object' | 'array' }
  | { readonly code: 'invalid_decimal'; readonly field: string; readonly reason: DecimalParseFailure; readonly maxScale: number }
  | { readonly code: 'out_of_range'; readonly field: string; readonly min: string; readonly minInclusive: boolean; readonly max: string }
  | { readonly code: 'unsupported_currency'; readonly field: string; readonly supported: readonly string[] }
  | { readonly code: 'unsupported_karat'; readonly field: string; readonly supported: readonly number[] }
  | { readonly code: 'quote_karat_mismatch'; readonly field: string }
  | { readonly code: 'unsupported_option'; readonly field: string; readonly allowed: readonly string[] }
  | { readonly code: 'unsupported_charge_category'; readonly field: string; readonly allowed: readonly string[] }
  | { readonly code: 'invalid_charge_identity'; readonly field: string; readonly reason: ChargeIdentityFailure }
  | { readonly code: 'duplicate_charge_identity'; readonly field: string; readonly duplicateOf: number }
  /** Direct needs a quote in the selling currency; converted needs one in another currency. */
  | { readonly code: 'quote_currency_mismatch'; readonly field: string; readonly expected: 'selling_currency' | 'another_currency' }
  | { readonly code: 'rate_required'; readonly field: string }
  | { readonly code: 'rate_not_allowed'; readonly field: string }
  /** The rate must convert the quote's currency (base) into the selling currency (quote): no inverse, no cross rate. */
  | { readonly code: 'rate_pair_mismatch'; readonly field: string }
  | { readonly code: 'invalid_increment'; readonly field: string; readonly min: string; readonly max: string }
  | { readonly code: 'below_minimum_price'; readonly field: 'netMinor' | 'grossMinor'; readonly minimum: string }
  | { readonly code: 'unrepresentable_amount'; readonly field: 'grossMinor'; readonly maximum: string }

export type PricingResultV2 =
  | { readonly ok: true; readonly value: CalculatedPriceV2 }
  | { readonly ok: false; readonly errors: readonly PricingErrorV2[] }

const RATE_BOUND: DecimalBound = Object.freeze({ scale: RATE_SCALE, min: 0n, minInclusive: false, max: RATE_MAX_UNITS })

/**
 * Round a non-negative value, in major units of a currency with exponent `exponent`, half-up to a whole multiple of
 * `increment` minor units, returning minor units. With increment 1 this is `roundHalfUpToScale(value, exponent)`.
 */
export function roundHalfUpToIncrement(value: Rational, exponent: number, increment: bigint): bigint {
  if (increment < 1n) throw new RangeError('The increment must be at least one minor unit')
  if (!Number.isSafeInteger(exponent) || exponent < 0) throw new RangeError('The exponent must be a non-negative integer')
  const minor = multiply(value, rational(10n ** BigInt(exponent)))
  return roundHalfUpToScale(divide(minor, rational(increment)), 0) * increment
}

type Fields = Record<string, unknown>

function isRecord(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isKarat(value: unknown): value is Karat {
  return typeof value === 'number' && (SUPPORTED_KARATS as readonly number[]).includes(value)
}

function readDecimal(value: unknown, field: string, limit: DecimalBound, errors: PricingErrorV2[]): bigint | undefined {
  const parsed = parseScaledDecimal(value, limit.scale)
  if (!parsed.ok) {
    errors.push({ code: 'invalid_decimal', field, reason: parsed.reason, maxScale: limit.scale })
    return undefined
  }
  const tooSmall = limit.minInclusive ? parsed.units < limit.min : parsed.units <= limit.min
  if (tooSmall || parsed.units > limit.max) {
    errors.push({ code: 'out_of_range', field, min: formatScaled(limit.min, limit.scale), minInclusive: limit.minInclusive, max: formatScaled(limit.max, limit.scale) })
    return undefined
  }
  return parsed.units
}

function readOption<T extends string>(value: unknown, field: string, allowed: readonly T[], errors: PricingErrorV2[]): T | undefined {
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T
  errors.push({ code: 'unsupported_option', field, allowed })
  return undefined
}

function readCurrency(value: unknown, field: string, errors: PricingErrorV2[]): RegistryCurrency | undefined {
  if (isRegistryCurrency(value)) return value
  errors.push({ code: 'unsupported_currency', field, supported: REGISTRY_CURRENCY_CODES })
  return undefined
}

// ---- Charge identities: engine v1's rules, repeated because engine v1 is frozen and keeps them private.

const EDGE_WHITE_SPACE = /^\p{White_Space}+|\p{White_Space}+$/gu
const INVALID_IDENTITY_CHARACTER = /[\p{Cc}\p{Cf}\p{Cs}]/u
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function readIdentityComponent(value: unknown, field: string, errors: PricingErrorV2[]): string | undefined {
  let reason: ChargeIdentityFailure | undefined
  let canonical = ''
  if (typeof value !== 'string') reason = 'not_a_string'
  else if (value.length > MAX_IDENTITY_COMPONENT_LENGTH * 4) reason = 'too_long'
  else {
    canonical = value.normalize('NFC').replace(EDGE_WHITE_SPACE, '')
    if (!canonical) reason = 'empty'
    else if (canonical.length > MAX_IDENTITY_COMPONENT_LENGTH) reason = 'too_long'
    else if (INVALID_IDENTITY_CHARACTER.test(canonical)) reason = 'invalid_character'
  }
  if (!reason) return canonical
  errors.push({ code: 'invalid_charge_identity', field, reason })
  return undefined
}

function readIdentity(value: unknown, field: string, errors: PricingErrorV2[]): { identity: ChargeIdentity; key: string } | undefined {
  if (!isRecord(value)) {
    errors.push({ code: 'invalid_type', field, expected: 'object' })
    return undefined
  }
  const kind = readOption(value.kind, `${field}.kind`, ['invoice_line', 'service'] as const, errors)
  if (kind === 'invoice_line') {
    const supplierId = readIdentityComponent(value.supplierId, `${field}.supplierId`, errors)
    const invoiceId = readIdentityComponent(value.invoiceId, `${field}.invoiceId`, errors)
    const lineId = readIdentityComponent(value.lineId, `${field}.lineId`, errors)
    if (supplierId === undefined || invoiceId === undefined || lineId === undefined) return undefined
    return { identity: { kind, supplierId, invoiceId, lineId }, key: JSON.stringify([kind, supplierId, invoiceId, lineId]) }
  }
  if (kind === 'service') {
    const raw = readIdentityComponent(value.serviceId, `${field}.serviceId`, errors)
    if (raw === undefined) return undefined
    if (!UUID.test(raw)) {
      errors.push({ code: 'invalid_charge_identity', field: `${field}.serviceId`, reason: 'not_a_uuid' })
      return undefined
    }
    const serviceId = raw.toLowerCase()
    return { identity: { kind, serviceId }, key: JSON.stringify([kind, serviceId]) }
  }
  return undefined
}

function readCharges(value: unknown, limit: DecimalBound, errors: PricingErrorV2[]): { charges: CanonicalChargeV2[]; totalUnits: bigint } | undefined {
  if (!Array.isArray(value)) {
    errors.push({ code: 'invalid_type', field: 'charges', expected: 'array' })
    return undefined
  }
  const before = errors.length
  const firstIndexByKey = new Map<string, number>()
  const charges: CanonicalChargeV2[] = []
  let totalUnits = 0n
  for (let index = 0; index < value.length; index += 1) {
    const field = `charges[${index}]`
    const charge: unknown = value[index]
    if (!isRecord(charge)) {
      errors.push({ code: 'invalid_type', field, expected: 'object' })
      continue
    }
    let category: ChargeCategory | undefined
    if (typeof charge.category === 'string' && (CHARGE_CATEGORIES as readonly string[]).includes(charge.category)) category = charge.category as ChargeCategory
    else errors.push({ code: 'unsupported_charge_category', field: `${field}.category`, allowed: CHARGE_CATEGORIES })
    const identity = readIdentity(charge.identity, `${field}.identity`, errors)
    if (identity) {
      const duplicateOf = firstIndexByKey.get(identity.key)
      if (duplicateOf === undefined) firstIndexByKey.set(identity.key, index)
      else errors.push({ code: 'duplicate_charge_identity', field: `${field}.identity`, duplicateOf })
    }
    const units = readDecimal(charge.amount, `${field}.amount`, limit, errors)
    if (category === undefined || identity === undefined || units === undefined) continue
    totalUnits += units
    charges.push({ category, identity: identity.identity, amount: formatScaled(units, limit.scale), identityKey: identity.key })
  }
  return errors.length === before ? { charges, totalUnits } : undefined
}

// ---- The other inputs

type ParsedMaking = { kind: 'fixed'; units: bigint } | { kind: 'per_gram'; units: bigint }
type ParsedMethod = { kind: 'cost_plus'; units: bigint } | { kind: 'gold_multiplier'; units: bigint }

function readMaking(value: unknown, fixed: DecimalBound, perGram: DecimalBound, errors: PricingErrorV2[]): ParsedMaking | undefined {
  if (!isRecord(value)) {
    errors.push({ code: 'invalid_type', field: 'making', expected: 'object' })
    return undefined
  }
  const kind = readOption(value.kind, 'making.kind', ['fixed', 'per_gram'] as const, errors)
  if (kind === 'fixed') {
    const units = readDecimal(value.amount, 'making.amount', fixed, errors)
    return units === undefined ? undefined : { kind, units }
  }
  if (kind === 'per_gram') {
    const units = readDecimal(value.amountPerGram, 'making.amountPerGram', perGram, errors)
    return units === undefined ? undefined : { kind, units }
  }
  return undefined
}

function readMethod(value: unknown, errors: PricingErrorV2[]): ParsedMethod | undefined {
  if (!isRecord(value)) {
    errors.push({ code: 'invalid_type', field: 'method', expected: 'object' })
    return undefined
  }
  const kind = readOption(value.kind, 'method.kind', ['cost_plus', 'gold_multiplier'] as const, errors)
  if (kind === 'cost_plus') {
    const units = readDecimal(value.markupPercent, 'method.markupPercent', UNITLESS_BOUNDS.markupPercent, errors)
    return units === undefined ? undefined : { kind, units }
  }
  if (kind === 'gold_multiplier') {
    const units = readDecimal(value.multiplier, 'method.multiplier', UNITLESS_BOUNDS.multiplier, errors)
    return units === undefined ? undefined : { kind, units }
  }
  return undefined
}

function readTax(value: unknown, errors: PricingErrorV2[]): { mode: TaxMode; units: bigint } | undefined {
  if (!isRecord(value)) {
    errors.push({ code: 'invalid_type', field: 'tax', expected: 'object' })
    return undefined
  }
  const mode = readOption(value.mode, 'tax.mode', ['exclusive', 'inclusive'] as const, errors)
  const units = readDecimal(value.ratePercent, 'tax.ratePercent', UNITLESS_BOUNDS.taxRatePercent, errors)
  return mode === undefined || units === undefined ? undefined : { mode, units }
}

function readIncrement(value: unknown, selling: RegistryCurrency, errors: PricingErrorV2[]): bigint | undefined {
  const max = maxIncrementFor(selling)
  if (value === undefined) return 1n
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && BigInt(value) <= max) return BigInt(value)
  errors.push({ code: 'invalid_increment', field: 'increment', min: '1', max: max.toString() })
  return undefined
}

interface ParsedGold {
  mode: GoldMode
  quoteCurrency: RegistryCurrency
  quoteUnits: bigint
  quoteScale: number
  rateUnits: bigint | null
}

function readGold(value: unknown, karat: Karat | undefined, selling: RegistryCurrency, errors: PricingErrorV2[]): ParsedGold | undefined {
  if (!isRecord(value)) {
    errors.push({ code: 'invalid_type', field: 'gold', expected: 'object' })
    return undefined
  }
  const before = errors.length
  const mode = readOption(value.mode, 'gold.mode', GOLD_MODES, errors)

  let quoteCurrency: RegistryCurrency | undefined
  let quoteUnits: bigint | undefined
  let quoteScale = 0
  if (!isRecord(value.quote)) errors.push({ code: 'invalid_type', field: 'gold.quote', expected: 'object' })
  else {
    const quote = value.quote
    if (!isKarat(quote.karat)) errors.push({ code: 'unsupported_karat', field: 'gold.quote.karat', supported: SUPPORTED_KARATS })
    else if (karat !== undefined && quote.karat !== karat) errors.push({ code: 'quote_karat_mismatch', field: 'gold.quote.karat' })
    quoteCurrency = readCurrency(quote.currency, 'gold.quote.currency', errors)
    if (quoteCurrency !== undefined) {
      if (mode === 'direct' && quoteCurrency !== selling) errors.push({ code: 'quote_currency_mismatch', field: 'gold.quote.currency', expected: 'selling_currency' })
      if (mode === 'converted' && quoteCurrency === selling) errors.push({ code: 'quote_currency_mismatch', field: 'gold.quote.currency', expected: 'another_currency' })
      const limit = inputBoundsFor(quoteCurrency).goldQuotePerGram
      quoteScale = limit.scale
      quoteUnits = readDecimal(quote.amountPerGram, 'gold.quote.amountPerGram', limit, errors)
    }
  }

  let rateUnits: bigint | null = null
  if (mode === 'direct' && value.rate !== undefined) errors.push({ code: 'rate_not_allowed', field: 'gold.rate' })
  if (mode === 'converted') {
    if (value.rate === undefined) errors.push({ code: 'rate_required', field: 'gold.rate' })
    else if (!isRecord(value.rate)) errors.push({ code: 'invalid_type', field: 'gold.rate', expected: 'object' })
    else {
      const rate = value.rate
      // The selected rate must be exactly « 1 quote currency = r selling currency »; nothing is inverted or chained.
      if (quoteCurrency !== undefined && rate.base !== quoteCurrency) errors.push({ code: 'rate_pair_mismatch', field: 'gold.rate.base' })
      if (rate.quote !== selling) errors.push({ code: 'rate_pair_mismatch', field: 'gold.rate.quote' })
      rateUnits = readDecimal(rate.rate, 'gold.rate.rate', RATE_BOUND, errors) ?? null
    }
  }

  if (errors.length !== before || mode === undefined || quoteCurrency === undefined || quoteUnits === undefined) return undefined
  if (mode === 'converted' && rateUnits === null) return undefined
  return { mode, quoteCurrency, quoteUnits, quoteScale, rateUnits }
}

/**
 * Validate and price one calculated product in any registry currency. All input errors are returned together;
 * nothing is rounded, clamped, converted by default or corrected to make input fit.
 */
export function calculatePriceV2(input: PricingInputV2): PricingResultV2 {
  const raw: unknown = input
  if (!isRecord(raw)) return { ok: false, errors: [{ code: 'invalid_type', field: 'input', expected: 'object' }] }
  const errors: PricingErrorV2[] = []

  const selling = readCurrency(raw.sellingCurrency, 'sellingCurrency', errors)
  let karat: Karat | undefined
  if (isKarat(raw.karat)) karat = raw.karat
  else errors.push({ code: 'unsupported_karat', field: 'karat', supported: SUPPORTED_KARATS })
  const weight = readDecimal(raw.netWeightGrams, 'netWeightGrams', UNITLESS_BOUNDS.netWeightGrams, errors)

  // Every amount below is bounded and scaled in the selling currency, so it is read only once that is known.
  let gold: ParsedGold | undefined
  let making: ParsedMaking | undefined
  let charges: { charges: CanonicalChargeV2[]; totalUnits: bigint } | undefined
  let increment: bigint | undefined
  if (selling !== undefined) {
    const bounds = inputBoundsFor(selling)
    gold = readGold(raw.gold, karat, selling, errors)
    making = readMaking(raw.making, bounds.fixedMaking, bounds.perGramMaking, errors)
    charges = readCharges(raw.charges, bounds.charge, errors)
    increment = readIncrement(raw.increment, selling, errors)
  }
  const method = readMethod(raw.method, errors)
  const tax = readTax(raw.tax, errors)

  if (errors.length > 0) return { ok: false, errors }
  if (selling === undefined || karat === undefined || weight === undefined || !gold || !making || !charges || increment === undefined || !method || !tax) {
    throw new Error('Engine v2 validation left a value unset without reporting an error')
  }

  const { exponent, arithmetic } = currencyEntry(selling)
  const netWeight = fromScaled(weight, UNITLESS_BOUNDS.netWeightGrams.scale)
  const goldValueReference = multiply(netWeight, fromScaled(gold.quoteUnits, gold.quoteScale))
  const rate = gold.rateUnits === null ? null : fromScaled(gold.rateUnits, RATE_SCALE)
  const goldValue = rate === null ? goldValueReference : multiply(goldValueReference, rate)
  const makingCost = making.kind === 'fixed'
    ? fromScaled(making.units, arithmetic.amountScale)
    : multiply(netWeight, fromScaled(making.units, arithmetic.perGramScale))
  const chargesTotal = fromScaled(charges.totalUnits, arithmetic.amountScale)
  const valuationBasis = add(add(goldValue, makingCost), chargesTotal)
  // Markup is in hundredths of a percent, the multiplier in hundredths, the tax rate in ten-thousandths of a percent.
  const formulaOutput = method.kind === 'cost_plus'
    ? multiply(valuationBasis, fromScaled(10_000n + method.units, 4))
    : add(add(multiply(goldValue, fromScaled(method.units, 2)), makingCost), chargesTotal)
  const onePlusRate = fromScaled(1_000_000n + tax.units, 6)
  const exactNet = tax.mode === 'exclusive' ? formulaOutput : divide(formulaOutput, onePlusRate)
  const exactGross = tax.mode === 'exclusive' ? multiply(formulaOutput, onePlusRate) : formulaOutput

  let netMinor: bigint
  let grossMinor: bigint
  if (increment === 1n) {
    // k = 1: exactly engine v1's half-up rule, at the selling currency's exponent.
    netMinor = roundHalfUpToScale(exactNet, exponent)
    grossMinor = roundHalfUpToScale(exactGross, exponent)
  } else {
    // k > 1: the increment applies to gross only; net is extracted from the rounded gross.
    grossMinor = roundHalfUpToIncrement(exactGross, exponent, increment)
    netMinor = roundHalfUpToScale(divide(fromScaled(grossMinor, exponent), onePlusRate), exponent)
  }

  if (grossMinor > REGISTRY_MAX_MINOR_AMOUNT) errors.push({ code: 'unrepresentable_amount', field: 'grossMinor', maximum: formatScaled(REGISTRY_MAX_MINOR_AMOUNT, exponent) })
  if (grossMinor < 1n) errors.push({ code: 'below_minimum_price', field: 'grossMinor', minimum: formatScaled(increment, exponent) })
  if (netMinor < 1n) errors.push({ code: 'below_minimum_price', field: 'netMinor', minimum: formatScaled(1n, exponent) })
  if (errors.length > 0) return { ok: false, errors }

  const roundedGross = fromScaled(grossMinor, exponent)
  const incrementAdjustment = add(roundedGross, rational(-exactGross.numerator, exactGross.denominator))
  // Below-basis flag: engine v1's exact comparison; with an increment, also the final net.
  const belowValuationBasis = compare(exactNet, valuationBasis) < 0
    || (increment > 1n && compare(fromScaled(netMinor, exponent), valuationBasis) < 0)

  const quoteScale = gold.quoteScale
  const quote = { karat, currency: gold.quoteCurrency, amountPerGram: formatScaled(gold.quoteUnits, quoteScale) }
  const canonicalGold: CanonicalGoldBasisV2 = gold.mode === 'direct' || gold.rateUnits === null
    ? { mode: 'direct', quote }
    : { mode: 'converted', quote, rate: { base: gold.quoteCurrency, quote: selling, rate: formatScaled(gold.rateUnits, RATE_SCALE), direction: RATE_DIRECTION } }

  return {
    ok: true,
    value: {
      input: {
        sellingCurrency: selling,
        karat,
        netWeightGrams: formatScaled(weight, UNITLESS_BOUNDS.netWeightGrams.scale),
        gold: canonicalGold,
        making: making.kind === 'fixed'
          ? { kind: 'fixed', amount: formatScaled(making.units, arithmetic.amountScale) }
          : { kind: 'per_gram', amountPerGram: formatScaled(making.units, arithmetic.perGramScale) },
        charges: charges.charges,
        method: method.kind === 'cost_plus'
          ? { kind: 'cost_plus', markupPercent: formatScaled(method.units, UNITLESS_BOUNDS.markupPercent.scale) }
          : { kind: 'gold_multiplier', multiplier: formatScaled(method.units, UNITLESS_BOUNDS.multiplier.scale) },
        tax: { mode: tax.mode, ratePercent: formatScaled(tax.units, UNITLESS_BOUNDS.taxRatePercent.scale) },
        increment: Number(increment),
      },
      rule: { currency: selling, exponent, mode: REGISTRY_ROUNDING_MODE, increment: Number(increment) },
      goldValueReference,
      rate,
      goldValue,
      makingCost,
      chargesTotal,
      valuationBasis,
      formulaOutput,
      exactNet,
      exactGross,
      netMinor,
      taxMinor: grossMinor - netMinor,
      grossMinor,
      incrementAdjustment,
      belowValuationBasis,
      legalTaxRule: UNSUPPORTED_TAX_RULE,
    },
  }
}
