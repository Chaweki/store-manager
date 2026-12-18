// The manual gold-quote domain (USD quotes, engine v1's input).
//
// A gold quote is the owner's USD selling valuation per net gram of one exact
// karat (18, 21, 22 or 24). It is not a market spot price and not an
// acquisition cost. Quotes never expire on their own: one stays active until
// the owner explicitly supersedes it with a new one. A quote older than seven
// days is marked stale for display: it stays active and usable, the Manager
// only warns.
//
// Pure on purpose: no database, clock, network or Payload. In the persistence,
// transaction and Manager routes that call it, the database constraints and
// triggers stay authoritative; this module validates input, checks history
// invariants and binds a quote to engine v1.

import {
  CALCULATED_PRICING_BOUNDS,
  CALCULATED_PRICING_CURRENCY,
  SUPPORTED_KARATS,
  calculatePrice,
  type CalculatedPricingInput,
  type CalculatedPricingResult,
  type Karat,
} from './calculated-pricing'
import { formatScaled, parseScaledDecimal, type DecimalParseFailure } from './exact-rational'

export type { Karat }
export const GOLD_QUOTE_KARATS = SUPPORTED_KARATS
export const GOLD_QUOTE_CURRENCY = CALCULATED_PRICING_CURRENCY

const LIMIT = CALCULATED_PRICING_BOUNDS.goldQuoteUsdPerGram
/** Decimal places of a quote; the stored form always has exactly this many. */
export const GOLD_QUOTE_SCALE = LIMIT.scale
/** Inclusive maximum, as a canonical stored value: 100000.0000 USD per net gram. */
export const GOLD_QUOTE_MAX_USD_PER_GRAM = formatScaled(LIMIT.max, LIMIT.scale)

export function isKarat(value: unknown): value is Karat {
  return typeof value === 'number' && (SUPPORTED_KARATS as readonly number[]).includes(value)
}

/** The database stores karats as the enum labels '18', '21', '22' and '24'; anything else is refused. */
export function karatFromStored(value: unknown): Karat | null {
  if (typeof value !== 'string' || !/^[0-9]{2}$/.test(value)) return null
  const karat = Number(value)
  return isKarat(karat) ? karat : null
}

export function karatToStored(karat: Karat): `${Karat}` {
  return String(karat) as `${Karat}`
}

// ---- USD per net gram ---------------------------------------------------

export type UsdPerGramFailure = DecimalParseFailure | 'empty' | 'not_positive' | 'above_maximum'
export type UsdPerGramResult =
  | { readonly ok: true; readonly canonical: string; readonly units: bigint }
  | { readonly ok: false; readonly reason: UsdPerGramFailure }

const STORED_FORM = new RegExp(`^(0|[1-9][0-9]*)\\.[0-9]{${GOLD_QUOTE_SCALE}}$`)

function checkBounds(units: bigint): UsdPerGramResult {
  if (units <= LIMIT.min) return { ok: false, reason: 'not_positive' }
  if (units > LIMIT.max) return { ok: false, reason: 'above_maximum' }
  return { ok: true, canonical: formatScaled(units, GOLD_QUOTE_SCALE), units }
}

/**
 * Strict read for server input: a canonical unsigned decimal (ASCII digits,
 * no sign, exponent, grouping, white space or leading zeros) with at most four
 * decimal places, in (0, 100000]. Nothing is rounded, truncated or clamped.
 * The canonical result always has exactly four decimal places ("61.2500").
 */
export function parseUsdPerGram(input: unknown): UsdPerGramResult {
  const parsed = parseScaledDecimal(input, GOLD_QUOTE_SCALE)
  if (!parsed.ok) return { ok: false, reason: parsed.reason }
  return checkBounds(parsed.units)
}

/** True only for the exact stored form: four decimal places, in bounds. */
export function isStoredUsdPerGram(value: unknown): value is string {
  if (typeof value !== 'string' || !STORED_FORM.test(value)) return false
  const parsed = parseUsdPerGram(value)
  return parsed.ok && parsed.canonical === value
}

/**
 * The owner's typed amount, as a French form allows it: surrounding white
 * space is ignored and one decimal comma or point is accepted ("61,25",
 * "61.25", "61"). Grouping separators, spaces inside the number, signs and
 * exponents are refused rather than guessed.
 */
export function readOwnerUsdPerGram(text: unknown): UsdPerGramResult {
  if (typeof text !== 'string') return { ok: false, reason: 'not_a_string' }
  const trimmed = text.trim()
  if (!trimmed) return { ok: false, reason: 'empty' }
  if ((trimmed.match(/[.,]/g) ?? []).length > 1) return { ok: false, reason: 'malformed' }
  return parseUsdPerGram(trimmed.replace(',', '.'))
}

export type QuoteChange = { readonly direction: 'up' | 'down' | 'same'; readonly magnitude: string }

