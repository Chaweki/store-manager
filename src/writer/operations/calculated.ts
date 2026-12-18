// The writer's side of the calculated price, on the definer functions of 010
// (lifecycle) and 070 (calculated activation): database/v3/profile/05-010-lifecycle.sql
// and 11-070-calculated-activation.sql. Local/test and native hosted mode, like the rest of src/writer.
//
// The one check the database cannot run is the screen's own evaluator (the
// calculated-pricing engine and the digest reproduced, calculated-price-readiness.ts). The
// writer runs exactly the code Payload's path ran (calculated-price-verdict.ts)
// on the rows a read-only definer answers under the publication's or the
// activation's own locks, in the same transaction, then calls the writing
// definer with what it found:
// - `confirmedActivation`: before a publication or a restore that may put a
//   calculated price on sale, djs_product_calculated_state; the answer
//   is the activation the evaluator found "Approuvé", or null. The publication
//   decides, in the hook's order (a null where the check is needed refuses
//   'product-calculated-price-refused');
// - `product.activateCalculatedPrice`: djs_product_activation_state, then
//   runActivation's step 4 (the evaluator, the amount, the statement version in
//   force, the replaced selling facts) and step 5's karat and statement, then
//   djs_product_activate_calculated_price with the statement's sha256.
//
// Wire body of product.activateCalculatedPrice (besides the envelope):
// productId, expectedRevision, activation (the route's ActivationRequest,
// calculated-price-activation-contract.ts, parsed strictly). The answer:
// { productId, activationId, amountMinor, revision, updatedAt, replayed }.
// Refusals are 409 'activation-*' reasons; 'activation-not-activatable'
// carries the evaluator's reasons as `details`.
//
// Engine v2: the definers answer the rows of engine v1's columns only; an engine v2 draft is the one row with no USD
// amount (`quote_usd_per_gram` NULL). When the answered rows hold one, the writer reads the histories every engine and
// the reference state on its own transaction (state-v2.ts: plain SELECTs, under the locks the state definer took; the
// pricing guards of profile file 19 judge again at the insert) and runs the any-engine evaluator (approvalVerdictOfV2):
// engine v1's reasons plus `rate_changed`, `profile_changed`, `store_rounding_changed` and `engine_changed` (the
// evaluator's constant only). A v2 approval's activation statement is `calculated-activation-v2`; a v1 approval's stays
// `calculated-activation-v1`. A v1-only history takes exactly the path above, unchanged.
import { ACTIVATION_STATEMENT_VERSION, activationStatement, activationStatementText, type ActivationRequest } from '../../components/manager/calculated-price-activation-contract'
import { ACTIVATION_STATEMENT_VERSION_V2, activationStatementTextV2, activationStatementV2 } from '../../components/manager/calculated-price-activation-contract-v2'
import { sameSellingFacts } from '../../components/manager/calculated-price-approval-contract'
import { karatFromStored } from '../../domain/gold-quote'
import { calculatedPriceStateOf, productFacts, type CalculatedPriceRows, type CalculatedPriceState, type ProductRow } from '../../cms/calculated-price-approvals'
import { calculationDigest } from '../../cms/calculated-price-drafts'
import { approvalVerdictOf, approvalVerdictOfV2, parseActivationRequest } from '../../cms/calculated-price-verdict'
import { isEngineV2Record } from '../../server/modules/calculated-prices/any-engine'
import { readAnyEngineTransactionState, type AnyEngineTransactionState } from '../../server/modules/calculated-prices/state-v2'
import { isoOf, WriterContractError, WriterRefusal, type GrantBinding, type ProductOperation, type WriterRow, type WriterSession, type WriterTransaction } from '../product-operations'

const MAX_ROW_ID = 2_147_483_647
const REVISION = /^[0-9a-f]{32}\.[1-9][0-9]{0,18}$/
/** to_jsonb's timestamptz: ISO 8601 with the session's offset. */
const JSON_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::\d{2})?)$/

const isRowId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_ROW_ID
const isPlain = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** `regprocedure` text of each definer function. */
export const CALCULATED_FUNCTIONS = Object.freeze({
  state: 'public.djs_product_calculated_state(integer,text,uuid,integer,text,integer)',
  activationState: 'public.djs_product_activation_state(integer,text,uuid,integer,text,integer,integer,integer,text,integer,integer,text)',
  activate: 'public.djs_product_activate_calculated_price(integer,text,uuid,integer,text,integer,integer,integer,text,integer,integer,text,text,text,numeric,numeric,numeric,text,text,text,text)',
})

