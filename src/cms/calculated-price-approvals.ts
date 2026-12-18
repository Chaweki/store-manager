import { createHash } from 'node:crypto'
import type { User } from './owner-user'
import type { PoolClient } from 'pg'

import { SELLING_CURRENCIES, SELLING_METHODS, SELLING_STATUSES, STATED_JURISDICTION, sameSellingFacts, type CalculatedPriceApprovalRecord, type SellingFacts } from '../components/manager/calculated-price-approval-contract'
import {
  APPROVAL_STATEMENT_VERSION_V2,
  approvalStatementTextV2,
  approvalStatementV2,
} from '../components/manager/calculated-price-approval-contract-v2'
import { sellingPriceOf, type ReadinessCheckId } from '../components/manager/calculated-price-readiness'
import { MAX_CALCULATED_DRAFT_ID, isStoredMinor } from '../domain/calculated-price-draft'
import { R29_ENGINE_ID } from '../domain/calculated-price-draft-v2'
import { karatFromStored, karatToStored } from '../domain/gold-quote'
import { isAuthorityRefused, ownerSessionHold } from '../server/auth/authority-hold'
import { ownerPrincipalFrom } from '../server/auth/owner-principal'
import { CALCULATED_PRICE_APPROVAL_HISTORY_OPERATION, readCalculatedPriceApprovalsNative } from '../server/modules/calculated-prices/approvals'
import { readCalculatedPriceApprovalsAnyEngine, type CalculatedPriceApprovalEntry } from '../server/modules/calculated-prices/any-engine'
import { assessAnyEngineReadiness, type ReadinessCheckIdV2 } from '../server/modules/calculated-prices/readiness-v2'
import { productHoldsEngineV2, readAnyEngineTransactionState, type AnyEngineTransactionState } from '../server/modules/calculated-prices/state-v2'
import { NativeOperationError } from '../server/security/native-error'
import { pgQueryClient, type ManagerDatabase } from './manager-database'
import { managerGeneration } from './runtime-generation'
import { calculatedDraftFromDocument, calculationDigest } from './calculated-price-drafts'
import { basisAcknowledgementFromDocument, overlapReviewFromDocument } from './calculated-price-reviews'
import { goldQuoteFromDocument } from './gold-quotes'
import { holdPricingRowsV2 } from './pricing-row-hold'

// Recording and reading the owner's calculated-price approvals. An
// approval is a record: it never publishes a product, never writes a product,
// a product version, the store currency, a gold quote, a draft, a review or an
// acknowledgement, and never changes a selling price.
//
// Fresh authentication (the authentication freshness rule): the owner
// re-enters their password in the approval dialog. That is the
// native re-authentication (`/manager/api/auth/reauth`, src/cms/native-auth.ts,
// counted by the sign-in lockout), which rotates the session: the current
// `users_sessions` row is deleted and a new one, signed in now, takes its
// place, with a new cookie. An approval is accepted only from a session signed
// in to at most five minutes earlier, and only once per session. The native
// session check (`authenticateSession`, src/server/auth/sessions.ts, through `ownerSession()`):
// - each sign-in or re-authentication inserts one `users_sessions` row
//   { id, created_at, expires_at } on database time, and the token carries
//   its id as `sid`;
// - `user._sid` is set only when that row exists unexpired for that active
//   owner; a token naming another, a removed or an expired session does not
//   authenticate;
// - nothing exposed in the Manager extends a session or moves its
//   `created_at`, so `created_at` is the time the password was last entered
//   for it.
// Anything else (no `_sid`, an unknown session, an unreadable time) fails
// closed: `reauthentication_required`. No password, token or session id is
// stored or logged; an approval stores the SHA-256 of the session id.
//
// The write runs on its own pool connection with an explicit BEGIN ... COMMIT,
// like the gold-quote, draft and review writers, never through
// payload.db.beginTransaction(): the installed @payloadcms/drizzle 3.90.2
// resolves commitTransaction() even when the COMMIT fails. Lock order:
// product FOR SHARE (a concurrent publish, hide or price edit
// waits), store currency FOR SHARE, the quote, then the draft FOR SHARE, the
// draft's live reviews FOR SHARE, and, when superseding, the live approval
// FOR UPDATE. The acknowledgement is read without a lock (immutable). Advisory
// lock 207209 is never taken (nothing here writes a product).
//
// Under those locks the service re-runs the engine v1 calculation and the save
// path's digest on the stored inputs and quote, through the same pure
// evaluator as the screen, checks the statement version in force,
// the selling facts and the session, and only then inserts. The migration's
// guard checks every binding again (20261106_162615). Every refusal rolls
// back and writes nothing.

// ---- Fresh authentication --------------------------------------------------------------

/** The authentication freshness rule: the longest time between the owner's password entry and the approval. */
export const FRESH_SIGN_IN_MS = 5 * 60 * 1000

/** The session ids Payload 3.90.2 issues (`uuid` v4). Any other form, after an upgrade say, is refused. */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** One `users_sessions` entry as Payload or the database returns it. */
export interface SessionTimes {
  readonly createdAt: unknown
  readonly expiresAt: unknown
}

export type SessionFreshness =
  | { readonly fresh: true; readonly signedInAt: Date }
  | { readonly fresh: false }

function own(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object') return undefined
  return Object.getOwnPropertyDescriptor(value, key)?.value
}

