// Gold quotes in a stated currency.
//
// A new module beside the frozen v1 quote domain (`gold-quote.ts`), which keeps its USD-only record, parser and
// history check for every existing consumer. Since the multi-currency migration a quote row has one of two forms:
// - « USD, legacy form »: `currency` NULL and `usd_per_gram` set. USD is only ever written so; every legacy row
//   still produces the frozen `GoldQuoteRecord` byte for byte (`legacyGoldQuoteRecord`);
// - « stated »: `currency` EUR, AED or DZD and `amount_per_gram` at that currency's per-gram scale and business bound,
//   `usd_per_gram` NULL. A stated row is never a `GoldQuoteRecord`: no v1 reader, screen or binding sees it as USD.
// Chains are per (karat, currency): the legacy form is one chain per karat, as before.
//
// Pure: no database, clock or network. The database's CHECKs, indexes and guard stay authoritative.

import { REGISTRY_CURRENCY_CODES, isRegistryCurrency, type RegistryCurrency } from './currency-registry'
import { formatScaled, parseScaledDecimal } from './exact-rational'
import { GOLD_QUOTE_CURRENCY, GOLD_QUOTE_FRESHNESS_DAYS, GOLD_QUOTE_KARATS, MAX_GOLD_QUOTE_ID, goldQuoteFreshness, isKarat, isStoredUsdPerGram, parseUsdPerGram, type GoldQuoteAuthor, type GoldQuoteFreshness, type GoldQuoteRecord, type GoldQuoteRequestError, type Karat, type UsdPerGramFailure } from './gold-quote'
import { inputBoundsFor } from './pricing-bounds-v2'

/** « Périmé » after seven days applies to every currency, as for USD quotes: it warns, never blocks. */
export { GOLD_QUOTE_FRESHNESS_DAYS, goldQuoteFreshness, type GoldQuoteFreshness }

/** USD, written only in the legacy form: engine v1's quote currency. */
export const LEGACY_GOLD_QUOTE_CURRENCY: RegistryCurrency = GOLD_QUOTE_CURRENCY

/** The currencies a stated row may name: every registry currency but USD (the database CHECK refuses a stated USD row). */
export const STATED_GOLD_QUOTE_CURRENCIES: readonly RegistryCurrency[] = Object.freeze(REGISTRY_CURRENCY_CODES.filter((code) => code !== GOLD_QUOTE_CURRENCY))

export const GOLD_QUOTE_FORMS = Object.freeze(['legacy', 'stated'] as const)
export type GoldQuoteForm = (typeof GOLD_QUOTE_FORMS)[number]

// ---- Amount per net gram, in a currency ------------------------------------------------------------------------

/** The v1 quote domain's failure vocabulary, unchanged. */
export type AmountPerGramFailure = UsdPerGramFailure
export type AmountPerGramResult =
  | { readonly ok: true; readonly canonical: string; readonly units: bigint }
  | { readonly ok: false; readonly reason: AmountPerGramFailure }

/**
 * Strict read of an amount per net gram in `currency`: a canonical unsigned decimal with at most `e + 2` decimals, in
 * (0, the currency's business maximum] (`inputBoundsFor(c).goldQuotePerGram`, as the database CHECK). Nothing is
 * rounded, truncated or clamped; the canonical result has exactly `e + 2` decimals. USD is read by the v1 rule
 * (`parseUsdPerGram`), the same bound. A currency outside the registry is a programming error (RangeError).
 */
export function parseAmountPerGram(input: unknown, currency: RegistryCurrency): AmountPerGramResult {
  if (!isRegistryCurrency(currency)) throw new RangeError('Not a registry currency')
  if (currency === GOLD_QUOTE_CURRENCY) return parseUsdPerGram(input)
  const bound = inputBoundsFor(currency).goldQuotePerGram
  const parsed = parseScaledDecimal(input, bound.scale)
  if (!parsed.ok) return { ok: false, reason: parsed.reason }
  if (bound.minInclusive ? parsed.units < bound.min : parsed.units <= bound.min) return { ok: false, reason: 'not_positive' }
  if (parsed.units > bound.max) return { ok: false, reason: 'above_maximum' }
  return { ok: true, canonical: formatScaled(parsed.units, bound.scale), units: parsed.units }
}

