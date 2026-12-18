// Native read of the owner's gold-quote history, without Payload.
//
// Successor of the Payload read behind `readGoldQuoteHistory`
// (src/cms/gold-quotes.ts), which went through Payload's Local API; that module
// now calls this one.
//
// Behaviour preserved from the Payload read:
// - owner only (the collection's `read: isOwner`);
// - every quote, unpaginated, ordered by id;
// - the author label is the account e-mail;
// - the history is returned complete or not at all: one unreadable row refuses
//   the whole result, as `goldQuoteFromDocument` does.
//
// Differences, all in the direction of less exposure or stricter checking:
// - one SELECT statement, so the history and its authors come from a single
//   snapshot (Payload's depth-1 population issues further queries);
// - only users.id and users.email are read; Payload loads the whole user row;
// - the stored amount must be in its exact stored form (the table's CHECK
//   constraint already guarantees it), not merely a string;
// - failures are NativeOperationError values with a fixed message.
//
// The amount stays the stored decimal string: no float conversion anywhere.
//
// Since the multi-currency migration a quote row is either « USD, legacy form » (`currency` NULL, `usd_per_gram`) or
// stated (`currency` EUR, AED or DZD, `amount_per_gram`; src/domain/gold-quote-v2.ts). One statement reads both columns
// for both readers:
// - `readGoldQuoteHistoryV2Native` returns every row in either form;
// - `readGoldQuoteHistoryNative`, the USD-only reader every existing consumer uses (the gold-rates page, the v1 draft
//   editor and service, the dashboard), returns exactly today's records for the legacy rows, byte for byte, and no
//   stated row: a stated quote is never seen as a USD quote, and no longer makes the history unreadable. Every row is
//   still checked in its form first, so one malformed row of either form refuses the whole history, as before.

