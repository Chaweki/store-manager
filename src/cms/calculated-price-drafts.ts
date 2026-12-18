import { createHash } from 'node:crypto'
import type { User } from './owner-user'
import type { PoolClient } from 'pg'

import { type CalculatedDraftEvidence, type CalculatedDraftInputs, type CalculatedDraftPreview, type CalculatedDraftRecord } from '../domain/calculated-price-draft'
import type { PricingError } from '../domain/calculated-pricing'
import {
  R29_ENGINE_ID,
  calculationDigestTextV2,
  evidenceOfV2,
  previewOfV2,
  type DraftBindingsV2,
  type ProfileKind,
} from '../domain/calculated-price-draft-v2'
import { calculatePriceV2, type PricingErrorV2 } from '../domain/calculated-pricing-v2'
import { isRegistryCurrency } from '../domain/currency-registry'
import { RATE_DIRECTION } from '../domain/exchange-rate'
import { readCalculatedDraftHistoryAnyEngine, type CalculatedDraftHistoryEntry } from '../server/modules/calculated-prices/any-engine'
import { isEngineV2DraftRequest, parseCalculatedDraftSaveRequestV2, type CalculatedDraftSaveRequestV2 } from '../server/modules/calculated-prices/draft-request-v2'

/** The v2 request's strict transport read, for the draft route (which imports only src/cms here). */
export { isEngineV2DraftRequest, parseCalculatedDraftSaveRequestV2 }
import { currentIncrement } from '../server/modules/calculated-prices/readiness-v2'
import {
  ACTIVE_STORE_RULES_SQL,
  PROFILE_STATE_SQL,
  QUOTE_STATE_SQL,
  STORE_CURRENCY_SQL,
  profileStateFromRow,
  quoteStateFromRow,
  rateStateFromRow,
  storeRulesStateFromRows,
} from '../server/modules/calculated-prices/state-v2'
import { karatFromStored, karatToStored, type GoldQuoteRecord } from '../domain/gold-quote'
import { ownerSessionHold } from '../server/auth/authority-hold'
import { ownerPrincipalFrom } from '../server/auth/owner-principal'
import { CALCULATED_DRAFT_HISTORY_OPERATION, readCalculatedDraftHistoryNative } from '../server/modules/calculated-prices/drafts'
import { NativeOperationError } from '../server/security/native-error'
import { pgQueryClient, type ManagerDatabase } from './manager-database'
import { managerGeneration } from './runtime-generation'
import { holdPricingRowsV2 } from './pricing-row-hold'

// Saving and reading calculated-price drafts.
//
// The write runs on its own connection of the Manager's native database (Payload's pool before), with an explicit
// BEGIN ... COMMIT, and not through payload.db.beginTransaction(): the
// installed @payloadcms/drizzle 3.90.2 resolves commitTransaction() even when
// the COMMIT fails. A failed commit here is thrown, never reported as a save.
//
// The database enforces the rules (migration
// 20261105_200903_v209_calculated_price_drafts): append-only revisions, one
// current draft per product, the active quote of the draft's karat, a USD
// store. This module adds the compare-and-set on the draft the owner reviewed,
// the check that the server's result equals the preview the owner saw, a 5 s
// lock timeout, and the session's user as the author. Lock order: product
// (FOR KEY SHARE), store currency (FOR SHARE), the bound quote (FOR SHARE),
// then the current draft. It never takes advisory lock 207209 and never writes
// a product, a product version, the store currency or a quote.

export type CalculatedDraftSqlClient = Pick<PoolClient, 'query'>

export type CalculatedDraftWrite =
  | { readonly status: 'saved'; readonly draftId: number; readonly revision: number }
  /** The product's current draft is no longer the one the owner reviewed. */
  | { readonly status: 'conflict' }
  /** The quote the owner's preview used is no longer the active quote of its karat. */
  | { readonly status: 'quote_changed' }
  /** Same quote and same calculation as the current draft: nothing to save. */
  | { readonly status: 'unchanged' }
  /** The server's result differs from the preview the owner reviewed; nothing is saved. */
  | { readonly status: 'preview_mismatch' }
  | { readonly status: 'currency_unavailable'; readonly currency: string | null }
  | { readonly status: 'not_found' }
  | { readonly status: 'invalid'; readonly errors: readonly PricingError[] }

