// The calculated-price histories of every engine: the reader dispatch.
//
// Beside the five engine v1 reads of this folder, never instead of them: those keep their statements, their records
// and their tests byte for byte, and keep refusing any history that holds an engine v2 row. These reads select the
// same columns plus the binding columns of the multi-currency migration and dispatch each row on its engine:
// - `pricing_engine` NULL (and every binding column NULL, as the migration's CHECKs require): engine v1. The row goes
//   to the unchanged v1 parser of its history, so its record is exactly the one the v1 read returns. Its evidence is
//   left to engine v1's own validators, as today (the evaluator fails closed on it), except that evidence naming engine
//   v2 on a v1 row is refused here: a v2 record is never read as v1;
// - `pricing_engine` = R29_ENGINE_ID: engine v2. Every binding column is read strictly, the evidence goes to the v2
//   evidence validator through `readDraftEvidence`, the stored inputs to the v2 request's own reader, and the columns
//   must agree with the evidence (selling currency, k, direct ⇔ no rate). The record carries `pricingEngine`;
// - any other value, or a mix of forms: `unreadable` (fail closed). One unreadable row refuses the whole history.
// Overlap reviews hold no binding column (the migration adds none): their v1 read serves both engines unchanged.
//
// The records of engine v2 are new types beside the frozen ones; a reader result is a union, discriminated by
// the `pricingEngine` field, which no v1 record has (`isEngineV2Record`). Screens that only know engine v1 never show a
// v2 record as v1: see `assessCalculatedPriceReadiness` (history `engine`) and CalculatedPriceDraftManager.

import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { NativeOperationError } from '../../security/native-error'
import type { CalculatedPriceActivationRecord } from '../../../components/manager/calculated-price-activation-contract'
import type { CalculatedPriceApprovalRecord } from '../../../components/manager/calculated-price-approval-contract'
import type { BasisAcknowledgementRecord } from '../../../components/manager/calculated-price-review-contract'
import { isStoredMinor, type CalculatedDraftRecord } from '../../../domain/calculated-price-draft'
import {
  PROFILE_KINDS,
  R29_ENGINE_ID,
  isStoredProfileLabel,
  readDraftEvidence,
  type CalculatedDraftEvidenceV2,
  type CalculatedDraftPreviewV2,
  type DraftBindingsV2,
  type ProfileKind,
  type QuoteBindingV2,
} from '../../../domain/calculated-price-draft-v2'
import { CALCULATED_PRICING_CURRENCY } from '../../../domain/calculated-pricing'
import { GOLD_MODES, type GoldMode } from '../../../domain/calculated-pricing-v2'
import { isRegistryCurrency, type RegistryCurrency } from '../../../domain/currency-registry'
import { RATE_DIRECTION, parseRate } from '../../../domain/exchange-rate'
import { karatFromStored } from '../../../domain/gold-quote'
import { CALCULATED_PRICE_ACTIVATION_HISTORY_OPERATION, CALCULATED_PRICE_ACTIVATION_HISTORY_SQL, activationFromRow } from './activations'
import { CALCULATED_PRICE_APPROVAL_HISTORY_OPERATION, CALCULATED_PRICE_APPROVAL_HISTORY_SQL, approvalFromRow } from './approvals'
import { BASIS_ACKNOWLEDGEMENT_HISTORY_OPERATION, BASIS_ACKNOWLEDGEMENT_HISTORY_SQL, basisAcknowledgementFromRow } from './basis-acknowledgements'
import { readCalculatedDraftInputsV2, type CalculatedDraftInputsV2 } from './draft-request-v2'
import { CALCULATED_DRAFT_HISTORY_OPERATION, CALCULATED_DRAFT_HISTORY_SQL, calculatedDraftFromRow } from './drafts'
import { authorOf, isDigest, isId, isNullableId, isNullableUtcInstant, isPlainObject, isUtcInstant, readProductHistory, revisionOf, type Row } from './shared'

// ---- Records ---------------------------------------------------------------------------

/** What a v2 draft or approval binds, read from its binding columns. */
export interface PricingBindingV2 {
  readonly sellingCurrency: RegistryCurrency
  readonly mode: GoldMode
  readonly bindings: DraftBindingsV2
}

