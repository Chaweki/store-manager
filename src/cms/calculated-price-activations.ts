import {
  ACTIVATION_AMOUNT_BASIS,
  ACTIVATION_STATEMENT_VERSION,
  activationStatement,
  activationStatementText,
  type ActivationMoved,
  type ActivationRequest,
  type CalculatedPriceActivationRecord,
} from '../components/manager/calculated-price-activation-contract'
import { sameSellingFacts } from '../components/manager/calculated-price-approval-contract'
import { karatFromStored } from '../domain/gold-quote'
import { ownerPrincipalFrom } from '../server/auth/owner-principal'
import { CALCULATED_PRICE_ACTIVATION_HISTORY_OPERATION } from '../server/modules/calculated-prices/activations'
import { isEngineV2Record, readCalculatedPriceActivationsAnyEngine, type CalculatedPriceActivationEntry } from '../server/modules/calculated-prices/any-engine'
import type { Queryable } from '../server/db/queryable'
import { NativeOperationError } from '../server/security/native-error'
import {
  PRODUCT_FACTS_COLUMNS,
  productFacts,
  readCalculatedPriceState,
  readCalculatedPriceStateAnyEngine,
  sessionFreshness,
  sessionIdOf,
  sessionReference,
  type ApprovalSqlClient,
  type ProductRow,
} from './calculated-price-approvals'
import { calculationDigest } from './calculated-price-drafts'
import { approvalVerdictAnyEngine, approvalVerdictOf } from './calculated-price-verdict'
import { holdPricingRowsV2 } from './pricing-row-hold'
import type { User } from './owner-user'

// The owner's activation of an approved calculated price, and the check every
// publication of a calculated price passes.
//
// An activation makes one live, valid approval's gross amount the
// selling price of a new DRAFT product version, and records an immutable
// activation. It never publishes: the price goes on sale only through
// the existing publication, which runs `checkCalculatedPublication` below
// under the same locks, and the database trigger checks again.
//
// Fresh authentication: the approval's authentication freshness rule, unchanged.
// The dialog asks for the password and signs in again; the activation is accepted
// only from a session signed in at most five minutes earlier, used for no
// other activation and for no approval.
//
// The Manager activates only through the native writer (product.activateCalculatedPrice,
// database/v3/profile/11-070-calculated-activation.sql), which runs this
// module's evaluator (calculated-price-verdict.ts) on the rows its definer
// answers. Payload's write path (recordActivation, a Payload transaction with
// the marked draft update of the three calculated fields) is retired, and its
// test-only reference went with the Payload tests. The Products hook's entry
// point and its SQL client over a Payload transaction are removed too;
// `runActivation` and `checkCalculatedPublication` below run on a plain client.
//
// Lock order: advisory lock 207209 first, as every product writer;
// then the product row, the store currency, the quote, the draft, the
// approval's reviews and the approval, FOR SHARE: the order of the draft,
// overlap-review and approval writers. The acknowledgement and activations are
// read without a lock (immutable; no UPDATE grant). Under those locks the service
// re-runs the engine v1 calculation and the digest through the screen's own
// evaluator, and only then inserts. Every refusal rolls back.

// The strict request parser and the evaluator's verdict are pure (calculated-price-verdict.ts), shared with the native
// writer.
export { parseActivationRequest } from './calculated-price-verdict'

// ---- Outcomes ------------------------------------------------------------------------

export type ActivationRefusalReason = string

export type ActivationWrite =
  | { readonly status: 'activated'; readonly activationId: number; readonly amountMinor: number }
  | { readonly status: 'not_found' }
  /** Values the page cannot send: an amount other than the approval's gross. */
  | { readonly status: 'invalid' }
  | { readonly status: ActivationMoved }
  /** The multi-currency definers' three engine v2 answers (`activation-rate-changed`, `-profile-changed`, `-store-rounding-changed`). */
  | { readonly status: 'rate_changed' | 'profile_changed' | 'store_rounding_changed' }
  /** The approval is not "Approuvé" (its stale reasons), or the store or the amount cannot be activated. */
  | { readonly status: 'not_activatable'; readonly reasons: readonly ActivationRefusalReason[] }
  /** The session is not fresh, unknown, already used, or approved. */
  | { readonly status: 'reauthentication_required' }