/** Test seam only: runs inside the transaction, after the supersession and before the insert. The route never passes it. */
export interface CalculatedDraftWriteHooks {
  /**
   * Runs first in the transaction, after its lock cap and before any row lock: the Manager entry point locks the owner
   * and the request's session (src/server/auth/authority-hold.ts).
   */
  readonly authorize?: (client: CalculatedDraftSqlClient) => Promise<void>
  readonly afterSupersede?: () => Promise<void>
  readonly afterQuoteLock?: () => Promise<void>
  /** Lock timeout for this transaction; 5 s unless a test needs a shorter one. */
  readonly lockTimeout?: string
}

/** Only these guards mean "another save won"; any other 23505 (a primary key after a sequence reset) is a failure. */
const CONFLICT_CONSTRAINTS = new Set(['calculated_price_drafts_one_current_per_product', 'calculated_price_drafts_product_revision', 'calculated_price_drafts_supersedes_once', 'djs_calc_draft_first'])

function sqlError(error: unknown): { code?: unknown; constraint?: unknown } {
  return typeof error === 'object' && error !== null ? error as { code?: unknown; constraint?: unknown } : {}
}

export function isCalculatedDraftConflict(error: unknown): boolean {
  const { code, constraint } = sqlError(error)
  return code === '23505' && typeof constraint === 'string' && CONFLICT_CONSTRAINTS.has(constraint)
}

/** The database guard saw the quote superseded (or changed) between the service's check and the insert. */
export function isCalculatedDraftQuoteRefusal(error: unknown): boolean {
  const { code, constraint } = sqlError(error)
  return code === '23514' && constraint === 'djs_calc_draft_quote'
}

export function isCalculatedDraftCurrencyRefusal(error: unknown): boolean {
  const { code, constraint } = sqlError(error)
  return code === '23514' && constraint === 'djs_calc_draft_currency'
}

export function calculationDigest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

// ---- Engine v2 drafts ------------------------------------------------------------------------------------------------
//
// Beside engine v1's save, never instead of it (`runCalculatedDraftSave` above is unchanged, its USD-only store check
// included): a v2 request (src/server/modules/calculated-prices/draft-request-v2.ts) names the engine, the gold mode,
// the quote and, converted only, the profile; nothing is defaulted. The service binds by value, under the locks: the
// store's selling currency (any registry currency; engine v1's USD block is not applied), the quote (active, of the
// draft's karat, at the reviewed revision, in any currency; direct ⇒ the selling currency), the profile (active) and
// its ACTIVE entry for (quote currency → selling currency), else `rate_unavailable` (no inverse, no cross rate, no
// fallback), and the active store-rules revision with its k for the selling currency, or « none, k = 1 ». The v2
// engine (`calculatePriceV2`) computes the price; its evidence (`evidenceOfV2`) and digest text
// (`calculationDigestTextV2`) are stored with every binding column.
//
// Lock order: the owner session hold (`authorize`), then `djs_r29_pricing_hold(product FOR KEY SHARE, quote, profile,
// rate)` IN PLACE OF 040's hold, then the current draft. The ids to lock are read first, unlocked, and every row is
// read again under the hold: a rate replaced in between answers `rate_changed` (nothing written).
// The multi-currency draft guard (`djs_calculated_draft_guard`) checks every binding again at the insert.

export type CalculatedDraftWriteV2 =
  | { readonly status: 'saved'; readonly draftId: number; readonly revision: number }
  | { readonly status: 'conflict' }
  | { readonly status: 'quote_changed' }
  | { readonly status: 'unchanged' }
  | { readonly status: 'preview_mismatch' }
  /** The store currency is not a registry currency (or changed under the guard). */
  | { readonly status: 'currency_unavailable'; readonly currency: string | null }
  | { readonly status: 'not_found' }
  /** The engine's errors, or a gold mode the quote's currency does not allow (`quote_currency_mismatch`). */
  | { readonly status: 'invalid'; readonly errors: readonly PricingErrorV2[] }
  /** The selected profile does not exist or is deactivated (a deactivated profile takes no new draft). */
  | { readonly status: 'profile_unavailable' }
  /** The active profile has no active entry for (quote currency → selling currency): no inverse, no cross rate. */
  | { readonly status: 'rate_unavailable' }
  /** The profile's active entry was replaced while the draft was being saved: nothing was written. */
  | { readonly status: 'rate_changed' }
  /** The active store-rules revision changed under the guard: nothing was written. */
  | { readonly status: 'store_rules_changed' }