function time(value: unknown): number | null {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

/** The session id the JWT strategy authenticated, or null. */
export function sessionIdOf(user: unknown): string | null {
  const sid = own(user, '_sid')
  return typeof sid === 'string' && SESSION_ID.test(sid) ? sid : null
}

/** The authenticated session's entry in the user's `sessions`, or null when Payload did not return it. */
export function authenticatedSession(user: unknown): { readonly sid: string; readonly times: SessionTimes | null } | null {
  const sid = sessionIdOf(user)
  if (!sid) return null
  const sessions = own(user, 'sessions')
  const entry = Array.isArray(sessions) ? sessions.find((each) => own(each, 'id') === sid) : undefined
  return { sid, times: entry ? { createdAt: own(entry, 'createdAt'), expiresAt: own(entry, 'expiresAt') } : null }
}

/**
 * Fresh: signed in at most FRESH_SIGN_IN_MS before `now`, not in the future
 * (a clock that disagrees fails closed), and not expired. Anything missing or
 * unreadable is not fresh.
 */
export function sessionFreshness(times: SessionTimes | null | undefined, now: number): SessionFreshness {
  if (!times || !Number.isFinite(now)) return { fresh: false }
  const signedIn = time(times.createdAt)
  const expires = time(times.expiresAt)
  if (signedIn === null || expires === null) return { fresh: false }
  const age = now - signedIn
  if (age < 0 || age > FRESH_SIGN_IN_MS || expires <= now) return { fresh: false }
  return { fresh: true, signedInAt: new Date(signedIn) }
}

/** What an approval stores for its session: the SHA-256 of the session id, never the id or the token. */
export function sessionReference(sid: string): string {
  return createHash('sha256').update(sid, 'utf8').digest('hex')
}

/**
 * Authentication freshness on the database's clock, the clock that writes the sign-in time (030) and already
 * judges expiry, revocation and the activation's freshness (070). Before, the routes and the approval service compared
 * that database time with the Manager's `Date.now()`, so a skewed Manager clock refused fresh sessions, or accepted at
 * the routes and in the approval a session the database judged older than five minutes.
 *
 * One statement and one reading of the clock, truncated to the millisecond as in 070 (both columns are timestamp(3)):
 * fresh when this owner's session row exists, its sign-in time is not after `now`, it is at most FRESH_SIGN_IN_MS before
 * `now` (exactly five minutes is still fresh, as before), and it expires after `now`. No tolerance. A missing row
 * (revoked or unknown), a missing or infinite time, or anything unreadable is not fresh.
 *
 * $3 is a test seam only, a fixed database time for the boundary tests; every production caller passes null, so the
 * clock is `clock_timestamp()`.
 */
export const SESSION_FRESHNESS_SQL = `WITH t AS (SELECT COALESCE($3::timestamptz, pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp())) AS now)
SELECT s.created_at,
       (s.created_at IS NOT NULL AND s.expires_at IS NOT NULL AND pg_catalog.isfinite(s.created_at) AND pg_catalog.isfinite(s.expires_at)
        AND s.created_at <= t.now AND t.now - s.created_at <= interval '${FRESH_SIGN_IN_MS / 1000} seconds' AND s.expires_at > t.now) AS fresh
  FROM public.users_sessions AS s CROSS JOIN t
 WHERE s._parent_id = $1 AND s.id = $2`

/** Anything that runs one parameterized statement: the Manager's database, or the transaction's connection. */
export type FreshnessQueryable = { query(text: string, values?: unknown[]): Promise<{ readonly rows: readonly unknown[] }> }

/** The database's freshness verdict on one of the owner's sessions (SESSION_FRESHNESS_SQL); anything else is not fresh. */
export async function databaseSessionFreshness(db: FreshnessQueryable, ownerId: number, sid: string, at: Date | null = null): Promise<SessionFreshness> {
  if (!Number.isSafeInteger(ownerId) || ownerId <= 0 || !SESSION_ID.test(sid)) return { fresh: false }
  const { rows } = await db.query(SESSION_FRESHNESS_SQL, [ownerId, sid, at])
  if (rows.length !== 1) return { fresh: false }
  const createdAt = own(rows[0], 'created_at')
  if (own(rows[0], 'fresh') !== true || !(createdAt instanceof Date) || !Number.isFinite(createdAt.getTime())) return { fresh: false }
  return { fresh: true, signedInAt: createdAt }
}

/**
 * The route's first check, before any lock: the request's session, as the database holds it now (not the times read
 * when the request was authenticated), is fresh on the database's clock. It only answers early; the protected
 * operation judges again under its locks: the approval service (`runApprovalSave`, step 2) and, for an activation,
 * the reviewed definer (070-calculated-activation.sql). Throws when the database cannot answer.
 */
export async function isFreshApprovalSession(db: FreshnessQueryable, user: unknown): Promise<boolean> {
  const sid = sessionIdOf(user)
  const id = own(user, 'id')
  if (!sid || typeof id !== 'number') return false
  return (await databaseSessionFreshness(db, id, sid)).fresh
}

// ---- Strict request parser -------------------------------------------------------------

const DIGEST = /^[0-9a-f]{64}$/
const CANONICAL_RATE = /^(0|[1-9][0-9]{0,2})\.[0-9]{4}$/
const STATEMENT_VERSION = /^[a-z0-9][a-z0-9.-]{0,63}$/
const MAX_ID = 2_147_483_647
/** Lines of one draft: the making line and its charges. Generous; the guard checks the exact count. */
const MAX_LINES = 10_000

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

function isId(value: unknown, max = MAX_ID): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
}

function readSellingFacts(value: unknown): SellingFacts | null {
  // calculatedPriceMinor: the main row's calculated (activated) amount, raw.
  if (!exactly(value, ['status', 'pricingMethod', 'priceMinor', 'customPriceMinor', 'calculatedPriceMinor', 'currency'])) return null
  const amount = (each: unknown) => each === null || (typeof each === 'number' && Number.isSafeInteger(each))
  if (!(value.status === null || oneOf(value.status, SELLING_STATUSES))) return null
  if (!(value.pricingMethod === null || oneOf(value.pricingMethod, SELLING_METHODS))) return null
  if (!amount(value.priceMinor) || !amount(value.customPriceMinor) || !amount(value.calculatedPriceMinor)) return null
  if (!(value.currency === null || oneOf(value.currency, SELLING_CURRENCIES))) return null
  return {
    status: value.status, pricingMethod: value.pricingMethod, priceMinor: value.priceMinor as number | null, customPriceMinor: value.customPriceMinor as number | null,
    calculatedPriceMinor: value.calculatedPriceMinor as number | null, currency: value.currency,
  } as SellingFacts
}

// ---- Outcomes ------------------------------------------------------------------------

export type ApprovalSqlClient = Pick<PoolClient, 'query'>

export type ApprovalWrite =
  | { readonly status: 'recorded'; readonly approvalId: number }
  | { readonly status: 'not_found' }
  /** Values the page cannot send: amounts or tax that differ from the draft's. */
  | { readonly status: 'invalid' }
  /** The draft is no longer this product's current draft at the approved revision and digest. */
  | { readonly status: 'stale_draft' }
  | { readonly status: 'quote_changed' }
  | { readonly status: 'reviews_changed' }
  | { readonly status: 'acknowledgement_changed' }
  | { readonly status: 'selling_price_changed' }
  /** The draft's live approval is not the one the owner saw. */
  | { readonly status: 'conflict' }
  | { readonly status: 'statement_changed' }
  /** The readiness gate refuses; the checks that block (engine v2's own checks for a v2 draft). */
  | { readonly status: 'not_approvable'; readonly checks: readonly (ReadinessCheckId | ReadinessCheckIdV2)[] }
  /** Engine v2 only: the bound rate entry, profile or the store's k for the selling currency moved. */
  | { readonly status: 'rate_changed' }
  | { readonly status: 'profile_changed' }
  | { readonly status: 'store_rounding_changed' }
  /** The session is not fresh, unknown, or was already used for an approval. */
  | { readonly status: 'reauthentication_required' }

/** Test seam only: the route never passes it. */
export interface ApprovalWriteHooks {
  /**
   * Runs first in the transaction, after its lock cap and before any row lock: the Manager entry point locks the owner
   * and the request's session (src/server/auth/authority-hold.ts).
   */
  readonly authorize?: (client: ApprovalSqlClient) => Promise<void>
  /** After every row is locked, before the live approval is touched. */
  readonly afterLocks?: () => Promise<void>
  /** After the live approval is superseded, before its successor is inserted. */
  readonly afterSupersede?: () => Promise<void>
  /** Lock timeout for this transaction; 5 s unless a test needs a shorter one. */
  readonly lockTimeout?: string
  /**
   * A fixed database time for the freshness check (SESSION_FRESHNESS_SQL's test seam), for the boundary tests; the
   * database's own clock (`clock_timestamp()`) unless a test sets it.
   */
  readonly at?: Date
  /** The approval statement version in force; APPROVAL_STATEMENT_VERSION (v2: APPROVAL_STATEMENT_VERSION_V2) unless a test simulates a later one. */
  readonly currentStatementVersion?: string
  /** Test seam only, engine v2 approvals: the engine acceptance predicate; the constant's own otherwise. */
  readonly engineAccepted?: (engine: string) => boolean
}