/** The statements, every argument cast to the checked signature. */
export const CALCULATED_SQL = Object.freeze({
  state: 'SELECT public.djs_product_calculated_state($1::integer, $2::text, $3::uuid, $4::integer, $5::text, $6::integer) AS state',
  activationState: 'SELECT public.djs_product_activation_state($1::integer, $2::text, $3::uuid, $4::integer, $5::text, $6::integer, $7::integer, $8::integer, $9::text, $10::integer, $11::integer, $12::text) AS state',
  activate: `SELECT replayed, activation_id, revision, updated_at FROM public.djs_product_activate_calculated_price($1::integer, $2::text, $3::uuid, $4::integer, $5::text,
    $6::integer, $7::integer, $8::integer, $9::text, $10::integer, $11::integer, $12::text, $13::text, $14::text, $15::numeric, $16::numeric, $17::numeric, $18::text,
    $19::text, $20::text, $21::text)`,
})

// ---- The evaluator's input, as a definer answers it ------------------------------------

const TIMESTAMP_COLUMNS: { readonly [K in keyof CalculatedPriceRows]: readonly string[] } = {
  drafts: ['superseded_at', 'created_at'],
  quotes: ['created_at', 'superseded_at'],
  reviews: ['superseded_at', 'created_at'],
  acknowledgements: ['created_at'],
  approvals: ['auth_signed_in_at', 'superseded_at', 'created_at'],
}

/** One table's rows: plain objects, their timestamps read back as dates (pg's own reading); anything else is a contract breach. */
function rowsOf(value: unknown, timestamps: readonly string[]): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new WriterContractError()
  return value.map((row: unknown) => {
    if (!isPlain(row)) throw new WriterContractError()
    const copy: Record<string, unknown> = { ...row }
    for (const key of timestamps) {
      const stamp = copy[key]
      if (stamp === null || stamp === undefined) { copy[key] = null; continue }
      if (typeof stamp !== 'string' || !JSON_TIMESTAMP.test(stamp)) throw new WriterContractError()
      const date = new Date(stamp)
      if (!Number.isFinite(date.getTime())) throw new WriterContractError()
      copy[key] = date
    }
    return copy
  })
}

/** The rows of djs_editor_lifecycle_calculated_rows, mapped by the evaluator's own record mappers. */
export function calculatedStateOf(value: unknown): CalculatedPriceState {
  if (!isPlain(value)) throw new WriterContractError()
  const rows = Object.fromEntries((Object.keys(TIMESTAMP_COLUMNS) as (keyof CalculatedPriceRows)[]).map((table) => [table, rowsOf(value[table], TIMESTAMP_COLUMNS[table])]))
  try {
    return calculatedPriceStateOf(rows as unknown as CalculatedPriceRows)
  } catch {
    throw new WriterContractError()
  }
}

const textOrNull = (value: unknown): value is string | null => value === null || typeof value === 'string'

/** The main row's selling-price columns (PRODUCT_FACTS_COLUMNS), as djs_editor_lifecycle_product_facts answers them. */
export function productRowOf(value: unknown): ProductRow {
  if (!isPlain(value)) throw new WriterContractError()
  const { status, pricing_method, price_minor, custom_price_minor, custom_price_reason, calculated_price_minor, calculated_activation_id, currency } = value
  if (!textOrNull(status) || !textOrNull(pricing_method) || !textOrNull(price_minor) || !textOrNull(custom_price_minor) || !textOrNull(custom_price_reason)
    || !textOrNull(calculated_price_minor) || !(calculated_activation_id === null || isRowId(calculated_activation_id)) || !textOrNull(currency)) throw new WriterContractError()
  return { status, pricing_method, price_minor, custom_price_minor, custom_price_reason, calculated_price_minor, calculated_activation_id, currency }
}

// ---- The confirmation a publication or a restore passes ------------------------------

/**
 * djs_product_calculated_state, then the evaluator: the activation the evaluator found "Approuvé" for the version that
 * would go on sale (the merge base; or `versionId`, a restored version), or null (no verdict needed, or not approved).
 */
