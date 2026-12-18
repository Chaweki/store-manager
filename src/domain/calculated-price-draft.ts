// Calculated-price drafts (the retired calculated-pricing engine, v1).
//
// A draft records the owner's exact calculated-pricing inputs for one product,
// the gold quote it was calculated with, and engine v1's result and
// evidence. It is a draft only: it never becomes, replaces or changes the
// product's selling price, and nothing here approves or publishes a price.
//
// Pure on purpose: no database, clock, network or Payload. The arithmetic is
// engine v1's (calculated-pricing.ts), reached through the gold-quote
// binding (gold-quote.ts); this module never re-implements it. The
// database guards in migration 20261105_200903_v209_calculated_price_drafts stay
// authoritative for persistence; this module checks transport, history and
// display invariants and fails closed.

import { CALCULATED_PRICING_CURRENCY, type CalculatedPrice, type CalculatedPricingInput, type ChargeInput, type Karat, type MakingInput, type MethodInput, type TaxMode } from './calculated-pricing'
import { MAX_DECIMAL_INPUT_LENGTH, rational, type Rational } from './exact-rational'
import { MAX_GOLD_QUOTE_ID, isKarat, type GoldQuoteAuthor, type GoldQuoteBinding } from './gold-quote'

/** Names the arithmetic a stored result came from; part of the evidence and the digest. */
export const CALCULATED_DRAFT_ENGINE = 'v2-09-phase1-calculated-pricing'

/**
 * Whole-request envelope: 1 MiB of UTF-8 for one save, all charges included.
 * A technical resource limit, not a business cap on price, cost or charge count.
 */
export const MAX_CALCULATED_DRAFT_REQUEST_BYTES = 1_048_576

/** Draft ids are PostgreSQL `serial` (32-bit) values, like quote ids. */
export const MAX_CALCULATED_DRAFT_ID = 2_147_483_647

/** Raw identity text accepted by transport before the engine normalizes it (engine bound: 256 code units after NFC). */
const MAX_IDENTITY_TRANSPORT_LENGTH = 1024

/** The owner's inputs, exactly as submitted (decimal strings, identities before normalization). */
export interface CalculatedDraftInputs {
  readonly karat: Karat
  readonly netWeightGrams: string
  readonly making: MakingInput
  readonly charges: readonly ChargeInput[]
  readonly method: MethodInput
  readonly tax: { readonly mode: TaxMode; readonly ratePercent: string }
}

/** What the owner saw before saving: cents as canonical integer strings. */
export interface CalculatedDraftPreview {
  readonly netMinor: string
  readonly taxMinor: string
  readonly grossMinor: string
  readonly belowValuationBasis: boolean
}

/** Exact intermediates as reduced fractions "numerator/denominator". */
export interface CalculatedDraftEvidence {
  readonly engine: string
  readonly goldValue: string
  readonly makingCost: string
  readonly chargesTotal: string
  readonly valuationBasis: string
  readonly formulaOutput: string
  readonly exactNet: string
  readonly exactGross: string
  /** No tax treatment is legally validated. */
  readonly legalTaxRule: 'unsupported'
}

/** One save request from the Manager. The product id comes from the URL, the author from the session. */
export interface CalculatedDraftSaveRequest {
  /** The draft the owner reviewed as current, or null for the product's first draft. */
  readonly expectedCurrentDraftId: number | null
  /** The active gold quote the owner's preview used. */
  readonly quote: { readonly id: number; readonly revision: number }
  readonly inputs: CalculatedDraftInputs
  readonly preview: CalculatedDraftPreview
}

export type CalculatedDraftRequestError =
  | { readonly code: 'invalid_body' }
  | { readonly code: 'unexpected_field'; readonly field: string }
  | { readonly code: 'missing_field'; readonly field: string }
  | { readonly code: 'invalid_field'; readonly field: string }

type Fields = Record<string, unknown>

function isPlainObject(value: unknown): value is Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function isPositiveId(value: unknown, max = MAX_CALCULATED_DRAFT_ID): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max
}

const MINOR = /^(0|[1-9][0-9]{0,15})$/

