// What the services read, inside their own transaction, to judge a history that holds an engine v2 record: the four
// histories of the product, every engine, and the reference state the v2 bindings name (the store currency, the active
// store-rules revision, the quotes, the profiles, the rate entries).
//
// Called by the approval, the activation verdict and the publication check, after their locks (the v2 hold,
// src/cms/pricing-row-hold.ts `holdPricingRowsV2`, locks the bound reference rows): these statements take no lock.
// The histories are the any-engine reads' statements (any-engine.ts), sent on the caller's transaction with the
// product id as `$1`, each row through the same parser, the same order and ownership checks as `readProductHistory`;
// one unreadable row refuses the whole state (fail closed). The reference rows are read strictly too: a row that is not
// in its stored form throws, never reads as « changed » or « unchanged ».
//
// The multi-currency migration's guards judge the same columns again at every insert: these reads only let the
// services answer first.

import { NativeOperationError } from '../../security/native-error'
import type { OverlapReviewRecord } from '../../../components/manager/calculated-price-review-contract'
import { PROFILE_KINDS, isStoredProfileLabel } from '../../../domain/calculated-price-draft-v2'
import { isRegistryCurrency, type RegistryCurrency } from '../../../domain/currency-registry'
import { parseRate } from '../../../domain/exchange-rate'
import { karatFromStored } from '../../../domain/gold-quote'
import { LEGACY_GOLD_QUOTE_CURRENCY, STATED_GOLD_QUOTE_CURRENCIES, isStoredAmountPerGram } from '../../../domain/gold-quote-v2'
import { isStoredUsdPerGram } from '../../../domain/gold-quote'
import { readIncrements } from '../pricing-reference/store-rules'
import {
  ANY_ENGINE_APPROVAL_HISTORY_SQL,
  ANY_ENGINE_BASIS_ACKNOWLEDGEMENT_HISTORY_SQL,
  ANY_ENGINE_DRAFT_HISTORY_SQL,
  anyEngineApprovalFromRow,
  anyEngineBasisAcknowledgementFromRow,
  anyEngineDraftFromRow,
  isEngineV2Record,
  type BasisAcknowledgementEntry,
  type CalculatedDraftHistoryEntry,
  type CalculatedPriceApprovalEntry,
} from './any-engine'
import { CALCULATED_DRAFT_HISTORY_OPERATION } from './drafts'
import { OVERLAP_REVIEW_HISTORY_SQL, overlapReviewFromRow } from './overlap-reviews'
import type { ProfileStateV2, QuoteStateV2, RateEntryStateV2, ReferenceStateV2, StoreRulesStateV2 } from './readiness-v2'
import { isId } from './shared'

/** One parameterized statement on the caller's open transaction (a `pg` client or a `Queryable`). */
export type TransactionQuery = { query(text: string, values?: unknown[]): Promise<{ readonly rows: readonly unknown[] }> }

/** The operation every failure of these reads names (fixed text; no row content leaves). */
export const ANY_ENGINE_STATE_OPERATION = 'calculated-prices.any-engine-state'

function unreadable(): NativeOperationError {
  return new NativeOperationError(ANY_ENGINE_STATE_OPERATION, 'unreadable')
}

// ---- Which evaluator -------------------------------------------------------------------

/** True when the product holds at least one engine v2 draft (every v2 review, acknowledgement or approval binds one). */
export const PRODUCT_HOLDS_ENGINE_V2_SQL = `SELECT EXISTS (SELECT 1 FROM public.calculated_price_drafts d WHERE d.product_id = $1 AND d.pricing_engine IS NOT NULL) AS v2`

export async function productHoldsEngineV2(tx: TransactionQuery, productId: number): Promise<boolean> {
  if (!isId(productId)) throw new NativeOperationError(ANY_ENGINE_STATE_OPERATION, 'invalid')
  const row = (await tx.query(PRODUCT_HOLDS_ENGINE_V2_SQL, [productId])).rows[0] as { v2?: unknown } | undefined
  if (typeof row?.v2 !== 'boolean') throw unreadable()
  return row.v2
}

// ---- The histories ---------------------------------------------------------------------

export interface AnyEngineHistories {
  readonly drafts: readonly CalculatedDraftHistoryEntry[]
  readonly reviews: readonly OverlapReviewRecord[]
  readonly acknowledgements: readonly BasisAcknowledgementEntry[]
  readonly approvals: readonly CalculatedPriceApprovalEntry[]
}