/** True only for the exact stored form in `currency`: `e + 2` decimals, in bounds. */
export function isStoredAmountPerGram(value: unknown, currency: RegistryCurrency): value is string {
  if (typeof value !== 'string' || !isRegistryCurrency(currency)) return false
  const parsed = parseAmountPerGram(value, currency)
  return parsed.ok && parsed.canonical === value
}

// ---- Records ---------------------------------------------------------------------------------------------------

/** One immutable quote row, in either form, as the v2 history reader returns it. */
export interface GoldQuoteRecordV2 {
  readonly id: number
  readonly karat: Karat
  /** USD for a legacy row; the stated currency otherwise. */
  readonly currency: RegistryCurrency
  /** `legacy` exactly when the currency is USD. */
  readonly form: GoldQuoteForm
  /** 1 for the chain's first quote, then one more for each replacement in the same (karat, currency). */
  readonly revision: number
  /** Stored form at the currency's per-gram scale (`usd_per_gram` or `amount_per_gram`), e.g. "61.2500". */
  readonly amountPerGram: string
  /** ISO 8601 instant set by the database. */
  readonly createdAt: string
  readonly createdBy: GoldQuoteAuthor
  /** The quote this one replaced (same karat and currency, previous revision), or null for the first. */
  readonly supersedes: number | null
  /** Null while it is its chain's active quote. */
  readonly supersededAt: string | null
}

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/

function instant(value: unknown): number | null {
  if (typeof value !== 'string' || !ISO_INSTANT.test(value)) return null
  const time = Date.parse(value)
  return Number.isFinite(time) ? time : null
}

function isPositiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** The record's shape and its form: legacy ⟺ USD, the amount in its exact stored form for its currency. */
export function isGoldQuoteRecordV2(value: unknown): value is GoldQuoteRecordV2 {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  const author = record.createdBy
  return isPositiveId(record.id) && isKarat(record.karat) && isPositiveId(record.revision)
    && isRegistryCurrency(record.currency) && record.form === (record.currency === GOLD_QUOTE_CURRENCY ? 'legacy' : 'stated')
    && isStoredAmountPerGram(record.amountPerGram, record.currency)
    && instant(record.createdAt) !== null
    && typeof author === 'object' && author !== null && isPositiveId((author as GoldQuoteAuthor).id) && typeof (author as GoldQuoteAuthor).label === 'string'
    && (record.supersedes === null || isPositiveId(record.supersedes))
    && (record.supersededAt === null || instant(record.supersededAt) !== null)
}

/**
 * The frozen v1 record of a legacy row, with exactly today's fields in today's order, or null for a stated row (or
 * anything that is not a valid legacy record): a stated quote is never shown, bound or compared as USD.
 */
export function legacyGoldQuoteRecord(record: GoldQuoteRecordV2): GoldQuoteRecord | null {
  if (!isGoldQuoteRecordV2(record) || record.form !== 'legacy' || !isStoredUsdPerGram(record.amountPerGram)) return null
  return {
    id: record.id, karat: record.karat, revision: record.revision, usdPerGram: record.amountPerGram, createdAt: record.createdAt,
    createdBy: { id: record.createdBy.id, label: record.createdBy.label }, supersedes: record.supersedes,
    supersededAt: record.supersededAt,
  }
}

// ---- History: one chain per (karat, currency) -------------------------------------------------------------------

