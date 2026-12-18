import type { User } from './owner-user'
import type { PoolClient } from 'pg'

import {
  BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION,
  CHARGE_DECISIONS,
  MAKING_IDENTITY_KEY,
  MAKING_LINE,
  MAKING_SCOPES,
  MAX_EVIDENCE_REFERENCE_LENGTH,
  MAX_REVIEW_REASON_LENGTH,
  isBoundedText,
  type BasisAcknowledgementRecord,
  type BasisAcknowledgementRequest,
  type ChargeDecision,
  type MakingScope,
  type OverlapReviewRecord,
  type OverlapReviewRequest,
  type ReviewDecision,
} from '../components/manager/calculated-price-review-contract'
import { MAX_CALCULATED_DRAFT_ID } from '../domain/calculated-price-draft'
import { R29_ENGINE_ID, parseSignedRationalText } from '../domain/calculated-price-draft-v2'
import { isRegistryCurrency, type RegistryCurrency } from '../domain/currency-registry'
import { ownerSessionHold } from '../server/auth/authority-hold'
import { ownerPrincipalFrom, type OwnerPrincipal } from '../server/auth/owner-principal'
import { BASIS_ACKNOWLEDGEMENT_HISTORY_OPERATION, readBasisAcknowledgementsNative } from '../server/modules/calculated-prices/basis-acknowledgements'
import { OVERLAP_REVIEW_HISTORY_OPERATION, readOverlapReviewsNative } from '../server/modules/calculated-prices/overlap-reviews'
import { NativeOperationError } from '../server/security/native-error'
import { readBasisAcknowledgementsAnyEngine, type BasisAcknowledgementEntry } from '../server/modules/calculated-prices/any-engine'
import { QUOTE_STATE_SQL, quoteStateFromRow } from '../server/modules/calculated-prices/state-v2'
import { pgQueryClient, type ManagerDatabase } from './manager-database'
import { managerGeneration } from './runtime-generation'
import { holdPricingRows, holdPricingRowsV2 } from './pricing-row-hold'
import { SUPPORTED_KARATS } from '../domain/calculated-pricing'
import { MAX_GOLD_QUOTE_ID, karatFromStored, karatToStored, type Karat } from '../domain/gold-quote'

// Recording and reading the owner's overlap reviews and
// below-valuation-basis acknowledgements.
//
// Like the gold-quote and draft writers, each write runs on its own connection from
// the Manager's native database (Payload's pool before) with an explicit BEGIN ... COMMIT, never through
// payload.db.beginTransaction(): the installed @payloadcms/drizzle 3.90.2
// resolves commitTransaction() even when the COMMIT fails. A failed commit
// here is thrown, never reported as recorded.
//
// The database enforces the rules (migration
// 20261106_102459_v209_calculated_price_reviews): append-only records bound to
// the product's current draft at the reviewed revision and digest, with its
// gold quote still active; a line the draft has; an acknowledgement only below
// the basis, with the draft's exact values. This module adds the strict
// request parsers, the compare-and-set on the line's live review, a 5 s lock
// timeout, and the session's user as the author.
//
// Lock order, the same as the draft save (product, store currency,
// quote, draft): product FOR KEY SHARE, then the gold quote the request names
// FOR SHARE (checked against the draft's binding once the draft is locked),
// then the draft FOR SHARE, then the review rows. The store currency is not
// locked: a decision record prices nothing. It never takes advisory lock
// 207209 and never writes a product, a version, the store currency, a quote or
// a draft. Nothing here approves, publishes or changes a selling price.

export type ReviewSqlClient = Pick<PoolClient, 'query'>

export type OverlapReviewWrite =
  | { readonly status: 'recorded'; readonly reviewId: number }
  | { readonly status: 'not_found' }
  /** The reviewed draft is not this product's current draft at the reviewed revision and digest. */
  | { readonly status: 'stale_draft' }
  /** The draft's gold quote is no longer the active quote of its karat. */
  | { readonly status: 'quote_changed' }
  /** The line's live review is no longer the one the owner saw. */
  | { readonly status: 'conflict' }
  /** The line, its identity or an included key is not the draft's. */
  | { readonly status: 'line_mismatch' }
  /** Engine v2 drafts only (the multi-currency review guard): what the draft binds moved. */
  | { readonly status: EngineV2Moved }

export type BasisAcknowledgementWrite =
  | { readonly status: 'recorded'; readonly acknowledgementId: number }
  | { readonly status: 'not_found' }
  | { readonly status: 'stale_draft' }
  | { readonly status: 'quote_changed' }
  | { readonly status: 'already_acknowledged' }
  /** The draft is not below its basis, or the basis and net differ from the draft's. */
  | { readonly status: 'not_below_basis' }
  /** The statement the owner saw is not the current version. */
  | { readonly status: 'statement_changed' }
  /** Engine v2 drafts only (the multi-currency acknowledgement guard): what the draft binds moved. */
  | { readonly status: EngineV2Moved }

/** The multi-currency guards' engine v2 refusals of a review or an acknowledgement: the store currency, k, profile, rate. */
export type EngineV2Moved = 'store_currency' | 'store_rounding_changed' | 'profile_changed' | 'rate_changed'

