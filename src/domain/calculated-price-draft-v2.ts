// Engine v2 (the current multi-currency pricing engine): its draft identity, conversion snapshot and digest.
//
// Engine v2 has its own identifier; engine v1's (`CALCULATED_DRAFT_ENGINE`) is unchanged and keeps reading every
// existing draft. A v2 draft binds, by value, the quote, the exchange-rate profile and rate entry it used (converted
// drafts only) and the store pricing rules (or « none, k = 1 »); the binding, the canonical input, the result and the
// exact evidence form one canonical text, built with engine v1's `canonicalJson`, whose SHA-256 is the digest.
// Readers dispatch on the engine identifier and fail closed on anything else.
//
// Pure: no database, clock or network. Ids and revisions are whatever the database storage assigns; nothing is stored
// here.

import {
  CALCULATED_DRAFT_ENGINE,
  MAX_CALCULATED_DRAFT_ID,
  canonicalJson,
  isCalculatedDraftEvidence,
  type CalculatedDraftEvidence,
} from './calculated-price-draft'
import { MAX_IDENTITY_COMPONENT_LENGTH, type Karat } from './calculated-pricing'
import type { CalculatedPriceV2 } from './calculated-pricing-v2'
import { REGISTRY_ROUNDING_MODE, currencyEntry, isRegistryCurrency, type RegistryCurrency } from './currency-registry'
import { rational, type Rational } from './exact-rational'
import { parseRate, type RateDirection } from './exchange-rate'
import { maxIncrementFor } from './pricing-bounds-v2'

/** Engine v2's identifier, as stored with every v2 draft. */
export const R29_ENGINE_ID = 'r29-multi-currency-pricing-v1'

/** The four profile kinds, descriptive only: no arithmetic, bound or rule depends on them. */
export const PROFILE_KINDS = Object.freeze(['official', 'supplier', 'market', 'custom'] as const)
export type ProfileKind = (typeof PROFILE_KINDS)[number]

export interface QuoteBindingV2 {
  readonly quoteId: number
  readonly karat: Karat
  readonly currency: RegistryCurrency
  readonly revision: number
  readonly amountPerGram: string
}

export interface ProfileBindingV2 {
  readonly profileId: number
  readonly kind: ProfileKind
  /** The owner's label, copied by value. */
  readonly label: string
}

export interface RateEntryBindingV2 {
  readonly rateEntryId: number
  readonly revision: number
  readonly base: RegistryCurrency
  readonly quote: RegistryCurrency
  readonly rate: string
  readonly direction: RateDirection
}

/** The store pricing rules the draft used: none recorded (k = 1), or one revision and its shop increment k. */
export type StoreRulesBindingV2 =
  | { readonly kind: 'none'; readonly increment: 1 }
  | { readonly kind: 'revision'; readonly revisionId: number; readonly revision: number; readonly increment: number }

export interface DraftBindingsV2 {
  readonly quote: QuoteBindingV2
  /** Null in direct mode; the explicitly selected profile in converted mode. */
  readonly profile: ProfileBindingV2 | null
  /** Null in direct mode; that profile's active entry for the pair in converted mode. */
  readonly rateEntry: RateEntryBindingV2 | null
  readonly storeRules: StoreRulesBindingV2
}

export type BindingProblem =
  | 'invalid_id'
  | 'quote_mismatch'
  | 'profile_required'
  | 'profile_not_allowed'
  | 'invalid_profile'
  | 'rate_entry_required'
  | 'rate_entry_not_allowed'
  | 'rate_entry_mismatch'
  | 'store_rules_mismatch'
  /** A binding object missing a field, holding an unexpected one, or not a plain object. */
  | 'invalid_shape'
  /** Store rules other than the two supported variants: « none » with k = 1, or « revision » with its ids and k. */
  | 'invalid_store_rules'

type Fields = Record<string, unknown>

function isPlainObject(value: unknown): value is Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** A plain object with exactly these fields, nothing missing and nothing extra. */
function hasExactFields(value: unknown, fields: readonly string[]): value is Fields {
  return isPlainObject(value) && Object.keys(value).sort().join(',') === [...fields].sort().join(',')
}

