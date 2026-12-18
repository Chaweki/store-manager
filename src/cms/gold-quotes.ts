import type { User } from './owner-user'
import type { PoolClient } from 'pg'

import { karatFromStored, karatToStored, type GoldQuoteRecord } from '../domain/gold-quote'
import { LEGACY_GOLD_QUOTE_CURRENCY, STATED_GOLD_QUOTE_CURRENCIES, type GoldQuoteRecordV2, type GoldQuoteReplacementRequestV2 } from '../domain/gold-quote-v2'
import { ownerSessionHold } from '../server/auth/authority-hold'
import { pgQueryClient, type ManagerDatabase } from './manager-database'
import { managerGeneration } from './runtime-generation'
import { ownerPrincipalFrom } from '../server/auth/owner-principal'
import { GOLD_QUOTE_HISTORY_OPERATION, readGoldQuoteHistoryNative, readGoldQuoteHistoryV2Native } from '../server/modules/gold-quotes/history'
import { NativeOperationError } from '../server/security/native-error'

// Reading and replacing the owner's gold quotes.
//
// The write runs on its own connection of the Manager's native database (Payload's pool before), with an explicit
// BEGIN ... COMMIT, and not through payload.db.beginTransaction(): the
// installed @payloadcms/drizzle 3.90.2 attaches `.catch()` to the drizzle
// transaction promise, so commitTransaction() returns normally even when the
// COMMIT fails. A failed commit here must never be reported as a save.
// A retired Payload integration test demonstrated both.
//
// The database enforces the rules (migration 20261105_181902_v209_gold_quotes):
// one active quote per karat, an unbroken revision chain, append-only rows,
// exact amounts. This module adds the compare-and-set on the quote the owner
// reviewed, a 5 s lock timeout (fail closed rather than wait), and the
// session's user as the author. It never takes advisory lock 207209.
//
// A quote may be in a stated currency
// (src/domain/gold-quote-v2.ts). The write keeps the Manager's direct INSERT
// under the same runtime hold, and every step is per (karat, currency): the
// first-quote pre-check (another currency's chain no longer refuses a first
// USD quote), the compare-and-set supersession and the successor. USD is
// always written in the legacy form (currency NULL, usd_per_gram), with the
// legacy INSERT, unchanged; EUR, AED and DZD in the stated form
// (currency, amount_per_gram). The protections are unchanged: no
// re-authentication and no nonce for quotes.

/** The part of a pg client this module uses: a pool client in the app, a test client on a disposable database. */
export type GoldQuoteSqlClient = Pick<PoolClient, 'query'>

export type GoldQuoteWrite = { readonly status: 'saved'; readonly quoteId: number } | { readonly status: 'conflict' } | { readonly status: 'unchanged' }

/** Test seam only: runs inside the transaction, after the supersession and before the insert. The route never passes it. */
export interface GoldQuoteWriteHooks {
  /**
   * Runs first in the transaction, after its lock cap and before any row lock: the Manager entry point locks the owner
   * and the request's session (src/server/auth/authority-hold.ts).
   */
  readonly authorize?: (client: GoldQuoteSqlClient) => Promise<void>
  readonly afterSupersede?: () => Promise<void>
  /** Lock timeout for this transaction; 5 s (the store-currency trigger's ceiling) unless a test needs a shorter one. */
  readonly lockTimeout?: string
}

/**
 * Only these uniqueness guards mean "another quote won"; any other 23505 (a primary key after a sequence reset) is a failure.
 * The multi-currency migration replaced the two per-karat indexes with their per-(karat, currency) successors, listed
 * too.
 */
const CONFLICT_CONSTRAINTS = new Set([
  'gold_quotes_one_active_per_karat', 'gold_quotes_karat_revision', 'gold_quotes_one_active_per_karat_currency', 'gold_quotes_karat_currency_revision',
  'gold_quotes_supersedes_once', 'djs_gold_quote_first',
])

export function isGoldQuoteConflict(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const { code, constraint } = error as { code?: unknown; constraint?: unknown }
  return code === '23505' && typeof constraint === 'string' && CONFLICT_CONSTRAINTS.has(constraint)
}

/**
 * The statements of one replacement, per form. Each one is confined to the request's (karat, currency)
 * chain:
 * - legacy (USD): `usd_per_gram IS NOT NULL` names the legacy rows, which the multi-currency CHECK makes exactly the
 *   rows with `currency` NULL (the multi-currency migration's own way of telling v1 from v2). These write statements
 *   need no column that migration added; the history read back after the write does (`currency`, `amount_per_gram`),
 *   so this code needs the multi-currency schema (a deployment precondition). The INSERT is the legacy one, unchanged;
 * - stated (EUR, AED, DZD): `currency = $n`, and the stated columns.
 */