/** Test seam only: the route never passes it. */
export interface ActivationHooks {
  /** After every row is locked, before the session is checked. */
  readonly afterLocks?: () => Promise<void>
  /** Lock timeout for this transaction; 5 s unless a test needs a shorter one. */
  readonly lockTimeout?: string
  /** The clock of the freshness check; Date.now unless a test moves it. */
  readonly now?: () => number
  /** The activation statement version in force; ACTIVATION_STATEMENT_VERSION unless a test simulates a later one. */
  readonly currentStatementVersion?: string
}

/** What the activation needs from its caller, inside the same transaction. */
export interface ActivationVersionWriter {
  /** The product's latest version's updatedAt, read in this transaction; null when the product is gone. */
  readonly latestVersionUpdatedAt: () => Promise<string | null>
  /** Writes the product's new draft version selecting the calculated price of this activation. */
  readonly writeVersion: (activationId: number, amountMinor: number) => Promise<void>
}

/** The activator: the session's user and the session it activates through. Never the request's. */
export interface Activator {
  readonly id: number
  readonly sid: string
}

// ---- Shared locked reads -------------------------------------------------------------

const MAX_ID = 2_147_483_647
const isId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_ID

type ApprovalBindingRow = {
  product_id: number | null; draft_id: number | null; draft_revision: string; calculation_digest: string; gold_quote_id: number | null; quote_revision: string
  gross_minor: string; net_minor: string; tax_minor: string; overlap_review_ids: unknown; basis_acknowledgement_id: number | null
}

/** Locks, in the writers' order, what an approval binds: its quote, its draft, its reviews, then the approval. "ok", or the first binding that moved. */
async function lockApprovalBinding(client: ApprovalSqlClient, productId: number, approvalId: number, approval: ApprovalBindingRow): Promise<'ok' | ActivationMoved> {
  const quotes = await client.query<{ superseded_at: Date | null }>('SELECT superseded_at FROM gold_quotes WHERE id = $1 FOR SHARE', [approval.gold_quote_id])
  const drafts = await client.query<{ product_id: number | null; superseded_at: Date | null }>('SELECT product_id, superseded_at FROM calculated_price_drafts WHERE id = $1 FOR SHARE', [approval.draft_id])
  const draft = drafts.rows[0]
  if (!draft || draft.product_id !== productId || draft.superseded_at !== null) return 'stale_draft'
  const quote = quotes.rows[0]
  if (!quote || quote.superseded_at !== null) return 'quote_changed'
  const ids = Array.isArray(approval.overlap_review_ids) ? approval.overlap_review_ids : []
  if (!ids.length || !ids.every((id) => isId(id))) return 'reviews_changed'
  const reviews = await client.query<{ id: number; draft_id: number | null; superseded_at: Date | null }>(
    'SELECT id, draft_id, superseded_at FROM calculated_price_overlap_reviews WHERE id = ANY ($1::int[]) ORDER BY id FOR SHARE', [ids])
  if (reviews.rows.length !== ids.length || reviews.rows.some((row) => row.draft_id !== approval.draft_id || row.superseded_at !== null)) return 'reviews_changed'
  // Immutable, and the runtime role has no UPDATE on it: read without a lock.
  const acknowledgement = await client.query<{ id: number }>('SELECT id FROM calculated_price_basis_acknowledgements WHERE draft_id = $1', [approval.draft_id])
  if ((acknowledgement.rows[0]?.id ?? null) !== approval.basis_acknowledgement_id) return 'acknowledgement_changed'
  const live = await client.query<{ superseded_at: Date | null }>('SELECT superseded_at FROM calculated_price_approvals WHERE id = $1 FOR SHARE', [approvalId])
  if (!live.rows[0] || live.rows[0].superseded_at !== null) return 'approval_changed'
  return 'ok'
}

async function approvalBinding(client: ApprovalSqlClient, approvalId: number): Promise<ApprovalBindingRow | null> {
  const result = await client.query<ApprovalBindingRow>(
    `SELECT product_id, draft_id, draft_revision::text AS draft_revision, calculation_digest, gold_quote_id, quote_revision::text AS quote_revision,
       gross_minor, net_minor, tax_minor, overlap_review_ids, basis_acknowledgement_id
     FROM calculated_price_approvals WHERE id = $1`, [approvalId])
  return result.rows[0] ?? null
}

/**
 * An engine v2 approval's reference rows, locked in the multi-currency pricing lock order before its draft, reviews and
 * approval: `djs_r29_pricing_hold` (product FOR SHARE → store currency → store rules → quote → profile → rate). 'v1' for
 * an engine v1 approval (nothing more to lock); 'not_found' when the product is gone.
 *
 * The engine is read first from the approval's legacy quote column, which predates the multi-currency columns: engine
 * v1 holds it, engine v2 never does (the multi-currency CHECK constraints; the multi-currency guards tell the engines
 * apart the same way). A v1 approval so reads no multi-currency column, and the check stays engine v1's on a schema
 * migrated only up to an earlier migration (42703 otherwise).
 */