/** The multi-currency draft guard's engine v2 refusals (no v1 insert can meet the last three). */
const DRAFT_REFUSALS_V2: ReadonlyMap<string, CalculatedDraftWriteV2> = new Map<string, CalculatedDraftWriteV2>([
  ['djs_calc_draft_quote', { status: 'quote_changed' }],
  ['djs_calc_draft_currency', { status: 'currency_unavailable', currency: null }],
  ['djs_calc_draft_profile', { status: 'profile_unavailable' }],
  ['djs_calc_draft_rate', { status: 'rate_changed' }],
  ['djs_calc_draft_store_rules', { status: 'store_rules_changed' }],
])

export function calculatedDraftRefusalV2(error: unknown): CalculatedDraftWriteV2 | null {
  const { code, constraint } = sqlError(error)
  if (code === '23505' && typeof constraint === 'string' && CONFLICT_CONSTRAINTS.has(constraint)) return { status: 'conflict' }
  if (code !== '23514' || typeof constraint !== 'string') return null
  return DRAFT_REFUSALS_V2.get(constraint) ?? null
}

/** The profile's active entry for one pair (zero or one row: one active entry per chain). */
export const ACTIVE_RATE_FOR_PAIR_SQL = `SELECT e.id, e.profile_id, e.base_currency::text AS base, e.quote_currency::text AS quote, e.rate, e.revision, (e.superseded_at IS NOT NULL) AS superseded
FROM public.exchange_rates e WHERE e.profile_id = $1 AND e.base_currency::text = $2 AND e.quote_currency::text = $3 AND e.superseded_at IS NULL ORDER BY e.id`

type Query = CalculatedDraftSqlClient

async function quoteState(client: Query, quoteId: number) {
  const rows = (await client.query(QUOTE_STATE_SQL, [[quoteId]])).rows
  return rows.length === 1 ? quoteStateFromRow(rows[0]) : null
}

async function profileState(client: Query, profileId: number) {
  const rows = (await client.query(PROFILE_STATE_SQL, [[profileId]])).rows
  return rows.length === 1 ? profileStateFromRow(rows[0]) : null
}

async function activeRate(client: Query, profileId: number, base: string, quote: string) {
  const rows = (await client.query(ACTIVE_RATE_FOR_PAIR_SQL, [profileId, base, quote])).rows
  if (rows.length > 1) throw new Error('A rate chain has two active entries')
  return rows.length === 1 ? rateStateFromRow(rows[0]) : null
}

async function storeCurrency(client: Query): Promise<string | null> {
  const row = (await client.query<{ currency: string }>(STORE_CURRENCY_SQL)).rows[0]
  return row?.currency ?? null
}

/**
 * One engine v2 save in one READ COMMITTED transaction. Every refusal rolls back and writes nothing. Any other error
 * rolls back and is thrown, including a failed COMMIT. `hooks` as engine v1's (test seams; `authorize` first).
 */