/** Test seam only: runs inside the transaction. The routes never pass it. */
export interface ReviewWriteHooks {
  /**
   * Runs first in the transaction, after its lock cap and before any row lock: the Manager entry point locks the owner
   * and the request's session (src/server/auth/authority-hold.ts).
   */
  readonly authorize?: (client: ReviewSqlClient) => Promise<void>
  /** After the product, quote and draft are locked, before any review row is touched. */
  readonly afterLocks?: () => Promise<void>
  /** After the line's live review is superseded, before its successor is inserted. */
  readonly afterSupersede?: () => Promise<void>
  /** Lock timeout for this transaction; 5 s unless a test needs a shorter one. */
  readonly lockTimeout?: string
  /** The statement version in force; BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION unless a test simulates a later one. */
  readonly currentStatementVersion?: string
}

// ---- Request body ---------------------------------------------------------------------

export type BoundedBody = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly status: 400 | 413 }

/**
 * Reads at most `max` bytes of strict UTF-8 JSON, whatever Content-Length
 * claims (the draft route's envelope). Anything unreadable is 400,
 * anything larger is 413; the body's text is never logged or echoed.
 */
export async function readBoundedJson(request: Pick<Request, 'headers' | 'body'>, max: number): Promise<BoundedBody> {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (!Number.isFinite(declared) || declared > max) return { ok: false, status: 413 }
  if (!request.body) return { ok: false, status: 400 }
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > max) { await reader.cancel().catch(() => undefined); return { ok: false, status: 413 } }
      chunks.push(value)
    }
  } catch {
    return { ok: false, status: 400 }
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  try {
    return { ok: true, value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
  } catch {
    return { ok: false, status: 400 }
  }
}

// ---- Strict request parsers ----------------------------------------------------------

const DIGEST = /^[0-9a-f]{64}$/
const STATEMENT_VERSION = /^[a-z0-9][a-z0-9.-]{0,63}$/
const MAX_REVISION = 2_147_483_647
/** The engine's identity key is JSON over at most four components of 256 code units; escaping can lengthen it. */
const MAX_IDENTITY_KEY_LENGTH = 8192

type Fields = Record<string, unknown>

function isPlainObject(value: unknown): value is Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** Exactly these keys: none missing, none extra. */
function exactly(value: unknown, keys: readonly string[]): value is Fields {
  if (!isPlainObject(value)) return false
  const present = Object.keys(value)
  return present.length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
}

function isId(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max
}

function isIdentityKey(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_IDENTITY_KEY_LENGTH
}

type CalculationFields = { draftId: number; draftRevision: number; calculationDigest: string; quote: Fields }

function readCalculation(value: unknown, quoteKeys: readonly string[]): CalculationFields | null {
  if (!exactly(value, ['draftId', 'draftRevision', 'calculationDigest', 'quote'])) return null
  if (!isId(value.draftId, MAX_CALCULATED_DRAFT_ID) || !isId(value.draftRevision, MAX_REVISION)) return null
  if (typeof value.calculationDigest !== 'string' || !DIGEST.test(value.calculationDigest)) return null
  if (!exactly(value.quote, quoteKeys) || !isId(value.quote.id, MAX_GOLD_QUOTE_ID) || !isId(value.quote.revision, MAX_REVISION)) return null
  return { draftId: value.draftId, draftRevision: value.draftRevision, calculationDigest: value.calculationDigest, quote: value.quote }
}

function readDecision(value: unknown): ReviewDecision | null {
  if (isPlainObject(value) && value.kind === 'making') {
    if (!exactly(value, ['kind', 'makingScope', 'makingIncludedKeys'])) return null
    const scope = value.makingScope
    if (typeof scope !== 'string' || !(MAKING_SCOPES as readonly string[]).includes(scope)) return null
    const keys = value.makingIncludedKeys
    if (!Array.isArray(keys) || !keys.every(isIdentityKey) || new Set(keys).size !== keys.length) return null
    // Only a "specified" scope may include charges: "none" includes nothing, and "unknown" stays unresolved.
    if (scope !== 'specified' && keys.length > 0) return null
    return { kind: 'making', makingScope: scope as MakingScope, makingIncludedKeys: [...keys] as string[] }
  }
  if (isPlainObject(value) && value.kind === 'charge') {
    if (!exactly(value, ['kind', 'decision'])) return null
    if (typeof value.decision !== 'string' || !(CHARGE_DECISIONS as readonly string[]).includes(value.decision)) return null
    return { kind: 'charge', decision: value.decision as ChargeDecision }
  }
  return null
}

/**
 * Strict transport read of one overlap review. Nothing is defaulted, coerced
 * or trimmed; free text is kept exactly as sent. Line 0, the identity
 * "making" and a making decision go together, and only together.
 */
export function parseOverlapReviewRequest(body: unknown): OverlapReviewRequest | null {
  if (!exactly(body, ['calculation', 'line', 'identityKey', 'expectedReviewId', 'review', 'evidenceReference', 'reason'])) return null
  const calculation = readCalculation(body.calculation, ['id', 'revision'])
  if (!calculation) return null
  const line = body.line
  if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 0 || line > MAX_REVISION) return null
  if (!isIdentityKey(body.identityKey)) return null
  const expected = body.expectedReviewId
  if (!(expected === null || isId(expected, MAX_REVISION))) return null
  const review = readDecision(body.review)
  if (!review) return null
  const making = line === MAKING_LINE
  if (making !== (body.identityKey === MAKING_IDENTITY_KEY) || making !== (review.kind === 'making')) return null
  if (!isBoundedText(body.evidenceReference, MAX_EVIDENCE_REFERENCE_LENGTH) || !isBoundedText(body.reason, MAX_REVIEW_REASON_LENGTH)) return null
  return {
    calculation: { draftId: calculation.draftId, draftRevision: calculation.draftRevision, calculationDigest: calculation.calculationDigest, quote: { id: calculation.quote.id as number, revision: calculation.quote.revision as number } },
    line,
    identityKey: body.identityKey,
    expectedReviewId: expected as number | null,
    review,
    evidenceReference: body.evidenceReference,
    reason: body.reason,
  }
}