export interface CalculatedDraftRecordV2 extends PricingBindingV2 {
  readonly pricingEngine: typeof R29_ENGINE_ID
  readonly id: number
  readonly productId: number
  readonly revision: number
  readonly supersedes: number | null
  readonly supersededAt: string | null
  readonly createdAt: string
  readonly createdBy: { readonly id: number; readonly label: string }
  readonly inputs: CalculatedDraftInputsV2
  readonly result: CalculatedDraftPreviewV2
  readonly evidence: CalculatedDraftEvidenceV2
  readonly digest: string
}

/** The acknowledgement of a v2 draft: it binds the quote's currency and amount by value, not a USD amount. */
export interface BasisAcknowledgementRecordV2 extends Omit<BasisAcknowledgementRecord, 'quote'> {
  readonly pricingEngine: typeof R29_ENGINE_ID
  readonly quote: { readonly quoteId: number; readonly karat: QuoteBindingV2['karat']; readonly revision: number; readonly currency: RegistryCurrency; readonly amountPerGram: string }
}

/** An approval of a v2 draft: the shared columns as engine v1's record holds them, and every binding by value. */
export interface CalculatedPriceApprovalRecordV2 extends Omit<CalculatedPriceApprovalRecord, 'quote'>, PricingBindingV2 {
  readonly pricingEngine: typeof R29_ENGINE_ID
}

/** An activation of a v2 approval: its amount is in minor units of `pricingCurrency`. */
export interface CalculatedPriceActivationRecordV2 extends CalculatedPriceActivationRecord {
  readonly pricingEngine: typeof R29_ENGINE_ID
  readonly pricingCurrency: RegistryCurrency
}

export type CalculatedDraftHistoryEntry = CalculatedDraftRecord | CalculatedDraftRecordV2
export type BasisAcknowledgementEntry = BasisAcknowledgementRecord | BasisAcknowledgementRecordV2
export type CalculatedPriceApprovalEntry = CalculatedPriceApprovalRecord | CalculatedPriceApprovalRecordV2
export type CalculatedPriceActivationEntry = CalculatedPriceActivationRecord | CalculatedPriceActivationRecordV2

/** True for a record of engine v2: only those carry `pricingEngine`. */
export function isEngineV2Record<T extends object>(record: T): record is Extract<T, { readonly pricingEngine: typeof R29_ENGINE_ID }> {
  return Object.prototype.hasOwnProperty.call(record, 'pricingEngine') && (record as { pricingEngine?: unknown }).pricingEngine === R29_ENGINE_ID
}

// ---- Binding columns -------------------------------------------------------------------

/** The binding columns of a draft or an approval (alias `t`), enums as text, numbers as pg returns them. */
export function bindingColumns(t: string): string {
  return `${t}.pricing_engine,
  ${t}.pricing_currency::text AS pricing_currency,
  ${t}.gold_mode,
  ${t}.quote_currency::text AS quote_currency,
  ${t}.quote_amount_per_gram,
  ${t}.profile_id,
  ${t}.profile_kind::text AS profile_kind,
  ${t}.profile_label,
  ${t}.rate_entry_id,
  ${t}.rate_entry_revision,
  ${t}.rate_base::text AS rate_base,
  ${t}.rate_quote::text AS rate_quote,
  ${t}.rate,
  ${t}.store_rules_id,
  ${t}.store_rules_revision,
  ${t}.store_rules_increment`
}

const BINDING_KEYS = ['gold_mode', 'quote_currency', 'quote_amount_per_gram', 'profile_id', 'profile_kind', 'profile_label', 'rate_entry_id', 'rate_entry_revision',
  'rate_base', 'rate_quote', 'rate', 'store_rules_id', 'store_rules_revision', 'store_rules_increment'] as const

/** The stored per-gram amount of a v2 binding (the multi-currency migration's AMOUNT_PER_GRAM_FORM): four decimals, at most nine whole digits. */
const AMOUNT_PER_GRAM = /^(0|[1-9][0-9]{0,8})\.[0-9]{4}$/
/** The migration's bound on k, every currency (the 10^(e + 4) ceiling for an exponent of 2); the evidence check holds the exact one. */
const MAX_STORED_INCREMENT = 1_000_000

const absent = (value: unknown) => value === null || value === undefined

/** The row's engine: v1 when `pricing_engine` and every binding column are absent, v2 for R29_ENGINE_ID, else null. */
export function rowEngine(value: Row): 'v1' | 'v2' | null {
  if (absent(value.pricing_engine)) return BINDING_KEYS.every((key) => absent(value[key])) ? 'v1' : null
  return value.pricing_engine === R29_ENGINE_ID ? 'v2' : null
}

