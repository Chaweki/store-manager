// Native reads of the hand-entered exchange rates, owner only.
//
// A rate entry reads « 1 base = rate quote » (base: the gold quote's currency; quote: the selling currency), in its
// (profile, base, quote) chain: revisions 1..n, each superseding the previous one once. The rate is the stored
// canonical text at 10 decimals in (0, 10^9], checked with the domain's `parseRate` (src/domain/exchange-rate.ts) and
// kept verbatim. No inverse and no cross rate is derived: each pair is its own chain. The table and its guards are the
// exchange-rate migration's (20261129_210000_r29_s3a_exchange_rate_profiles).
//
// Two reads:
// - the whole history (`readExchangeRatesNative`), every chain checked unbroken (fail closed), grouped by
//   `exchangeRateChains` into chains with their head (the active entry) for the screens;
// - one profile's active entry for one pair (`readActiveExchangeRateNative`), for binding a converted draft: the
//   explicitly selected profile, active, and its active entry for (quote currency → selling currency), or a refusal
//   reason (no fallback to another profile, an inverse or a cross rate). It takes any Queryable, so a
//   draft transaction reads it on its own connection, after its locks.
//
// « Périmé »: the gold quotes' staleness rule, reused, not copied: older than 7 days warns, never blocks.

import { isOwnerPrincipal, type OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { NativeOperationError } from '../../security/native-error'
import type { RateEntryBindingV2 } from '../../../domain/calculated-price-draft-v2'
import { isRegistryCurrency, type RegistryCurrency } from '../../../domain/currency-registry'
import { RATE_DIRECTION, checkRatePair, parseRate } from '../../../domain/exchange-rate'
import { GOLD_QUOTE_FRESHNESS_DAYS, goldQuoteFreshness, type GoldQuoteFreshness } from '../../../domain/gold-quote'
import { RATE_PROFILE_COLUMNS, rateProfileFromRow, type RateProfileRecord } from './profiles'
import { UnreadableRow, ascendingIds, authorOf, isId, isRow, isUnbrokenChain, isUtcInstant, readRows, utcText, type AuthorLabel, type Row } from './shared'

export const EXCHANGE_RATE_HISTORY_OPERATION = 'pricing-reference.exchange-rates'
export const ACTIVE_EXCHANGE_RATE_OPERATION = 'pricing-reference.active-rate'

/** The fields `rateColumns` selects, in its order. */
const RATE_FIELDS = Object.freeze(['id', 'profile_id', 'base_currency', 'quote_currency', 'rate', 'revision', 'supersedes_id', 'superseded_at', 'created_at', 'author_id', 'author_email'] as const)

/** The columns of one rate entry and its author, under `prefix`; `r` is exchange_rates, `u` its author. */
function rateColumns(prefix: string): string {
  return `r.id AS ${prefix}id,
  r.profile_id AS ${prefix}profile_id,
  r.base_currency::text AS ${prefix}base_currency,
  r.quote_currency::text AS ${prefix}quote_currency,
  r.rate AS ${prefix}rate,
  r.revision AS ${prefix}revision,
  r.supersedes_id AS ${prefix}supersedes_id,
  ${utcText('r.superseded_at')} AS ${prefix}superseded_at,
  ${utcText('r.created_at')} AS ${prefix}created_at,
  u.id AS ${prefix}author_id,
  u.email AS ${prefix}author_email`
}

export const EXCHANGE_RATE_HISTORY_SQL = `SELECT ${rateColumns('')}
FROM public.exchange_rates r
LEFT JOIN public.users u ON u.id = r.created_by_id
ORDER BY r.id`

/**
 * One profile (with its author and deactivator) and its active entry for one pair, if any: $1 the profile id, $2 the
 * base and $3 the quote currency (compared as text, so an unexpected value matches nothing rather than failing a cast).
 * Zero rows: no such profile.
 */
export const ACTIVE_EXCHANGE_RATE_SQL = `SELECT ${RATE_PROFILE_COLUMNS},
  ${rateColumns('rate_')}
FROM public.exchange_rate_profiles p
LEFT JOIN public.users c ON c.id = p.created_by_id
LEFT JOIN public.users d ON d.id = p.deactivated_by_id
LEFT JOIN public.exchange_rates r ON r.profile_id = p.id AND r.base_currency::text = $2 AND r.quote_currency::text = $3 AND r.superseded_at IS NULL
LEFT JOIN public.users u ON u.id = r.created_by_id
WHERE p.id = $1`

export interface ExchangeRateRecord {
  readonly id: number
  readonly profileId: number
  /** « 1 base = rate quote »: the reference (gold quote) currency. */
  readonly base: RegistryCurrency
  /** The selling currency. */
  readonly quote: RegistryCurrency
  /** The stored canonical text, 10 decimals (`rateText`), verbatim. */
  readonly rate: string
  readonly revision: number
  readonly supersedes: number | null
  readonly supersededAt: string | null
  readonly createdAt: string
  readonly createdBy: AuthorLabel
}

function rateFromFields(value: Row, prefix: string): ExchangeRateRecord {
  const field = (name: string) => value[`${prefix}${name}`]
  const id = field('id')
  const profileId = field('profile_id')
  const base = field('base_currency')
  const quote = field('quote_currency')
  const rate = field('rate')
  const revision = field('revision')
  const supersedes = field('supersedes_id')
  const supersededAt = field('superseded_at')
  const createdAt = field('created_at')
  const createdBy = authorOf(field('author_id'), field('author_email'))
  const parsed = parseRate(rate)
  if (!isId(id) || !isId(profileId) || !isRegistryCurrency(base) || !isRegistryCurrency(quote) || !checkRatePair(base, quote).ok
    || !parsed.ok || parsed.canonical !== rate || !isId(revision) || !(supersedes === null || isId(supersedes))
    || (revision === 1) !== (supersedes === null)
    || !(supersededAt === null || isUtcInstant(supersededAt)) || !isUtcInstant(createdAt) || !createdBy) {
    throw new UnreadableRow()
  }
  return Object.freeze({ id, profileId, base, quote, rate: parsed.canonical, revision, supersedes, supersededAt, createdAt, createdBy })
}

/** Maps one row of EXCHANGE_RATE_HISTORY_SQL to the record, or throws. */
export function exchangeRateFromRow(row: unknown): ExchangeRateRecord {
  if (!isRow(row)) throw new UnreadableRow()
  return rateFromFields(row, '')
}

export interface ExchangeRateChain {
  readonly profileId: number
  readonly base: RegistryCurrency
  readonly quote: RegistryCurrency
  /** The chain's active entry: its last revision, never superseded. */
  readonly head: ExchangeRateRecord
  /** Every revision, oldest first, the head last. */
  readonly entries: readonly ExchangeRateRecord[]
}

const chainKey = (rate: Pick<ExchangeRateRecord, 'profileId' | 'base' | 'quote'>) => `${rate.profileId}:${rate.base}:${rate.quote}`

/**
 * The history grouped into its (profile, base, quote) chains, in the order of each chain's first entry, or null when a
 * chain is broken (a revision missing or repeated, a supersession that does not name its predecessor, no head or two).
 * The records must be in id order, as the history read returns them.
 */
export function exchangeRateChains(rates: readonly ExchangeRateRecord[]): ExchangeRateChain[] | null {
  if (!ascendingIds(rates)) return null
  const groups = new Map<string, ExchangeRateRecord[]>()
  for (const rate of rates) {
    const key = chainKey(rate)
    const group = groups.get(key)
    if (group) group.push(rate)
    else groups.set(key, [rate])
  }
  const chains: ExchangeRateChain[] = []
  for (const entries of groups.values()) {
    if (!isUnbrokenChain(entries)) return null
    const head = entries[entries.length - 1]
    chains.push(Object.freeze({ profileId: head.profileId, base: head.base, quote: head.quote, head, entries: Object.freeze([...entries]) }))
  }
  return chains
}

/** Every rate entry, for an authenticated active owner only, in id order; complete, with every chain unbroken, or not at all. */
export async function readExchangeRatesNative(db: Queryable, principal: OwnerPrincipal): Promise<ExchangeRateRecord[]> {
  return readRows(EXCHANGE_RATE_HISTORY_OPERATION, db, principal, EXCHANGE_RATE_HISTORY_SQL, null, exchangeRateFromRow, (rates) => exchangeRateChains(rates) !== null)
}

export type ActiveExchangeRate =
  /** The profile is active and holds an active entry for the pair. */
  | { readonly status: 'found'; readonly profile: RateProfileRecord; readonly rate: ExchangeRateRecord }
  /** No profile has this id. */
  | { readonly status: 'profile_not_found' }
  /** The profile is deactivated: it takes no new draft, whatever rates it holds. */
  | { readonly status: 'profile_deactivated'; readonly profile: RateProfileRecord }
  /** The active profile has no entry for this pair: the draft is refused `rate_unavailable`. */
  | { readonly status: 'rate_unavailable'; readonly profile: RateProfileRecord }

/**
 * The selected profile and its active entry for « 1 base = r quote », for an authenticated active owner only. Arguments
 * are checked before any statement (`invalid`): a positive int4 profile id and two different registry currencies. One
 * statement; a row that cannot be read, or more than one row, refuses the read (`unreadable`).
 */
export async function readActiveExchangeRateNative(db: Queryable, principal: OwnerPrincipal, profileId: number, base: RegistryCurrency, quote: RegistryCurrency): Promise<ActiveExchangeRate> {
  if (!isOwnerPrincipal(principal)) throw new NativeOperationError(ACTIVE_EXCHANGE_RATE_OPERATION, 'forbidden')
  if (!isId(profileId) || !checkRatePair(base, quote).ok) throw new NativeOperationError(ACTIVE_EXCHANGE_RATE_OPERATION, 'invalid')
  const fromRow = (row: unknown): { readonly profile: RateProfileRecord; readonly rate: ExchangeRateRecord | null } => {
    if (!isRow(row)) throw new UnreadableRow()
    const profile = rateProfileFromRow(row)
    const rateFields = RATE_FIELDS.map((name) => `rate_${name}`)
    if (!rateFields.every((key) => Object.prototype.hasOwnProperty.call(row, key))) throw new UnreadableRow()
    // No entry for the pair: the LEFT JOIN left every rate column null; anything else is a row to parse.
    const rate = rateFields.every((key) => row[key] === null) ? null : rateFromFields(row, 'rate_')
    if (profile.id !== profileId || (rate && (rate.profileId !== profileId || rate.base !== base || rate.quote !== quote || rate.supersededAt !== null))) throw new UnreadableRow()
    return { profile, rate }
  }
  const [found] = await readRows(ACTIVE_EXCHANGE_RATE_OPERATION, db, principal, ACTIVE_EXCHANGE_RATE_SQL, [profileId, base, quote], fromRow, (records) => records.length <= 1)
  if (!found) return Object.freeze({ status: 'profile_not_found' })
  if (found.profile.deactivation !== null) return Object.freeze({ status: 'profile_deactivated', profile: found.profile })
  if (!found.rate) return Object.freeze({ status: 'rate_unavailable', profile: found.profile })
  return Object.freeze({ status: 'found', profile: found.profile, rate: found.rate })
}

/** The binding a converted draft stores of its rate entry, by value (`RateEntryBindingV2`). */
export function rateEntryBindingOf(rate: ExchangeRateRecord): RateEntryBindingV2 {
  return Object.freeze({ rateEntryId: rate.id, revision: rate.revision, base: rate.base, quote: rate.quote, rate: rate.rate, direction: RATE_DIRECTION })
}

/** The gold quotes' staleness threshold, 7 days, applied to rates. */
export const EXCHANGE_RATE_FRESHNESS_DAYS = GOLD_QUOTE_FRESHNESS_DAYS

/**
 * The age of a rate entered at `createdAt`, seen at `now` (ISO 8601 instants), with « Périmé » (`stale`) once it is older
 * than EXCHANGE_RATE_FRESHNESS_DAYS days, or null when either time is unreadable. v1's rule for quotes
 * (`goldQuoteFreshness`), the same function: it warns and never blocks.
 */
export function exchangeRateFreshness(createdAt: string, now: string): GoldQuoteFreshness | null {
  return goldQuoteFreshness(createdAt, now)
}