/** The approver: the session's user and the session it approves through. Never the request's. */
export interface Approver {
  readonly id: number
  readonly sid: string
}

function sqlError(error: unknown): { code?: unknown; constraint?: unknown } {
  return typeof error === 'object' && error !== null ? error as { code?: unknown; constraint?: unknown } : {}
}

/** Only the named guards are refusals; any other database error (a primary key after a sequence reset, say) is a failure. */
const REFUSALS: ReadonlyMap<string, ApprovalWrite> = new Map<string, ApprovalWrite>([
  ['23505:calculated_price_approvals_one_live_per_draft', { status: 'conflict' }],
  ['23505:calculated_price_approvals_supersedes_once', { status: 'conflict' }],
  ['23505:djs_calc_approval_first', { status: 'conflict' }],
  ['23505:calculated_price_approvals_one_per_session', { status: 'reauthentication_required' }],
  ['23514:djs_calc_approval_draft', { status: 'stale_draft' }],
  ['23514:djs_calc_approval_quote', { status: 'quote_changed' }],
  ['23514:djs_calc_approval_reviews', { status: 'reviews_changed' }],
  ['23514:djs_calc_approval_acknowledgement', { status: 'acknowledgement_changed' }],
  ['23514:djs_calc_approval_selling', { status: 'selling_price_changed' }],
  ['23514:djs_calc_approval_currency', { status: 'not_approvable', checks: ['store_currency'] }],
  ['23514:djs_calc_approval_session', { status: 'reauthentication_required' }],
  ['23514:djs_calc_approval_approver', { status: 'reauthentication_required' }],
  // The multi-currency approval guard, engine v2 rows only (no v1 insert can meet them).
  ['23514:djs_calc_approval_rate_changed', { status: 'rate_changed' }],
  ['23514:djs_calc_approval_profile_changed', { status: 'profile_changed' }],
  ['23514:djs_calc_approval_store_rounding_changed', { status: 'store_rounding_changed' }],
])

export function approvalRefusal(error: unknown): ApprovalWrite | null {
  const { code, constraint } = sqlError(error)
  if (typeof code !== 'string' || typeof constraint !== 'string') return null
  return REFUSALS.get(`${code}:${constraint}`) ?? null
}

// ---- The transaction -----------------------------------------------------------------

export type ProductRow = {
  status: string | null; pricing_method: string | null; price_minor: string | null; custom_price_minor: string | null; custom_price_reason: string | null
  calculated_price_minor: string | null; calculated_activation_id: number | null; currency: string | null
}

/** The main row's selling-price columns, as the approval and activation services lock and read them. */
export const PRODUCT_FACTS_COLUMNS = `_status::text AS status, pricing_method::text AS pricing_method, price_minor::text AS price_minor, custom_price_minor::text AS custom_price_minor,
       custom_price_reason, calculated_price_minor::text AS calculated_price_minor, calculated_activation_id, currency::text AS currency`
export type DraftRow = {
  id: number; product_id: number | null; revision: string; supersedes_id: number | null; superseded_at: Date | null; created_at: Date; created_by_id: number; author_email: string
  karat: string; gold_quote_id: number | null; quote_revision: string; quote_usd_per_gram: string; inputs: unknown; canonical_inputs: { tax?: { mode?: unknown; ratePercent?: unknown } } | null
  evidence: unknown; net_minor: string; tax_minor: string; gross_minor: string; below_valuation_basis: boolean; calculation_digest: string
}
/** `usd_per_gram` is NULL on a stated-currency quote (a multi-currency row), which engine v1's state skips. */
export type QuoteRow = { id: number; karat: string; revision: string; usd_per_gram: string | null; created_at: Date; supersedes_id: number | null; superseded_at: Date | null; created_by_id: number; author_email: string }
export type ReviewRow = {
  id: number; product_id: number | null; draft_id: number | null; draft_revision: string; calculation_digest: string; line: string; identity_key: string; decision: string | null; making_scope: string | null
  making_included_keys: unknown; evidence_reference: string; reason: string; reviewed_by_id: number; author_email: string; supersedes_id: number | null; superseded_at: Date | null; created_at: Date
}
export type AcknowledgementRow = {
  id: number; product_id: number | null; draft_id: number | null; draft_revision: string; calculation_digest: string; gold_quote_id: number | null; quote_karat: string; quote_revision: string
  quote_usd_per_gram: string; valuation_basis: string; exact_net: string; statement_version: string; acknowledged_by_id: number; author_email: string; created_at: Date
}
export type ApprovalRow = {
  id: number; product_id: number | null; draft_id: number | null; draft_revision: string; calculation_digest: string; gold_quote_id: number | null; quote_karat: string; quote_revision: string
  quote_usd_per_gram: string; net_minor: string; tax_minor: string; gross_minor: string; tax_mode: string; tax_rate_percent: string; stated_jurisdiction: string; legal_tax_rule: string
  below_valuation_basis: boolean; basis_acknowledgement_id: number | null; overlap_review_ids: unknown; selling_status: string | null; selling_pricing_method: string | null
  selling_price_minor: string | null; selling_custom_price_minor: string | null; selling_currency: string | null; statement_version: string; statement_digest: string
  auth_signed_in_at: Date; approved_by_id: number; author_email: string; supersedes_id: number | null; superseded_at: Date | null; created_at: Date
  selling_calculated_price_minor: string | null
}

const iso = (value: Date | null): string | null => value ? value.toISOString() : null
const author = (id: number, email: string) => ({ id, email })

/** A numeric column read as text: a whole number within MAX_SAFE_INTEGER, null, or undefined when it is neither. */
function wholeNumber(text: string | null): number | null | undefined {
  if (text === null) return null
  const match = /^(-?(?:0|[1-9][0-9]*))(?:\.0+)?$/.exec(text)
  if (!match) return undefined
  const value = Number(match[1])
  return Number.isSafeInteger(value) ? value : undefined
}

/** A stored amount for the record mapper: an unreadable one becomes NaN, which the mapper refuses. */
function storedAmount(text: string | null): number | null {
  const value = wholeNumber(text)
  return value === undefined ? Number.NaN : value
}

/** The product row's selling facts, raw (the calculated amount included); null when one cannot be bound. */
export function productFacts(row: ProductRow): SellingFacts | null {
  const priceMinor = wholeNumber(row.price_minor)
  const customPriceMinor = wholeNumber(row.custom_price_minor)
  const calculatedPriceMinor = wholeNumber(row.calculated_price_minor)
  if (priceMinor === undefined || customPriceMinor === undefined || calculatedPriceMinor === undefined) return null
  if (!(row.status === null || oneOf(row.status, SELLING_STATUSES)) || !(row.pricing_method === null || oneOf(row.pricing_method, SELLING_METHODS)) || !(row.currency === null || oneOf(row.currency, SELLING_CURRENCIES))) return null
  return { status: row.status, pricingMethod: row.pricing_method, priceMinor, customPriceMinor, calculatedPriceMinor, currency: row.currency } as SellingFacts
}