function isStoredIncrement(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= MAX_STORED_INCREMENT
}

/**
 * A v2 row's binding columns, strictly (the migration's CHECK forms, read again): null when any is not in its stored form.
 * `karat` and `quoteRevision` are the row's own columns (`karat` or `quote_karat`, `quote_revision`).
 */
export function pricingBindingFromRow(value: Row, karat: unknown, quoteRevision: unknown): PricingBindingV2 | null {
  const sellingCurrency = value.pricing_currency
  const mode = value.gold_mode
  const quoteCurrency = value.quote_currency
  const storedKarat = karatFromStored(karat)
  const revision = revisionOf(quoteRevision)
  const amount = value.quote_amount_per_gram
  if (!isRegistryCurrency(sellingCurrency) || typeof mode !== 'string' || !(GOLD_MODES as readonly string[]).includes(mode) || !isRegistryCurrency(quoteCurrency)
    || storedKarat === null || revision === undefined || !isId(value.gold_quote_id) || typeof amount !== 'string' || !AMOUNT_PER_GRAM.test(amount)
    || !absent(value.quote_usd_per_gram)) return null
  const quote: QuoteBindingV2 = { quoteId: value.gold_quote_id, karat: storedKarat, currency: quoteCurrency, revision, amountPerGram: amount }
  const { store_rules_id: rulesId, store_rules_revision: rulesRevision, store_rules_increment: increment } = value
  if (!isStoredIncrement(increment) || absent(rulesId) !== absent(rulesRevision)) return null
  let storeRules: DraftBindingsV2['storeRules']
  if (absent(rulesId)) {
    if (increment !== 1) return null
    storeRules = { kind: 'none', increment: 1 }
  } else {
    if (!isId(rulesId) || !isId(rulesRevision)) return null
    storeRules = { kind: 'revision', revisionId: rulesId, revision: rulesRevision, increment }
  }
  if (mode === 'direct') {
    if (quoteCurrency !== sellingCurrency || !(['profile_id', 'profile_kind', 'profile_label', 'rate_entry_id', 'rate_entry_revision', 'rate_base', 'rate_quote', 'rate'] as const).every((key) => absent(value[key]))) return null
    return { sellingCurrency, mode, bindings: { quote, profile: null, rateEntry: null, storeRules } }
  }
  const { profile_id: profileId, profile_kind: kind, profile_label: label, rate_entry_id: rateEntryId, rate_entry_revision: rateRevision, rate_base: base, rate_quote: rateQuote, rate } = value
  const parsed = parseRate(rate)
  if (quoteCurrency === sellingCurrency || !isId(profileId) || typeof kind !== 'string' || !(PROFILE_KINDS as readonly string[]).includes(kind) || !isStoredProfileLabel(label)
    || !isId(rateEntryId) || !isId(rateRevision) || base !== quoteCurrency || rateQuote !== sellingCurrency || !parsed.ok || parsed.canonical !== rate) return null
  return {
    sellingCurrency, mode: 'converted',
    bindings: {
      quote,
      profile: { profileId, kind: kind as ProfileKind, label },
      rateEntry: { rateEntryId, revision: rateRevision, base: quoteCurrency, quote: sellingCurrency, rate: parsed.canonical, direction: RATE_DIRECTION },
      storeRules,
    },
  }
}

// ---- Drafts ----------------------------------------------------------------------------

/** Inserts the binding columns of alias `t` before the author columns of an engine v1 history statement. */
function withBindings(sql: string, columns: string): string {
  const anchor = '\n  u.id AS author_id,'
  if (sql.split(anchor).length !== 2) throw new Error('calculated-price history statement changed')
  return sql.replace(anchor, `\n  ${columns},${anchor}`)
}

/** Engine v1's draft statement, plus the binding columns: the v1 columns are read exactly as the v1 read reads them. */
export const ANY_ENGINE_DRAFT_HISTORY_SQL = withBindings(CALCULATED_DRAFT_HISTORY_SQL, bindingColumns('d'))

function draftsUnreadable(): NativeOperationError {
  return new NativeOperationError(CALCULATED_DRAFT_HISTORY_OPERATION, 'unreadable')
}