export async function confirmedActivation(tx: WriterTransaction, session: WriterSession, operationId: string, productId: number, expectedRevision: string, versionId: number | null): Promise<number | null> {
  const { rows } = await tx.query(CALCULATED_SQL.state, [session.ownerId, session.sessionId, operationId, productId, expectedRevision, versionId])
  if (rows.length !== 1 || !Object.prototype.hasOwnProperty.call(rows[0], 'state')) throw new WriterContractError()
  const answer = rows[0].state
  if (answer === null) return null
  if (!isPlain(answer) || answer.productId !== productId || !isRowId(answer.activationId) || !isRowId(answer.approvalId) || !textOrNull(answer.storeCurrency)) throw new WriterContractError()
  const verdict = holdsEngineV2Rows(answer.rows)
    ? approvalVerdictOfV2(productId, productRowOf(answer.product), answer.approvalId, await readAnyEngineTransactionState(tx, productId))
    : approvalVerdictOf(productId, productRowOf(answer.product), answer.approvalId, answer.storeCurrency, calculatedStateOf(answer.rows))
  return verdict === null ? answer.activationId : null
}

/** True when a definer's answered rows hold an engine v2 draft: the only draft row without a USD amount. */
export function holdsEngineV2Rows(rows: unknown): boolean {
  return isPlain(rows) && Array.isArray(rows.drafts) && rows.drafts.some((row: unknown) => isPlain(row) && row.quote_usd_per_gram === null)
}

// ---- product.activateCalculatedPrice --------------------------------------------------

/**
 * DJ006 reasons of the activation (070-calculated-activation.sql, as 080-r29-multi-currency.sql replaced it) and of the
 * writer's own step 4 checks. 080 maps the three activation guards of engine v2 to `activation-rate-changed`,
 * `-profile-changed` and `-store-rounding-changed`; nothing answers an engine change (`engine_changed` comes from the
 * evaluator's constant only, inside `activation-not-activatable`).
 */
export const ACTIVATION_REASONS = Object.freeze([
  'activation-approval-changed', 'activation-stale-draft', 'activation-quote-changed', 'activation-reviews-changed', 'activation-acknowledgement-changed',
  'activation-product-changed', 'activation-selling-price-changed', 'activation-statement-changed', 'activation-reauthentication-required', 'activation-invalid',
  'activation-amount', 'activation-store-currency', 'activation-product-rule', 'activation-not-activatable',
  'activation-rate-changed', 'activation-profile-changed', 'activation-store-rounding-changed',
])

export type ActivationArgs = { readonly productId: number; readonly expectedRevision: string; readonly activation: ActivationRequest }

/** Strict parse: the product id, its revision token, and the route's activation request; null is a 400. */
export function parseActivation(body: WriterRow): ActivationArgs | null {
  const { productId, expectedRevision } = body
  if (!isRowId(productId) || typeof expectedRevision !== 'string' || !REVISION.test(expectedRevision)) return null
  const activation = parseActivationRequest(body.activation)
  if (!activation) return null
  return Object.freeze({ productId, expectedRevision, activation })
}

type ActivationState = { readonly product: ProductRow; readonly storeCurrency: string | null; readonly gross: string; readonly net: string; readonly tax: string; readonly karat: string | null; readonly state: CalculatedPriceState }

function activationStateOf(value: unknown, productId: number, approvalId: number): ActivationState {
  if (!isPlain(value) || value.productId !== productId || value.approvalId !== approvalId || !textOrNull(value.storeCurrency) || !textOrNull(value.karat) || !isPlain(value.approval)) throw new WriterContractError()
  const { gross_minor: gross, net_minor: net, tax_minor: tax } = value.approval
  if (typeof gross !== 'string' || typeof net !== 'string' || typeof tax !== 'string') throw new WriterContractError()
  return { product: productRowOf(value.product), storeCurrency: value.storeCurrency, gross, net, tax, karat: value.karat, state: calculatedStateOf(value.rows) }
}

/**
 * runActivation's step 4, then step 5's statement, on the state pass's answer (the rows are locked): the evaluator's
 * verdict, the amount (the approval's gross, activatable), the statement version in force, the replaced selling facts,
 * the quote's karat. Returns the sha256 of the activation statement; throws the refusal, in runActivation's order.
 */