/** A cent amount as the database stores it: a canonical non-negative integer string within MAX_SAFE_INTEGER. */
export function isStoredMinor(value: unknown): value is string {
  return typeof value === 'string' && MINOR.test(value) && BigInt(value) <= BigInt(Number.MAX_SAFE_INTEGER)
}

class Reader {
  readonly errors: CalculatedDraftRequestError[] = []

  /** The object must have exactly `fields`: none missing, none extra. */
  object(value: unknown, field: string, fields: readonly string[]): Fields | undefined {
    if (!isPlainObject(value)) { this.errors.push(field ? { code: 'invalid_field', field } : { code: 'invalid_body' }); return undefined }
    for (const key of Object.keys(value)) if (!fields.includes(key)) this.errors.push({ code: 'unexpected_field', field: field ? `${field}.${key}` : key })
    for (const key of fields) if (!Object.prototype.hasOwnProperty.call(value, key)) this.errors.push({ code: 'missing_field', field: field ? `${field}.${key}` : key })
    return value
  }

  string(value: unknown, field: string, maxLength: number): string | undefined {
    if (typeof value === 'string' && value.length <= maxLength) return value
    this.errors.push({ code: 'invalid_field', field })
    return undefined
  }

  option<T extends string>(value: unknown, field: string, allowed: readonly T[]): T | undefined {
    if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T
    this.errors.push({ code: 'invalid_field', field })
    return undefined
  }
}

function readMaking(reader: Reader, value: unknown): MakingInput | undefined {
  const kind = isPlainObject(value) ? value.kind : undefined
  if (kind === 'fixed') {
    const fields = reader.object(value, 'inputs.making', ['kind', 'amountUsd'])
    const amountUsd = reader.string(fields?.amountUsd, 'inputs.making.amountUsd', MAX_DECIMAL_INPUT_LENGTH)
    return amountUsd === undefined ? undefined : { kind, amountUsd }
  }
  if (kind === 'per_gram') {
    const fields = reader.object(value, 'inputs.making', ['kind', 'usdPerGram'])
    const usdPerGram = reader.string(fields?.usdPerGram, 'inputs.making.usdPerGram', MAX_DECIMAL_INPUT_LENGTH)
    return usdPerGram === undefined ? undefined : { kind, usdPerGram }
  }
  reader.errors.push({ code: 'invalid_field', field: 'inputs.making.kind' })
  return undefined
}

function readMethod(reader: Reader, value: unknown): MethodInput | undefined {
  const kind = isPlainObject(value) ? value.kind : undefined
  if (kind === 'cost_plus') {
    const fields = reader.object(value, 'inputs.method', ['kind', 'markupPercent'])
    const markupPercent = reader.string(fields?.markupPercent, 'inputs.method.markupPercent', MAX_DECIMAL_INPUT_LENGTH)
    return markupPercent === undefined ? undefined : { kind, markupPercent }
  }
  if (kind === 'gold_multiplier') {
    const fields = reader.object(value, 'inputs.method', ['kind', 'multiplier'])
    const multiplier = reader.string(fields?.multiplier, 'inputs.method.multiplier', MAX_DECIMAL_INPUT_LENGTH)
    return multiplier === undefined ? undefined : { kind, multiplier }
  }
  reader.errors.push({ code: 'invalid_field', field: 'inputs.method.kind' })
  return undefined
}

function readIdentity(reader: Reader, value: unknown, field: string): ChargeInput['identity'] | undefined {
  const kind = isPlainObject(value) ? value.kind : undefined
  if (kind === 'invoice_line') {
    const fields = reader.object(value, field, ['kind', 'supplierId', 'invoiceId', 'lineId'])
    const supplierId = reader.string(fields?.supplierId, `${field}.supplierId`, MAX_IDENTITY_TRANSPORT_LENGTH)
    const invoiceId = reader.string(fields?.invoiceId, `${field}.invoiceId`, MAX_IDENTITY_TRANSPORT_LENGTH)
    const lineId = reader.string(fields?.lineId, `${field}.lineId`, MAX_IDENTITY_TRANSPORT_LENGTH)
    return supplierId === undefined || invoiceId === undefined || lineId === undefined ? undefined : { kind, supplierId, invoiceId, lineId }
  }
  if (kind === 'service') {
    const fields = reader.object(value, field, ['kind', 'serviceId'])
    const serviceId = reader.string(fields?.serviceId, `${field}.serviceId`, MAX_IDENTITY_TRANSPORT_LENGTH)
    return serviceId === undefined ? undefined : { kind, serviceId }
  }
  reader.errors.push({ code: 'invalid_field', field: `${field}.kind` })
  return undefined
}