export type GoldQuoteHistoryProblemV2 =
  | { readonly code: 'invalid_record'; readonly index: number }
  | { readonly code: 'duplicate_id'; readonly id: number }
  | { readonly code: 'revision_sequence'; readonly karat: Karat; readonly currency: RegistryCurrency }
  | { readonly code: 'broken_chain'; readonly id: number }
  | { readonly code: 'active_count'; readonly karat: Karat; readonly currency: RegistryCurrency; readonly active: number }
  | { readonly code: 'supersession_time'; readonly id: number }

export interface GoldQuoteChainV2 {
  readonly karat: Karat
  readonly currency: RegistryCurrency
  /** The chain head: its newest revision, the only one not superseded (the v1 domain's « active »). */
  readonly active: GoldQuoteRecordV2
  /** The chain's quotes, newest revision first. */
  readonly quotes: readonly GoldQuoteRecordV2[]
}

export interface GoldQuoteHistoryV2 {
  /** Every chain that has at least one quote, by karat, then in registry order. */
  readonly chains: readonly GoldQuoteChainV2[]
  /** Superseded quote id → the id of the quote that replaced it. */
  readonly supersededBy: ReadonlyMap<number, number>
}

export type GoldQuoteHistoryResultV2 =
  | { readonly ok: true; readonly history: GoldQuoteHistoryV2 }
  | { readonly ok: false; readonly problems: readonly GoldQuoteHistoryProblemV2[] }

/**
 * The v1 history invariants (`analyzeGoldQuoteHistory`), per (karat, currency) chain, failing closed when one is
 * broken: revisions exactly 1..n, each replacing the previous one; exactly the newest one active; a superseded quote
 * replaced at the very instant its successor was entered, never before it was itself entered.
 */
export function analyzeGoldQuoteHistoryV2(records: readonly GoldQuoteRecordV2[]): GoldQuoteHistoryResultV2 {
  const problems: GoldQuoteHistoryProblemV2[] = []
  const byChain = new Map<string, GoldQuoteRecordV2[]>()
  const ids = new Set<number>()
  records.forEach((record, index) => {
    if (!isGoldQuoteRecordV2(record)) { problems.push({ code: 'invalid_record', index }); return }
    if (ids.has(record.id)) { problems.push({ code: 'duplicate_id', id: record.id }); return }
    ids.add(record.id)
    const key = `${record.karat}:${record.currency}`
    byChain.set(key, [...(byChain.get(key) ?? []), record])
  })
  if (problems.length) return { ok: false, problems }

  const chains: GoldQuoteChainV2[] = []
  const supersededBy = new Map<number, number>()
  for (const karat of GOLD_QUOTE_KARATS) {
    for (const currency of REGISTRY_CURRENCY_CODES) {
      const chain = [...(byChain.get(`${karat}:${currency}`) ?? [])].sort((a, b) => a.revision - b.revision)
      if (!chain.length) continue
      if (chain.some((record, index) => record.revision !== index + 1)) { problems.push({ code: 'revision_sequence', karat, currency }); continue }
      const live = chain.filter((record) => record.supersededAt === null)
      if (live.length !== 1 || live[0] !== chain[chain.length - 1]) problems.push({ code: 'active_count', karat, currency, active: live.length })
      chain.forEach((record, index) => {
        const previous = index > 0 ? chain[index - 1] : null
        if (record.supersedes !== (previous?.id ?? null)) problems.push({ code: 'broken_chain', id: record.id })
        if (previous) {
          supersededBy.set(previous.id, record.id)
          const replacedAt = instant(previous.supersededAt)
          const enteredAt = instant(record.createdAt)!
          if (replacedAt !== enteredAt || enteredAt < instant(previous.createdAt)!) problems.push({ code: 'supersession_time', id: previous.id })
        }
      })
      chains.push(Object.freeze({ karat, currency, active: chain[chain.length - 1], quotes: Object.freeze([...chain].reverse()) }))
    }
  }
  if (problems.length) return { ok: false, problems }
  return { ok: true, history: { chains: Object.freeze(chains), supersededBy } }
}

