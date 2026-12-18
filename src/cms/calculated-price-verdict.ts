import {
  ACTIVATION_AMOUNT_BASIS,
  type ActivationRequest,
} from '../components/manager/calculated-price-activation-contract'
import { SELLING_CURRENCIES, SELLING_METHODS, SELLING_STATUSES, type SellingFacts } from '../components/manager/calculated-price-approval-contract'
import { assessCalculatedPriceReadiness, sellingPriceOf } from '../components/manager/calculated-price-readiness'
import { CALCULATED_DRAFT_ENGINE, MAX_CALCULATED_DRAFT_ID } from '../domain/calculated-price-draft'
import { MAX_GOLD_QUOTE_ID } from '../domain/gold-quote'
import { isPricingEngineAcceptedForNewApprovals } from '../domain/pricing-engine-acceptance'
import { assessAnyEngineReadiness } from '../server/modules/calculated-prices/readiness-v2'
import type { AnyEngineTransactionState } from '../server/modules/calculated-prices/state-v2'
import { productFacts, type CalculatedPriceState, type CalculatedPriceStateAnyEngine, type ProductRow } from './calculated-price-approvals'
import { calculationDigest } from './calculated-price-drafts'

// The pure parts of the activation and the publication check
// (calculated-price-activations.ts), with no Payload or database dependency, so
// the native writer runs exactly the same code on the rows its definer functions
// answer (database/v3/profile/05-010-lifecycle.sql and 11-070-calculated-activation.sql).

// ---- Strict request parser -------------------------------------------------------------

const DIGEST = /^[0-9a-f]{64}$/
const STATEMENT_VERSION = /^[a-z0-9][a-z0-9.-]{0,63}$/
const CANONICAL_MINOR = /^[1-9][0-9]{0,15}$/
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/
const MAX_ID = 2_147_483_647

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

function readFacts(value: unknown): SellingFacts | null {
  if (!exactly(value, ['status', 'pricingMethod', 'priceMinor', 'customPriceMinor', 'calculatedPriceMinor', 'currency'])) return null
  const amount = (each: unknown) => each === null || (typeof each === 'number' && Number.isSafeInteger(each))
  if (!(value.status === null || oneOf(value.status, SELLING_STATUSES)) || !(value.pricingMethod === null || oneOf(value.pricingMethod, SELLING_METHODS))) return null
  if (!amount(value.priceMinor) || !amount(value.customPriceMinor) || !amount(value.calculatedPriceMinor)) return null
  if (!(value.currency === null || oneOf(value.currency, SELLING_CURRENCIES))) return null
  return {
    status: value.status, pricingMethod: value.pricingMethod, priceMinor: value.priceMinor as number | null, customPriceMinor: value.customPriceMinor as number | null,
    calculatedPriceMinor: value.calculatedPriceMinor as number | null, currency: value.currency,
  } as SellingFacts
}

/**
 * Strict transport read of one activation. Exact fields at
 * every level; nothing is defaulted, coerced or trimmed. The amount is a
 * canonical positive integer string within Number.MAX_SAFE_INTEGER; the
 * activator is never in the request.
 */
export function parseActivationRequest(body: unknown): ActivationRequest | null {
  if (!exactly(body, ['approval', 'amount', 'replaced', 'latestVersion', 'statementVersion'])) return null
  const approval = body.approval
  if (!exactly(approval, ['id', 'draftId', 'draftRevision', 'calculationDigest', 'quote']) || !isId(approval.id) || !isId(approval.draftId, MAX_CALCULATED_DRAFT_ID) || !isId(approval.draftRevision)) return null
  if (typeof approval.calculationDigest !== 'string' || !DIGEST.test(approval.calculationDigest)) return null
  const quote = approval.quote
  if (!exactly(quote, ['id', 'revision']) || !isId(quote.id, MAX_GOLD_QUOTE_ID) || !isId(quote.revision)) return null
  const amount = body.amount
  if (!exactly(amount, ['basis', 'minor']) || amount.basis !== ACTIVATION_AMOUNT_BASIS || typeof amount.minor !== 'string' || !CANONICAL_MINOR.test(amount.minor)) return null
  if (BigInt(amount.minor) > BigInt(Number.MAX_SAFE_INTEGER)) return null
  const replaced = readFacts(body.replaced)
  if (!replaced) return null
  const latest = body.latestVersion
  if (!exactly(latest, ['updatedAt']) || typeof latest.updatedAt !== 'string' || !TIMESTAMP.test(latest.updatedAt) || !Number.isFinite(Date.parse(latest.updatedAt))) return null
  if (typeof body.statementVersion !== 'string' || !STATEMENT_VERSION.test(body.statementVersion)) return null
  return {
    approval: { id: approval.id, draftId: approval.draftId, draftRevision: approval.draftRevision, calculationDigest: approval.calculationDigest, quote: { id: quote.id, revision: quote.revision } },
    amount: { basis: ACTIVATION_AMOUNT_BASIS, minor: amount.minor },
    replaced,
    latestVersion: { updatedAt: latest.updatedAt },
    statementVersion: body.statementVersion,
  }
}