// ---- Database errors ------------------------------------------------------------------

function sqlError(error: unknown): { code?: unknown; constraint?: unknown } {
  return typeof error === 'object' && error !== null ? error as { code?: unknown; constraint?: unknown } : {}
}

function hasConstraint(error: unknown, code: string, names: ReadonlySet<string>): boolean {
  const failure = sqlError(error)
  return failure.code === code && typeof failure.constraint === 'string' && names.has(failure.constraint)
}

/** Only these guards mean "another review won the line"; any other 23505 (a primary key after a sequence reset) is a failure. */
const REVIEW_CONFLICTS = new Set(['calculated_price_overlap_reviews_one_live_per_line', 'calculated_price_overlap_reviews_supersedes_once', 'djs_overlap_review_first'])

function reviewRefusal(error: unknown): OverlapReviewWrite | null {
  if (hasConstraint(error, '23505', REVIEW_CONFLICTS)) return { status: 'conflict' }
  if (hasConstraint(error, '23514', new Set(['djs_overlap_review_draft']))) return { status: 'stale_draft' }
  if (hasConstraint(error, '23514', new Set(['djs_overlap_review_quote']))) return { status: 'quote_changed' }
  if (hasConstraint(error, '23514', new Set(['djs_overlap_review_line']))) return { status: 'line_mismatch' }
  return null
}

function acknowledgementRefusal(error: unknown): BasisAcknowledgementWrite | null {
  if (hasConstraint(error, '23505', new Set(['calculated_price_basis_acknowledgements_one_per_draft']))) return { status: 'already_acknowledged' }
  if (hasConstraint(error, '23514', new Set(['djs_basis_ack_draft']))) return { status: 'stale_draft' }
  if (hasConstraint(error, '23514', new Set(['djs_basis_ack_quote']))) return { status: 'quote_changed' }
  if (hasConstraint(error, '23514', new Set(['djs_basis_ack_basis']))) return { status: 'not_below_basis' }
  return null
}

// ---- Writes ---------------------------------------------------------------------------

type QuoteRow = { id: number; karat: string; revision: string; usd_per_gram: string; superseded_at: Date | null }
type DraftRow = {
  id: number; product_id: number | null; revision: string; calculation_digest: string; superseded_at: Date | null
  gold_quote_id: number | null; quote_revision: string; quote_usd_per_gram: string; karat: string
  canonical_inputs: { charges?: Array<{ identityKey?: unknown }> } | null
  below_valuation_basis: boolean; evidence: { valuationBasis?: unknown; exactNet?: unknown } | null
}

type Locked = { readonly ok: true; readonly draft: DraftRow } | { readonly ok: false; readonly status: 'not_found' | 'stale_draft' | 'quote_changed' }

/**
 * Takes the write's locks in order (product, quote, draft) and checks the
 * reviewed calculation: the draft is this product's current draft at the
 * reviewed revision and digest, bound to the reviewed quote, and that quote
 * is still the active quote of its karat.
 */
async function lockCalculation(client: ReviewSqlClient, productId: number, calculation: OverlapReviewRequest['calculation'] | BasisAcknowledgementRequest['calculation']): Promise<Locked> {
  // The product FOR KEY SHARE, through the reviewed pricing hold where it is installed (src/cms/pricing-row-hold.ts).
  if (!(await holdPricingRows(client, productId, { share: false, store: false }))) return { ok: false, status: 'not_found' }
  const quotes = await client.query<QuoteRow>('SELECT id, karat::text AS karat, revision::text AS revision, usd_per_gram, superseded_at FROM gold_quotes WHERE id = $1 FOR SHARE', [calculation.quote.id])
  const drafts = await client.query<DraftRow>(
    `SELECT id, product_id, revision::text AS revision, calculation_digest, superseded_at, gold_quote_id, quote_revision::text AS quote_revision, quote_usd_per_gram,
       karat::text AS karat, canonical_inputs, below_valuation_basis, evidence FROM calculated_price_drafts WHERE id = $1 FOR SHARE`,
    [calculation.draftId],
  )
  const draft = drafts.rows[0]
  if (!draft || draft.product_id !== productId || draft.superseded_at !== null || Number(draft.revision) !== calculation.draftRevision || draft.calculation_digest !== calculation.calculationDigest
    || draft.gold_quote_id !== calculation.quote.id || Number(draft.quote_revision) !== calculation.quote.revision) {
    return { ok: false, status: 'stale_draft' }
  }
  const quote = quotes.rows[0]
  if (!quote || quote.superseded_at !== null || Number(quote.revision) !== calculation.quote.revision || quote.karat !== draft.karat || quote.usd_per_gram !== draft.quote_usd_per_gram) {
    return { ok: false, status: 'quote_changed' }
  }
  return { ok: true, draft }
}