const BINDINGS_FIELDS = ['quote', 'profile', 'rateEntry', 'storeRules'] as const
const QUOTE_BINDING_FIELDS = ['quoteId', 'karat', 'currency', 'revision', 'amountPerGram'] as const
const PROFILE_BINDING_FIELDS = ['profileId', 'kind', 'label'] as const
const RATE_ENTRY_BINDING_FIELDS = ['rateEntryId', 'revision', 'base', 'quote', 'rate', 'direction'] as const
const STORE_RULES_NONE_FIELDS = ['kind', 'increment'] as const
const STORE_RULES_REVISION_FIELDS = ['kind', 'revisionId', 'revision', 'increment'] as const

function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_CALCULATED_DRAFT_ID
}

const INVALID_LABEL_CHARACTER = /[\p{Cc}\p{Cf}\p{Cs}]/u

/** A label as stored: NFC, trimmed, not empty, at most 256 UTF-16 code units, no control or format character. */
export function isStoredProfileLabel(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > MAX_IDENTITY_COMPONENT_LENGTH) return false
  return value === value.normalize('NFC') && value === value.trim() && !INVALID_LABEL_CHARACTER.test(value)
}

/**
 * Only the two supported store-rules variants: « none », exactly `{ kind, increment: 1 }`, or « revision »,
 * exactly `{ kind, revisionId, revision, increment }` with valid ids and the increment the calculation used.
 * Unknown kinds, missing or extra fields and non-integer increments are refused, never normalized.
 */
function checkStoreRules(value: unknown, increment: number, problems: BindingProblem[]): void {
  if (!isPlainObject(value)) {
    problems.push('invalid_store_rules')
    return
  }
  if (value.kind === 'none') {
    if (!hasExactFields(value, STORE_RULES_NONE_FIELDS) || value.increment !== 1) problems.push('invalid_store_rules')
    if (increment !== 1) problems.push('store_rules_mismatch')
    return
  }
  if (value.kind === 'revision') {
    if (!hasExactFields(value, STORE_RULES_REVISION_FIELDS) || typeof value.increment !== 'number' || !Number.isSafeInteger(value.increment) || value.increment < 1) {
      problems.push('invalid_store_rules')
      return
    }
    if (!isId(value.revisionId) || !isId(value.revision)) problems.push('invalid_id')
    if (value.increment !== increment) problems.push('store_rules_mismatch')
    return
  }
  problems.push('invalid_store_rules')
}

/**
 * Whether the bindings describe exactly the calculation in `price`, in their exact stored shape. A digest is never
 * built over bindings that disagree with the arithmetic or carry anything unexpected (fail closed). Runtime values
 * that do not match the TypeScript type are checked too: this function never throws on them.
 */
export function checkBindingsV2(bindings: DraftBindingsV2, price: CalculatedPriceV2): readonly BindingProblem[] {
  const raw: unknown = bindings
  if (!hasExactFields(raw, BINDINGS_FIELDS)) return ['invalid_shape']
  const problems: BindingProblem[] = []
  const { gold } = price.input

  const quote = raw.quote
  if (!hasExactFields(quote, QUOTE_BINDING_FIELDS)) problems.push('invalid_shape')
  else {
    if (!isId(quote.quoteId) || !isId(quote.revision)) problems.push('invalid_id')
    if (quote.karat !== gold.quote.karat || quote.currency !== gold.quote.currency || quote.amountPerGram !== gold.quote.amountPerGram) problems.push('quote_mismatch')
  }

  const { profile, rateEntry } = raw
  if (gold.mode === 'direct') {
    if (profile !== null) problems.push('profile_not_allowed')
    if (rateEntry !== null) problems.push('rate_entry_not_allowed')
  } else {
    if (profile === null) problems.push('profile_required')
    else if (!hasExactFields(profile, PROFILE_BINDING_FIELDS)) problems.push('invalid_shape')
    else if (!isId(profile.profileId) || !(PROFILE_KINDS as readonly unknown[]).includes(profile.kind) || !isStoredProfileLabel(profile.label)) problems.push('invalid_profile')
    if (rateEntry === null) problems.push('rate_entry_required')
    else if (!hasExactFields(rateEntry, RATE_ENTRY_BINDING_FIELDS)) problems.push('invalid_shape')
    else {
      if (!isId(rateEntry.rateEntryId) || !isId(rateEntry.revision)) problems.push('invalid_id')
      const parsed = parseRate(rateEntry.rate)
      if (rateEntry.base !== gold.rate.base || rateEntry.quote !== gold.rate.quote || rateEntry.direction !== gold.rate.direction
        || !parsed.ok || parsed.canonical !== rateEntry.rate || rateEntry.rate !== gold.rate.rate) problems.push('rate_entry_mismatch')
    }
  }

  checkStoreRules(raw.storeRules, price.rule.increment, problems)
  return [...new Set(problems)]
}