async function history<T extends { readonly id: number; readonly productId: number }>(tx: TransactionQuery, sql: string, productId: number, fromRow: (row: unknown) => T): Promise<T[]> {
  const rows = (await tx.query(sql, [productId])).rows
  if (!Array.isArray(rows)) throw unreadable()
  let records: T[]
  try {
    records = rows.map((row) => fromRow(row))
  } catch {
    throw unreadable()
  }
  let previous = 0
  for (const record of records) {
    if (record.productId !== productId || record.id <= previous) throw unreadable()
    previous = record.id
  }
  return records
}

/** The product's four histories, every engine, read on the caller's transaction (no lock taken). */
export async function readAnyEngineHistories(tx: TransactionQuery, productId: number): Promise<AnyEngineHistories> {
  if (!isId(productId)) throw new NativeOperationError(CALCULATED_DRAFT_HISTORY_OPERATION, 'invalid')
  const drafts = await history(tx, ANY_ENGINE_DRAFT_HISTORY_SQL, productId, anyEngineDraftFromRow)
  const reviews = await history(tx, OVERLAP_REVIEW_HISTORY_SQL, productId, overlapReviewFromRow)
  const acknowledgements = await history(tx, ANY_ENGINE_BASIS_ACKNOWLEDGEMENT_HISTORY_SQL, productId, anyEngineBasisAcknowledgementFromRow)
  const approvals = await history(tx, ANY_ENGINE_APPROVAL_HISTORY_SQL, productId, anyEngineApprovalFromRow)
  return { drafts, reviews, acknowledgements, approvals }
}

// ---- The reference state ---------------------------------------------------------------

export const STORE_CURRENCY_SQL = 'SELECT currency::text AS currency FROM public.store_currency WHERE id = 1'
export const ACTIVE_STORE_RULES_SQL = `SELECT s.id, s.revision, s.increments::text AS increments FROM public.store_pricing_rule_revisions s WHERE s.superseded_at IS NULL ORDER BY s.id`
/** A legacy row is USD in the legacy form (`currency` NULL, `usd_per_gram`); a stated row names its currency. */
export const QUOTE_STATE_SQL = `SELECT q.id, q.karat::text AS karat, q.revision::integer AS revision, q.currency::text AS currency, q.amount_per_gram, q.usd_per_gram,
  (q.superseded_at IS NOT NULL) AS superseded
FROM public.gold_quotes q WHERE q.id = ANY ($1::integer[]) ORDER BY q.id`
export const PROFILE_STATE_SQL = `SELECT f.id, f.kind::text AS kind, f.label, (f.deactivated_at IS NOT NULL) AS deactivated
FROM public.exchange_rate_profiles f WHERE f.id = ANY ($1::integer[]) ORDER BY f.id`
export const RATE_STATE_SQL = `SELECT e.id, e.profile_id, e.base_currency::text AS base, e.quote_currency::text AS quote, e.rate, e.revision, (e.superseded_at IS NOT NULL) AS superseded
FROM public.exchange_rates e WHERE e.id = ANY ($1::integer[]) ORDER BY e.id`

type Row = Record<string, unknown>
const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)

/** One gold_quotes row as the multi-currency migration's guards read it: a NULL currency is the legacy quote's (LEGACY_GOLD_QUOTE_CURRENCY), `coalesce(amount_per_gram, usd_per_gram)`. */
export function quoteStateFromRow(row: unknown): QuoteStateV2 {
  if (!isRow(row)) throw unreadable()
  const karat = karatFromStored(row.karat)
  if (!isId(row.id) || karat === null || !isId(row.revision) || typeof row.superseded !== 'boolean') throw unreadable()
  const absent = (value: unknown) => value === null || value === undefined
  if (absent(row.currency) && absent(row.amount_per_gram) && isStoredUsdPerGram(row.usd_per_gram)) {
    return { id: row.id, karat, currency: LEGACY_GOLD_QUOTE_CURRENCY, revision: row.revision, amountPerGram: row.usd_per_gram, superseded: row.superseded }
  }
  const stated = STATED_GOLD_QUOTE_CURRENCIES.find((currency) => currency === row.currency)
  if (stated === undefined || !absent(row.usd_per_gram) || !isStoredAmountPerGram(row.amount_per_gram, stated)) throw unreadable()
  return { id: row.id, karat, currency: stated, revision: row.revision, amountPerGram: row.amount_per_gram, superseded: row.superseded }
}

