// The engine v2 draft request and the v2 draft's stored inputs.
//
// Beside engine v1's frozen request (src/domain/calculated-price-draft.ts), never instead of it. A v2 request
// is unambiguous: it carries `engine: 'r29-multi-currency-pricing-v1'`, and the route sends a body to this parser only
// when it has an `engine` field; a body without one is today's v1 request, read by the frozen parser, unchanged.
//
// What the owner chooses, and nothing is defaulted:
// - the gold mode, `direct` or `converted`;
// - the quote (id and the revision the preview used), among the active quotes of the draft's karat, in any currency;
// - in converted mode, the exchange-rate profile (its id). A converted request without one is refused.
// The rate is never in the request: the service binds that profile's ACTIVE entry for (quote currency → selling
// currency), or refuses `rate_unavailable`. The selling currency is the store's, and the store rules are the active
// revision's: neither is in the request either.
//
// Making and charges are entered in the selling currency: engine v2's field names (`amount`,
// `amountPerGram`), never engine v1's `amountUsd`. Values (scales, bounds, categories, identities) are the engine's to
// judge, so they are kept exactly as sent. Pure: no database, clock or network.

import { MAX_CALCULATED_DRAFT_ID, isStoredMinor, type CalculatedDraftRequestError } from '../../../domain/calculated-price-draft'
import { R29_ENGINE_ID, type CalculatedDraftPreviewV2 } from '../../../domain/calculated-price-draft-v2'
import type { ChargeIdentity, Karat, MethodInput, TaxMode } from '../../../domain/calculated-pricing'
import type { ChargeInputV2, GoldMode, MakingInputV2 } from '../../../domain/calculated-pricing-v2'
import { MAX_DECIMAL_INPUT_LENGTH } from '../../../domain/exact-rational'
import { MAX_GOLD_QUOTE_ID, isKarat } from '../../../domain/gold-quote'

/** Raw identity text accepted by transport before the engine normalizes it (engine v1's transport bound). */
const MAX_IDENTITY_TRANSPORT_LENGTH = 1024
const MAX_ID = 2_147_483_647

/** The owner's inputs of a v2 draft, exactly as submitted; stored as the draft's `inputs`. */
export interface CalculatedDraftInputsV2 {
  readonly karat: Karat
  readonly netWeightGrams: string
  readonly making: MakingInputV2
  readonly charges: readonly ChargeInputV2[]
  readonly method: MethodInput
  readonly tax: { readonly mode: TaxMode; readonly ratePercent: string }
}

/** The pricing basis the owner chose: the mode, the quote and, converted only, the profile. */
export type CalculatedDraftGoldRequestV2 =
  | { readonly mode: 'direct'; readonly quote: { readonly id: number; readonly revision: number } }
  | { readonly mode: 'converted'; readonly quote: { readonly id: number; readonly revision: number }; readonly profile: { readonly id: number } }

export interface CalculatedDraftSaveRequestV2 {
  readonly engine: typeof R29_ENGINE_ID
  /** The draft the owner reviewed as current (any engine), or null for the product's first draft. */
  readonly expectedCurrentDraftId: number | null
  readonly gold: CalculatedDraftGoldRequestV2
  readonly inputs: CalculatedDraftInputsV2
  /** What the owner saw, in minor units of the selling currency. */
  readonly preview: CalculatedDraftPreviewV2
}

type Fields = Record<string, unknown>

function isPlainObject(value: unknown): value is Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function isPositiveId(value: unknown, max = MAX_ID): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max
}

/** True when the body asks for engine v2: it has an `engine` field (whatever its value; the parser judges it). */
export function isEngineV2DraftRequest(body: unknown): boolean {
  return isPlainObject(body) && Object.prototype.hasOwnProperty.call(body, 'engine')
}