async function holdApprovalReferenceRows(client: ApprovalSqlClient, productId: number, approvalId: number): Promise<'v1' | 'v2' | 'not_found'> {
  const legacy = (await client.query<{ legacy: boolean }>('SELECT quote_usd_per_gram IS NOT NULL AS legacy FROM calculated_price_approvals WHERE id = $1', [approvalId])).rows[0]
  if (!legacy || legacy.legacy) return 'v1'
  const row = (await client.query<{ pricing_engine: string | null; gold_quote_id: number | null; profile_id: number | null; rate_entry_id: number | null }>(
    'SELECT pricing_engine, gold_quote_id, profile_id, rate_entry_id FROM calculated_price_approvals WHERE id = $1', [approvalId])).rows[0]
  if (!row || row.pricing_engine === null) return 'v1'
  if (row.gold_quote_id === null) return 'not_found'
  return (await holdPricingRowsV2(client, productId, { share: true, quote: row.gold_quote_id, profile: row.profile_id, rate: row.rate_entry_id })) ? 'v2' : 'not_found'
}

/** The evaluator's verdict on one approval, on the locked rows, against the main row's facts: null when it is "Approuvé", or why not. */
async function approvalVerdict(client: ApprovalSqlClient, productId: number, product: ProductRow, approvalId: number, storeCurrency: string | null): Promise<{ readonly reasons: readonly string[] } | null> {
  return approvalVerdictOf(productId, product, approvalId, storeCurrency, await readCalculatedPriceState(client, productId))
}

// ---- The activation ------------------------------------------------------------------

/**
 * One activation, inside a transaction the caller opened and will commit or
 * roll back (a test's own BEGIN):
 * 1. 207209, then the product, the store currency, the approval's quote,
 *    draft and reviews, and the approval, in that order;
 * 2. the latest version is the one the owner saw;
 * 3. the session is one of the activator's, fresh, never used to activate or
 *    to approve;
 * 4. the screen's own evaluator finds the approval "Approuvé" against the
 *    main row's facts (engine and digest reproduced); the amount is its gross;
 *    the replaced facts are the main row's; the statement version in force;
 * 5. insert the activation (the guard checks again), then write the draft
 *    version through `writer`.
 * Returns the outcome; a refusal has written nothing yet (the caller rolls
 * back). Throws on any other error.
 */
