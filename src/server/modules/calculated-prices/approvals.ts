// Native read of one product's calculated-price approvals, without Payload.
//
// Serves `readCalculatedPriceApprovals` (src/cms/calculated-price-approvals.ts).
// That reader went through Payload's Local API before; its former body, kept as
// a test-only reference, has since been retired.
//
// Behaviour preserved from the Payload read:
// - owner only (the collection's `read: isOwner`);
// - every approval of the product, unpaginated, ordered by id;
// - the approver label is the account e-mail;
// - the selling facts are the raw stored values, nulls included;
// - the history is returned complete or not at all.
//
// Differences, all in the direction of less exposure or stricter checking:
// - one SELECT statement, so the approvals and their authors come from one
//   snapshot; only users.id and users.email are read;
// - `auth_session_ref` (the SHA-256 of the approving session's id) is never
//   selected; Payload loads it with the whole row although no record exposes
//   it. `pricing_currency` and `updated_at` are not read either;
// - `draft_revision`, `quote_revision` and the three `selling_*_minor` columns
//   are `numeric`: they are selected as text and read exactly. The three
//   selling amounts have no upper bound in the database; a value beyond the
//   safe integer range refuses the history instead of being rounded by a
//   float conversion (the Payload mapper refuses it too, after rounding);
// - each column must be in its stored form (the table's CHECK constraint and
//   insert guard already guarantee it): canonical cents, the canonical tax
//   rate, the jurisdiction format, digests, a statement version, the selling
//   vocabularies, review ids within int4 and at least one of them;
// - an invalid product id sends no statement (see shared.ts);
// - failures are NativeOperationError values with a fixed message.
//
// Relationships between columns (gross = net + tax, an acknowledgement exactly
// when below the basis) stay with the readiness evaluator, as today.

import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { NativeOperationError } from '../../security/native-error'
import type { CalculatedPriceApprovalRecord, SellingFacts } from '../../../components/manager/calculated-price-approval-contract'
import { isStoredMinor } from '../../../domain/calculated-price-draft'
import type { TaxMode } from '../../../domain/calculated-pricing'
import {
  authorOf, isDigest, isId, isNullableId, isNullableUtcInstant, isStatementVersion, isUtcInstant, quoteBindingOf, readProductHistory, revisionOf, wholeNumber,
  type Row,
} from './shared'

export const CALCULATED_PRICE_APPROVAL_HISTORY_OPERATION = 'calculated-prices.approvals'

// Private copies of the contract's vocabulary (src/components/manager/calculated-price-approval-contract.ts):
// this module takes only types from there. The unit test pins each copy to the contract's constant, and the
// table's CHECK constraint holds the same lists (migration 20261106_193035_v209_calculated_price_activation).
export const STORED_SELLING_STATUSES: readonly NonNullable<SellingFacts['status']>[] = Object.freeze(['published', 'draft'] as const)
export const STORED_SELLING_METHODS: readonly NonNullable<SellingFacts['pricingMethod']>[] = Object.freeze(['fixed', 'custom', 'calculated'] as const)
export const STORED_SELLING_CURRENCIES: readonly NonNullable<SellingFacts['currency']>[] = Object.freeze(['EUR', 'USD', 'AED', 'DZD'] as const)
export const STORED_TAX_MODES: readonly TaxMode[] = Object.freeze(['exclusive', 'inclusive'] as const)
export const STORED_LEGAL_TAX_RULE = 'unsupported'
/** A private copy of the contract's STATED_JURISDICTION: an ISO 3166-1 alpha-2 format, checked for format only. */
export const STORED_JURISDICTION = /^[A-Z]{2}$/

// Timestamps are formatted by PostgreSQL in UTC with millisecond precision,
// independent of the session's TimeZone and of any registered pg type parser.
export const CALCULATED_PRICE_APPROVAL_HISTORY_SQL = `SELECT p.id,
  p.product_id,
  p.draft_id,
  p.draft_revision::text AS draft_revision,
  p.calculation_digest,
  p.gold_quote_id,
  p.quote_karat::text AS quote_karat,
  p.quote_revision::text AS quote_revision,
  p.quote_usd_per_gram,
  p.net_minor,
  p.tax_minor,
  p.gross_minor,
  p.tax_mode,
  p.tax_rate_percent,
  p.stated_jurisdiction,
  p.legal_tax_rule,
  p.below_valuation_basis,
  p.basis_acknowledgement_id,
  p.overlap_review_ids,
  p.selling_status,
  p.selling_pricing_method,
  p.selling_price_minor::text AS selling_price_minor,
  p.selling_custom_price_minor::text AS selling_custom_price_minor,
  p.selling_calculated_price_minor::text AS selling_calculated_price_minor,
  p.selling_currency,
  p.statement_version,
  p.statement_digest,
  to_char(p.auth_signed_in_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS auth_signed_in_at,
  p.supersedes_id,
  to_char(p.superseded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS superseded_at,
  to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
  u.id AS author_id,
  u.email AS author_email
FROM public.calculated_price_approvals p
LEFT JOIN public.users u ON u.id = p.approved_by_id
WHERE p.product_id = $1::integer
ORDER BY p.id`