export async function runCalculatedDraftSaveV2(client: CalculatedDraftSqlClient, productId: number, request: CalculatedDraftSaveRequestV2, authorId: number, hooks: CalculatedDraftWriteHooks = {}): Promise<CalculatedDraftWriteV2> {
  if (!Number.isSafeInteger(authorId) || authorId <= 0) throw new Error('A calculated-price draft needs an author')
  if (!Number.isSafeInteger(productId) || productId <= 0) throw new Error('A calculated-price draft needs a product')
  if (request.engine !== R29_ENGINE_ID) throw new Error('An engine v2 draft needs the engine v2 request')
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
  let committing = false
  const refuse = async (write: CalculatedDraftWriteV2): Promise<CalculatedDraftWriteV2> => { await client.query('ROLLBACK'); return write }
  try {
    await client.query("SELECT set_config('lock_timeout', $1, true)", [hooks.lockTimeout ?? '5s'])
    await hooks.authorize?.(client)
    const { gold, inputs } = request
    // 1. What to lock (unlocked reads): the store currency, the quote and, converted, the profile's active entry for the pair.
    const selling = await storeCurrency(client)
    if (!isRegistryCurrency(selling)) return refuse({ status: 'currency_unavailable', currency: selling })
    const seen = await quoteState(client, gold.quote.id)
    if (!seen || seen.superseded || seen.karat !== inputs.karat || seen.revision !== gold.quote.revision) return refuse({ status: 'quote_changed' })
    // The engine's own rule, answered before any lock: direct needs the selling currency, converted another one.
    if ((gold.mode === 'direct') !== (seen.currency === selling)) {
      return refuse({ status: 'invalid', errors: [{ code: 'quote_currency_mismatch', field: 'gold.quote.currency', expected: gold.mode === 'direct' ? 'selling_currency' : 'another_currency' }] })
    }
    let rateId: number | null = null
    if (gold.mode === 'converted') {
      const profile = await profileState(client, gold.profile.id)
      if (!profile || profile.deactivated) return refuse({ status: 'profile_unavailable' })
      const rate = await activeRate(client, profile.id, seen.currency, selling)
      if (!rate) return refuse({ status: 'rate_unavailable' })
      rateId = rate.id
    }

    // 2. The v2 hold (pricing lock order), then every bound row again, locked.
    const profileId = gold.mode === 'converted' ? gold.profile.id : null
    if (!(await holdPricingRowsV2(client, productId, { share: false, quote: gold.quote.id, profile: profileId, rate: rateId }))) return refuse({ status: 'not_found' })
    if ((await storeCurrency(client)) !== selling) return refuse({ status: 'currency_unavailable', currency: null })
    const rules = storeRulesStateFromRows((await client.query(ACTIVE_STORE_RULES_SQL)).rows)
    const quote = await quoteState(client, gold.quote.id)
    await hooks.afterQuoteLock?.()
    if (!quote || quote.superseded || quote.karat !== inputs.karat || quote.revision !== gold.quote.revision || quote.currency !== seen.currency || quote.amountPerGram !== seen.amountPerGram) {
      return refuse({ status: 'quote_changed' })
    }
    let profileBinding: DraftBindingsV2['profile'] = null
    let rateBinding: DraftBindingsV2['rateEntry'] = null
    if (gold.mode === 'converted' && rateId !== null) {
      const profile = await profileState(client, gold.profile.id)
      if (!profile || profile.deactivated) return refuse({ status: 'profile_unavailable' })
      const rate = await activeRate(client, profile.id, quote.currency, selling)
      if (!rate) return refuse({ status: 'rate_unavailable' })
      if (rate.id !== rateId) return refuse({ status: 'rate_changed' })
      profileBinding = { profileId: profile.id, kind: profile.kind as ProfileKind, label: profile.label }
      rateBinding = { rateEntryId: rate.id, revision: rate.revision, base: rate.base, quote: rate.quote, rate: rate.rate, direction: RATE_DIRECTION }
    }
    const increment = currentIncrement(rules, selling)
    const storeRules: DraftBindingsV2['storeRules'] = rules === null ? { kind: 'none', increment: 1 } : { kind: 'revision', revisionId: rules.id, revision: rules.revision, increment }
    const bindings: DraftBindingsV2 = {
      quote: { quoteId: quote.id, karat: quote.karat, currency: quote.currency, revision: quote.revision, amountPerGram: quote.amountPerGram },
      profile: profileBinding, rateEntry: rateBinding, storeRules,
    }

    // 3. Engine v2 on the locked values; the result must equal the owner's preview.
    const goldQuote = { karat: quote.karat, currency: quote.currency, amountPerGram: quote.amountPerGram }
    const result = calculatePriceV2({
      sellingCurrency: selling, karat: inputs.karat, netWeightGrams: inputs.netWeightGrams,
      gold: rateBinding === null ? { mode: 'direct', quote: goldQuote } : { mode: 'converted', quote: goldQuote, rate: { base: rateBinding.base, quote: rateBinding.quote, rate: rateBinding.rate } },
      making: inputs.making, charges: inputs.charges, method: inputs.method, tax: inputs.tax, increment,
    })
    if (!result.ok) return refuse({ status: 'invalid', errors: result.errors })
    const price = result.value
    const preview = previewOfV2(price)
    const asked = request.preview
    if (preview.netMinor !== asked.netMinor || preview.taxMinor !== asked.taxMinor || preview.grossMinor !== asked.grossMinor || preview.belowValuationBasis !== asked.belowValuationBasis) {
      return refuse({ status: 'preview_mismatch' })
    }
    const evidence = evidenceOfV2(price)
    const digest = calculationDigest(calculationDigestTextV2(bindings, price))

    // 4. Compare-and-set on the draft the owner reviewed (any engine), as engine v1's.
    let revision = 1
    if (request.expectedCurrentDraftId === null) {
      const existing = await client.query('SELECT 1 FROM calculated_price_drafts WHERE product_id = $1 LIMIT 1', [productId])
      if (existing.rowCount) return refuse({ status: 'conflict' })
    } else {
      const superseded = await client.query<{ revision: string; calculation_digest: string }>(
        'UPDATE calculated_price_drafts SET superseded_at = now() WHERE id = $1 AND product_id = $2 AND superseded_at IS NULL RETURNING revision::text AS revision, calculation_digest',
        [request.expectedCurrentDraftId, productId],
      )
      if (superseded.rowCount !== 1) return refuse({ status: 'conflict' })
      if (superseded.rows[0].calculation_digest === digest) return refuse({ status: 'unchanged' })
      revision = Number(superseded.rows[0].revision) + 1
      await hooks.afterSupersede?.()
    }
    const rulesBinding = storeRules.kind === 'revision' ? storeRules : null
    const inserted = await client.query<{ id: number }>(
      `INSERT INTO calculated_price_drafts (product_id, revision, supersedes_id, karat, pricing_currency, gold_quote_id, quote_revision, quote_usd_per_gram,
         inputs, canonical_inputs, evidence, net_minor, tax_minor, gross_minor, below_valuation_basis, legal_tax_rule, calculation_digest, created_by_id,
         pricing_engine, gold_mode, quote_currency, quote_amount_per_gram, profile_id, profile_kind, profile_label, rate_entry_id, rate_entry_revision, rate_base, rate_quote, rate,
         store_rules_id, store_rules_revision, store_rules_increment)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8::jsonb, $9::jsonb, $10::jsonb, $11, $12, $13, $14, 'unsupported', $15, $16,
         $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31) RETURNING id`,
      [productId, revision, request.expectedCurrentDraftId, karatToStored(inputs.karat), selling, quote.id, quote.revision,
        JSON.stringify(inputs), JSON.stringify(price.input), JSON.stringify(evidence), preview.netMinor, preview.taxMinor, preview.grossMinor, preview.belowValuationBasis, digest, authorId,
        R29_ENGINE_ID, rateBinding === null ? 'direct' : 'converted', quote.currency, quote.amountPerGram, profileBinding?.profileId ?? null, profileBinding?.kind ?? null, profileBinding?.label ?? null,
        rateBinding?.rateEntryId ?? null, rateBinding?.revision ?? null, rateBinding?.base ?? null, rateBinding?.quote ?? null, rateBinding?.rate ?? null,
        rulesBinding?.revisionId ?? null, rulesBinding?.revision ?? null, storeRules.increment],
    )
    committing = true
    await client.query('COMMIT')
    return { status: 'saved', draftId: inserted.rows[0].id, revision }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    const refused = committing ? null : calculatedDraftRefusalV2(error)
    if (refused) return refused
    throw error
  }
}