export async function runActivation(client: ApprovalSqlClient, productId: number, request: ActivationRequest, activator: Activator, writer: ActivationVersionWriter, hooks: ActivationHooks = {}): Promise<ActivationWrite> {
  if (!Number.isSafeInteger(activator.id) || activator.id <= 0 || sessionIdOf({ _sid: activator.sid }) === null) throw new Error('A calculated-price activation needs an activator and their session')
  if (!Number.isSafeInteger(productId) || productId <= 0) throw new Error('An activation needs a product')
  await client.query("SELECT set_config('lock_timeout', $1, true)", [hooks.lockTimeout ?? '5s'])
  // 1. Locks, in order.
  await client.query('SELECT pg_advisory_xact_lock(207209)')
  const product = (await client.query<ProductRow>(`SELECT ${PRODUCT_FACTS_COLUMNS} FROM jewelry_products WHERE id = $1 FOR SHARE`, [productId])).rows[0]
  if (!product) return { status: 'not_found' }
  const storeCurrency = (await client.query<{ currency: string }>('SELECT currency::text AS currency FROM store_currency WHERE id = 1 FOR SHARE')).rows[0]?.currency ?? null
  const approval = await approvalBinding(client, request.approval.id)
  const asked = request.approval
  if (!approval || approval.product_id !== productId || approval.draft_id !== asked.draftId || Number(approval.draft_revision) !== asked.draftRevision
    || approval.calculation_digest !== asked.calculationDigest || approval.gold_quote_id !== asked.quote.id || Number(approval.quote_revision) !== asked.quote.revision) {
    return { status: 'approval_changed' }
  }
  const locked = await lockApprovalBinding(client, productId, asked.id, approval)
  if (locked !== 'ok') return { status: locked }
  await hooks.afterLocks?.()

  // 2. The version the owner saw.
  const latest = await writer.latestVersionUpdatedAt()
  if (latest === null || Date.parse(latest) !== Date.parse(request.latestVersion.updatedAt)) return { status: 'product_changed' }

  // 3. The session: one of the activator's, fresh, never used to activate or to approve.
  const sessions = await client.query<{ created_at: Date | null; expires_at: Date | null }>('SELECT created_at, expires_at FROM users_sessions WHERE _parent_id = $1 AND id = $2', [activator.id, activator.sid])
  const freshness = sessionFreshness(sessions.rows[0] ? { createdAt: sessions.rows[0].created_at, expiresAt: sessions.rows[0].expires_at } : null, (hooks.now ?? Date.now)())
  if (!freshness.fresh) return { status: 'reauthentication_required' }
  const reference = sessionReference(activator.sid)
  const used = await client.query('SELECT 1 FROM calculated_price_activations WHERE auth_session_ref = $1 UNION ALL SELECT 1 FROM calculated_price_approvals WHERE auth_session_ref = $1', [reference])
  if (used.rowCount) return { status: 'reauthentication_required' }

  // 4. The screen's own evaluator on the locked rows, then the amount, the statement and the replaced price.
  const verdict = await approvalVerdict(client, productId, product, asked.id, storeCurrency)
  if (verdict) return verdict.reasons.includes('approval_replaced') ? { status: 'approval_changed' } : { status: 'not_activatable', reasons: verdict.reasons }
  if (request.amount.minor !== approval.gross_minor) return { status: 'invalid' }
  if (BigInt(approval.gross_minor) > BigInt(Number.MAX_SAFE_INTEGER) || BigInt(approval.gross_minor) < 1n) return { status: 'not_activatable', reasons: ['amount'] }
  if (request.statementVersion !== (hooks.currentStatementVersion ?? ACTIVATION_STATEMENT_VERSION)) return { status: 'statement_changed' }
  const facts = productFacts(product)
  if (!facts || !sameSellingFacts(facts, request.replaced)) return { status: 'selling_price_changed' }

  // 5. The record, then the draft version that names it.
  const karat = karatFromStored((await client.query<{ karat: string }>('SELECT karat::text AS karat FROM gold_quotes WHERE id = $1', [approval.gold_quote_id])).rows[0]?.karat)
  if (karat === null) return { status: 'quote_changed' }
  const statement = activationStatementText(activationStatement({
    approvalId: asked.id, grossMinor: approval.gross_minor, netMinor: approval.net_minor, taxMinor: approval.tax_minor, draftRevision: asked.draftRevision,
    calculationDigest: approval.calculation_digest, quoteId: asked.quote.id, karat, selling: facts,
  }))
  const amountMinor = Number(approval.gross_minor)
  const inserted = await client.query<{ id: number }>(
    `INSERT INTO calculated_price_activations (product_id, approval_id, amount_basis, amount_minor, pricing_currency, statement_version, statement_digest, auth_session_ref, auth_signed_in_at, activated_by_id)
     VALUES ($1, $2, $3, $4, 'USD', $5, $6, $7, $8, $9) RETURNING id`,
    [productId, asked.id, ACTIVATION_AMOUNT_BASIS, amountMinor, request.statementVersion, calculationDigest(statement), reference, freshness.signedInAt, activator.id],
  )
  const activationId = inserted.rows[0].id
  await writer.writeVersion(activationId, amountMinor)
  return { status: 'activated', activationId, amountMinor }
}

const noStore = { 'Cache-Control': 'no-store' }

/** The route's answer for each outcome: static texts, no-store, nothing submitted echoed. */
export function activationResponse(write: ActivationWrite): Response {
  switch (write.status) {
    case 'activated': return Response.json({ status: 'activated', activationId: write.activationId }, { status: 200, headers: noStore })
    case 'not_found': return Response.json({ error: 'Product not found' }, { status: 404, headers: noStore })
    case 'invalid': return Response.json({ error: 'Invalid activation', status: 'invalid' }, { status: 400, headers: noStore })
    case 'reauthentication_required': return Response.json({ status: 'reauthentication_required' }, { status: 403, headers: noStore })
    case 'not_activatable': return Response.json({ status: 'not_activatable', reasons: write.reasons }, { status: 422, headers: noStore })
    default: return Response.json({ status: write.status }, { status: 409, headers: noStore })
  }
}

// ---- The publication check -----------------------------------------------------------

/** What the version being published says about its calculated price. */
export interface PublishedCalculatedPrice {
  readonly activationId: number | null
  readonly amountMinor: unknown
}