export function activationStatementDigest(productId: number, request: ActivationRequest, state: ActivationState): string {
  const asked = request.approval
  const verdict = approvalVerdictOf(productId, state.product, asked.id, state.storeCurrency, state.state)
  if (verdict) throw verdict.reasons.includes('approval_replaced') ? new WriterRefusal('activation-approval-changed') : new WriterRefusal('activation-not-activatable', verdict.reasons)
  if (request.amount.minor !== state.gross) throw new WriterRefusal('activation-invalid')
  if (!/^-?\d+$/.test(state.gross)) throw new WriterContractError()
  if (BigInt(state.gross) > BigInt(Number.MAX_SAFE_INTEGER) || BigInt(state.gross) < 1n) throw new WriterRefusal('activation-amount')
  if (request.statementVersion !== ACTIVATION_STATEMENT_VERSION) throw new WriterRefusal('activation-statement-changed')
  const facts = productFacts(state.product)
  if (!facts || !sameSellingFacts(facts, request.replaced)) throw new WriterRefusal('activation-selling-price-changed')
  const karat = karatFromStored(state.karat ?? undefined)
  if (karat === null) throw new WriterRefusal('activation-quote-changed')
  const statement = activationStatementText(activationStatement({
    approvalId: asked.id, grossMinor: state.gross, netMinor: state.net, taxMinor: state.tax, draftRevision: asked.draftRevision,
    calculationDigest: asked.calculationDigest, quoteId: asked.quote.id, karat, selling: facts,
  }))
  return calculationDigest(statement)
}

/** The state pass's answer without its rows (engine v2: the writer reads them every engine itself). */
type ActivationHead = { readonly product: ProductRow; readonly gross: string; readonly net: string; readonly tax: string }

function activationHeadOf(value: unknown, productId: number, approvalId: number): ActivationHead {
  if (!isPlain(value) || value.productId !== productId || value.approvalId !== approvalId || !textOrNull(value.storeCurrency) || !textOrNull(value.karat) || !isPlain(value.approval)) throw new WriterContractError()
  const { gross_minor: gross, net_minor: net, tax_minor: tax } = value.approval
  if (typeof gross !== 'string' || typeof net !== 'string' || typeof tax !== 'string') throw new WriterContractError()
  return { product: productRowOf(value.product), gross, net, tax }
}

/**
 * runActivation's step 4 and step 5's statement for an engine v2 approval, on the any-engine state read in this
 * transaction: the any-engine evaluator's verdict, the amount, statement `calculated-activation-v2` in force, the replaced
 * selling facts, then the SHA-256 of the v2 statement (the approval's selling currency, amounts, quote and rate entry).
 * Throws the refusal, in engine v1's order.
 */
export function activationStatementDigestV2(productId: number, request: ActivationRequest, head: ActivationHead, state: AnyEngineTransactionState): string {
  const asked = request.approval
  const verdict = approvalVerdictOfV2(productId, head.product, asked.id, state)
  if (verdict) throw verdict.reasons.includes('approval_replaced') ? new WriterRefusal('activation-approval-changed') : new WriterRefusal('activation-not-activatable', verdict.reasons)
  if (request.amount.minor !== head.gross) throw new WriterRefusal('activation-invalid')
  if (!/^-?\d+$/.test(head.gross)) throw new WriterContractError()
  if (BigInt(head.gross) > BigInt(Number.MAX_SAFE_INTEGER) || BigInt(head.gross) < 1n) throw new WriterRefusal('activation-amount')
  const approval = state.approvals.find((each) => each.id === asked.id)
  // The verdict found it live and « Approuvé »: an engine v2 record whose amounts the definer answered.
  if (!approval || !isEngineV2Record(approval) || approval.approved.grossMinor !== head.gross || approval.approved.netMinor !== head.net || approval.approved.taxMinor !== head.tax) throw new WriterContractError()
  if (request.statementVersion !== ACTIVATION_STATEMENT_VERSION_V2) throw new WriterRefusal('activation-statement-changed')
  const facts = productFacts(head.product)
  if (!facts || !sameSellingFacts(facts, request.replaced)) throw new WriterRefusal('activation-selling-price-changed')
  const statement = activationStatementTextV2(activationStatementV2({
    approvalId: asked.id, sellingCurrency: approval.sellingCurrency, grossMinor: head.gross, netMinor: head.net, taxMinor: head.tax, draftRevision: asked.draftRevision,
    calculationDigest: asked.calculationDigest, bindings: { quote: approval.bindings.quote, rateEntry: approval.bindings.rateEntry }, selling: facts,
  }))
  return calculationDigest(statement)
}

/** The statement digest of the state pass's answer: engine v2 rows take the v2 path, every other answer engine v1's, unchanged. */
async function activationDigestOf(tx: WriterTransaction, productId: number, request: ActivationRequest, value: unknown): Promise<string> {
  if (isPlain(value) && holdsEngineV2Rows(value.rows)) {
    const head = activationHeadOf(value, productId, request.approval.id)
    return activationStatementDigestV2(productId, request, head, await readAnyEngineTransactionState(tx, productId))
  }
  return activationStatementDigest(productId, request, activationStateOf(value, productId, request.approval.id))
}