/** The Manager's engine v2 save: the author is the session's user, never the request. Returns only the outcome. */
export async function saveCalculatedDraftV2(db: ManagerDatabase, user: User, productId: number, request: CalculatedDraftSaveRequestV2): Promise<CalculatedDraftWriteV2> {
  const client = await db.connect()
  let broken: Error | undefined
  const onError = (error: Error) => { broken = error }
  client.on('error', onError)
  try {
    return await runCalculatedDraftSaveV2(pgQueryClient(client), productId, request, Number(user.id), { authorize: async (tx) => ownerSessionHold(user, await managerGeneration())(tx) })
  } catch (error) {
    broken ??= error instanceof Error ? error : new Error('Calculated-price draft write failed')
    throw error
  } finally {
    client.off('error', onError)
    client.release(broken !== undefined)
  }
}

// ---- Reading -------------------------------------------------------------------

type DraftDocument = {
  id?: unknown; product?: unknown; revision?: unknown; supersedes?: unknown; supersededAt?: unknown; createdAt?: unknown; createdBy?: unknown
  karat?: unknown; goldQuote?: unknown; quoteRevision?: unknown; quoteUsdPerGram?: unknown
  inputs?: unknown; evidence?: unknown; netMinor?: unknown; taxMinor?: unknown; grossMinor?: unknown; belowValuationBasis?: unknown; calculationDigest?: unknown
}