/**
 * Inside the publication's transaction, after the hook's 207209: null when
 * this publication may put the version's calculated price on sale, or why
 * not. A content re-publication while the main row already sells this same
 * activation is not a new price on sale and passes. Otherwise the
 * activation must be this product's, with this amount, and its approval
 * "Approuvé" on every binding at this moment, against the main row being
 * replaced: the same locks and the same evaluator as the activation.
 */
export async function checkCalculatedPublication(client: ApprovalSqlClient, productId: number, version: PublishedCalculatedPrice): Promise<{ readonly reasons: readonly string[] } | null> {
  const product = (await client.query<ProductRow>(`SELECT ${PRODUCT_FACTS_COLUMNS} FROM jewelry_products WHERE id = $1 FOR SHARE`, [productId])).rows[0]
  if (!product) return { reasons: ['not_found'] }
  const amount = typeof version.amountMinor === 'number' && Number.isSafeInteger(version.amountMinor) && version.amountMinor > 0 ? version.amountMinor : null
  if (version.activationId === null || amount === null) return { reasons: ['activation'] }
  if (product.status === 'published' && product.pricing_method === 'calculated' && product.calculated_activation_id === version.activationId && product.calculated_price_minor === String(amount)) return null
  const activation = (await client.query<{ product_id: number | null; approval_id: number | null; amount_minor: string }>(
    'SELECT product_id, approval_id, amount_minor::text AS amount_minor FROM calculated_price_activations WHERE id = $1', [version.activationId])).rows[0]
  if (!activation || activation.product_id !== productId || activation.approval_id === null || activation.amount_minor !== String(amount)) return { reasons: ['activation'] }
  const storeCurrency = (await client.query<{ currency: string }>('SELECT currency::text AS currency FROM store_currency WHERE id = 1 FOR SHARE')).rows[0]?.currency ?? null
  const approval = await approvalBinding(client, activation.approval_id)
  if (!approval || approval.product_id !== productId) return { reasons: ['approval_replaced'] }
  // An engine v2 approval's store rules, quote, profile and rate are locked first, in the pricing lock order; a v1 one,
  // nothing more.
  const engine = await holdApprovalReferenceRows(client, productId, activation.approval_id)
  if (engine === 'not_found') return { reasons: ['not_found'] }
  const locked = await lockApprovalBinding(client, productId, activation.approval_id, approval)
  if (locked !== 'ok') return { reasons: [locked] }
  if (approval.gross_minor !== String(amount)) return { reasons: ['activation'] }
  if (engine === 'v1') return approvalVerdict(client, productId, product, activation.approval_id, storeCurrency)
  // The any-engine evaluator: engine v1's reasons and `rate_changed`, `profile_changed`, `store_rounding_changed`, `engine_changed`.
  return approvalVerdictAnyEngine(productId, product, activation.approval_id, storeCurrency, await readCalculatedPriceStateAnyEngine(client, productId))
}

/**
 * A product's complete activation history, read with the owner's access, unpaginated. The activator label is the
 * account e-mail.
 *
 * Read natively (src/server/modules/calculated-prices/activations.ts), on the Manager's native database (Payload's
 * pool before, the same login), for the active owner the session authenticated; refused before any statement
 * otherwise, and for a product id that is not a positive int4 (`invalid`). It replaced the former Payload read, whose
 * test-only copy went with the Payload tests.
 */
export async function readCalculatedPriceActivations(db: Queryable, user: User, productId: number): Promise<CalculatedPriceActivationRecord[]> {
  // Read every engine, so that an engine v2 activation (an amount in its selling currency's minor
  // units) is never shown as engine v1's USD record: a history holding one is `unreadable` to this engine v1 consumer.
  // A v1-only history returns exactly engine v1's records (the v1 rows go through engine v1's own parser).
  const records = await readCalculatedPriceActivationsEveryEngine(db, user, productId)
  if (records.some((record) => isEngineV2Record(record))) throw new NativeOperationError(CALCULATED_PRICE_ACTIVATION_HISTORY_OPERATION, 'unreadable')
  return records as CalculatedPriceActivationRecord[]
}

/** The product's activation history, every engine; a v2 entry carries `pricingEngine` and `pricingCurrency`. */
export async function readCalculatedPriceActivationsEveryEngine(db: Queryable, user: User, productId: number): Promise<CalculatedPriceActivationEntry[]> {
  const principal = ownerPrincipalFrom(user)
  if (!principal) throw new NativeOperationError(CALCULATED_PRICE_ACTIVATION_HISTORY_OPERATION, 'forbidden')
  return readCalculatedPriceActivationsAnyEngine(db, principal, productId)
}