/** Exact difference proposed − previous, both canonical stored values. */
export function quoteChange(previous: string, proposed: string): QuoteChange {
  const before = parseUsdPerGram(previous)
  const after = parseUsdPerGram(proposed)
  if (!before.ok || !after.ok) throw new RangeError('quoteChange needs two valid quotes')
  const delta = after.units - before.units
  return { direction: delta > 0n ? 'up' : delta < 0n ? 'down' : 'same', magnitude: formatScaled(delta < 0n ? -delta : delta, GOLD_QUOTE_SCALE) }
}

// ---- Records and history --------------------------------------------------

export interface GoldQuoteAuthor {
  readonly id: number
  readonly label: string
}

/** One immutable row of the quote history, as the persistence layer will return it. */
export interface GoldQuoteRecord {
  readonly id: number
  readonly karat: Karat
  /** 1 for the karat's first quote, then one more for each replacement. */
  readonly revision: number
  /** Stored form: exactly four decimal places, e.g. "61.2500". */
  readonly usdPerGram: string
  /** ISO 8601 instant set by the database when the quote was entered. */
  readonly createdAt: string
  readonly createdBy: GoldQuoteAuthor
  /** The quote this one replaced (same karat, previous revision), or null for the first. */
  readonly supersedes: number | null
  /** The instant a later quote replaced this one; null while it is the active quote. */
  readonly supersededAt: string | null
}

export type GoldQuoteHistoryProblem =
  | { readonly code: 'invalid_record'; readonly index: number }
  | { readonly code: 'duplicate_id'; readonly id: number }
  | { readonly code: 'revision_sequence'; readonly karat: Karat }
  | { readonly code: 'broken_chain'; readonly id: number }
  | { readonly code: 'active_count'; readonly karat: Karat; readonly active: number }
  | { readonly code: 'supersession_time'; readonly id: number }

export interface GoldQuoteHistory {
  /** The active quote of each karat, or null when the owner has entered none. */
  readonly active: Readonly<Record<Karat, GoldQuoteRecord | null>>
  /** Each karat's quotes, newest revision first. */
  readonly byKarat: Readonly<Record<Karat, readonly GoldQuoteRecord[]>>
  /** Superseded quote id → the id of the quote that replaced it. */
  readonly supersededBy: ReadonlyMap<number, number>
}

export type GoldQuoteHistoryResult =
  | { readonly ok: true; readonly history: GoldQuoteHistory }
  | { readonly ok: false; readonly problems: readonly GoldQuoteHistoryProblem[] }

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/

function instant(value: unknown): number | null {
  if (typeof value !== 'string' || !ISO_INSTANT.test(value)) return null
  const time = Date.parse(value)
  return Number.isFinite(time) ? time : null
}

function isPositiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** Quote ids are PostgreSQL `serial` (32-bit) values; a larger id cannot exist and is refused as input. */
export const MAX_GOLD_QUOTE_ID = 2_147_483_647

function isRecordShape(value: GoldQuoteRecord): boolean {
  const author = value?.createdBy as unknown
  return typeof value === 'object' && value !== null
    && isPositiveId(value.id) && isKarat(value.karat) && isPositiveId(value.revision)
    && isStoredUsdPerGram(value.usdPerGram) && instant(value.createdAt) !== null
    && typeof author === 'object' && author !== null && isPositiveId((author as GoldQuoteAuthor).id) && typeof (author as GoldQuoteAuthor).label === 'string'
    && (value.supersedes === null || isPositiveId(value.supersedes))
    && (value.supersededAt === null || instant(value.supersededAt) !== null)
}

function emptyByKarat<T>(make: () => T): Record<Karat, T> {
  return { 18: make(), 21: make(), 22: make(), 24: make() }
}

/**
 * Checks the invariants the database is meant to guarantee and fails closed
 * when one is broken, so a screen never shows a wrong active quote:
 * - each karat's revisions are exactly 1..n, each replacing the previous one;
 * - exactly the newest revision is active;
 * - a superseded quote was replaced at the very instant its successor was
 *   entered (one transaction), and never before it was itself entered.
 */
export function analyzeGoldQuoteHistory(records: readonly GoldQuoteRecord[]): GoldQuoteHistoryResult {
  const problems: GoldQuoteHistoryProblem[] = []
  const byKarat = emptyByKarat<GoldQuoteRecord[]>(() => [])
  const ids = new Set<number>()
  records.forEach((record, index) => {
    if (!isRecordShape(record)) { problems.push({ code: 'invalid_record', index }); return }
    if (ids.has(record.id)) { problems.push({ code: 'duplicate_id', id: record.id }); return }
    ids.add(record.id)
    byKarat[record.karat].push(record)
  })
  if (problems.length) return { ok: false, problems }

  const active = emptyByKarat<GoldQuoteRecord | null>(() => null)
  const supersededBy = new Map<number, number>()
  for (const karat of GOLD_QUOTE_KARATS) {
    const chain = byKarat[karat].sort((a, b) => a.revision - b.revision)
    if (chain.some((record, index) => record.revision !== index + 1)) { problems.push({ code: 'revision_sequence', karat }); continue }
    const live = chain.filter((record) => record.supersededAt === null)
    if (chain.length && (live.length !== 1 || live[0] !== chain[chain.length - 1])) problems.push({ code: 'active_count', karat, active: live.length })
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
    active[karat] = chain.length ? chain[chain.length - 1] : null
    chain.reverse()
  }
  if (problems.length) return { ok: false, problems }
  return { ok: true, history: { active, byKarat, supersededBy } }
}