/** Signed reduced fraction "n/d" (d > 0); the increment adjustment may be negative. */
export function signedRationalText(value: Rational): string {
  return `${value.numerator}/${value.denominator}`
}

const SIGNED_RATIONAL_TEXT = /^(-?)(0|[1-9][0-9]*)\/([1-9][0-9]*)$/

/** Reads "n/d" or "-n/d" back, only in its reduced stored form (no "-0/1"). */
export function parseSignedRationalText(text: unknown): Rational | null {
  if (typeof text !== 'string' || text.length > 600) return null
  const match = SIGNED_RATIONAL_TEXT.exec(text)
  if (!match) return null
  const magnitude = BigInt(match[2])
  const value = rational(match[1] === '-' ? -magnitude : magnitude, BigInt(match[3]))
  return signedRationalText(value) === text ? value : null
}

/** Exact terms of the conversion snapshot, as reduced fractions, plus the rule applied. */
export interface CalculatedDraftEvidenceV2 {
  readonly engine: typeof R29_ENGINE_ID
  readonly goldValueReference: string
  /** The rate as a fraction, or null in direct mode. */
  readonly rate: string | null
  readonly goldValue: string
  readonly makingCost: string
  readonly chargesTotal: string
  readonly valuationBasis: string
  readonly formulaOutput: string
  readonly exactNet: string
  readonly exactGross: string
  readonly incrementAdjustment: string
  readonly rule: { readonly currency: RegistryCurrency; readonly exponent: number; readonly mode: typeof REGISTRY_ROUNDING_MODE; readonly increment: number }
  readonly legalTaxRule: 'unsupported'
}

export function evidenceOfV2(price: CalculatedPriceV2): CalculatedDraftEvidenceV2 {
  return {
    engine: R29_ENGINE_ID,
    goldValueReference: signedRationalText(price.goldValueReference),
    rate: price.rate === null ? null : signedRationalText(price.rate),
    goldValue: signedRationalText(price.goldValue),
    makingCost: signedRationalText(price.makingCost),
    chargesTotal: signedRationalText(price.chargesTotal),
    valuationBasis: signedRationalText(price.valuationBasis),
    formulaOutput: signedRationalText(price.formulaOutput),
    exactNet: signedRationalText(price.exactNet),
    exactGross: signedRationalText(price.exactGross),
    incrementAdjustment: signedRationalText(price.incrementAdjustment),
    rule: { ...price.rule },
    legalTaxRule: 'unsupported',
  }
}

const NON_NEGATIVE_TERMS = ['goldValueReference', 'goldValue', 'makingCost', 'chargesTotal', 'valuationBasis', 'formulaOutput', 'exactNet', 'exactGross'] as const
const EVIDENCE_V2_FIELDS = [...NON_NEGATIVE_TERMS, 'engine', 'rate', 'incrementAdjustment', 'rule', 'legalTaxRule'].sort()

function isNonNegativeTerm(value: unknown): boolean {
  const parsed = parseSignedRationalText(value)
  return parsed !== null && parsed.numerator >= 0n
}