export const GOLD_QUOTE_WRITE_SQL = Object.freeze({
  legacy: Object.freeze({
    existing: 'SELECT 1 FROM gold_quotes WHERE karat = $1 AND usd_per_gram IS NOT NULL LIMIT 1',
    supersede: 'UPDATE gold_quotes SET superseded_at = now() WHERE id = $1 AND karat = $2 AND usd_per_gram IS NOT NULL AND superseded_at IS NULL RETURNING revision::text AS revision, usd_per_gram AS amount',
    insert: 'INSERT INTO gold_quotes (karat, revision, usd_per_gram, supersedes_id, created_by_id) VALUES ($1, $2, $3, $4, $5) RETURNING id',
  }),
  stated: Object.freeze({
    existing: 'SELECT 1 FROM gold_quotes WHERE karat = $1 AND currency = $2 LIMIT 1',
    supersede: 'UPDATE gold_quotes SET superseded_at = now() WHERE id = $1 AND karat = $2 AND currency = $3 AND superseded_at IS NULL RETURNING revision::text AS revision, amount_per_gram AS amount',
    insert: 'INSERT INTO gold_quotes (karat, revision, currency, amount_per_gram, supersedes_id, created_by_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
  }),
})

/**
 * One replacement in one READ COMMITTED transaction, in the request's (karat, currency) chain:
 * 1. compare-and-set: supersede the reviewed quote only while it is still the
 *    chain's active quote; zero rows means another quote won (or the quote is in
 *    another chain), nothing is written;
 * 2. enter the successor, revision + 1, by `authorId`, in the chain's form;
 * 3. COMMIT, where the deferred trigger re-checks the supersession.
 * A first quote (expected null) is a plain insert, refused as a conflict while
 * the chain already has a quote; a concurrent one loses on a uniqueness guard.
 * Conflict and unchanged roll back. Any other error rolls back and is thrown,
 * including a failed COMMIT.
 *
 * A USD quote is written in the legacy columns (currency NULL, usd_per_gram), the
 * form the database constraints require for USD; EUR, AED and DZD in the stated one.
 */
export async function runGoldQuoteReplacement(client: GoldQuoteSqlClient, request: GoldQuoteReplacementRequestV2, authorId: number, hooks: GoldQuoteWriteHooks = {}): Promise<GoldQuoteWrite> {
  if (!Number.isSafeInteger(authorId) || authorId <= 0) throw new Error('A gold quote needs an author')
  const target = request
  const stated = STATED_GOLD_QUOTE_CURRENCIES.find((currency) => currency === target.currency)
  if (stated === undefined && target.currency !== LEGACY_GOLD_QUOTE_CURRENCY) throw new Error('A gold quote needs a registry currency')
  const sql = stated === undefined ? GOLD_QUOTE_WRITE_SQL.legacy : GOLD_QUOTE_WRITE_SQL.stated
  const chain = stated === undefined ? [] : [stated]
  const karat = karatToStored(target.karat)
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
  let committing = false
  try {
    await client.query("SELECT set_config('lock_timeout', $1, true)", [hooks.lockTimeout ?? '5s'])
    await hooks.authorize?.(client)
    let revision = 1
    if (target.expectedActiveQuoteId === null) {
      const existing = await client.query(sql.existing, [karat, ...chain])
      if (existing.rowCount) { await client.query('ROLLBACK'); return { status: 'conflict' } }
    } else {
      const superseded = await client.query<{ revision: string; amount: string }>(sql.supersede, [target.expectedActiveQuoteId, karat, ...chain])
      if (superseded.rowCount !== 1) { await client.query('ROLLBACK'); return { status: 'conflict' } }
      if (superseded.rows[0].amount === target.amountPerGram) { await client.query('ROLLBACK'); return { status: 'unchanged' } }
      revision = Number(superseded.rows[0].revision) + 1
      await hooks.afterSupersede?.()
    }
    const inserted = await client.query<{ id: number }>(
      sql.insert,
      stated === undefined
        ? [karat, revision, target.amountPerGram, target.expectedActiveQuoteId, authorId]
        : [karat, revision, stated, target.amountPerGram, target.expectedActiveQuoteId, authorId],
    )
    committing = true
    await client.query('COMMIT')
    return { status: 'saved', quoteId: inserted.rows[0].id }
  } catch (error) {
    // After a failed COMMIT PostgreSQL has already ended the transaction; ROLLBACK is then a harmless warning.
    await client.query('ROLLBACK').catch(() => undefined)
    if (!committing && isGoldQuoteConflict(error)) return { status: 'conflict' }
    throw error
  }
}

type QuoteDocument = {
  id?: unknown; karat?: unknown; revision?: unknown; usdPerGram?: unknown; createdAt?: unknown
  supersedes?: unknown; supersededAt?: unknown; createdBy?: unknown
}

function relationId(value: unknown): number | null {
  if (typeof value === 'number') return value
  if (value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'number') return (value as { id: number }).id
  return null
}