// ---- The evaluator's verdict -----------------------------------------------------------

/**
 * The screen's own evaluator on the locked rows, against the main row's facts: null when the approval is
 * "Approuvé", or why not. `state` is readCalculatedPriceState of this transaction (or the same rows a definer answered).
 */
export function approvalVerdictOf(productId: number, product: ProductRow, approvalId: number, storeCurrency: string | null, state: CalculatedPriceState): { readonly reasons: readonly string[] } | null {
  const facts = productFacts(product)
  const readiness = assessCalculatedPriceReadiness({
    productId, drafts: state.drafts, quotes: state.quotes, storeCurrency: storeCurrency ?? '', selling: sellingPriceOf(facts, product.custom_price_reason, product.calculated_activation_id),
    reviews: state.reviews, acknowledgements: state.acknowledgements, approvals: state.approvals, sellingFacts: facts, digest: calculationDigest,
  })
  if (readiness.kind !== 'assessed') return { reasons: ['history'] }
  const approval = readiness.current.approval
  if (approval.live?.id !== approvalId) return { reasons: ['approval_replaced'] }
  // Engine v1 reads the same acceptance constant as engine v2's evaluator. Engine v1 is retired (the constant accepts
  // engine v2 only), so an engine v1 approval is always `engine_changed` (beside any other reason) at activation and
  // publication: no engine v1 row can become the selling price through the application.
  const engineAccepted = isPricingEngineAcceptedForNewApprovals(CALCULATED_DRAFT_ENGINE)
  if (approval.state !== 'approved') return { reasons: engineAccepted ? approval.staleReasons : [...approval.staleReasons, 'engine_changed'] }
  if (!engineAccepted) return { reasons: ['engine_changed'] }
  if (storeCurrency !== 'USD') return { reasons: ['store_currency'] }
  return null
}

// ---- Histories that hold engine v2 records ---------------------------------------------------------------------------

/**
 * The any-engine evaluator's verdict (src/server/modules/calculated-prices/readiness-v2.ts) on one approval of a history
 * that holds an engine v2 record, against the main row's facts: null when it is « Approuvé », or why not. Engine v1's
 * non-USD refusal does not apply: the store currency is judged against the approval's selling currency
 * (`store_currency`), with `rate_changed`, `profile_changed`, `store_rounding_changed` and `engine_changed` (from
 * PRICING_ENGINES_ACCEPTED_FOR_NEW_APPROVALS only) beside the existing reasons. A current v1 draft after a v2 one is
 * `history` (fails closed: only engine v1's evaluator may judge a v1 draft).
 */
export function approvalVerdictOfV2(productId: number, product: ProductRow, approvalId: number, state: AnyEngineTransactionState): { readonly reasons: readonly string[] } | null {
  const facts = productFacts(product)
  const readiness = assessAnyEngineReadiness({
    productId, drafts: state.drafts, reviews: state.reviews, acknowledgements: state.acknowledgements, approvals: state.approvals, reference: state.reference,
    selling: sellingPriceOf(facts, product.custom_price_reason, product.calculated_activation_id), sellingFacts: facts, digest: calculationDigest,
  })
  if (readiness.kind !== 'assessed') return { reasons: ['history'] }
  const approval = readiness.current.approval
  if (approval.live?.id !== approvalId) return { reasons: ['approval_replaced'] }
  if (approval.state !== 'approved') return { reasons: approval.staleReasons }
  return null
}

/** One dispatch point: a v1-only history keeps engine v1's verdict, byte for byte; any v2 record, the above. */
export function approvalVerdictAnyEngine(productId: number, product: ProductRow, approvalId: number, storeCurrency: string | null, state: CalculatedPriceStateAnyEngine): { readonly reasons: readonly string[] } | null {
  return state.engine === 'v1' ? approvalVerdictOf(productId, product, approvalId, storeCurrency, state.state) : approvalVerdictOfV2(productId, product, approvalId, state.state)
}