/** Engine v1's transport reader, re-stated for v2 (the frozen one is private): exact fields, fixed error codes. */
class Reader {
  readonly errors: CalculatedDraftRequestError[] = []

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

function readMaking(reader: Reader, value: unknown): MakingInputV2 | undefined {
  const kind = isPlainObject(value) ? value.kind : undefined
  if (kind === 'fixed') {
    const fields = reader.object(value, 'inputs.making', ['kind', 'amount'])
    const amount = reader.string(fields?.amount, 'inputs.making.amount', MAX_DECIMAL_INPUT_LENGTH)
    return amount === undefined ? undefined : { kind, amount }
  }
  if (kind === 'per_gram') {
    const fields = reader.object(value, 'inputs.making', ['kind', 'amountPerGram'])
    const amountPerGram = reader.string(fields?.amountPerGram, 'inputs.making.amountPerGram', MAX_DECIMAL_INPUT_LENGTH)
    return amountPerGram === undefined ? undefined : { kind, amountPerGram }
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

function readIdentity(reader: Reader, value: unknown, field: string): ChargeIdentity | undefined {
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

function readCharges(reader: Reader, value: unknown): ChargeInputV2[] | undefined {
  if (!Array.isArray(value)) { reader.errors.push({ code: 'invalid_field', field: 'inputs.charges' }); return undefined }
  const charges: ChargeInputV2[] = []
  let complete = true
  value.forEach((charge: unknown, index) => {
    const field = `inputs.charges[${index}]`
    const fields = reader.object(charge, field, ['category', 'identity', 'amount'])
    if (!fields) { complete = false; return }
    // The engine checks the category against its list and reports it per charge.
    const category = reader.string(fields.category, `${field}.category`, 64)
    const identity = readIdentity(reader, fields.identity, `${field}.identity`)
    const amount = reader.string(fields.amount, `${field}.amount`, MAX_DECIMAL_INPUT_LENGTH)
    if (category === undefined || identity === undefined || amount === undefined) { complete = false; return }
    charges.push({ category: category as ChargeInputV2['category'], identity, amount })
  })
  return complete ? charges : undefined
}

function readInputs(reader: Reader, value: unknown): CalculatedDraftInputsV2 | undefined {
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

/** A v2 draft's stored `inputs`, read with the request's own strict rules; undefined when it is not in that form. */
export function readCalculatedDraftInputsV2(value: unknown): CalculatedDraftInputsV2 | undefined {
  const reader = new Reader()
  const inputs = readInputs(reader, value)
  return reader.errors.length ? undefined : inputs
}

function readQuote(reader: Reader, value: unknown): { id: number; revision: number } | undefined {
  const fields = reader.object(value, 'gold.quote', ['id', 'revision'])
  if (!fields) return undefined
  const ok = isPositiveId(fields.id, MAX_GOLD_QUOTE_ID) && isPositiveId(fields.revision, MAX_CALCULATED_DRAFT_ID)
  if (!isPositiveId(fields.id, MAX_GOLD_QUOTE_ID)) reader.errors.push({ code: 'invalid_field', field: 'gold.quote.id' })
  if (!isPositiveId(fields.revision, MAX_CALCULATED_DRAFT_ID)) reader.errors.push({ code: 'invalid_field', field: 'gold.quote.revision' })
  return ok ? { id: fields.id as number, revision: fields.revision as number } : undefined
}

/**
 * The pricing basis: the mode is required and never defaulted; direct takes exactly `mode` and `quote`; converted takes
 * exactly `mode`, `quote` and `profile` (no profile, no draft).
 */
function readGold(reader: Reader, value: unknown): CalculatedDraftGoldRequestV2 | undefined {
  const mode = isPlainObject(value) ? value.mode : undefined
  if (mode === 'direct') {
    const fields = reader.object(value, 'gold', ['mode', 'quote'])
    const quote = readQuote(reader, fields?.quote)
    return quote ? { mode, quote } : undefined
  }
  if (mode === 'converted') {
    const fields = reader.object(value, 'gold', ['mode', 'quote', 'profile'])
    const quote = readQuote(reader, fields?.quote)
    if (!fields || !Object.prototype.hasOwnProperty.call(fields, 'profile')) return undefined
    const profileFields = reader.object(fields.profile, 'gold.profile', ['id'])
    const profileId = profileFields?.id
    if (profileFields && !isPositiveId(profileId)) reader.errors.push({ code: 'invalid_field', field: 'gold.profile.id' })
    return quote && isPositiveId(profileId) ? { mode, quote, profile: { id: profileId } } : undefined
  }
  if (!isPlainObject(value)) reader.errors.push({ code: 'invalid_field', field: 'gold' })
  else reader.errors.push({ code: Object.prototype.hasOwnProperty.call(value, 'mode') ? 'invalid_field' : 'missing_field', field: 'gold.mode' })
  return undefined
}

/** The modes a request may name, in their documented order (`direct`, then `converted`); nothing else and no default. */
export const DRAFT_GOLD_MODES_V2: readonly GoldMode[] = Object.freeze(['direct', 'converted'] as const)

/** Strict transport read of one engine v2 save request. Nothing is defaulted, coerced or trimmed. */
export function parseCalculatedDraftSaveRequestV2(body: unknown):
  | { readonly ok: true; readonly request: CalculatedDraftSaveRequestV2 }
  | { readonly ok: false; readonly errors: readonly CalculatedDraftRequestError[] } {
  const reader = new Reader()
  const fields = reader.object(body, '', ['engine', 'expectedCurrentDraftId', 'gold', 'inputs', 'preview'])
  if (!fields) return { ok: false, errors: reader.errors }
  if (fields.engine !== R29_ENGINE_ID) reader.errors.push({ code: 'invalid_field', field: 'engine' })
  const expected = fields.expectedCurrentDraftId
  if (!(expected === null || isPositiveId(expected, MAX_CALCULATED_DRAFT_ID))) reader.errors.push({ code: 'invalid_field', field: 'expectedCurrentDraftId' })
  const gold = readGold(reader, fields.gold)
  const inputs = readInputs(reader, fields.inputs)
  const previewFields = reader.object(fields.preview, 'preview', ['netMinor', 'taxMinor', 'grossMinor', 'belowValuationBasis'])
  if (previewFields) {
    for (const key of ['netMinor', 'taxMinor', 'grossMinor'] as const) if (!isStoredMinor(previewFields[key])) reader.errors.push({ code: 'invalid_field', field: `preview.${key}` })
    if (typeof previewFields.belowValuationBasis !== 'boolean') reader.errors.push({ code: 'invalid_field', field: 'preview.belowValuationBasis' })
  }
  if (reader.errors.length || !gold || !inputs || !previewFields) return { ok: false, errors: reader.errors }
  return {
    ok: true,
    request: {
      engine: R29_ENGINE_ID,
      expectedCurrentDraftId: expected as number | null,
      gold,
      inputs,
      preview: {
        netMinor: previewFields.netMinor as string,
        taxMinor: previewFields.taxMinor as string,
        grossMinor: previewFields.grossMinor as string,
        belowValuationBasis: previewFields.belowValuationBasis as boolean,
      },
    },
  }
}