function chargeKeys(draft: DraftRow): string[] | null {
  const charges = draft.canonical_inputs?.charges
  if (!Array.isArray(charges)) return null
  const keys = charges.map((charge) => charge?.identityKey)
  return keys.every((key): key is string => typeof key === 'string') ? keys : null
}

/** The line exists in the draft with this identity; a making scope includes only this draft's charges. */
function lineMatches(draft: DraftRow, request: OverlapReviewRequest): boolean {
  const keys = chargeKeys(draft)
  if (!keys) return false
  if (request.review.kind === 'making') return request.line === MAKING_LINE && request.review.makingIncludedKeys.every((key) => keys.includes(key))
  return request.line >= 1 && request.line <= keys.length && keys[request.line - 1] === request.identityKey
}

/** BEGIN ... COMMIT around `body`; refusals roll back, any other error rolls back and is thrown, including a failed COMMIT. */
async function inTransaction<T extends { readonly status: string }>(client: ReviewSqlClient, lockTimeout: string, body: () => Promise<T>, refusal: (error: unknown) => T | null,
  authorize?: (client: ReviewSqlClient) => Promise<void>): Promise<T> {
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
  let committing = false
  try {
    await client.query("SELECT set_config('lock_timeout', $1, true)", [lockTimeout])
    await authorize?.(client)
    const outcome = await body()
    if (outcome.status !== 'recorded') { await client.query('ROLLBACK'); return outcome }
    committing = true
    const committed = await client.query('COMMIT')
    // On an aborted transaction PostgreSQL answers COMMIT with the tag ROLLBACK and no error: never report that as recorded.
    if (committed.command !== 'COMMIT') throw new Error('The decision transaction did not commit')
    return outcome
  } catch (error) {
    // After a failed COMMIT PostgreSQL has already ended the transaction; ROLLBACK is then a harmless warning.
    await client.query('ROLLBACK').catch(() => undefined)
    const refused = committing ? null : refusal(error)
    if (refused) return refused
    throw error
  }
}

function checkAuthor(id: number): void {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('A calculated-price decision needs an author')
}

/** The review's steps after BEGIN, the locks taken by `lock` (engine v1's or engine v2's). */
async function overlapReviewBody(client: ReviewSqlClient, productId: number, request: OverlapReviewRequest, reviewerId: number, hooks: ReviewWriteHooks,
  lock: (client: ReviewSqlClient, productId: number, calculation: OverlapReviewRequest['calculation']) => Promise<Locked>): Promise<OverlapReviewWrite> {
  const locked = await lock(client, productId, request.calculation)
  if (!locked.ok) return { status: locked.status }
  if (!lineMatches(locked.draft, request)) return { status: 'line_mismatch' }
  await hooks.afterLocks?.()
  if (request.expectedReviewId === null) {
    const live = await client.query('SELECT 1 FROM calculated_price_overlap_reviews WHERE draft_id = $1 AND line = $2 AND superseded_at IS NULL', [request.calculation.draftId, request.line])
    if (live.rowCount) return { status: 'conflict' }
  } else {
    const superseded = await client.query(
      'UPDATE calculated_price_overlap_reviews SET superseded_at = now() WHERE id = $1 AND draft_id = $2 AND line = $3 AND superseded_at IS NULL RETURNING id',
      [request.expectedReviewId, request.calculation.draftId, request.line],
    )
    if (superseded.rowCount !== 1) return { status: 'conflict' }
    await hooks.afterSupersede?.()
  }
  const making = request.review.kind === 'making' ? request.review : null
  const inserted = await client.query<{ id: number }>(
    `INSERT INTO calculated_price_overlap_reviews (product_id, draft_id, draft_revision, calculation_digest, line, identity_key, decision, making_scope, making_included_keys,
       evidence_reference, reason, reviewed_by_id, supersedes_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13) RETURNING id`,
    [productId, request.calculation.draftId, request.calculation.draftRevision, request.calculation.calculationDigest, request.line, request.identityKey,
      request.review.kind === 'charge' ? request.review.decision : null, making?.makingScope ?? null, making ? JSON.stringify(making.makingIncludedKeys) : null,
      request.evidenceReference, request.reason, reviewerId, request.expectedReviewId],
  )
  return { status: 'recorded', reviewId: inserted.rows[0].id }
}

// ---- Reviews and acknowledgements of engine v2 drafts -------------------------------------------------------------
//
// An overlap review binds no pricing column (the multi-currency migration adds none): its request is the same for both
// engines, and the service chooses the locks by the reviewed draft's own engine, read first (an immutable column of an
// immutable row): engine v1's draft takes exactly the path above; an engine v2 draft takes `djs_r29_pricing_hold`
// (product FOR KEY SHARE, store currency, store rules, quote, profile, rate: the pricing lock order) IN PLACE OF 040's
// hold, then the draft FOR SHARE. The acknowledgement of a v2 draft has its own request (an `engine` field, the
// quote's currency and amount by value) and binds `quote_currency` and `quote_amount_per_gram`, `quote_usd_per_gram`
// NULL. Under the hold the service checks the draft and its quote as bound; the multi-currency guards check the store
// currency, k, profile and rate again and answer the reasons below. Nothing here approves, publishes or changes a
// price.