function calculatedDraftV2FromRow(value: Row): CalculatedDraftRecordV2 {
  const pricing = pricingBindingFromRow(value, value.karat, value.quote_revision)
  const revision = revisionOf(value.revision)
  const createdBy = authorOf(value.author_id, value.author_email)
  const reading = readDraftEvidence(value.evidence)
  const inputs = readCalculatedDraftInputsV2(value.inputs)
  const { supersedes_id: supersedes, superseded_at: supersededAt } = value
  if (pricing === null || revision === undefined || createdBy === null || !reading.ok || reading.engine !== 'v2' || inputs === undefined
    || !isId(value.id) || !isId(value.product_id) || !isNullableId(supersedes) || !isNullableUtcInstant(supersededAt) || !isUtcInstant(value.created_at)
    || !isStoredMinor(value.net_minor) || !isStoredMinor(value.tax_minor) || !isStoredMinor(value.gross_minor)
    || typeof value.below_valuation_basis !== 'boolean' || !isDigest(value.calculation_digest)) throw draftsUnreadable()
  const evidence = reading.evidence
  // The columns and the evidence must describe the same calculation (the migration's CHECK equalities, read again).
  if (inputs.karat !== pricing.bindings.quote.karat || evidence.rule.currency !== pricing.sellingCurrency || evidence.rule.increment !== pricing.bindings.storeRules.increment
    || (evidence.rate === null) !== (pricing.mode === 'direct')) throw draftsUnreadable()
  return {
    pricingEngine: R29_ENGINE_ID, id: value.id, productId: value.product_id, revision, supersedes, supersededAt, createdAt: value.created_at, createdBy, ...pricing, inputs,
    result: { netMinor: value.net_minor, taxMinor: value.tax_minor, grossMinor: value.gross_minor, belowValuationBasis: value.below_valuation_basis },
    evidence, digest: value.calculation_digest,
  }
}

/** One row of ANY_ENGINE_DRAFT_HISTORY_SQL: the v1 record (v1's own parser) or the v2 record; anything else throws. */
export function anyEngineDraftFromRow(row: unknown): CalculatedDraftHistoryEntry {
  if (!isPlainObject(row)) throw draftsUnreadable()
  const engine = rowEngine(row)
  if (engine === 'v2') return calculatedDraftV2FromRow(row)
  if (engine !== 'v1') throw draftsUnreadable()
  const reading = readDraftEvidence(row.evidence)
  if (reading.ok && reading.engine === 'v2') throw draftsUnreadable()
  return calculatedDraftFromRow(row)
}

/** The product's complete draft history, every engine, for an authenticated active owner only. */
export async function readCalculatedDraftHistoryAnyEngine(db: Queryable, principal: OwnerPrincipal, productId: number): Promise<CalculatedDraftHistoryEntry[]> {
  return readProductHistory({ operation: CALCULATED_DRAFT_HISTORY_OPERATION, sql: ANY_ENGINE_DRAFT_HISTORY_SQL, fromRow: anyEngineDraftFromRow }, db, principal, productId)
}

// ---- Below-basis acknowledgements ------------------------------------------------------

export const ANY_ENGINE_BASIS_ACKNOWLEDGEMENT_HISTORY_SQL = withBindings(BASIS_ACKNOWLEDGEMENT_HISTORY_SQL, `a.quote_currency::text AS quote_currency,
  a.quote_amount_per_gram`)

/**
 * A stand-in USD amount, in the stored legacy form, handed to an engine v1 parser in place of a v2 row's NULL
 * `quote_usd_per_gram`, only so that the v1 parser judges every column the two engines share with its own rules. Its
 * quote binding is then discarded and replaced by the v2 binding read from the row: the stand-in never leaves here.
 */
const SHARED_COLUMNS_ONLY = '1.0000'

function acknowledgementsUnreadable(): NativeOperationError {
  return new NativeOperationError(BASIS_ACKNOWLEDGEMENT_HISTORY_OPERATION, 'unreadable')
}

/** One row of ANY_ENGINE_BASIS_ACKNOWLEDGEMENT_HISTORY_SQL: v1 when `quote_currency` is NULL (the migration's CHECK split), else v2. */
export function anyEngineBasisAcknowledgementFromRow(row: unknown): BasisAcknowledgementEntry {
  if (!isPlainObject(row)) throw acknowledgementsUnreadable()
  if (absent(row.quote_currency)) {
    if (!absent(row.quote_amount_per_gram)) throw acknowledgementsUnreadable()
    return basisAcknowledgementFromRow(row)
  }
  const amount = row.quote_amount_per_gram
  if (!isRegistryCurrency(row.quote_currency) || typeof amount !== 'string' || !AMOUNT_PER_GRAM.test(amount) || !absent(row.quote_usd_per_gram)) throw acknowledgementsUnreadable()
  const { quote, ...shared } = basisAcknowledgementFromRow({ ...row, quote_usd_per_gram: SHARED_COLUMNS_ONLY })
  return { ...shared, pricingEngine: R29_ENGINE_ID, quote: { quoteId: quote.quoteId, karat: quote.karat, revision: quote.revision, currency: row.quote_currency, amountPerGram: amount } }
}