export type GoldQuoteRequestError =
  | { readonly code: 'invalid_body' }
  | { readonly code: 'unexpected_field'; readonly field: string }
  | { readonly code: 'invalid_karat' }
  | { readonly code: 'invalid_usd_per_gram'; readonly reason: UsdPerGramFailure }
  | { readonly code: 'invalid_expected_quote' }

// ---- Engine v1 binding --------------------------------------------------------

/**
 * The identity a later approval stores with a calculated price. A publication
 * transaction compares it with the then-active quote and refuses on any
 * difference: a superseded quote invalidates the approval.
 */
export interface GoldQuoteBinding {
  readonly quoteId: number
  readonly karat: Karat
  readonly revision: number
  readonly usdPerGram: string
}

export type GoldQuoteSelectionFailure = 'invalid_quote' | 'superseded' | 'karat_mismatch'

export type GoldQuoteSelection =
  | { readonly ok: true; readonly engineQuote: CalculatedPricingInput['goldQuote']; readonly binding: GoldQuoteBinding }
  | { readonly ok: false; readonly reason: GoldQuoteSelectionFailure }

/** Turns an active quote of exactly `karat` into the engine's input and its binding. */
export function selectGoldQuoteForPricing(quote: GoldQuoteRecord, karat: Karat): GoldQuoteSelection {
  if (!isRecordShape(quote)) return { ok: false, reason: 'invalid_quote' }
  if (quote.supersededAt !== null) return { ok: false, reason: 'superseded' }
  if (!isKarat(karat) || quote.karat !== karat) return { ok: false, reason: 'karat_mismatch' }
  return {
    ok: true,
    engineQuote: Object.freeze({ karat: quote.karat, currency: GOLD_QUOTE_CURRENCY, usdPerGram: quote.usdPerGram }),
    binding: Object.freeze({ quoteId: quote.id, karat: quote.karat, revision: quote.revision, usdPerGram: quote.usdPerGram }),
  }
}

export type PricingWithGoldQuote =
  | { readonly ok: true; readonly binding: GoldQuoteBinding; readonly result: CalculatedPricingResult }
  | { readonly ok: false; readonly reason: GoldQuoteSelectionFailure }

/**
 * Runs engine v1 with a quote record instead of a bare number, so the
 * result always travels with the quote identity it was computed from. The
 * engine's own result may still be a validation failure. Nothing here
 * approves, persists or publishes a price.
 */
export function calculatePriceWithGoldQuote(input: Omit<CalculatedPricingInput, 'goldQuote'>, quote: GoldQuoteRecord): PricingWithGoldQuote {
  const selection = selectGoldQuoteForPricing(quote, input.karat)
  if (!selection.ok) return selection
  return { ok: true, binding: selection.binding, result: calculatePrice({ ...input, goldQuote: selection.engineQuote }) }
}

export type GoldQuoteBindingStatus = 'current' | 'superseded' | 'no_active_quote'

/**
 * Compares a stored binding with the karat's active quote now. Advisory only:
 * the approval and publication transactions must repeat this check on a
 * locked row, in the services' lock order.
 */
/** A quote older than this many days is shown « Périmé ». It warns and never blocks. */
export const GOLD_QUOTE_FRESHNESS_DAYS = 7
const DAY_MS = 86_400_000

export interface GoldQuoteFreshness {
  /** Whole days since the quote was entered. */
  readonly ageDays: number
  /** True once the quote is older than GOLD_QUOTE_FRESHNESS_DAYS days. */
  readonly stale: boolean
}

/**
 * The age of a quote entered at `createdAt`, seen at `now` (both ISO 8601
 * instants), or null when either is unreadable. A quote entered after `now`
 * (a save after the page was read) is 0 days old.
 */
export function goldQuoteFreshness(createdAt: string, now: string): GoldQuoteFreshness | null {
  const entered = Date.parse(createdAt)
  const seen = Date.parse(now)
  if (!Number.isFinite(entered) || !Number.isFinite(seen)) return null
  const age = Math.max(0, seen - entered)
  return { ageDays: Math.floor(age / DAY_MS), stale: age > GOLD_QUOTE_FRESHNESS_DAYS * DAY_MS }
}

export function goldQuoteBindingStatus(binding: GoldQuoteBinding, activeForKarat: GoldQuoteRecord | null): GoldQuoteBindingStatus {
  if (!activeForKarat || activeForKarat.karat !== binding.karat) return 'no_active_quote'
  const same = activeForKarat.id === binding.quoteId && activeForKarat.revision === binding.revision && activeForKarat.usdPerGram === binding.usdPerGram
  return same && activeForKarat.supersededAt === null ? 'current' : 'superseded'
}
