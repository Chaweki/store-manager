// Engine v1, the retired calculated-pricing engine: pure gold valuation, making,
// itemized charges, method A/B, exclusive/inclusive tax arithmetic.
//
// Isolated on purpose: it has no database,
// clock, network, quote lifecycle, persistence, promotion or checkout logic,
// and it leaves fixed/custom pricing (active-price.ts) untouched.
//
// Tax here is arithmetic on an explicitly supplied mode and rate. It selects
// no jurisdiction, rate or legal treatment and is not legally validated: every
// result carries `legalTaxRule: unsupported` so later approval, publication or
// checkout code must fail closed until a validated rule exists.

import {
  add,
  compare,
  divide,
  formatScaled,
  fromScaled,
  multiply,
  parseScaledDecimal,
  roundHalfUpToScale,
  type DecimalParseFailure,
  type Rational,
} from './exact-rational'

export const SUPPORTED_KARATS = Object.freeze([18, 21, 22, 24] as const)
export type Karat = (typeof SUPPORTED_KARATS)[number]

/** Quotes are USD per net gram and engine v1 supports no FX, so prices are USD only. */
export const CALCULATED_PRICING_CURRENCY = 'USD'
const SUPPORTED_CURRENCIES = Object.freeze([CALCULATED_PRICING_CURRENCY] as const)

/** Eligible itemized charges. Making is the separate M term, never a charge. */
export const CHARGE_CATEGORIES = Object.freeze(['gemstone', 'setting', 'finishing', 'certification', 'packaging', 'third_party_production'] as const)
export type ChargeCategory = (typeof CHARGE_CATEGORIES)[number]

export interface DecimalBound {
  /** Maximum fractional digits; the value is held as units of 10^-scale. */
  readonly scale: number
  readonly min: bigint
  readonly minInclusive: boolean
  /** Inclusive. */
  readonly max: bigint
}

const bound = (scale: number, min: bigint, minInclusive: boolean, max: bigint): DecimalBound => Object.freeze({ scale, min, minInclusive, max })

/** Per-input bounds and scales (engine v1's input contract). No aggregate price cap exists. */
export const CALCULATED_PRICING_BOUNDS = Object.freeze({
  /** (0, 1000.000] g */
  netWeightGrams: bound(3, 0n, false, 1_000_000n),
  /** (0, 100000.0000] USD per net gram of the exact karat */
  goldQuoteUsdPerGram: bound(4, 0n, false, 1_000_000_000n),
  /** [0, 1000000.00] USD */
  fixedMakingUsd: bound(2, 0n, true, 100_000_000n),
  /** [0, 10000.0000] USD per net gram */
  perGramMakingUsdPerGram: bound(4, 0n, true, 100_000_000n),
  /** [0, 1000000.00] USD for each charge */
  chargeUsd: bound(2, 0n, true, 100_000_000n),
  /** [0, 500.00] percent */
  markupPercent: bound(2, 0n, true, 50_000n),
  /** [0.01, 10.00] */
  multiplier: bound(2, 1n, true, 1_000n),
  /** [0, 100.0000] percent */
  taxRatePercent: bound(4, 0n, true, 1_000_000n),
})

/** Longest identity component, in UTF-16 code units after normalization (technical bound). */
export const MAX_IDENTITY_COMPONENT_LENGTH = 256

/**
 * Largest minor-unit amount the existing `Money.amountMinor: number`
 * consumers can hold exactly. A representation limit, not a business cap.
 */
export const MAX_SAFE_MINOR_AMOUNT = BigInt(Number.MAX_SAFE_INTEGER)

/** A supplier invoice line (all three parts) or an internally assigned UUID service ID. */
export type ChargeIdentity =
  | { readonly kind: 'invoice_line'; readonly supplierId: string; readonly invoiceId: string; readonly lineId: string }
  | { readonly kind: 'service'; readonly serviceId: string }

export interface ChargeInput {
  readonly category: ChargeCategory
  readonly identity: ChargeIdentity
  readonly amountUsd: string
}

export type MakingInput =
  | { readonly kind: 'fixed'; readonly amountUsd: string }
  | { readonly kind: 'per_gram'; readonly usdPerGram: string }

/** Method A, `cost_plus`: P = B × (1 + markup). Method B, `gold_multiplier`: P = G × multiplier + M + C. */
export type MethodInput =
  | { readonly kind: 'cost_plus'; readonly markupPercent: string }
  | { readonly kind: 'gold_multiplier'; readonly multiplier: string }

/** Exclusive: P is the net and tax is added. Inclusive: P is the gross and the net is extracted. */
export type TaxMode = 'exclusive' | 'inclusive'