import { isOwnerPrincipal, type OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { NativeOperationError, unavailable } from '../../security/native-error'
import { isStoredUsdPerGram, karatFromStored, type GoldQuoteRecord } from '../../../domain/gold-quote'
import {
  LEGACY_GOLD_QUOTE_CURRENCY,
  STATED_GOLD_QUOTE_CURRENCIES,
  isStoredAmountPerGram,
  legacyGoldQuoteRecord,
  type GoldQuoteRecordV2,
} from '../../../domain/gold-quote-v2'

export const GOLD_QUOTE_HISTORY_OPERATION = 'gold-quotes.history'

// Timestamps are formatted by PostgreSQL in UTC with millisecond precision (the
// columns are timestamp(3) with time zone), independent of the session's
// TimeZone setting and of any pg type parser registered by another library.
export const GOLD_QUOTE_HISTORY_SQL = `SELECT q.id,
  q.karat::text AS karat,
  q.revision::integer AS revision,
  q.usd_per_gram,
  q.currency::text AS currency,
  q.amount_per_gram,
  q.supersedes_id,
  to_char(q.superseded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS superseded_at,
  to_char(q.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
  u.id AS author_id,
  u.email AS author_email
FROM public.gold_quotes q
LEFT JOIN public.users u ON u.id = q.created_by_id
ORDER BY q.id`

const ISO_UTC_MILLIS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

function positiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function unreadable(): NativeOperationError {
  return new NativeOperationError(GOLD_QUOTE_HISTORY_OPERATION, 'unreadable')
}

/** NULL in the row; a row without the column at all (the column list from before the multi-currency migration, as unit tests build it) reads as NULL. */
const absent = (value: unknown) => value === null || value === undefined

/**
 * Maps one row of GOLD_QUOTE_HISTORY_SQL to the v2 record, in its form, or throws:
 * - legacy: `currency` and `amount_per_gram` NULL, `usd_per_gram` in its exact stored form → currency USD;
 * - stated: `currency` one of EUR, AED, DZD, `usd_per_gram` NULL, `amount_per_gram` in that currency's exact stored
 *   form and bounds (the multi-currency migration's CHECK `gold_quotes_currency_form_check`).
 * Anything else, a stated USD row included, is unreadable.
 */
export function goldQuoteV2FromRow(row: unknown): GoldQuoteRecordV2 {
  if (typeof row !== 'object' || row === null) throw unreadable()
  const value = row as Record<string, unknown>
  const karat = karatFromStored(value.karat)
  const supersedes = value.supersedes_id
  const supersededAt = value.superseded_at
  if (!positiveId(value.id) || karat === null || !positiveId(value.revision)
    || typeof value.created_at !== 'string' || !ISO_UTC_MILLIS.test(value.created_at)
    || !positiveId(value.author_id) || typeof value.author_email !== 'string'
    || !(supersedes === null || positiveId(supersedes))
    || !(supersededAt === null || (typeof supersededAt === 'string' && ISO_UTC_MILLIS.test(supersededAt)))) {
    throw unreadable()
  }
  const stated = STATED_GOLD_QUOTE_CURRENCIES.find((currency) => currency === value.currency)
  let currency = LEGACY_GOLD_QUOTE_CURRENCY
  let amountPerGram: string
  if (absent(value.currency) && absent(value.amount_per_gram) && isStoredUsdPerGram(value.usd_per_gram)) {
    amountPerGram = value.usd_per_gram
  } else if (stated !== undefined && value.usd_per_gram === null && isStoredAmountPerGram(value.amount_per_gram, stated)) {
    currency = stated
    amountPerGram = value.amount_per_gram
  } else {
    throw unreadable()
  }
  return {
    id: value.id, karat, currency, form: stated === undefined ? 'legacy' : 'stated', revision: value.revision, amountPerGram, createdAt: value.created_at,
    createdBy: { id: value.author_id, label: value.author_email }, supersedes,
    supersededAt,
  }
}

/**
 * Maps one legacy row of GOLD_QUOTE_HISTORY_SQL to the engine v1 (USD) record, exactly as before, or throws. A stated row is
 * refused here: it is never a USD record.
 */
export function goldQuoteFromRow(row: unknown): GoldQuoteRecord {
  const legacy = legacyGoldQuoteRecord(goldQuoteV2FromRow(row))
  if (!legacy) throw unreadable()
  return legacy
}

async function historyRows(db: Queryable, principal: OwnerPrincipal): Promise<readonly GoldQuoteRecordV2[]> {
  if (!isOwnerPrincipal(principal)) throw new NativeOperationError(GOLD_QUOTE_HISTORY_OPERATION, 'forbidden')
  let rows: readonly unknown[]
  try {
    rows = (await db.query(GOLD_QUOTE_HISTORY_SQL)).rows
  } catch (error) {
    throw unavailable(GOLD_QUOTE_HISTORY_OPERATION, error)
  }
  if (!Array.isArray(rows)) throw unreadable()
  return rows.map(goldQuoteV2FromRow)
}

/**
 * The complete USD history (the legacy rows), for an authenticated active owner only: exactly the engine v1 (USD) records, in id
 * order. Stated rows are read and checked, then left out: they belong to their own (karat, currency) chains, never to
 * a USD one (the guard keeps every successor in its predecessor's currency).
 */
export async function readGoldQuoteHistoryNative(db: Queryable, principal: OwnerPrincipal): Promise<GoldQuoteRecord[]> {
  const records = await historyRows(db, principal)
  return records.filter((record) => record.form === 'legacy').map((record) => {
    const legacy = legacyGoldQuoteRecord(record)
    if (!legacy) throw unreadable()
    return legacy
  })
}

/** The complete history in every currency, both forms, in id order, for an authenticated active owner only. */
export async function readGoldQuoteHistoryV2Native(db: Queryable, principal: OwnerPrincipal): Promise<GoldQuoteRecordV2[]> {
  return [...await historyRows(db, principal)]
}