// The engine's canonical rate, "10.0000", in the form the table's CHECK constraint holds. No contract or
// domain constant exports this form; the unit test checks every accepted rate against the contract's `statementRate`.
const STORED_TAX_RATE = /^(0|[1-9][0-9]{0,2})\.[0-9]{4}$/

function unreadable(): NativeOperationError {
  return new NativeOperationError(CALCULATED_PRICE_APPROVAL_HISTORY_OPERATION, 'unreadable')
}

function nullableOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T | null {
  return value === null || (typeof value === 'string' && (allowed as readonly string[]).includes(value))
}

/** A nullable `numeric` amount selected as text: null, the exact whole number, or undefined when it is neither. */
function storedAmount(text: unknown): number | null | undefined {
  return text === null ? null : wholeNumber(text)
}

/** The main product row's selling facts as the approval stored them, raw; null when one cannot be read exactly. */
function sellingFactsOf(value: Row): SellingFacts | null {
  const priceMinor = storedAmount(value.selling_price_minor)
  const customPriceMinor = storedAmount(value.selling_custom_price_minor)
  const calculatedPriceMinor = storedAmount(value.selling_calculated_price_minor)
  const { selling_status: status, selling_pricing_method: pricingMethod, selling_currency: currency } = value
  if (priceMinor === undefined || customPriceMinor === undefined || calculatedPriceMinor === undefined
    || !nullableOneOf(status, STORED_SELLING_STATUSES) || !nullableOneOf(pricingMethod, STORED_SELLING_METHODS) || !nullableOneOf(currency, STORED_SELLING_CURRENCIES)) return null
  return { status, pricingMethod, priceMinor, customPriceMinor, calculatedPriceMinor, currency }
}

/** Maps one row of CALCULATED_PRICE_APPROVAL_HISTORY_SQL to the record, or throws. */
export function approvalFromRow(row: unknown): CalculatedPriceApprovalRecord {
  if (typeof row !== 'object' || row === null) throw unreadable()
  const value = row as Row
  const draftRevision = revisionOf(value.draft_revision)
  const quote = quoteBindingOf(value.gold_quote_id, value.quote_karat, value.quote_revision, value.quote_usd_per_gram)
  const approvedBy = authorOf(value.author_id, value.author_email)
  const selling = sellingFactsOf(value)
  const { tax_mode: mode, overlap_review_ids: reviews, basis_acknowledgement_id: basisAcknowledgementId, supersedes_id: supersedes, superseded_at: supersededAt } = value
  if (!isId(value.id) || !isId(value.product_id) || !isId(value.draft_id) || draftRevision === undefined || quote === null || approvedBy === null || selling === null
    || !isDigest(value.calculation_digest)
    || !isStoredMinor(value.net_minor) || !isStoredMinor(value.tax_minor) || !isStoredMinor(value.gross_minor)
    || typeof mode !== 'string' || !(STORED_TAX_MODES as readonly string[]).includes(mode)
    || typeof value.tax_rate_percent !== 'string' || !STORED_TAX_RATE.test(value.tax_rate_percent)
    || typeof value.stated_jurisdiction !== 'string' || !STORED_JURISDICTION.test(value.stated_jurisdiction)
    || value.legal_tax_rule !== STORED_LEGAL_TAX_RULE || typeof value.below_valuation_basis !== 'boolean' || !isNullableId(basisAcknowledgementId)
    || !Array.isArray(reviews) || reviews.length < 1 || !reviews.every((id) => isId(id))
    || !isStatementVersion(value.statement_version) || !isDigest(value.statement_digest)
    || !isUtcInstant(value.auth_signed_in_at) || !isUtcInstant(value.created_at)
    || !isNullableId(supersedes) || !isNullableUtcInstant(supersededAt)) {
    throw unreadable()
  }
  return {
    id: value.id, productId: value.product_id, draftId: value.draft_id, draftRevision, calculationDigest: value.calculation_digest, quote,
    approved: { netMinor: value.net_minor, taxMinor: value.tax_minor, grossMinor: value.gross_minor },
    tax: { mode: mode as TaxMode, ratePercent: value.tax_rate_percent, statedJurisdiction: value.stated_jurisdiction },
    legalTaxRule: STORED_LEGAL_TAX_RULE, belowValuationBasis: value.below_valuation_basis, basisAcknowledgementId,
    overlapReviewIds: [...reviews] as number[], selling, statementVersion: value.statement_version, statementDigest: value.statement_digest,
    authSignedInAt: value.auth_signed_in_at, approvedBy, approvedAt: value.created_at, supersedes, supersededAt,
  }
}

/** The product's complete approval history, for an authenticated active owner only. */
export async function readCalculatedPriceApprovalsNative(db: Queryable, principal: OwnerPrincipal, productId: number): Promise<CalculatedPriceApprovalRecord[]> {
  return readProductHistory({ operation: CALCULATED_PRICE_APPROVAL_HISTORY_OPERATION, sql: CALCULATED_PRICE_APPROVAL_HISTORY_SQL, fromRow: approvalFromRow }, db, principal, productId)
}