export interface CalculatedPricingInput {
  /** Currency the product is priced in. Must be USD: a USD quote never prices another currency. */
  readonly pricingCurrency: string
  readonly karat: Karat
  readonly netWeightGrams: string
  /** The quote the caller selected for exactly this karat; quote lifecycle is a later phase. */
  readonly goldQuote: { readonly karat: Karat; readonly currency: string; readonly usdPerGram: string }
  readonly making: MakingInput
  readonly charges: readonly ChargeInput[]
  readonly method: MethodInput
  readonly tax: { readonly mode: TaxMode; readonly ratePercent: string }
}

export interface CanonicalCharge extends ChargeInput {
  /** Injective key over the normalized identity; equal keys are the same economic charge. */
  readonly identityKey: string
}

/** Accepted input at one canonical form: decimals padded to their contract scale, identities normalized. */
export interface CanonicalPricingInput extends CalculatedPricingInput {
  readonly pricingCurrency: typeof CALCULATED_PRICING_CURRENCY
  readonly goldQuote: { readonly karat: Karat; readonly currency: typeof CALCULATED_PRICING_CURRENCY; readonly usdPerGram: string }
  readonly charges: readonly CanonicalCharge[]
}

/** Engine v1 has no legally validated tax rule; every result says so. */
export interface TaxRuleResolution {
  readonly status: 'unsupported'
  readonly reason: 'no_legally_validated_rule'
}

export const UNSUPPORTED_TAX_RULE: TaxRuleResolution = Object.freeze({ status: 'unsupported', reason: 'no_legally_validated_rule' })

export interface CalculatedPrice {
  readonly input: CanonicalPricingInput
  /** G = netWeight × quote */
  readonly goldValue: Rational
  /** M = fixed making, or per-gram making × netWeight */
  readonly makingCost: Rational
  /** C = sum of the distinct eligible charges */
  readonly chargesTotal: Rational
  /** B = G + M + C, a valuation basis, not a verified acquisition cost */
  readonly valuationBasis: Rational
  /** P, before tax treatment */
  readonly formulaOutput: Rational
  readonly exactNet: Rational
  readonly exactGross: Rational
  /** Cents, half-up from the exact values; always within MAX_SAFE_MINOR_AMOUNT. */
  readonly netMinor: bigint
  /** grossMinor − netMinor, never independently rounded */
  readonly taxMinor: bigint
  readonly grossMinor: bigint
  /** Exact pre-tax net < exact B, compared before any rounding. Needs owner acknowledgement later; it is not a loss claim. */
  readonly belowValuationBasis: boolean
  readonly legalTaxRule: TaxRuleResolution
}

export type ChargeIdentityFailure = 'not_a_string' | 'empty' | 'too_long' | 'invalid_character' | 'not_a_uuid'

export type PricingError =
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
  | { readonly code: 'below_minimum_price'; readonly field: 'netMinor' | 'grossMinor'; readonly minimum: string }
  | { readonly code: 'unrepresentable_amount'; readonly field: 'grossMinor'; readonly maximum: string }

export type CalculatedPricingResult =
  | { readonly ok: true; readonly value: CalculatedPrice }
  | { readonly ok: false; readonly errors: readonly PricingError[] }

export function isSafeMinorAmount(minor: bigint): boolean {
  return minor >= 0n && minor <= MAX_SAFE_MINOR_AMOUNT
}

type Fields = Record<string, unknown>