/** Engine v2 evidence in its exact stored shape, nothing missing and nothing extra. */
export function isCalculatedDraftEvidenceV2(value: unknown): value is CalculatedDraftEvidenceV2 {
  if (!isPlainObject(value)) return false
  if (Object.keys(value).sort().join(',') !== EVIDENCE_V2_FIELDS.join(',')) return false
  if (value.engine !== R29_ENGINE_ID || value.legalTaxRule !== 'unsupported') return false
  if (!NON_NEGATIVE_TERMS.every((key) => isNonNegativeTerm(value[key]))) return false
  if (value.rate !== null) {
    const rate = parseSignedRationalText(value.rate)
    if (rate === null || rate.numerator <= 0n) return false
  }
  if (parseSignedRationalText(value.incrementAdjustment) === null) return false
  return isStoredRoundingRule(value.rule)
}

/**
 * A stored rounding rule, checked against the immutable registry: a supported currency, its registry exponent
 * exactly, the registry's rounding mode, and an increment that is a safe integer from 1 to
 * `maxIncrementFor(currency)`. A mismatch makes the evidence unreadable; nothing is normalized or repaired.
 */
function isStoredRoundingRule(rule: unknown): boolean {
  if (!hasExactFields(rule, ['currency', 'exponent', 'mode', 'increment'])) return false
  if (!isRegistryCurrency(rule.currency)) return false
  if (rule.exponent !== currencyEntry(rule.currency).exponent) return false
  if (rule.mode !== REGISTRY_ROUNDING_MODE) return false
  const { increment } = rule
  return typeof increment === 'number' && Number.isSafeInteger(increment) && increment >= 1 && BigInt(increment) <= maxIncrementFor(rule.currency)
}

/** What the owner saw before saving: minor units as canonical integer strings. */
export interface CalculatedDraftPreviewV2 {
  readonly netMinor: string
  readonly taxMinor: string
  readonly grossMinor: string
  readonly belowValuationBasis: boolean
}

export function previewOfV2(price: CalculatedPriceV2): CalculatedDraftPreviewV2 {
  return { netMinor: price.netMinor.toString(), taxMinor: price.taxMinor.toString(), grossMinor: price.grossMinor.toString(), belowValuationBasis: price.belowValuationBasis }
}

/**
 * Everything a later approval binds to, in one canonical text; its SHA-256 is the draft's
 * calculation digest. Refuses bindings that disagree with the calculation.
 */
export function calculationDigestTextV2(bindings: DraftBindingsV2, price: CalculatedPriceV2): string {
  const problems = checkBindingsV2(bindings, price)
  if (problems.length > 0) throw new RangeError(`The bindings do not describe this calculation: ${problems.join(', ')}`)
  return canonicalJson({
    engine: R29_ENGINE_ID,
    bindings: JSON.parse(JSON.stringify(bindings)) as unknown,
    input: JSON.parse(JSON.stringify(price.input)) as unknown,
    result: previewOfV2(price),
    evidence: evidenceOfV2(price),
  })
}

export type DraftEvidenceReading =
  | { readonly ok: true; readonly engine: 'v1'; readonly evidence: CalculatedDraftEvidence }
  | { readonly ok: true; readonly engine: 'v2'; readonly evidence: CalculatedDraftEvidenceV2 }
  | { readonly ok: false; readonly reason: 'unreadable' }

/**
 * Reader dispatch on the stored engine identifier: engine v1's evidence goes to engine v1's own validator,
 * engine v2's to this module's, and any other identifier or shape is unreadable. Nothing converts v1 drafts to v2.
 */
export function readDraftEvidence(value: unknown): DraftEvidenceReading {
  if (!isPlainObject(value)) return { ok: false, reason: 'unreadable' }
  if (value.engine === CALCULATED_DRAFT_ENGINE) return isCalculatedDraftEvidence(value) ? { ok: true, engine: 'v1', evidence: value } : { ok: false, reason: 'unreadable' }
  if (value.engine === R29_ENGINE_ID) return isCalculatedDraftEvidenceV2(value) ? { ok: true, engine: 'v2', evidence: value } : { ok: false, reason: 'unreadable' }
  return { ok: false, reason: 'unreadable' }
}