function readCharges(reader: Reader, value: unknown): ChargeInput[] | undefined {
  if (!Array.isArray(value)) { reader.errors.push({ code: 'invalid_field', field: 'inputs.charges' }); return undefined }
  const charges: ChargeInput[] = []
  let complete = true
  value.forEach((charge, index) => {
    const field = `inputs.charges[${index}]`
    const fields = reader.object(charge, field, ['category', 'identity', 'amountUsd'])
    if (!fields) { complete = false; return }
    // The engine checks the category against its list and reports it per charge.
    const category = reader.string(fields.category, `${field}.category`, 64)
    const identity = readIdentity(reader, fields.identity, `${field}.identity`)
    const amountUsd = reader.string(fields.amountUsd, `${field}.amountUsd`, MAX_DECIMAL_INPUT_LENGTH)
    if (category === undefined || identity === undefined || amountUsd === undefined) { complete = false; return }
    charges.push({ category: category as ChargeInput['category'], identity, amountUsd })
  })
  return complete ? charges : undefined
}

/**
 * Strict read of the owner's inputs: exactly the documented fields at every
 * level, strings where the engine expects strings. Values themselves (scales,
 * bounds, categories, identities) are the engine's to judge, so they are kept
 * exactly as sent.
 */
export function readCalculatedDraftInputs(value: unknown, reader = new Reader()): CalculatedDraftInputs | undefined {
  const fields = reader.object(value, 'inputs', ['karat', 'netWeightGrams', 'making', 'charges', 'method', 'tax'])
  if (!fields) return undefined
  const karat = isKarat(fields.karat) ? fields.karat : undefined
  if (karat === undefined) reader.errors.push({ code: 'invalid_field', field: 'inputs.karat' })
  const netWeightGrams = reader.string(fields.netWeightGrams, 'inputs.netWeightGrams', MAX_DECIMAL_INPUT_LENGTH)
  const making = readMaking(reader, fields.making)
  const charges = readCharges(reader, fields.charges)
  const method = readMethod(reader, fields.method)
  const taxFields = reader.object(fields.tax, 'inputs.tax', ['mode', 'ratePercent'])
  const mode = reader.option(taxFields?.mode, 'inputs.tax.mode', ['exclusive', 'inclusive'] as const)
  const ratePercent = reader.string(taxFields?.ratePercent, 'inputs.tax.ratePercent', MAX_DECIMAL_INPUT_LENGTH)
  if (karat === undefined || netWeightGrams === undefined || !making || !charges || !method || mode === undefined || ratePercent === undefined) return undefined
  return { karat, netWeightGrams, making, charges, method, tax: { mode, ratePercent } }
}

// ---- Engine binding -----------------------------------------------------------

/** The engine input without its quote. A calculated draft is USD only: the caller has checked that the store is USD. */
export function draftEngineInput(inputs: CalculatedDraftInputs): Omit<CalculatedPricingInput, 'goldQuote'> {
  return {
    pricingCurrency: CALCULATED_PRICING_CURRENCY,
    karat: inputs.karat,
    netWeightGrams: inputs.netWeightGrams,
    making: inputs.making,
    charges: inputs.charges,
    method: inputs.method,
    tax: inputs.tax,
  }
}

export function previewOf(price: CalculatedPrice): CalculatedDraftPreview {
  return { netMinor: price.netMinor.toString(), taxMinor: price.taxMinor.toString(), grossMinor: price.grossMinor.toString(), belowValuationBasis: price.belowValuationBasis }
}

export function samePreview(a: CalculatedDraftPreview, b: CalculatedDraftPreview): boolean {
  return a.netMinor === b.netMinor && a.taxMinor === b.taxMinor && a.grossMinor === b.grossMinor && a.belowValuationBasis === b.belowValuationBasis
}

export function rationalText(value: Rational): string {
  return `${value.numerator}/${value.denominator}`
}