function draftRecord(row: DraftRow) {
  return calculatedDraftFromDocument({
    id: row.id, product: row.product_id, revision: Number(row.revision), supersedes: row.supersedes_id, supersededAt: iso(row.superseded_at), createdAt: iso(row.created_at),
    createdBy: author(row.created_by_id, row.author_email), karat: row.karat, goldQuote: row.gold_quote_id, quoteRevision: Number(row.quote_revision), quoteUsdPerGram: row.quote_usd_per_gram,
    inputs: row.inputs, evidence: row.evidence, netMinor: row.net_minor, taxMinor: row.tax_minor, grossMinor: row.gross_minor, belowValuationBasis: row.below_valuation_basis, calculationDigest: row.calculation_digest,
  })
}

function quoteRecord(row: QuoteRow & { usd_per_gram: string }) {
  return goldQuoteFromDocument({
    id: row.id, karat: row.karat, revision: Number(row.revision), usdPerGram: row.usd_per_gram, createdAt: iso(row.created_at), createdBy: author(row.created_by_id, row.author_email),
    supersedes: row.supersedes_id, supersededAt: iso(row.superseded_at),
  })
}

function reviewRecord(row: ReviewRow) {
  return overlapReviewFromDocument({
    id: row.id, product: row.product_id, draft: row.draft_id, draftRevision: Number(row.draft_revision), calculationDigest: row.calculation_digest, line: Number(row.line), identityKey: row.identity_key,
    decision: row.decision, makingScope: row.making_scope, makingIncludedKeys: row.making_included_keys, evidenceReference: row.evidence_reference, reason: row.reason,
    reviewedBy: author(row.reviewed_by_id, row.author_email), createdAt: iso(row.created_at), supersedes: row.supersedes_id, supersededAt: iso(row.superseded_at),
  })
}

function acknowledgementRecord(row: AcknowledgementRow) {
  return basisAcknowledgementFromDocument({
    id: row.id, product: row.product_id, draft: row.draft_id, draftRevision: Number(row.draft_revision), calculationDigest: row.calculation_digest, goldQuote: row.gold_quote_id, quoteKarat: row.quote_karat,
    quoteRevision: Number(row.quote_revision), quoteUsdPerGram: row.quote_usd_per_gram, valuationBasis: row.valuation_basis, exactNet: row.exact_net, statementVersion: row.statement_version,
    acknowledgedBy: author(row.acknowledged_by_id, row.author_email), createdAt: iso(row.created_at),
  })
}

function approvalRowRecord(row: ApprovalRow): CalculatedPriceApprovalRecord {
  return approvalFromDocument({
    id: row.id, product: row.product_id, draft: row.draft_id, draftRevision: Number(row.draft_revision), calculationDigest: row.calculation_digest, goldQuote: row.gold_quote_id, quoteKarat: row.quote_karat,
    quoteRevision: Number(row.quote_revision), quoteUsdPerGram: row.quote_usd_per_gram, pricingCurrency: 'USD', netMinor: row.net_minor, taxMinor: row.tax_minor, grossMinor: row.gross_minor,
    taxMode: row.tax_mode, taxRatePercent: row.tax_rate_percent, statedJurisdiction: row.stated_jurisdiction, legalTaxRule: row.legal_tax_rule, belowValuationBasis: row.below_valuation_basis,
    basisAcknowledgement: row.basis_acknowledgement_id, overlapReviewIds: row.overlap_review_ids, sellingStatus: row.selling_status, sellingPricingMethod: row.selling_pricing_method,
    sellingPriceMinor: storedAmount(row.selling_price_minor), sellingCustomPriceMinor: storedAmount(row.selling_custom_price_minor),
    sellingCalculatedPriceMinor: storedAmount(row.selling_calculated_price_minor), sellingCurrency: row.selling_currency,
    statementVersion: row.statement_version, statementDigest: row.statement_digest, authSignedInAt: iso(row.auth_signed_in_at), approvedBy: author(row.approved_by_id, row.author_email),
    createdAt: iso(row.created_at), supersedes: row.supersedes_id, supersededAt: iso(row.superseded_at),
  })
}

/** The rows `readCalculatedPriceState` reads, as pg returns them (numeric columns as text, timestamps as dates). */
export interface CalculatedPriceRows {
  readonly drafts: readonly DraftRow[]
  readonly quotes: readonly QuoteRow[]
  readonly reviews: readonly ReviewRow[]
  readonly acknowledgements: readonly AcknowledgementRow[]
  readonly approvals: readonly ApprovalRow[]
}

const isLegacyQuoteRow = (row: QuoteRow): row is QuoteRow & { usd_per_gram: string } => row.usd_per_gram !== null

/** The evaluator's records of those rows (the mappers refuse what cannot be a record). The native writer maps the rows a definer answers with it. */
export function calculatedPriceStateOf(rows: CalculatedPriceRows) {
  return {
    // A stated-currency quote (EUR, AED, DZD; NULL `usd_per_gram`) is never an engine v1 quote and is
    // left out, as the v1 quote reader leaves it out; every legacy row is mapped exactly as before.
    drafts: rows.drafts.map(draftRecord), quotes: rows.quotes.filter(isLegacyQuoteRow).map(quoteRecord), reviews: rows.reviews.map(reviewRecord),
    acknowledgements: rows.acknowledgements.map(acknowledgementRecord), approvals: rows.approvals.map(approvalRowRecord),
  }
}

export type CalculatedPriceState = ReturnType<typeof calculatedPriceStateOf>

/**
 * Everything the screen's evaluator reads, from this transaction. Unlocked rows are immutable apart from supersession, which the locks already cover.
 * Exported for the activation and publication checks, which run the same evaluator on the same reads.
 */