export async function readBasisAcknowledgementsAnyEngine(db: Queryable, principal: OwnerPrincipal, productId: number): Promise<BasisAcknowledgementEntry[]> {
  return readProductHistory({ operation: BASIS_ACKNOWLEDGEMENT_HISTORY_OPERATION, sql: ANY_ENGINE_BASIS_ACKNOWLEDGEMENT_HISTORY_SQL, fromRow: anyEngineBasisAcknowledgementFromRow }, db, principal, productId)
}

// ---- Approvals -------------------------------------------------------------------------

export const ANY_ENGINE_APPROVAL_HISTORY_SQL = withBindings(CALCULATED_PRICE_APPROVAL_HISTORY_SQL, bindingColumns('p'))

function approvalsUnreadable(): NativeOperationError {
  return new NativeOperationError(CALCULATED_PRICE_APPROVAL_HISTORY_OPERATION, 'unreadable')
}

export function anyEngineApprovalFromRow(row: unknown): CalculatedPriceApprovalEntry {
  if (!isPlainObject(row)) throw approvalsUnreadable()
  const engine = rowEngine(row)
  if (engine === 'v1') return approvalFromRow(row)
  if (engine !== 'v2') throw approvalsUnreadable()
  const pricing = pricingBindingFromRow(row, row.quote_karat, row.quote_revision)
  if (pricing === null) throw approvalsUnreadable()
  const { quote, ...shared } = approvalFromRow({ ...row, quote_usd_per_gram: SHARED_COLUMNS_ONLY })
  void quote
  return { ...shared, pricingEngine: R29_ENGINE_ID, ...pricing }
}

export async function readCalculatedPriceApprovalsAnyEngine(db: Queryable, principal: OwnerPrincipal, productId: number): Promise<CalculatedPriceApprovalEntry[]> {
  return readProductHistory({ operation: CALCULATED_PRICE_APPROVAL_HISTORY_OPERATION, sql: ANY_ENGINE_APPROVAL_HISTORY_SQL, fromRow: anyEngineApprovalFromRow }, db, principal, productId)
}

// ---- Activations -----------------------------------------------------------------------

export const ANY_ENGINE_ACTIVATION_HISTORY_SQL = withBindings(CALCULATED_PRICE_ACTIVATION_HISTORY_SQL, `t.pricing_engine,
  t.pricing_currency::text AS pricing_currency`)

function activationsUnreadable(): NativeOperationError {
  return new NativeOperationError(CALCULATED_PRICE_ACTIVATION_HISTORY_OPERATION, 'unreadable')
}

/** v1: `pricing_engine` NULL and engine v1's currency (CALCULATED_PRICING_CURRENCY), as the v1 CHECK requires; v2: R29_ENGINE_ID and a registry currency. */
export function anyEngineActivationFromRow(row: unknown): CalculatedPriceActivationEntry {
  if (!isPlainObject(row)) throw activationsUnreadable()
  if (absent(row.pricing_engine)) {
    if (row.pricing_currency !== CALCULATED_PRICING_CURRENCY) throw activationsUnreadable()
    return activationFromRow(row)
  }
  if (row.pricing_engine !== R29_ENGINE_ID || !isRegistryCurrency(row.pricing_currency)) throw activationsUnreadable()
  return { ...activationFromRow(row), pricingEngine: R29_ENGINE_ID, pricingCurrency: row.pricing_currency }
}

export async function readCalculatedPriceActivationsAnyEngine(db: Queryable, principal: OwnerPrincipal, productId: number): Promise<CalculatedPriceActivationEntry[]> {
  return readProductHistory({ operation: CALCULATED_PRICE_ACTIVATION_HISTORY_OPERATION, sql: ANY_ENGINE_ACTIVATION_HISTORY_SQL, fromRow: anyEngineActivationFromRow }, db, principal, productId)
}