/** The latest version's updatedAt as the database compares it: Payload's millisecond precision (Date.parse). */
const latestOf = (request: ActivationRequest): string => new Date(Date.parse(request.latestVersion.updatedAt)).toISOString()

/**
 * The activation binds the product, its revision and every field it reads, as
 * djs_product_activate_calculated_price's canonical request (070): the same values and casts, the same shape. The
 * statement digest is the writer's own evaluation and is not part of the request.
 */
/**
 * The activation's canonical request over its 15 values, in CALCULATED_SQL.activate's order: approval, draft, draft
 * revision, calculation digest, quote, quote revision, amount, the six replaced facts, latest version, statement version.
 */
export const ACTIVATION_REQUEST_SQL = `pg_catalog.jsonb_build_object(
      'approval', pg_catalog.jsonb_build_object('id', $1::integer, 'draftId', $2::integer, 'draftRevision', $3::integer, 'calculationDigest', $4::text,
        'quote', pg_catalog.jsonb_build_object('id', $5::integer, 'revision', $6::integer)),
      'amount', pg_catalog.jsonb_build_object('basis', 'gross', 'minor', $7::text),
      'replaced', pg_catalog.jsonb_build_object('status', $8::text, 'pricingMethod', $9::text, 'priceMinor', $10::numeric,
        'customPriceMinor', $11::numeric, 'calculatedPriceMinor', $12::numeric, 'currency', $13::text),
      'latestVersion', pg_catalog.jsonb_build_object('updatedAt', $14::text), 'statementVersion', $15::text)`

export function activationGrant(args: ActivationArgs): GrantBinding {
  const request = args.activation
  const asked = request.approval
  const replaced = request.replaced
  return {
    target: args.productId,
    expectedRevision: args.expectedRevision,
    requestSql: ACTIVATION_REQUEST_SQL,
    requestValues: [asked.id, asked.draftId, asked.draftRevision, asked.calculationDigest, asked.quote.id, asked.quote.revision, request.amount.minor,
      replaced.status, replaced.pricingMethod, replaced.priceMinor, replaced.customPriceMinor, replaced.calculatedPriceMinor, replaced.currency,
      latestOf(request), request.statementVersion],
  }
}

export const PRODUCT_ACTIVATE_CALCULATED_PRICE: ProductOperation<ActivationArgs> = Object.freeze({
  name: 'product.activateCalculatedPrice',
  fields: ['productId', 'expectedRevision', 'activation'],
  functions: [CALCULATED_FUNCTIONS.activationState, CALCULATED_FUNCTIONS.activate],
  reasons: ACTIVATION_REASONS,
  parse: parseActivation,
  grant: activationGrant,
  async execute(tx, session, operationId, args) {
    const request = args.activation
    const asked = request.approval
    // The owner saw this updatedAt; the database compares it at Payload's millisecond precision (Date.parse).
    const latest = latestOf(request)
    const head = [session.ownerId, session.sessionId, operationId, args.productId, args.expectedRevision, asked.id, asked.draftId, asked.draftRevision,
      asked.calculationDigest, asked.quote.id, asked.quote.revision]
    const { rows: states } = await tx.query(CALCULATED_SQL.activationState, [...head, latest])
    if (states.length !== 1 || !Object.prototype.hasOwnProperty.call(states[0], 'state')) throw new WriterContractError()
    // No state: the activation refuses (or replays) before the evaluator, in this transaction; it never writes without a digest.
    const digest = states[0].state === null ? null : await activationDigestOf(tx, args.productId, request, states[0].state)
    const replaced = request.replaced
    const { rows } = await tx.query(CALCULATED_SQL.activate, [...head, request.amount.minor, replaced.status, replaced.pricingMethod, replaced.priceMinor,
      replaced.customPriceMinor, replaced.calculatedPriceMinor, replaced.currency, latest, request.statementVersion, digest])
    const row = rows[0]
    if (rows.length !== 1 || typeof row.replayed !== 'boolean' || !isRowId(row.activation_id) || typeof row.revision !== 'string' || !REVISION.test(row.revision)
      || !(row.updated_at instanceof Date)) throw new WriterContractError()
    return { productId: args.productId, activationId: row.activation_id, amountMinor: Number(request.amount.minor), revision: row.revision, updatedAt: isoOf(row.updated_at), replayed: row.replayed }
  },
})