/** The reviewed draft's engine and the reference rows it binds (immutable columns, read without a lock). */
type DraftEngineRow = { product_id: number | null; pricing_engine: string | null; gold_quote_id: number | null; profile_id: number | null; rate_entry_id: number | null }

async function draftEngineOf(client: ReviewSqlClient, draftId: number): Promise<DraftEngineRow | null> {
  return (await client.query<DraftEngineRow>('SELECT product_id, pricing_engine, gold_quote_id, profile_id, rate_entry_id FROM calculated_price_drafts WHERE id = $1', [draftId])).rows[0] ?? null
}

type DraftRowV2 = DraftRow & { pricing_engine: string | null; quote_currency: string | null; quote_amount_per_gram: string | null }

type LockedV2 = { readonly ok: true; readonly draft: DraftRowV2 } | { readonly ok: false; readonly status: 'not_found' | 'stale_draft' | 'quote_changed' }

/**
 * The v2 locks (the hold, then the draft FOR SHARE) and the reviewed calculation: the product's current engine v2 draft at
 * the reviewed revision and digest, bound to the reviewed quote, which is still active and exactly as bound (its
 * currency and amount; a legacy quote reads as USD, as the multi-currency guards read it).
 */
async function lockCalculationV2(client: ReviewSqlClient, productId: number, calculation: { draftId: number; draftRevision: number; calculationDigest: string; quote: { id: number; revision: number } }, ids: DraftEngineRow): Promise<LockedV2> {
  if (ids.gold_quote_id === null) return { ok: false, status: 'stale_draft' }
  if (!(await holdPricingRowsV2(client, productId, { share: false, quote: ids.gold_quote_id, profile: ids.profile_id, rate: ids.rate_entry_id }))) return { ok: false, status: 'not_found' }
  const drafts = await client.query<DraftRowV2>(
    `SELECT id, product_id, revision::text AS revision, calculation_digest, superseded_at, gold_quote_id, quote_revision::text AS quote_revision, quote_usd_per_gram,
       karat::text AS karat, canonical_inputs, below_valuation_basis, evidence, pricing_engine, quote_currency::text AS quote_currency, quote_amount_per_gram
     FROM calculated_price_drafts WHERE id = $1 FOR SHARE`,
    [calculation.draftId],
  )
  const draft = drafts.rows[0]
  if (!draft || draft.product_id !== productId || draft.pricing_engine !== R29_ENGINE_ID || draft.superseded_at !== null || Number(draft.revision) !== calculation.draftRevision
    || draft.calculation_digest !== calculation.calculationDigest || draft.gold_quote_id !== calculation.quote.id || Number(draft.quote_revision) !== calculation.quote.revision) {
    return { ok: false, status: 'stale_draft' }
  }
  const rows = (await client.query(QUOTE_STATE_SQL, [[calculation.quote.id]])).rows
  const quote = rows.length === 1 ? quoteStateFromRow(rows[0]) : null
  if (!quote || quote.superseded || quote.revision !== calculation.quote.revision || karatToStored(quote.karat) !== draft.karat || quote.currency !== draft.quote_currency
    || quote.amountPerGram !== draft.quote_amount_per_gram) {
    return { ok: false, status: 'quote_changed' }
  }
  return { ok: true, draft }
}

const MOVED_V2 = (prefix: string): ReadonlyMap<string, EngineV2Moved> => new Map<string, EngineV2Moved>([
  [`${prefix}_currency`, 'store_currency'], [`${prefix}_store_rules`, 'store_rounding_changed'], [`${prefix}_profile`, 'profile_changed'], [`${prefix}_rate`, 'rate_changed'],
])
const REVIEW_MOVED_V2 = MOVED_V2('djs_overlap_review')
const ACK_MOVED_V2 = MOVED_V2('djs_basis_ack')

function movedV2(error: unknown, names: ReadonlyMap<string, EngineV2Moved>): EngineV2Moved | null {
  const { code, constraint } = sqlError(error)
  return code === '23514' && typeof constraint === 'string' ? names.get(constraint) ?? null : null
}

function reviewRefusalV2(error: unknown): OverlapReviewWrite | null {
  const moved = movedV2(error, REVIEW_MOVED_V2)
  return moved ? { status: moved } : reviewRefusal(error)
}

function acknowledgementRefusalV2(error: unknown): BasisAcknowledgementWrite | null {
  const moved = movedV2(error, ACK_MOVED_V2)
  return moved ? { status: moved } : acknowledgementRefusal(error)
}

/**
 * One overlap review of a draft of either engine (the Manager's entry point): the reviewed draft's engine is read first;
 * engine v1 takes engine v1's locks and steps exactly; engine v2 the v2 hold, then the same steps. Anything else
 * (another engine, a missing draft) is engine v1's path, which refuses it (`stale_draft`).
 */
