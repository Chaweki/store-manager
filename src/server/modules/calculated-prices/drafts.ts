// Native read of one product's calculated-price draft history, without Payload.
//
// Serves `readCalculatedDraftHistory` (src/cms/calculated-price-drafts.ts),
// for the calculated-price page and the draft save's read-back. That reader
// went through Payload's Local API before; its former body was kept as a
// test-only reference until it was retired.
//
// Behaviour preserved from the Payload read:
// - owner only (the collection's `read: isOwner`);
// - every draft of the product, unpaginated, ordered by id;
// - the author label is the account e-mail;
// - `inputs` and `evidence` are returned as stored; the screen re-checks them
//   (`analyzeCalculatedDraftHistory`), as it does today;
// - the history is returned complete or not at all.
//
// Differences, all in the direction of less exposure or stricter checking:
// - one SELECT statement, so the drafts and their authors come from one
//   snapshot (Payload's depth-1 population issues further queries);
// - only users.id and users.email are read; `canonical_inputs`,
//   `pricing_currency`, `legal_tax_rule` and `updated_at` are not read at all;
// - each column must be in its stored form (the table's CHECK constraints
//   already guarantee it): ids within int4, whole revisions, canonical cents,
//   the stored quote amount, a SHA-256 digest, JSON objects;
// - `revision` and `quote_revision` are `numeric` columns: they are selected
//   as text and read exactly, never through a float;
// - an invalid product id sends no statement (see shared.ts);
// - failures are NativeOperationError values with a fixed message.
//
// Relationships between columns (gross = net + tax, the revision chain) stay
// with the screen's evaluator, which already fails closed on them.

import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { NativeOperationError } from '../../security/native-error'
import { isStoredMinor, type CalculatedDraftEvidence, type CalculatedDraftInputs, type CalculatedDraftRecord } from '../../../domain/calculated-price-draft'
import { authorOf, isDigest, isId, isNullableId, isNullableUtcInstant, isPlainObject, isUtcInstant, quoteBindingOf, readProductHistory, revisionOf, type Row } from './shared'

export const CALCULATED_DRAFT_HISTORY_OPERATION = 'calculated-prices.drafts'

// Timestamps are formatted by PostgreSQL in UTC with millisecond precision (the
// columns are timestamp(3) with time zone), independent of the session's
// TimeZone setting and of any pg type parser registered by another library.
export const CALCULATED_DRAFT_HISTORY_SQL = `SELECT d.id,
  d.product_id,
  d.revision::text AS revision,
  d.supersedes_id,
  to_char(d.superseded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS superseded_at,
  to_char(d.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
  d.karat::text AS karat,
  d.gold_quote_id,
  d.quote_revision::text AS quote_revision,
  d.quote_usd_per_gram,
  d.inputs,
  d.evidence,
  d.net_minor,
  d.tax_minor,
  d.gross_minor,
  d.below_valuation_basis,
  d.calculation_digest,
  u.id AS author_id,
  u.email AS author_email
FROM public.calculated_price_drafts d
LEFT JOIN public.users u ON u.id = d.created_by_id
WHERE d.product_id = $1::integer
ORDER BY d.id`

function unreadable(): NativeOperationError {
  return new NativeOperationError(CALCULATED_DRAFT_HISTORY_OPERATION, 'unreadable')
}

/** Maps one row of CALCULATED_DRAFT_HISTORY_SQL to the domain record, or throws. */
export function calculatedDraftFromRow(row: unknown): CalculatedDraftRecord {
  if (typeof row !== 'object' || row === null) throw unreadable()
  const value = row as Row
  const revision = revisionOf(value.revision)
  const quote = quoteBindingOf(value.gold_quote_id, value.karat, value.quote_revision, value.quote_usd_per_gram)
  const createdBy = authorOf(value.author_id, value.author_email)
  const { supersedes_id: supersedes, superseded_at: supersededAt, inputs, evidence } = value
  if (!isId(value.id) || !isId(value.product_id) || revision === undefined || quote === null || createdBy === null
    || !isNullableId(supersedes) || !isNullableUtcInstant(supersededAt) || !isUtcInstant(value.created_at)
    || !isPlainObject(inputs) || !isPlainObject(evidence)
    || !isStoredMinor(value.net_minor) || !isStoredMinor(value.tax_minor) || !isStoredMinor(value.gross_minor)
    || typeof value.below_valuation_basis !== 'boolean' || !isDigest(value.calculation_digest)) {
    throw unreadable()
  }
  return {
    id: value.id, productId: value.product_id, revision, supersedes, supersededAt, createdAt: value.created_at, createdBy, quote,
    // Returned as stored, as the Payload read does; analyzeCalculatedDraftHistory re-reads both with the transport rules.
    inputs: inputs as unknown as CalculatedDraftInputs,
    result: { netMinor: value.net_minor, taxMinor: value.tax_minor, grossMinor: value.gross_minor, belowValuationBasis: value.below_valuation_basis },
    evidence: evidence as unknown as CalculatedDraftEvidence,
    digest: value.calculation_digest,
  }
}

/** The product's complete draft history, for an authenticated active owner only. */
export async function readCalculatedDraftHistoryNative(db: Queryable, principal: OwnerPrincipal, productId: number): Promise<CalculatedDraftRecord[]> {
  return readProductHistory({ operation: CALCULATED_DRAFT_HISTORY_OPERATION, sql: CALCULATED_DRAFT_HISTORY_SQL, fromRow: calculatedDraftFromRow }, db, principal, productId)
}