export async function readCalculatedPriceState(client: ApprovalSqlClient, productId: number): Promise<CalculatedPriceState> {
  const [drafts, quotes, reviews, acknowledgements, approvals] = [
    await client.query<DraftRow>(
      `SELECT d.id, d.product_id, d.revision::text AS revision, d.supersedes_id, d.superseded_at, d.created_at, d.created_by_id, u.email AS author_email, d.karat::text AS karat, d.gold_quote_id,
         d.quote_revision::text AS quote_revision, d.quote_usd_per_gram, d.inputs, d.canonical_inputs, d.evidence, d.net_minor, d.tax_minor, d.gross_minor, d.below_valuation_basis, d.calculation_digest
       FROM calculated_price_drafts d JOIN users u ON u.id = d.created_by_id WHERE d.product_id = $1 ORDER BY d.id`, [productId]),
    await client.query<QuoteRow>(
      `SELECT q.id, q.karat::text AS karat, q.revision::text AS revision, q.usd_per_gram, q.created_at, q.supersedes_id, q.superseded_at, q.created_by_id, u.email AS author_email
       FROM gold_quotes q JOIN users u ON u.id = q.created_by_id WHERE q.usd_per_gram IS NOT NULL ORDER BY q.id`),
    await client.query<ReviewRow>(
      `SELECT r.id, r.product_id, r.draft_id, r.draft_revision::text AS draft_revision, r.calculation_digest, r.line::text AS line, r.identity_key, r.decision::text AS decision, r.making_scope::text AS making_scope,
         r.making_included_keys, r.evidence_reference, r.reason, r.reviewed_by_id, u.email AS author_email, r.supersedes_id, r.superseded_at, r.created_at
       FROM calculated_price_overlap_reviews r JOIN users u ON u.id = r.reviewed_by_id WHERE r.product_id = $1 ORDER BY r.id`, [productId]),
    await client.query<AcknowledgementRow>(
      `SELECT a.id, a.product_id, a.draft_id, a.draft_revision::text AS draft_revision, a.calculation_digest, a.gold_quote_id, a.quote_karat::text AS quote_karat, a.quote_revision::text AS quote_revision,
         a.quote_usd_per_gram, a.valuation_basis, a.exact_net, a.statement_version, a.acknowledged_by_id, u.email AS author_email, a.created_at
       FROM calculated_price_basis_acknowledgements a JOIN users u ON u.id = a.acknowledged_by_id WHERE a.product_id = $1 ORDER BY a.id`, [productId]),
    await client.query<ApprovalRow>(
      `SELECT p.id, p.product_id, p.draft_id, p.draft_revision::text AS draft_revision, p.calculation_digest, p.gold_quote_id, p.quote_karat::text AS quote_karat, p.quote_revision::text AS quote_revision,
         p.quote_usd_per_gram, p.net_minor, p.tax_minor, p.gross_minor, p.tax_mode, p.tax_rate_percent, p.stated_jurisdiction, p.legal_tax_rule, p.below_valuation_basis, p.basis_acknowledgement_id,
         p.overlap_review_ids, p.selling_status, p.selling_pricing_method, p.selling_price_minor::text AS selling_price_minor, p.selling_custom_price_minor::text AS selling_custom_price_minor,
         p.selling_calculated_price_minor::text AS selling_calculated_price_minor, p.selling_currency, p.statement_version, p.statement_digest, p.auth_signed_in_at, p.approved_by_id, u.email AS author_email, p.supersedes_id, p.superseded_at, p.created_at
       FROM calculated_price_approvals p JOIN users u ON u.id = p.approved_by_id WHERE p.product_id = $1 ORDER BY p.id`, [productId]),
  ]
  return calculatedPriceStateOf({ drafts: drafts.rows, quotes: quotes.rows, reviews: reviews.rows, acknowledgements: acknowledgements.rows, approvals: approvals.rows })
}

/**
 * The state of one product for the evaluator that may judge it. A history without any engine v2 draft is read
 * exactly as engine v1 alone reads it (`readCalculatedPriceState`, engine v1's evaluator); one that holds a v2 draft
 * (every v2 review, acknowledgement or approval binds one) is read every engine, with the reference state its
 * bindings name (state-v2.ts), for the any-engine evaluator. Read on the caller's transaction, after its locks.
 */
export type CalculatedPriceStateAnyEngine =
  | { readonly engine: 'v1'; readonly state: CalculatedPriceState }
  | { readonly engine: 'any'; readonly state: AnyEngineTransactionState }

export async function readCalculatedPriceStateAnyEngine(client: ApprovalSqlClient, productId: number): Promise<CalculatedPriceStateAnyEngine> {
  if (await productHoldsEngineV2(client, productId)) return { engine: 'any', state: await readAnyEngineTransactionState(client, productId) }
  return { engine: 'v1', state: await readCalculatedPriceState(client, productId) }
}

function checkApprover(approver: Approver): void {
  if (!Number.isSafeInteger(approver.id) || approver.id <= 0) throw new Error('A calculated-price approval needs an approver')
  if (!SESSION_ID.test(approver.sid)) throw new Error('A calculated-price approval needs the approver’s session')
}

const noStore = { 'Cache-Control': 'no-store' }

/** The route's answer for each outcome of the service: static texts, no-store, nothing submitted echoed. */
export function approvalResponse(write: ApprovalWrite): Response {
  switch (write.status) {
    case 'recorded': return Response.json({ status: 'recorded', approvalId: write.approvalId }, { status: 200, headers: noStore })
    case 'not_found': return Response.json({ error: 'Product not found' }, { status: 404, headers: noStore })
    case 'invalid': return Response.json({ error: 'Invalid approval', status: 'invalid' }, { status: 400, headers: noStore })
    case 'reauthentication_required': return Response.json({ status: 'reauthentication_required' }, { status: 403, headers: noStore })
    case 'not_approvable': return Response.json({ status: 'not_approvable', checks: write.checks }, { status: 422, headers: noStore })
    default: return Response.json({ status: write.status }, { status: 409, headers: noStore })
  }
}

/** Runs the approval on its own pool connection; a connection that failed is discarded, not returned to the pool. */
async function withOwnConnection<T>(db: ManagerDatabase, write: (client: ApprovalSqlClient) => Promise<T>): Promise<T> {
  const client = await db.connect()
  // pg-pool drops its own listener while a client is checked out; without this one a
  // connection lost mid-transaction would surface as an uncaught 'error' event.
  let broken: Error | undefined
  const onError = (error: Error) => { broken = error }
  client.on('error', onError)
  try {
    return await write(pgQueryClient(client))
  } catch (error) {
    broken ??= error instanceof Error ? error : new Error('Calculated-price approval failed')
    throw error
  } finally {
    client.off('error', onError)
    client.release(broken !== undefined)
  }
}

// ---- Approvals of engine v2 drafts -------------------------------------------------------------------------------
//
// Beside engine v1's approval, never instead of it: a body WITHOUT an `engine` field is engine v1's request, read by
// `parseApprovalRequest` and recorded by `runApprovalSave`, unchanged. A v2 request names the engine and the
// calculation the owner reviewed (draft id, revision, calculation digest: the digest binds every v2 binding by value);
// the service binds the rest by value from the locked draft. The authentication freshness rule, the single-use
// session, the reviews, the acknowledgement, the expected live approval and the selling facts are engine v1's rules,
// unchanged.
//
// Lock order: the owner session hold, then `djs_r29_pricing_hold(product FOR SHARE, quote, profile, rate)` IN PLACE
// OF 040's hold (product → store currency → store rules → quote → profile → rate), then the draft FOR SHARE, its live
// reviews FOR SHARE and the live approval FOR UPDATE. The bound quote, profile and rate ids are read from the draft
// first, unlocked: they are immutable columns of an immutable row. Under the locks the any-engine evaluator
// (readiness-v2.ts) re-runs engine v2 on the stored inputs and bindings; the statement is `calculated-approval-v2` and
// its SHA-256 is stored; the INSERT writes the selling currency and every binding column by value,
// `quote_usd_per_gram` NULL. The multi-currency approval guard checks every binding again.

export interface ApprovalRequestV2 {
  readonly engine: typeof R29_ENGINE_ID
  readonly calculation: { readonly draftId: number; readonly draftRevision: number; readonly calculationDigest: string }
  readonly approved: { readonly netMinor: string; readonly taxMinor: string; readonly grossMinor: string }
  readonly tax: { readonly mode: 'exclusive' | 'inclusive'; readonly ratePercent: string; readonly statedJurisdiction: string; readonly confirmed: true }
  readonly overlapReviewIds: readonly number[]
  readonly basisAcknowledgementId: number | null
  readonly sellingPrice: SellingFacts
  readonly expectedApprovalId: number | null
  readonly statementVersion: string
}