export async function runOverlapReviewSaveAnyEngine(client: ReviewSqlClient, productId: number, request: OverlapReviewRequest, reviewerId: number, hooks: ReviewWriteHooks = {}): Promise<OverlapReviewWrite> {
  checkAuthor(reviewerId)
  if (!Number.isSafeInteger(productId) || productId <= 0) throw new Error('An overlap review needs a product')
  return inTransaction<OverlapReviewWrite>(client, hooks.lockTimeout ?? '5s', async () => {
    const ids = await draftEngineOf(client, request.calculation.draftId)
    if (ids === null || ids.pricing_engine === null) return overlapReviewBody(client, productId, request, reviewerId, hooks, lockCalculation)
    if (ids.pricing_engine !== R29_ENGINE_ID || ids.product_id !== productId) return { status: 'stale_draft' }
    return overlapReviewBody(client, productId, request, reviewerId, hooks, (tx, product, calculation) => lockCalculationV2(tx, product, calculation, ids))
  }, reviewRefusalV2, hooks.authorize)
}

/** One below-basis acknowledgement of an engine v2 draft: it binds the quote's currency and amount by value. */
export interface BasisAcknowledgementRequestV2 {
  readonly engine: typeof R29_ENGINE_ID
  readonly calculation: {
    readonly draftId: number; readonly draftRevision: number; readonly calculationDigest: string
    readonly quote: { readonly id: number; readonly revision: number; readonly karat: Karat; readonly currency: RegistryCurrency; readonly amountPerGram: string }
  }
  readonly valuationBasis: string
  readonly exactNet: string
  readonly statementVersion: string
}

/** The stored per-gram amount of a v2 binding (the multi-currency migration's AMOUNT_PER_GRAM_FORM). */
const AMOUNT_PER_GRAM = /^(0|[1-9][0-9]{0,8})\.[0-9]{4}$/

/** True when the body asks for an engine v2 acknowledgement: it has an `engine` field (the v2 parser judges its value). */
export function isEngineV2AcknowledgementRequest(body: unknown): boolean {
  return isPlainObject(body) && Object.prototype.hasOwnProperty.call(body, 'engine')
}

/** Strict transport read of one engine v2 acknowledgement: exact fields at every level, the binding the owner saw. */
export function parseBasisAcknowledgementRequestV2(body: unknown): BasisAcknowledgementRequestV2 | null {
  if (!exactly(body, ['engine', 'calculation', 'valuationBasis', 'exactNet', 'statementVersion']) || body.engine !== R29_ENGINE_ID) return null
  const calculation = readCalculation(body.calculation, ['id', 'revision', 'karat', 'currency', 'amountPerGram'])
  if (!calculation) return null
  const { karat, currency, amountPerGram } = calculation.quote
  if (typeof karat !== 'number' || !(SUPPORTED_KARATS as readonly number[]).includes(karat)) return null
  if (!isRegistryCurrency(currency) || typeof amountPerGram !== 'string' || !AMOUNT_PER_GRAM.test(amountPerGram)) return null
  if (parseSignedRationalText(body.valuationBasis) === null || parseSignedRationalText(body.exactNet) === null) return null
  if (typeof body.statementVersion !== 'string' || !STATEMENT_VERSION.test(body.statementVersion)) return null
  return {
    engine: R29_ENGINE_ID,
    calculation: {
      draftId: calculation.draftId, draftRevision: calculation.draftRevision, calculationDigest: calculation.calculationDigest,
      quote: { id: calculation.quote.id as number, revision: calculation.quote.revision as number, karat: karat as Karat, currency, amountPerGram },
    },
    valuationBasis: body.valuationBasis as string,
    exactNet: body.exactNet as string,
    statementVersion: body.statementVersion,
  }
}

/**
 * One below-basis acknowledgement of an engine v2 draft in one READ COMMITTED transaction: engine v1's rules (the
 * statement version in force, the draft below its basis with exactly the acknowledged basis and net, one per draft),
 * under the v2 hold, binding the quote's currency and amount by value.
 */