const RATIONAL_TEXT = /^(0|[1-9][0-9]*)\/([1-9][0-9]*)$/

/** Reads "n/d" back, only in its reduced, non-negative stored form. */
export function parseRationalText(text: unknown): Rational | null {
  if (typeof text !== 'string' || text.length > 600) return null
  const match = RATIONAL_TEXT.exec(text)
  if (!match) return null
  const value = rational(BigInt(match[1]), BigInt(match[2]))
  return rationalText(value) === text ? value : null
}

export function evidenceOf(price: CalculatedPrice): CalculatedDraftEvidence {
  return {
    engine: CALCULATED_DRAFT_ENGINE,
    goldValue: rationalText(price.goldValue),
    makingCost: rationalText(price.makingCost),
    chargesTotal: rationalText(price.chargesTotal),
    valuationBasis: rationalText(price.valuationBasis),
    formulaOutput: rationalText(price.formulaOutput),
    exactNet: rationalText(price.exactNet),
    exactGross: rationalText(price.exactGross),
    legalTaxRule: 'unsupported',
  }
}

const EVIDENCE_FIELDS = ['engine', 'goldValue', 'makingCost', 'chargesTotal', 'valuationBasis', 'formulaOutput', 'exactNet', 'exactGross', 'legalTaxRule'] as const

export function isCalculatedDraftEvidence(value: unknown): value is CalculatedDraftEvidence {
  if (!isPlainObject(value) || Object.keys(value).length !== EVIDENCE_FIELDS.length) return false
  if (value.engine !== CALCULATED_DRAFT_ENGINE || value.legalTaxRule !== 'unsupported') return false
  return EVIDENCE_FIELDS.slice(1, -1).every((key) => parseRationalText(value[key]) !== null)
}

/**
 * Deterministic JSON: object keys sorted by code unit, no white space. Used
 * for the calculation digest, so equal calculations always hash equally.
 * Only JSON values are accepted; anything else is a programming error.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new TypeError('canonicalJson accepts only safe integers')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  throw new TypeError('canonicalJson accepts only JSON values')
}

/** Everything a later approval would bind to, in one canonical text; its SHA-256 is the draft's calculation digest. */
export function calculationDigestText(binding: GoldQuoteBinding, price: CalculatedPrice): string {
  return canonicalJson({
    engine: CALCULATED_DRAFT_ENGINE,
    quote: { quoteId: binding.quoteId, karat: binding.karat, revision: binding.revision, usdPerGram: binding.usdPerGram },
    input: JSON.parse(JSON.stringify(price.input)) as unknown,
    result: previewOf(price),
    evidence: evidenceOf(price),
  })
}

// ---- Stored drafts and their history ----------------------------------------------

export interface CalculatedDraftRecord {
  readonly id: number
  readonly productId: number
  /** 1 for the product's first draft, then one more for each new save. */
  readonly revision: number
  readonly supersedes: number | null
  /** Null while it is the product's current draft. */
  readonly supersededAt: string | null
  readonly createdAt: string
  readonly createdBy: GoldQuoteAuthor
  readonly quote: GoldQuoteBinding
  readonly inputs: CalculatedDraftInputs
  readonly result: CalculatedDraftPreview
  readonly evidence: CalculatedDraftEvidence
  readonly digest: string
}

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/
const DIGEST = /^[0-9a-f]{64}$/
const STORED_USD_PER_GRAM = /^(0|[1-9][0-9]{0,5})\.[0-9]{4}$/

function instant(value: unknown): number | null {
  if (typeof value !== 'string' || !ISO_INSTANT.test(value)) return null
  const time = Date.parse(value)
  return Number.isFinite(time) ? time : null
}