/** True when the body asks for an engine v2 approval: it has an `engine` field (the v2 parser judges its value). */
export function isEngineV2ApprovalRequest(body: unknown): boolean {
  return isPlainObject(body) && Object.prototype.hasOwnProperty.call(body, 'engine')
}

/** Strict transport read of one engine v2 approval: exact fields at every level; nothing defaulted, coerced or trimmed. */
export function parseApprovalRequestV2(body: unknown): ApprovalRequestV2 | null {
  if (!exactly(body, ['engine', 'calculation', 'approved', 'tax', 'overlapReviewIds', 'basisAcknowledgementId', 'sellingPrice', 'expectedApprovalId', 'statementVersion'])) return null
  if (body.engine !== R29_ENGINE_ID) return null
  const calculation = body.calculation
  if (!exactly(calculation, ['draftId', 'draftRevision', 'calculationDigest'])) return null
  if (!isId(calculation.draftId, MAX_CALCULATED_DRAFT_ID) || !isId(calculation.draftRevision) || typeof calculation.calculationDigest !== 'string' || !DIGEST.test(calculation.calculationDigest)) return null
  const approved = body.approved
  if (!exactly(approved, ['netMinor', 'taxMinor', 'grossMinor']) || !isStoredMinor(approved.netMinor) || !isStoredMinor(approved.taxMinor) || !isStoredMinor(approved.grossMinor)) return null
  if (BigInt(approved.netMinor) + BigInt(approved.taxMinor) !== BigInt(approved.grossMinor)) return null
  const tax = body.tax
  if (!exactly(tax, ['mode', 'ratePercent', 'statedJurisdiction', 'confirmed'])) return null
  if ((tax.mode !== 'exclusive' && tax.mode !== 'inclusive') || typeof tax.ratePercent !== 'string' || !CANONICAL_RATE.test(tax.ratePercent)) return null
  if (typeof tax.statedJurisdiction !== 'string' || !STATED_JURISDICTION.test(tax.statedJurisdiction) || tax.confirmed !== true) return null
  const reviews = body.overlapReviewIds
  if (!Array.isArray(reviews) || reviews.length < 1 || reviews.length > MAX_LINES || !reviews.every((id) => isId(id)) || new Set(reviews).size !== reviews.length) return null
  const acknowledgement = body.basisAcknowledgementId
  if (!(acknowledgement === null || isId(acknowledgement))) return null
  const selling = readSellingFacts(body.sellingPrice)
  if (!selling) return null
  const expected = body.expectedApprovalId
  if (!(expected === null || isId(expected))) return null
  if (typeof body.statementVersion !== 'string' || !STATEMENT_VERSION.test(body.statementVersion)) return null
  return {
    engine: R29_ENGINE_ID,
    calculation: { draftId: calculation.draftId, draftRevision: calculation.draftRevision, calculationDigest: calculation.calculationDigest },
    approved: { netMinor: approved.netMinor, taxMinor: approved.taxMinor, grossMinor: approved.grossMinor },
    tax: { mode: tax.mode, ratePercent: tax.ratePercent, statedJurisdiction: tax.statedJurisdiction, confirmed: true },
    overlapReviewIds: [...reviews] as number[],
    basisAcknowledgementId: acknowledgement as number | null,
    sellingPrice: selling,
    expectedApprovalId: expected as number | null,
    statementVersion: body.statementVersion,
  }
}

/** The checks of a v2 draft that answer with their own status (a bound row that moved), in the guards' order. */
const MOVED_V2: readonly [ReadinessCheckIdV2, ApprovalWrite][] = [
  ['quote_current', { status: 'quote_changed' }],
  ['rate_current', { status: 'rate_changed' }],
  ['profile_current', { status: 'profile_changed' }],
  ['store_rounding', { status: 'store_rounding_changed' }],
]

/** The draft row a v2 approval binds, read before the hold to know what to lock (immutable columns). */
type DraftBindingIdsRow = { product_id: number | null; pricing_engine: string | null; gold_quote_id: number | null; profile_id: number | null; rate_entry_id: number | null }

/**
 * One engine v2 approval in one READ COMMITTED transaction (engine v1's steps, with the v2 hold, the any-engine
 * evaluator, statement v2 and the binding columns). Every refusal rolls back. Any other error rolls back and is
 * thrown, including a failed COMMIT.
 */