export function profileStateFromRow(row: unknown): ProfileStateV2 {
  if (!isRow(row) || !isId(row.id) || typeof row.kind !== 'string' || !(PROFILE_KINDS as readonly string[]).includes(row.kind) || !isStoredProfileLabel(row.label)
    || typeof row.deactivated !== 'boolean') throw unreadable()
  return { id: row.id, kind: row.kind, label: row.label, deactivated: row.deactivated }
}

export function rateStateFromRow(row: unknown): RateEntryStateV2 {
  if (!isRow(row)) throw unreadable()
  const parsed = parseRate(row.rate)
  if (!isId(row.id) || !isId(row.profile_id) || !isRegistryCurrency(row.base) || !isRegistryCurrency(row.quote) || !parsed.ok || parsed.canonical !== row.rate
    || !isId(row.revision) || typeof row.superseded !== 'boolean') throw unreadable()
  return { id: row.id, profileId: row.profile_id, base: row.base, quote: row.quote, rate: parsed.canonical, revision: row.revision, superseded: row.superseded }
}

/** The active store-rules revision (at most one, the table's unique index): null when none exists (k = 1 everywhere). */
export function storeRulesStateFromRows(rows: readonly unknown[]): StoreRulesStateV2 | null {
  if (rows.length === 0) return null
  const row = rows[0]
  if (rows.length !== 1 || !isRow(row) || !isId(row.id) || !isId(row.revision) || typeof row.increments !== 'string') throw unreadable()
  let parsed: unknown
  try {
    parsed = JSON.parse(row.increments)
  } catch {
    throw unreadable()
  }
  const increments = readIncrements(parsed)
  if (increments === null) throw unreadable()
  return { id: row.id, revision: row.revision, increments }
}

/** The reference rows the product's v2 drafts and approvals bind, by id. */
export function referenceIdsOf(histories: Pick<AnyEngineHistories, 'drafts' | 'approvals'>): { quotes: number[]; profiles: number[]; rates: number[] } {
  const quotes = new Set<number>()
  const profiles = new Set<number>()
  const rates = new Set<number>()
  for (const record of [...histories.drafts, ...histories.approvals]) {
    if (!isEngineV2Record(record)) continue
    quotes.add(record.bindings.quote.quoteId)
    if (record.bindings.profile) profiles.add(record.bindings.profile.profileId)
    if (record.bindings.rateEntry) rates.add(record.bindings.rateEntry.rateEntryId)
  }
  const sorted = (set: Set<number>) => [...set].sort((a, b) => a - b)
  return { quotes: sorted(quotes), profiles: sorted(profiles), rates: sorted(rates) }
}

/** The store currency, the active store rules and the bound quotes, profiles and rate entries, read on the caller's transaction. */
export async function readReferenceStateV2(tx: TransactionQuery, ids: { readonly quotes: readonly number[]; readonly profiles: readonly number[]; readonly rates: readonly number[] }): Promise<ReferenceStateV2> {
  const currencyRow = (await tx.query(STORE_CURRENCY_SQL)).rows[0]
  const storeCurrency = isRow(currencyRow) && typeof currencyRow.currency === 'string' ? currencyRow.currency : null
  const storeRules = storeRulesStateFromRows((await tx.query(ACTIVE_STORE_RULES_SQL)).rows)
  const each = async <T>(sql: string, list: readonly number[], fromRow: (row: unknown) => T): Promise<T[]> =>
    list.length ? (await tx.query(sql, [[...list]])).rows.map(fromRow) : []
  const quotes = await each(QUOTE_STATE_SQL, ids.quotes, quoteStateFromRow)
  const profiles = await each(PROFILE_STATE_SQL, ids.profiles, profileStateFromRow)
  const rates = await each(RATE_STATE_SQL, ids.rates, rateStateFromRow)
  return { storeCurrency, storeRules, quotes, profiles, rates }
}

/** The histories and the reference state they bind: the any-engine evaluator's whole input from the database. */
export interface AnyEngineTransactionState extends AnyEngineHistories {
  readonly reference: ReferenceStateV2
}

export async function readAnyEngineTransactionState(tx: TransactionQuery, productId: number): Promise<AnyEngineTransactionState> {
  const histories = await readAnyEngineHistories(tx, productId)
  return { ...histories, reference: await readReferenceStateV2(tx, referenceIdsOf(histories)) }
}

/** The store currency as a registry code, or null (the any-engine evaluator compares it to the selling currency). */
export function registryStoreCurrency(currency: string | null): RegistryCurrency | null {
  return isRegistryCurrency(currency) ? currency : null
}