/** Shape check of one stored draft. The inputs are re-read with the transport rules: a stored row is trusted no more than a request. */
export function isCalculatedDraftRecord(value: CalculatedDraftRecord): boolean {
  if (typeof value !== 'object' || value === null) return false
  const author = value.createdBy as unknown as Fields | null
  const quote = value.quote as unknown as Fields | null
  const result = value.result as unknown as Fields | null
  const reader = new Reader()
  const inputs = readCalculatedDraftInputs(value.inputs, reader)
  return isPositiveId(value.id) && isPositiveId(value.productId) && isPositiveId(value.revision)
    && (value.supersedes === null || isPositiveId(value.supersedes))
    && (value.supersededAt === null || instant(value.supersededAt) !== null) && instant(value.createdAt) !== null
    && isPlainObject(author) && isPositiveId(author.id) && typeof author.label === 'string'
    && isPlainObject(quote) && isPositiveId(quote.quoteId, MAX_GOLD_QUOTE_ID) && isKarat(quote.karat) && isPositiveId(quote.revision)
    && typeof quote.usdPerGram === 'string' && STORED_USD_PER_GRAM.test(quote.usdPerGram)
    && inputs !== undefined && reader.errors.length === 0 && inputs.karat === quote.karat
    && isPlainObject(result) && isStoredMinor(result.netMinor) && isStoredMinor(result.taxMinor) && isStoredMinor(result.grossMinor)
    && typeof result.belowValuationBasis === 'boolean'
    && BigInt(result.netMinor) + BigInt(result.taxMinor) === BigInt(result.grossMinor)
    && isCalculatedDraftEvidence(value.evidence) && typeof value.digest === 'string' && DIGEST.test(value.digest)
}

export type CalculatedDraftHistoryProblem =
  | { readonly code: 'invalid_record'; readonly index: number }
  | { readonly code: 'other_product'; readonly id: number }
  | { readonly code: 'duplicate_id'; readonly id: number }
  | { readonly code: 'revision_sequence' }
  | { readonly code: 'broken_chain'; readonly id: number }
  | { readonly code: 'active_count'; readonly active: number }
  | { readonly code: 'supersession_time'; readonly id: number }

export interface CalculatedDraftHistory {
  /** The product's current draft, or null when none has been saved. */
  readonly current: CalculatedDraftRecord | null
  /** Every revision, newest first. */
  readonly revisions: readonly CalculatedDraftRecord[]
}

export type CalculatedDraftHistoryResult =
  | { readonly ok: true; readonly history: CalculatedDraftHistory }
  | { readonly ok: false; readonly problems: readonly CalculatedDraftHistoryProblem[] }

/**
 * Checks what the database is meant to guarantee for one product, and fails
 * closed when it does not hold, so a screen never shows a wrong current draft:
 * revisions 1..n, each replacing the previous one at the instant its
 * successor was saved, and exactly the newest one current.
 */
export function analyzeCalculatedDraftHistory(records: readonly CalculatedDraftRecord[], productId: number): CalculatedDraftHistoryResult {
  const problems: CalculatedDraftHistoryProblem[] = []
  const ids = new Set<number>()
  const chain: CalculatedDraftRecord[] = []
  records.forEach((record, index) => {
    if (!isCalculatedDraftRecord(record)) { problems.push({ code: 'invalid_record', index }); return }
    if (record.productId !== productId) { problems.push({ code: 'other_product', id: record.id }); return }
    if (ids.has(record.id)) { problems.push({ code: 'duplicate_id', id: record.id }); return }
    ids.add(record.id)
    chain.push(record)
  })
  if (problems.length) return { ok: false, problems }
  chain.sort((a, b) => a.revision - b.revision)
  if (chain.some((record, index) => record.revision !== index + 1)) return { ok: false, problems: [{ code: 'revision_sequence' }] }
  const live = chain.filter((record) => record.supersededAt === null)
  if (chain.length && (live.length !== 1 || live[0] !== chain[chain.length - 1])) problems.push({ code: 'active_count', active: live.length })
  chain.forEach((record, index) => {
    const previous = index > 0 ? chain[index - 1] : null
    if (record.supersedes !== (previous?.id ?? null)) problems.push({ code: 'broken_chain', id: record.id })
    if (previous) {
      const replacedAt = instant(previous.supersededAt)
      const savedAt = instant(record.createdAt)!
      if (replacedAt !== savedAt || savedAt < instant(previous.createdAt)!) problems.push({ code: 'supersession_time', id: previous.id })
    }
  })
  if (problems.length) return { ok: false, problems }
  return { ok: true, history: { current: chain.length ? chain[chain.length - 1] : null, revisions: [...chain].reverse() } }
}