export async function runApprovalSaveV2(client: ApprovalSqlClient, productId: number, request: ApprovalRequestV2, approver: Approver, hooks: ApprovalWriteHooks = {}): Promise<ApprovalWrite> {
  checkApprover(approver)
  if (!Number.isSafeInteger(productId) || productId <= 0) throw new Error('An approval needs a product')
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
  let committing = false
  const refuse = async (write: ApprovalWrite): Promise<ApprovalWrite> => { await client.query('ROLLBACK'); return write }
  try {
    await client.query("SELECT set_config('lock_timeout', $1, true)", [hooks.lockTimeout ?? '5s'])
    if (hooks.authorize) {
      try {
        await hooks.authorize(client)
      } catch (error) {
        if (isAuthorityRefused(error)) return refuse({ status: 'reauthentication_required' })
        throw error
      }
    }
    const { calculation } = request
    // 1. What to lock, from the draft's immutable binding columns; then the v2 hold (pricing lock order), then the draft and the rest.
    const ids = (await client.query<DraftBindingIdsRow>('SELECT product_id, pricing_engine, gold_quote_id, profile_id, rate_entry_id FROM calculated_price_drafts WHERE id = $1',
      [calculation.draftId])).rows[0]
    if (!ids || ids.product_id !== productId || ids.pricing_engine !== R29_ENGINE_ID || ids.gold_quote_id === null) return refuse({ status: 'stale_draft' })
    if (!(await holdPricingRowsV2(client, productId, { share: true, quote: ids.gold_quote_id, profile: ids.profile_id, rate: ids.rate_entry_id }))) return refuse({ status: 'not_found' })
    const product = (await client.query<ProductRow>(`SELECT ${PRODUCT_FACTS_COLUMNS} FROM jewelry_products WHERE id = $1`, [productId])).rows[0]
    if (!product) return refuse({ status: 'not_found' })
    const drafts = await client.query<{ product_id: number | null; revision: string; calculation_digest: string; superseded_at: Date | null; pricing_engine: string | null }>(
      'SELECT product_id, revision::text AS revision, calculation_digest, superseded_at, pricing_engine FROM calculated_price_drafts WHERE id = $1 FOR SHARE', [calculation.draftId])
    const draft = drafts.rows[0]
    if (!draft || draft.product_id !== productId || draft.superseded_at !== null || draft.pricing_engine !== R29_ENGINE_ID || Number(draft.revision) !== calculation.draftRevision
      || draft.calculation_digest !== calculation.calculationDigest) return refuse({ status: 'stale_draft' })
    const liveReviews = await client.query<{ id: number; line: string }>(
      'SELECT id, line::text AS line FROM calculated_price_overlap_reviews WHERE draft_id = $1 AND superseded_at IS NULL ORDER BY line, id FOR SHARE', [calculation.draftId])
    if (liveReviews.rows.length !== request.overlapReviewIds.length || liveReviews.rows.some((row, index) => Number(row.line) !== index || row.id !== request.overlapReviewIds[index])) {
      return refuse({ status: 'reviews_changed' })
    }
    // Immutable, and the runtime role has no UPDATE on it: read without a lock.
    const acknowledgement = await client.query<{ id: number }>('SELECT id FROM calculated_price_basis_acknowledgements WHERE draft_id = $1', [calculation.draftId])
    if ((acknowledgement.rows[0]?.id ?? null) !== request.basisAcknowledgementId) return refuse({ status: 'acknowledgement_changed' })
    const live = await client.query<{ id: number }>('SELECT id FROM calculated_price_approvals WHERE draft_id = $1 AND superseded_at IS NULL FOR UPDATE', [calculation.draftId])
    if ((live.rows[0]?.id ?? null) !== request.expectedApprovalId) return refuse({ status: 'conflict' })
    await hooks.afterLocks?.()

    // 2. The session (authentication freshness on the database's clock), never used for an approval.
    const freshness = await databaseSessionFreshness(client, approver.id, approver.sid, hooks.at ?? null)
    if (!freshness.fresh) return refuse({ status: 'reauthentication_required' })
    const reference = sessionReference(approver.sid)
    const used = await client.query('SELECT 1 FROM calculated_price_approvals WHERE auth_session_ref = $1', [reference])
    if (used.rowCount) return refuse({ status: 'reauthentication_required' })

    // 3. The any-engine evaluator on the locked rows: engine v2 re-run on the stored inputs and bindings.
    const facts = productFacts(product)
    const state = await readAnyEngineTransactionState(client, productId)
    const currentStatementVersion = hooks.currentStatementVersion ?? APPROVAL_STATEMENT_VERSION_V2
    const readiness = assessAnyEngineReadiness({
      productId, drafts: state.drafts, reviews: state.reviews, acknowledgements: state.acknowledgements, approvals: state.approvals, reference: state.reference,
      selling: sellingPriceOf(facts, product.custom_price_reason, product.calculated_activation_id), sellingFacts: facts, digest: calculationDigest,
      currentApprovalStatementVersion: currentStatementVersion, ...(hooks.engineAccepted ? { engineAccepted: hooks.engineAccepted } : {}),
    })
    if (readiness.kind !== 'assessed' || readiness.current.draft.id !== calculation.draftId) return refuse({ status: 'not_approvable', checks: [] })
    const assessed = readiness.current
    const binding = assessed.approval.binding
    if (!binding) {
      const blocked = new Set(assessed.checks.filter((check) => check.outcome === 'blocked').map((check) => check.id))
      const moved = MOVED_V2.find(([check]) => blocked.has(check))
      if (moved) return refuse(moved[1])
      return refuse({ status: 'not_approvable', checks: assessed.checks.filter((check) => check.outcome === 'blocked' || check.outcome === 'owner_decision').map((check) => check.id) })
    }
    if (binding.approved.netMinor !== request.approved.netMinor || binding.approved.taxMinor !== request.approved.taxMinor || binding.approved.grossMinor !== request.approved.grossMinor
      || binding.tax.mode !== request.tax.mode || binding.tax.ratePercent !== request.tax.ratePercent) {
      return refuse({ status: 'invalid' })
    }
    if (request.statementVersion !== currentStatementVersion) return refuse({ status: 'statement_changed' })
    if (!facts || !sameSellingFacts(facts, request.sellingPrice)) return refuse({ status: 'selling_price_changed' })

    // 4. The record: statement v2, the selling currency and every binding by value.
    const statement = approvalStatementTextV2(approvalStatementV2({
      sellingCurrency: binding.sellingCurrency, grossMinor: binding.approved.grossMinor, netMinor: binding.approved.netMinor, taxMinor: binding.approved.taxMinor,
      draftRevision: binding.calculation.draftRevision, calculationDigest: binding.calculation.calculationDigest, bindings: binding.bindings,
      taxMode: binding.tax.mode, taxRatePercent: binding.tax.ratePercent, statedJurisdiction: request.tax.statedJurisdiction,
      basisAcknowledgementId: binding.basisAcknowledgementId, selling: facts,
    }))
    if (request.expectedApprovalId !== null) {
      const superseded = await client.query('UPDATE calculated_price_approvals SET superseded_at = now() WHERE id = $1 AND draft_id = $2 AND superseded_at IS NULL RETURNING id', [request.expectedApprovalId, calculation.draftId])
      if (superseded.rowCount !== 1) return refuse({ status: 'conflict' })
      await hooks.afterSupersede?.()
    }
    const { quote, profile, rateEntry, storeRules } = binding.bindings
    const rules = storeRules.kind === 'revision' ? storeRules : null
    const inserted = await client.query<{ id: number }>(
      `INSERT INTO calculated_price_approvals (product_id, draft_id, draft_revision, calculation_digest, gold_quote_id, quote_karat, quote_revision, quote_usd_per_gram, pricing_currency,
         net_minor, tax_minor, gross_minor, tax_mode, tax_rate_percent, stated_jurisdiction, legal_tax_rule, below_valuation_basis, basis_acknowledgement_id, overlap_review_ids,
         selling_status, selling_pricing_method, selling_price_minor, selling_custom_price_minor, selling_currency, statement_version, statement_digest, auth_session_ref, auth_signed_in_at,
         approved_by_id, supersedes_id, selling_calculated_price_minor,
         pricing_engine, gold_mode, quote_currency, quote_amount_per_gram, profile_id, profile_kind, profile_label, rate_entry_id, rate_entry_revision, rate_base, rate_quote, rate,
         store_rules_id, store_rules_revision, store_rules_increment)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8, $9, $10, $11, $12, $13, $14, 'unsupported', $15, $16, $17::jsonb, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29,
         $30, $31, $32, $33, $34, $35, $36, $37, $38, $39, $40, $41, $42, $43, $44) RETURNING id`,
      [productId, calculation.draftId, calculation.draftRevision, calculation.calculationDigest, quote.quoteId, karatToStored(quote.karat), quote.revision, binding.sellingCurrency,
        binding.approved.netMinor, binding.approved.taxMinor, binding.approved.grossMinor, binding.tax.mode, binding.tax.ratePercent, request.tax.statedJurisdiction,
        assessed.draft.result.belowValuationBasis, binding.basisAcknowledgementId, JSON.stringify(binding.overlapReviewIds),
        facts.status, facts.pricingMethod, facts.priceMinor, facts.customPriceMinor, facts.currency, request.statementVersion, calculationDigest(statement), reference, freshness.signedInAt,
        approver.id, request.expectedApprovalId, facts.calculatedPriceMinor,
        R29_ENGINE_ID, binding.mode, quote.currency, quote.amountPerGram, profile?.profileId ?? null, profile?.kind ?? null, profile?.label ?? null,
        rateEntry?.rateEntryId ?? null, rateEntry?.revision ?? null, rateEntry?.base ?? null, rateEntry?.quote ?? null, rateEntry?.rate ?? null,
        rules?.revisionId ?? null, rules?.revision ?? null, storeRules.increment],
    )
    committing = true
    const committed = await client.query('COMMIT')
    if (committed.command !== 'COMMIT') throw new Error('The approval transaction did not commit')
    return { status: 'recorded', approvalId: inserted.rows[0].id }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    const refused = committing ? null : approvalRefusal(error)
    if (refused) return refused
    throw error
  }
}