export async function runBasisAcknowledgementSaveV2(client: ReviewSqlClient, productId: number, request: BasisAcknowledgementRequestV2, ownerId: number, hooks: ReviewWriteHooks = {}): Promise<BasisAcknowledgementWrite> {
  checkAuthor(ownerId)
  if (!Number.isSafeInteger(productId) || productId <= 0) throw new Error('An acknowledgement needs a product')
  if (request.statementVersion !== (hooks.currentStatementVersion ?? BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION)) return { status: 'statement_changed' }
  return inTransaction<BasisAcknowledgementWrite>(client, hooks.lockTimeout ?? '5s', async () => {
    const { calculation } = request
    const ids = await draftEngineOf(client, calculation.draftId)
    if (!ids || ids.pricing_engine !== R29_ENGINE_ID || ids.product_id !== productId) return { status: 'stale_draft' }
    const locked = await lockCalculationV2(client, productId, calculation, ids)
    if (!locked.ok) return { status: locked.status }
    const { draft } = locked
    if (draft.karat !== karatToStored(calculation.quote.karat) || draft.quote_currency !== calculation.quote.currency || draft.quote_amount_per_gram !== calculation.quote.amountPerGram) {
      return { status: 'stale_draft' }
    }
    if (draft.below_valuation_basis !== true || draft.evidence?.valuationBasis !== request.valuationBasis || draft.evidence?.exactNet !== request.exactNet) return { status: 'not_below_basis' }
    await hooks.afterLocks?.()
    const existing = await client.query('SELECT 1 FROM calculated_price_basis_acknowledgements WHERE draft_id = $1', [calculation.draftId])
    if (existing.rowCount) return { status: 'already_acknowledged' }
    const inserted = await client.query<{ id: number }>(
      `INSERT INTO calculated_price_basis_acknowledgements (product_id, draft_id, draft_revision, calculation_digest, gold_quote_id, quote_karat, quote_revision, quote_usd_per_gram,
         valuation_basis, exact_net, statement_version, acknowledged_by_id, quote_currency, quote_amount_per_gram)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8, $9, $10, $11, $12, $13) RETURNING id`,
      [productId, calculation.draftId, calculation.draftRevision, calculation.calculationDigest, calculation.quote.id, karatToStored(calculation.quote.karat), calculation.quote.revision,
        request.valuationBasis, request.exactNet, request.statementVersion, ownerId, calculation.quote.currency, calculation.quote.amountPerGram],
    )
    return { status: 'recorded', acknowledgementId: inserted.rows[0].id }
  }, acknowledgementRefusalV2, hooks.authorize)
}

/** Runs one write on its own pool connection; a connection that failed is discarded, not returned to the pool. */
async function withOwnConnection<T>(db: ManagerDatabase, write: (client: ReviewSqlClient) => Promise<T>): Promise<T> {
  const client = await db.connect()
  // pg-pool drops its own listener while a client is checked out; without this one a
  // connection lost mid-transaction would surface as an uncaught 'error' event.
  let broken: Error | undefined
  const onError = (error: Error) => { broken = error }
  client.on('error', onError)
  try {
    return await write(pgQueryClient(client))
  } catch (error) {
    broken ??= error instanceof Error ? error : new Error('Calculated-price decision write failed')
    throw error
  } finally {
    client.off('error', onError)
    client.release(broken !== undefined)
  }
}

/** The Manager's overlap review: the reviewer is the session's user, never the request. */
export function recordOverlapReview(db: ManagerDatabase, user: User, productId: number, request: OverlapReviewRequest): Promise<OverlapReviewWrite> {
  // The reviewed draft's engine chooses the locks (runOverlapReviewSaveAnyEngine); engine v1's draft, exactly engine v1's.
  return withOwnConnection(db, (client) => runOverlapReviewSaveAnyEngine(client, productId, request, Number(user.id), { authorize: async (tx) => ownerSessionHold(user, await managerGeneration())(tx) }))
}

/** The Manager's below-basis acknowledgement of an engine v2 draft: the owner is the session's user, never the request. */
export function recordBasisAcknowledgementV2(db: ManagerDatabase, user: User, productId: number, request: BasisAcknowledgementRequestV2): Promise<BasisAcknowledgementWrite> {
  return withOwnConnection(db, (client) => runBasisAcknowledgementSaveV2(client, productId, request, Number(user.id), { authorize: async (tx) => ownerSessionHold(user, await managerGeneration())(tx) }))
}

// ---- Reading --------------------------------------------------------------------------

function relationId(value: unknown): number | null {
  if (typeof value === 'number') return value
  if (value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'number') return (value as { id: number }).id
  return null
}

function author(value: unknown): { id: number; label: string } | null {
  const user = value as { id?: unknown; email?: unknown } | null | undefined
  return user && typeof user.id === 'number' && typeof user.email === 'string' ? { id: user.id, label: user.email } : null
}

type ReviewDocument = {
  id?: unknown; product?: unknown; draft?: unknown; draftRevision?: unknown; calculationDigest?: unknown; line?: unknown; identityKey?: unknown
  decision?: unknown; makingScope?: unknown; makingIncludedKeys?: unknown; evidenceReference?: unknown; reason?: unknown
  reviewedBy?: unknown; createdAt?: unknown; supersedes?: unknown; supersededAt?: unknown
}

/** Maps a Payload document to the record; refuses only what cannot be a review at all. The screen re-checks the history. */
export function overlapReviewFromDocument(document: ReviewDocument): OverlapReviewRecord {
  const productId = relationId(document.product)
  const draftId = relationId(document.draft)
  const reviewer = author(document.reviewedBy)
  let review: ReviewDecision | null = null
  if (typeof document.makingScope === 'string' && (MAKING_SCOPES as readonly string[]).includes(document.makingScope) && (document.decision === null || document.decision === undefined)
    && Array.isArray(document.makingIncludedKeys) && document.makingIncludedKeys.every((key) => typeof key === 'string')) {
    review = { kind: 'making', makingScope: document.makingScope as MakingScope, makingIncludedKeys: document.makingIncludedKeys as string[] }
  } else if (typeof document.decision === 'string' && (CHARGE_DECISIONS as readonly string[]).includes(document.decision) && (document.makingScope === null || document.makingScope === undefined)) {
    review = { kind: 'charge', decision: document.decision as ChargeDecision }
  }
  if (typeof document.id !== 'number' || productId === null || draftId === null || reviewer === null || review === null
    || typeof document.draftRevision !== 'number' || typeof document.calculationDigest !== 'string' || typeof document.line !== 'number'
    || typeof document.identityKey !== 'string' || typeof document.evidenceReference !== 'string' || typeof document.reason !== 'string'
    || typeof document.createdAt !== 'string' || !(document.supersededAt === null || document.supersededAt === undefined || typeof document.supersededAt === 'string')) {
    throw new Error('Unreadable overlap review')
  }
  return {
    id: document.id, productId, draftId, draftRevision: document.draftRevision, calculationDigest: document.calculationDigest,
    line: document.line, identityKey: document.identityKey, review, evidenceReference: document.evidenceReference, reason: document.reason,
    reviewedBy: reviewer, reviewedAt: document.createdAt, supersedes: relationId(document.supersedes),
    supersededAt: typeof document.supersededAt === 'string' ? document.supersededAt : null,
  }
}