/** The active quote of exactly (karat, currency), or null when the owner has entered none in that currency. */
export function activeGoldQuoteV2(history: GoldQuoteHistoryV2, karat: Karat, currency: RegistryCurrency): GoldQuoteRecordV2 | null {
  return history.chains.find((chain) => chain.karat === karat && chain.currency === currency)?.active ?? null
}

// ---- Replacement request ---------------------------------------------------------------------------------------

/** A replacement in a stated currency: the reviewed (karat, currency) chain, the new value and the quote reviewed. */
export interface GoldQuoteReplacementRequestV2 {
  readonly karat: Karat
  /** USD is written in the legacy form; EUR, AED and DZD in the stated form. */
  readonly currency: RegistryCurrency
  /** Stored form at the currency's per-gram scale. */
  readonly amountPerGram: string
  /** The active quote of this (karat, currency) the owner reviewed, or null when the chain had none. */
  readonly expectedActiveQuoteId: number | null
}

export type GoldQuoteRequestErrorV2 =
  | GoldQuoteRequestError
  | { readonly code: 'invalid_currency' }
  | { readonly code: 'invalid_amount_per_gram'; readonly reason: AmountPerGramFailure }

export type GoldQuoteRequestParseV2 =
  | { readonly ok: true; readonly request: GoldQuoteReplacementRequestV2 }
  | { readonly ok: false; readonly errors: readonly GoldQuoteRequestErrorV2[] }

const REQUEST_FIELDS_V2 = ['karat', 'currency', 'amountPerGram', 'expectedActiveQuoteId'] as const

/**
 * Strict transport read of a gold-quote replacement: exactly `karat`, `currency`, `amountPerGram` and
 * `expectedActiveQuoteId`, a supported karat, a registry currency, an amount in that currency's stored form and bounds,
 * and null or a quote id. Every currency is stated, USD included: the earlier request form without a currency (USD
 * only, `usdPerGram`) is retired and refused as `invalid_currency`. How a USD quote is stored is unchanged (the legacy
 * columns, which the database constraints require); only the request form is gone.
 */
export function parseGoldQuoteReplacementRequestV2(body: unknown): GoldQuoteRequestParseV2 {
  const plain = typeof body === 'object' && body !== null && !Array.isArray(body) && Object.getPrototypeOf(body) === Object.prototype
  if (!plain) return { ok: false, errors: [{ code: 'invalid_karat' }] }
  if (!Object.prototype.hasOwnProperty.call(body, 'currency')) return { ok: false, errors: [{ code: 'invalid_currency' }] }
  const fields = body as Record<string, unknown>
  const errors: GoldQuoteRequestErrorV2[] = Object.keys(fields)
    .filter((field) => !(REQUEST_FIELDS_V2 as readonly string[]).includes(field))
    .map((field) => ({ code: 'unexpected_field' as const, field }))
  if (!isKarat(fields.karat)) errors.push({ code: 'invalid_karat' })
  const currency = fields.currency
  const amount = isRegistryCurrency(currency) ? parseAmountPerGram(fields.amountPerGram, currency) : null
  if (!isRegistryCurrency(currency)) errors.push({ code: 'invalid_currency' })
  else if (amount && !amount.ok) errors.push({ code: 'invalid_amount_per_gram', reason: amount.reason })
  const expected = fields.expectedActiveQuoteId
  if (!(expected === null || (isPositiveId(expected) && expected <= MAX_GOLD_QUOTE_ID))) errors.push({ code: 'invalid_expected_quote' })
  if (errors.length || !amount?.ok || !isKarat(fields.karat) || !isRegistryCurrency(currency)) return { ok: false, errors }
  return {
    ok: true,
    request: { karat: fields.karat, currency, amountPerGram: amount.canonical, expectedActiveQuoteId: expected as number | null },
  }
}