function relationId(value: unknown): number | null {
  if (typeof value === 'number') return value
  if (value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'number') return (value as { id: number }).id
  return null
}

/**
 * Maps a Payload document to the domain record. The author label is the
 * account e-mail, as for gold quotes (there is no name field). The
 * screen re-checks every record (analyzeCalculatedDraftHistory) and fails
 * closed; this mapping only refuses what cannot be a draft at all.
 */
export function calculatedDraftFromDocument(document: DraftDocument): CalculatedDraftRecord {
  const karat = karatFromStored(document.karat)
  const author = document.createdBy as { id?: unknown; email?: unknown } | null | undefined
  const productId = relationId(document.product)
  const quoteId = relationId(document.goldQuote)
  if (typeof document.id !== 'number' || karat === null || productId === null || quoteId === null
    || typeof document.revision !== 'number' || typeof document.quoteRevision !== 'number' || typeof document.quoteUsdPerGram !== 'string'
    || typeof document.createdAt !== 'string' || !author || typeof author.id !== 'number' || typeof author.email !== 'string'
    || typeof document.netMinor !== 'string' || typeof document.taxMinor !== 'string' || typeof document.grossMinor !== 'string'
    || typeof document.belowValuationBasis !== 'boolean' || typeof document.calculationDigest !== 'string'
    || !(document.supersededAt === null || document.supersededAt === undefined || typeof document.supersededAt === 'string')) {
    throw new Error('Unreadable calculated-price draft')
  }
  const result: CalculatedDraftPreview = { netMinor: document.netMinor, taxMinor: document.taxMinor, grossMinor: document.grossMinor, belowValuationBasis: document.belowValuationBasis }
  return {
    id: document.id, productId, revision: document.revision, supersedes: relationId(document.supersedes),
    supersededAt: typeof document.supersededAt === 'string' ? document.supersededAt : null,
    createdAt: document.createdAt, createdBy: { id: author.id, label: author.email },
    quote: { quoteId, karat, revision: document.quoteRevision, usdPerGram: document.quoteUsdPerGram },
    inputs: document.inputs as CalculatedDraftInputs, result, evidence: document.evidence as CalculatedDraftEvidence, digest: document.calculationDigest,
  }
}

/**
 * A product's complete draft history, read with the owner's access.
 * Unpaginated on purpose: a page of it would fail the screen's invariant check.
 * The author label is the account e-mail.
 *
 * Read natively (src/server/modules/calculated-prices/drafts.ts), on
 * the Manager's native database (Payload's pool before, the same login), for the active owner the
 * session authenticated; refused before any statement otherwise, and for a
 * product id that is not a positive int4 (`invalid`: every caller checks it
 * first). The result equals the former Payload read, whose test-only copy went
 * with the Payload tests. It no longer joins a caller's Payload transaction.
 * The former `hasCalculatedDrafts` had no runtime caller left (the database
 * refuses deleting a product with drafts) and went with that copy.
 */
export async function readCalculatedDraftHistory(db: ManagerDatabase, user: User, productId: number): Promise<CalculatedDraftRecord[]> {
  const principal = ownerPrincipalFrom(user)
  if (!principal) throw new NativeOperationError(CALCULATED_DRAFT_HISTORY_OPERATION, 'forbidden')
  return readCalculatedDraftHistoryNative(db, principal, productId)
}

/**
 * `drafts` and `quotes` are null when the write finished but the state could
 * not be read back: the caller must then claim no outcome.
 */
export type CalculatedDraftSaveResult = {
  readonly write: CalculatedDraftWrite
  readonly drafts: CalculatedDraftRecord[] | null
  readonly quotes: GoldQuoteRecord[] | null
}

/**
 * The product's draft history, every engine (src/server/modules/calculated-prices/any-engine.ts),
 * for the active owner the session authenticated. A v1 entry is exactly `readCalculatedDraftHistory`'s record; a v2
 * entry carries `pricingEngine` and its bindings. For the calculated-price screens, which show both engines' records.
 */
export async function readCalculatedDraftHistoryEveryEngine(db: ManagerDatabase, user: User, productId: number): Promise<CalculatedDraftHistoryEntry[]> {
  const principal = ownerPrincipalFrom(user)
  if (!principal) throw new NativeOperationError(CALCULATED_DRAFT_HISTORY_OPERATION, 'forbidden')
  return readCalculatedDraftHistoryAnyEngine(db, principal, productId)
}