/**
 * Maps a Payload document to the domain record. The author label is the
 * account e-mail (there is no name field).
 * Anything unexpected throws: the history is shown complete or not at all.
 */
export function goldQuoteFromDocument(document: QuoteDocument): GoldQuoteRecord {
  const karat = karatFromStored(document.karat)
  const author = document.createdBy as { id?: unknown; email?: unknown } | null | undefined
  if (typeof document.id !== 'number' || karat === null || typeof document.revision !== 'number' || !Number.isSafeInteger(document.revision)
    || typeof document.usdPerGram !== 'string' || typeof document.createdAt !== 'string'
    || !author || typeof author.id !== 'number' || typeof author.email !== 'string'
    || !(document.supersededAt === null || document.supersededAt === undefined || typeof document.supersededAt === 'string')) {
    throw new Error('Unreadable gold quote')
  }
  return {
    id: document.id, karat, revision: document.revision, usdPerGram: document.usdPerGram, createdAt: document.createdAt,
    createdBy: { id: author.id, label: author.email }, supersedes: relationId(document.supersedes),
    supersededAt: typeof document.supersededAt === 'string' ? document.supersededAt : null,
  }
}

/**
 * The complete history, read with the owner's access. Unpaginated on purpose:
 * a page of it would fail the screen's invariant check and lock the screen.
 *
 * Read natively (src/server/modules/gold-quotes/history.ts), on the
 * Manager's native database (Payload's pool before, the same login), for
 * the active owner the session authenticated; refused before any statement otherwise.
 * The result equals the former Payload read (its test-only copy went with the
 * Payload tests). Payload's `gold-quotes` collection and its read
 * access are removed with the Payload configuration.
 */
export async function readGoldQuoteHistory(db: ManagerDatabase, user: User): Promise<GoldQuoteRecord[]> {
  const principal = ownerPrincipalFrom(user)
  if (!principal) throw new NativeOperationError(GOLD_QUOTE_HISTORY_OPERATION, 'forbidden')
  return readGoldQuoteHistoryNative(db, principal)
}

/**
 * `quotes` is null when the write finished but the history could not be read
 * back: the caller must then claim no outcome (the quote may well be saved).
 */
export type GoldQuoteReplacementResult = { readonly status: GoldQuoteWrite['status']; readonly quotes: GoldQuoteRecord[] | null }

/**
 * The complete history in every currency, both forms (src/domain/gold-quote-v2.ts), read with the owner's
 * access exactly as `readGoldQuoteHistory`: the same statement, the same refusals.
 */
export async function readGoldQuoteHistoryV2(db: ManagerDatabase, user: User): Promise<GoldQuoteRecordV2[]> {
  const principal = ownerPrincipalFrom(user)
  if (!principal) throw new NativeOperationError(GOLD_QUOTE_HISTORY_OPERATION, 'forbidden')
  return readGoldQuoteHistoryV2Native(db, principal)
}

/** As `GoldQuoteReplacementResult`, with the history in every currency. */
export type GoldQuoteReplacementResultV2 = { readonly status: GoldQuoteWrite['status']; readonly quotes: GoldQuoteRecordV2[] | null }

/**
 * The write of one replacement on its own connection, under the owner session hold; the connection is released (or
 * discarded when it failed) before the caller reads the history back on another one.
 */
async function writeGoldQuoteReplacement(db: ManagerDatabase, user: User, request: GoldQuoteReplacementRequestV2): Promise<GoldQuoteWrite> {
  const client = await db.connect()
  // pg-pool drops its own listener while a client is checked out; without this one a
  // connection lost mid-transaction would surface as an uncaught 'error' event.
  let broken: Error | undefined
  const onError = (error: Error) => { broken = error }
  client.on('error', onError)
  try {
    return await runGoldQuoteReplacement(pgQueryClient(client), request, Number(user.id), { authorize: async (tx) => ownerSessionHold(user, await managerGeneration())(tx) })
  } catch (error) {
    broken ??= error instanceof Error ? error : new Error('Gold-quote write failed')
    throw error
  } finally {
    client.off('error', onError)
    // A connection that failed is discarded rather than returned to the pool. Released
    // before the history is read, which takes its own connection.
    client.release(broken !== undefined)
  }
}

/**
 * The Manager's replacement in the request's (karat, currency) chain: the author is the session's user, never the
 * request. Returns the history, in every currency, as it now is.
 */
export async function replaceGoldQuoteV2(db: ManagerDatabase, user: User, request: GoldQuoteReplacementRequestV2): Promise<GoldQuoteReplacementResultV2> {
  const write = await writeGoldQuoteReplacement(db, user, request)
  try {
    return { status: write.status, quotes: await readGoldQuoteHistoryV2(db, user) }
  } catch {
    return { status: write.status, quotes: null }
  }
}