type AcknowledgementDocument = {
  id?: unknown; product?: unknown; draft?: unknown; draftRevision?: unknown; calculationDigest?: unknown; goldQuote?: unknown; quoteKarat?: unknown
  quoteRevision?: unknown; quoteUsdPerGram?: unknown; valuationBasis?: unknown; exactNet?: unknown; statementVersion?: unknown; acknowledgedBy?: unknown; createdAt?: unknown
}

export function basisAcknowledgementFromDocument(document: AcknowledgementDocument): BasisAcknowledgementRecord {
  const productId = relationId(document.product)
  const draftId = relationId(document.draft)
  const quoteId = relationId(document.goldQuote)
  const karat = karatFromStored(document.quoteKarat)
  const owner = author(document.acknowledgedBy)
  if (typeof document.id !== 'number' || productId === null || draftId === null || quoteId === null || karat === null || owner === null
    || typeof document.draftRevision !== 'number' || typeof document.calculationDigest !== 'string' || typeof document.quoteRevision !== 'number'
    || typeof document.quoteUsdPerGram !== 'string' || typeof document.valuationBasis !== 'string' || typeof document.exactNet !== 'string'
    || typeof document.statementVersion !== 'string' || typeof document.createdAt !== 'string') {
    throw new Error('Unreadable below-basis acknowledgement')
  }
  return {
    id: document.id, productId, draftId, draftRevision: document.draftRevision, calculationDigest: document.calculationDigest,
    quote: { quoteId, karat, revision: document.quoteRevision, usdPerGram: document.quoteUsdPerGram },
    valuationBasis: document.valuationBasis, exactNet: document.exactNet, statementVersion: document.statementVersion,
    acknowledgedBy: owner, acknowledgedAt: document.createdAt,
  }
}

/** The connection and principal of a native history read; refused before any statement when the user is no active owner. */
function historyRead(db: ManagerDatabase, user: User, operation: string): { pool: ManagerDatabase; principal: OwnerPrincipal } {
  const principal = ownerPrincipalFrom(user)
  if (!principal) throw new NativeOperationError(operation, 'forbidden')
  return { pool: db, principal }
}

/**
 * A product's complete review history, read with the owner's access,
 * unpaginated (a page of it would fail the evaluator's check). The reviewer
 * label is the account e-mail.
 *
 * Read natively (src/server/modules/calculated-prices/overlap-reviews.ts),
 * on the Manager's native database (Payload's pool before, the same login), for the active owner the
 * session authenticated; refused before any statement otherwise, and for a
 * product id that is not a positive int4 (`invalid`). The former Payload read,
 * kept for a while as a test-only reference, is retired.
 */
export async function readOverlapReviews(db: ManagerDatabase, user: User, productId: number): Promise<OverlapReviewRecord[]> {
  const { pool, principal } = historyRead(db, user, OVERLAP_REVIEW_HISTORY_OPERATION)
  return readOverlapReviewsNative(pool, principal, productId)
}

/**
 * A product's acknowledgements, read with the owner's access.
 *
 * Read natively (src/server/modules/calculated-prices/basis-acknowledgements.ts),
 * as `readOverlapReviews` is. The former Payload read, kept for a while as a
 * test-only reference, is retired.
 */
export async function readBasisAcknowledgements(db: ManagerDatabase, user: User, productId: number): Promise<BasisAcknowledgementRecord[]> {
  const { pool, principal } = historyRead(db, user, BASIS_ACKNOWLEDGEMENT_HISTORY_OPERATION)
  return readBasisAcknowledgementsNative(pool, principal, productId)
}

/**
 * The product's acknowledgements, every engine (src/server/modules/calculated-prices/any-engine.ts),
 * for the active owner the session authenticated. A v1 entry is exactly `readBasisAcknowledgements`' record; a v2
 * entry carries `pricingEngine` and the quote's currency and amount. For the calculated-price screens.
 */
export async function readBasisAcknowledgementsEveryEngine(db: ManagerDatabase, user: User, productId: number): Promise<BasisAcknowledgementEntry[]> {
  const principal = ownerPrincipalFrom(user)
  if (!principal) throw new NativeOperationError(BASIS_ACKNOWLEDGEMENT_HISTORY_OPERATION, 'forbidden')
  return readBasisAcknowledgementsAnyEngine(db, principal, productId)
}