function isRecord(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isKarat(value: unknown): value is Karat {
  return typeof value === 'number' && (SUPPORTED_KARATS as readonly number[]).includes(value)
}

function readDecimal(value: unknown, field: string, limit: DecimalBound, errors: PricingError[]): bigint | undefined {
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

function readOption<T extends string>(value: unknown, field: string, allowed: readonly T[], errors: PricingError[]): T | undefined {
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T
  errors.push({ code: 'unsupported_option', field, allowed })
  return undefined
}

const EDGE_WHITE_SPACE = /^\p{White_Space}+|\p{White_Space}+$/gu
// Control, format (zero-width, bidi marks, BOM) and lone surrogate code points
// would let visually identical identities evade duplicate detection.
const INVALID_IDENTITY_CHARACTER = /[\p{Cc}\p{Cf}\p{Cs}]/u
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** NFC, then trim surrounding Unicode white space. Case is preserved: external IDs may be case-sensitive. */
function readIdentityComponent(value: unknown, field: string, errors: PricingError[]): string | undefined {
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

function readIdentity(value: unknown, field: string, errors: PricingError[]): { identity: ChargeIdentity; key: string } | undefined {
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
    // UUID text is case-insensitive (RFC 9562), so its canonical form is lower case.
    const serviceId = raw.toLowerCase()
    return { identity: { kind, serviceId }, key: JSON.stringify([kind, serviceId]) }
  }
  return undefined
}

function readCharges(value: unknown, errors: PricingError[]): { charges: CanonicalCharge[]; totalCents: bigint } | undefined {
  if (!Array.isArray(value)) {
    errors.push({ code: 'invalid_type', field: 'charges', expected: 'array' })
    return undefined
  }
  const before = errors.length
  const firstIndexByKey = new Map<string, number>()
  const charges: CanonicalCharge[] = []
  let totalCents = 0n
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
    const cents = readDecimal(charge.amountUsd, `${field}.amountUsd`, CALCULATED_PRICING_BOUNDS.chargeUsd, errors)
    if (category === undefined || identity === undefined || cents === undefined) continue
    totalCents += cents
    charges.push({ category, identity: identity.identity, amountUsd: formatScaled(cents, 2), identityKey: identity.key })
  }
  return errors.length === before ? { charges, totalCents } : undefined
}

type ParsedMaking = { kind: 'fixed'; cents: bigint } | { kind: 'per_gram'; units: bigint }
type ParsedMethod = { kind: 'cost_plus'; units: bigint } | { kind: 'gold_multiplier'; units: bigint }

function readMaking(value: unknown, errors: PricingError[]): ParsedMaking | undefined {
  if (!isRecord(value)) {
    errors.push({ code: 'invalid_type', field: 'making', expected: 'object' })
    return undefined
  }
  const kind = readOption(value.kind, 'making.kind', ['fixed', 'per_gram'] as const, errors)
  if (kind === 'fixed') {
    const cents = readDecimal(value.amountUsd, 'making.amountUsd', CALCULATED_PRICING_BOUNDS.fixedMakingUsd, errors)
    return cents === undefined ? undefined : { kind, cents }
  }
  if (kind === 'per_gram') {
    const units = readDecimal(value.usdPerGram, 'making.usdPerGram', CALCULATED_PRICING_BOUNDS.perGramMakingUsdPerGram, errors)
    return units === undefined ? undefined : { kind, units }
  }
  return undefined
}

function readMethod(value: unknown, errors: PricingError[]): ParsedMethod | undefined {
  if (!isRecord(value)) {
    errors.push({ code: 'invalid_type', field: 'method', expected: 'object' })
    return undefined
  }
  const kind = readOption(value.kind, 'method.kind', ['cost_plus', 'gold_multiplier'] as const, errors)
  if (kind === 'cost_plus') {
    const units = readDecimal(value.markupPercent, 'method.markupPercent', CALCULATED_PRICING_BOUNDS.markupPercent, errors)
    return units === undefined ? undefined : { kind, units }
  }
  if (kind === 'gold_multiplier') {
    const units = readDecimal(value.multiplier, 'method.multiplier', CALCULATED_PRICING_BOUNDS.multiplier, errors)
    return units === undefined ? undefined : { kind, units }
  }
  return undefined
}

function readTax(value: unknown, errors: PricingError[]): { mode: TaxMode; units: bigint } | undefined {
  if (!isRecord(value)) {
    errors.push({ code: 'invalid_type', field: 'tax', expected: 'object' })
    return undefined
  }
  const mode = readOption(value.mode, 'tax.mode', ['exclusive', 'inclusive'] as const, errors)
  const units = readDecimal(value.ratePercent, 'tax.ratePercent', CALCULATED_PRICING_BOUNDS.taxRatePercent, errors)
  return mode === undefined || units === undefined ? undefined : { mode, units }
}

function readCurrency(value: unknown, field: string, errors: PricingError[]): boolean {
  if (value === CALCULATED_PRICING_CURRENCY) return true
  errors.push({ code: 'unsupported_currency', field, supported: SUPPORTED_CURRENCIES })
  return false
}

/**
 * Validate and price one calculated product. All input errors are returned
 * together; nothing is rounded, clamped or corrected to make input fit.
 */
export function calculatePrice(input: CalculatedPricingInput): CalculatedPricingResult {
  const raw: unknown = input
  if (!isRecord(raw)) return { ok: false, errors: [{ code: 'invalid_type', field: 'input', expected: 'object' }] }
  const errors: PricingError[] = []

  readCurrency(raw.pricingCurrency, 'pricingCurrency', errors)
  let karat: Karat | undefined
  if (isKarat(raw.karat)) karat = raw.karat
  else errors.push({ code: 'unsupported_karat', field: 'karat', supported: SUPPORTED_KARATS })
  const weight = readDecimal(raw.netWeightGrams, 'netWeightGrams', CALCULATED_PRICING_BOUNDS.netWeightGrams, errors)

  let quote: bigint | undefined
  if (!isRecord(raw.goldQuote)) errors.push({ code: 'invalid_type', field: 'goldQuote', expected: 'object' })
  else {
    const goldQuote = raw.goldQuote
    if (!isKarat(goldQuote.karat)) errors.push({ code: 'unsupported_karat', field: 'goldQuote.karat', supported: SUPPORTED_KARATS })
    else if (karat !== undefined && goldQuote.karat !== karat) errors.push({ code: 'quote_karat_mismatch', field: 'goldQuote.karat' })
    readCurrency(goldQuote.currency, 'goldQuote.currency', errors)
    quote = readDecimal(goldQuote.usdPerGram, 'goldQuote.usdPerGram', CALCULATED_PRICING_BOUNDS.goldQuoteUsdPerGram, errors)
  }

  const making = readMaking(raw.making, errors)
  const charges = readCharges(raw.charges, errors)
  const method = readMethod(raw.method, errors)
  const tax = readTax(raw.tax, errors)

  if (errors.length > 0) return { ok: false, errors }
  if (karat === undefined || weight === undefined || quote === undefined || !making || !charges || !method || !tax) {
    throw new Error('Calculated pricing validation left a value unset without reporting an error')
  }

  const netWeight = fromScaled(weight, 3)
  const goldValue = multiply(netWeight, fromScaled(quote, 4))
  const makingCost = making.kind === 'fixed' ? fromScaled(making.cents, 2) : multiply(netWeight, fromScaled(making.units, 4))
  const chargesTotal = fromScaled(charges.totalCents, 2)
  const valuationBasis = add(add(goldValue, makingCost), chargesTotal)
  // Markup is in hundredths of a percent, so 1 + markup = (10000 + units) / 10000.
  const formulaOutput = method.kind === 'cost_plus'
    ? multiply(valuationBasis, fromScaled(10_000n + method.units, 4))
    : add(add(multiply(goldValue, fromScaled(method.units, 2)), makingCost), chargesTotal)
  // The rate is in ten-thousandths of a percent, so 1 + rate = (1000000 + units) / 1000000.
  const onePlusRate = fromScaled(1_000_000n + tax.units, 6)
  const exactNet = tax.mode === 'exclusive' ? formulaOutput : divide(formulaOutput, onePlusRate)
  const exactGross = tax.mode === 'exclusive' ? multiply(formulaOutput, onePlusRate) : formulaOutput
  const netMinor = roundHalfUpToScale(exactNet, 2)
  const grossMinor = roundHalfUpToScale(exactGross, 2)

  if (!isSafeMinorAmount(grossMinor)) errors.push({ code: 'unrepresentable_amount', field: 'grossMinor', maximum: formatScaled(MAX_SAFE_MINOR_AMOUNT, 2) })
  if (grossMinor < 1n) errors.push({ code: 'below_minimum_price', field: 'grossMinor', minimum: '0.01' })
  if (netMinor < 1n) errors.push({ code: 'below_minimum_price', field: 'netMinor', minimum: '0.01' })
  if (errors.length > 0) return { ok: false, errors }

  const limits = CALCULATED_PRICING_BOUNDS
  return {
    ok: true,
    value: {
      input: {
        pricingCurrency: CALCULATED_PRICING_CURRENCY,
        karat,
        netWeightGrams: formatScaled(weight, limits.netWeightGrams.scale),
        goldQuote: { karat, currency: CALCULATED_PRICING_CURRENCY, usdPerGram: formatScaled(quote, limits.goldQuoteUsdPerGram.scale) },
        making: making.kind === 'fixed'
          ? { kind: 'fixed', amountUsd: formatScaled(making.cents, limits.fixedMakingUsd.scale) }
          : { kind: 'per_gram', usdPerGram: formatScaled(making.units, limits.perGramMakingUsdPerGram.scale) },
        charges: charges.charges,
        method: method.kind === 'cost_plus'
          ? { kind: 'cost_plus', markupPercent: formatScaled(method.units, limits.markupPercent.scale) }
          : { kind: 'gold_multiplier', multiplier: formatScaled(method.units, limits.multiplier.scale) },
        tax: { mode: tax.mode, ratePercent: formatScaled(tax.units, limits.taxRatePercent.scale) },
      },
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
      belowValuationBasis: compare(exactNet, valuationBasis) < 0,
      legalTaxRule: UNSUPPORTED_TAX_RULE,
    },
  }
}