/** The Manager's engine v2 approval: the approver is the session's user and the session it carries, never the request. */
export function recordApprovalV2(db: ManagerDatabase, user: User, productId: number, request: ApprovalRequestV2): Promise<ApprovalWrite> {
  const sid = sessionIdOf(user)
  if (!sid) return Promise.resolve({ status: 'reauthentication_required' })
  return withOwnConnection(db, (client) => runApprovalSaveV2(client, productId, request, { id: Number(user.id), sid }, { authorize: async (tx) => ownerSessionHold(user, await managerGeneration())(tx) }))
}

// ---- Reading -------------------------------------------------------------------------

function relationId(value: unknown): number | null {
  if (typeof value === 'number') return value
  if (value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'number') return (value as { id: number }).id
  return null
}

type ApprovalDocument = {
  id?: unknown; product?: unknown; draft?: unknown; draftRevision?: unknown; calculationDigest?: unknown; goldQuote?: unknown; quoteKarat?: unknown; quoteRevision?: unknown
  quoteUsdPerGram?: unknown; pricingCurrency?: unknown; netMinor?: unknown; taxMinor?: unknown; grossMinor?: unknown; taxMode?: unknown; taxRatePercent?: unknown; statedJurisdiction?: unknown
  legalTaxRule?: unknown; belowValuationBasis?: unknown; basisAcknowledgement?: unknown; overlapReviewIds?: unknown; sellingStatus?: unknown; sellingPricingMethod?: unknown
  sellingPriceMinor?: unknown; sellingCustomPriceMinor?: unknown; sellingCalculatedPriceMinor?: unknown; sellingCurrency?: unknown; statementVersion?: unknown; statementDigest?: unknown; authSignedInAt?: unknown
  approvedBy?: unknown; createdAt?: unknown; supersedes?: unknown; supersededAt?: unknown
}

/** Maps a Payload document to the record; refuses only what cannot be an approval at all. The screen re-checks the history. */
export function approvalFromDocument(document: ApprovalDocument): CalculatedPriceApprovalRecord {
  const productId = relationId(document.product)
  const draftId = relationId(document.draft)
  const quoteId = relationId(document.goldQuote)
  const karat = karatFromStored(document.quoteKarat)
  const approver = document.approvedBy as { id?: unknown; email?: unknown } | null | undefined
  const selling = readSellingFacts({
    status: document.sellingStatus ?? null, pricingMethod: document.sellingPricingMethod ?? null, priceMinor: document.sellingPriceMinor ?? null,
    customPriceMinor: document.sellingCustomPriceMinor ?? null, calculatedPriceMinor: document.sellingCalculatedPriceMinor ?? null, currency: document.sellingCurrency ?? null,
  })
  const reviews = document.overlapReviewIds
  if (typeof document.id !== 'number' || productId === null || draftId === null || quoteId === null || karat === null || !selling
    || !approver || typeof approver.id !== 'number' || typeof approver.email !== 'string'
    || typeof document.draftRevision !== 'number' || typeof document.calculationDigest !== 'string' || typeof document.quoteRevision !== 'number' || typeof document.quoteUsdPerGram !== 'string'
    || !isStoredMinor(document.netMinor) || !isStoredMinor(document.taxMinor) || !isStoredMinor(document.grossMinor)
    || (document.taxMode !== 'exclusive' && document.taxMode !== 'inclusive') || typeof document.taxRatePercent !== 'string' || typeof document.statedJurisdiction !== 'string'
    || document.legalTaxRule !== 'unsupported' || typeof document.belowValuationBasis !== 'boolean'
    || !Array.isArray(reviews) || !reviews.every((id) => isId(id))
    || typeof document.statementVersion !== 'string' || typeof document.statementDigest !== 'string' || typeof document.authSignedInAt !== 'string' || typeof document.createdAt !== 'string'
    || !(document.supersededAt === null || document.supersededAt === undefined || typeof document.supersededAt === 'string')) {
    throw new Error('Unreadable calculated-price approval')
  }
  return {
    id: document.id, productId, draftId, draftRevision: document.draftRevision, calculationDigest: document.calculationDigest,
    quote: { quoteId, karat, revision: document.quoteRevision, usdPerGram: document.quoteUsdPerGram },
    approved: { netMinor: document.netMinor, taxMinor: document.taxMinor, grossMinor: document.grossMinor },
    tax: { mode: document.taxMode, ratePercent: document.taxRatePercent, statedJurisdiction: document.statedJurisdiction },
    legalTaxRule: 'unsupported', belowValuationBasis: document.belowValuationBasis, basisAcknowledgementId: relationId(document.basisAcknowledgement),
    overlapReviewIds: [...reviews] as number[], selling, statementVersion: document.statementVersion, statementDigest: document.statementDigest,
    authSignedInAt: document.authSignedInAt, approvedBy: { id: approver.id, label: approver.email }, approvedAt: document.createdAt,
    supersedes: relationId(document.supersedes), supersededAt: typeof document.supersededAt === 'string' ? document.supersededAt : null,
  }
}

/**
 * A product's complete approval history, read with the owner's access,
 * unpaginated (a page of it would fail the evaluator's check). The approver
 * label is the account e-mail.
 *
 * Read natively (src/server/modules/calculated-prices/approvals.ts),
 * on the Manager's native database (Payload's pool before, the same login), for the active owner the
 * session authenticated; refused before any statement otherwise, and for a
 * product id that is not a positive int4 (`invalid`). The former Payload read,
 * kept for a while as a test-only reference, is retired.
 */
export async function readCalculatedPriceApprovals(db: ManagerDatabase, user: User, productId: number): Promise<CalculatedPriceApprovalRecord[]> {
  const principal = ownerPrincipalFrom(user)
  if (!principal) throw new NativeOperationError(CALCULATED_PRICE_APPROVAL_HISTORY_OPERATION, 'forbidden')
  return readCalculatedPriceApprovalsNative(db, principal, productId)
}

/**
 * The product's approval history, every engine (src/server/modules/calculated-prices/any-engine.ts),
 * for the active owner the session authenticated. A v1 entry is exactly `readCalculatedPriceApprovals`' record; a v2
 * entry carries `pricingEngine` and its bindings. For the calculated-price screens, which show both engines' records.
 */
export async function readCalculatedPriceApprovalsEveryEngine(db: ManagerDatabase, user: User, productId: number): Promise<CalculatedPriceApprovalEntry[]> {
  const principal = ownerPrincipalFrom(user)
  if (!principal) throw new NativeOperationError(CALCULATED_PRICE_APPROVAL_HISTORY_OPERATION, 'forbidden')
  return readCalculatedPriceApprovalsAnyEngine(db, principal, productId)
}
