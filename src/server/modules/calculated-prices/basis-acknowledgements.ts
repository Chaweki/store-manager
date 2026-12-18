// Native read of one product's below-valuation-basis acknowledgements, without Payload.
//
// Serves `readBasisAcknowledgements` (src/cms/calculated-price-reviews.ts).
// That reader went through Payload's Local API before; its former body, kept as
// a test-only reference, has since been retired.
//
// Behaviour preserved from the Payload read:
// - owner only (the collection's `read: isOwner`);
// - every acknowledgement of the product, unpaginated, ordered by id;
// - the owner label is the account e-mail;
// - the history is returned complete or not at all.
//
// Differences, all in the direction of less exposure or stricter checking:
// - one SELECT statement, so the acknowledgements and their authors come from
//   one snapshot; only users.id and users.email are read; `updated_at` is not read;
// - `draft_revision` and `quote_revision` are `numeric` columns: they are
//   selected as text and read exactly, never through a float;
// - each column must be in its stored form (the table's CHECK constraint and
//   insert guard already guarantee it): the "n/d" evidence form, a SHA-256
//   digest, a statement version, the stored quote amount;
// - an invalid product id sends no statement (see shared.ts);
// - failures are NativeOperationError values with a fixed message.

import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { NativeOperationError } from '../../security/native-error'
import type { BasisAcknowledgementRecord } from '../../../components/manager/calculated-price-review-contract'
import { authorOf, isDigest, isId, isStatementVersion, isUtcInstant, quoteBindingOf, readProductHistory, revisionOf, type Row } from './shared'

export const BASIS_ACKNOWLEDGEMENT_HISTORY_OPERATION = 'calculated-prices.basis-acknowledgements'

// Timestamps are formatted by PostgreSQL in UTC with millisecond precision,
// independent of the session's TimeZone and of any registered pg type parser.
export const BASIS_ACKNOWLEDGEMENT_HISTORY_SQL = `SELECT a.id,
  a.product_id,
  a.draft_id,
  a.draft_revision::text AS draft_revision,
  a.calculation_digest,
  a.gold_quote_id,
  a.quote_karat::text AS quote_karat,
  a.quote_revision::text AS quote_revision,
  a.quote_usd_per_gram,
  a.valuation_basis,
  a.exact_net,
  a.statement_version,
  to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
  u.id AS author_id,
  u.email AS author_email
FROM public.calculated_price_basis_acknowledgements a
LEFT JOIN public.users u ON u.id = a.acknowledged_by_id
WHERE a.product_id = $1::integer
ORDER BY a.id`

// An exact amount as the draft's evidence stores it: a fraction "numerator/denominator", at most 600 characters.
const STORED_RATIONAL = /^(0|[1-9][0-9]*)\/[1-9][0-9]*$/
const MAX_STORED_RATIONAL_LENGTH = 600

function unreadable(): NativeOperationError {
  return new NativeOperationError(BASIS_ACKNOWLEDGEMENT_HISTORY_OPERATION, 'unreadable')
}

function isStoredRational(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_STORED_RATIONAL_LENGTH && STORED_RATIONAL.test(value)
}

/** Maps one row of BASIS_ACKNOWLEDGEMENT_HISTORY_SQL to the record, or throws. */
export function basisAcknowledgementFromRow(row: unknown): BasisAcknowledgementRecord {
  if (typeof row !== 'object' || row === null) throw unreadable()
  const value = row as Row
  const draftRevision = revisionOf(value.draft_revision)
  const quote = quoteBindingOf(value.gold_quote_id, value.quote_karat, value.quote_revision, value.quote_usd_per_gram)
  const acknowledgedBy = authorOf(value.author_id, value.author_email)
  if (!isId(value.id) || !isId(value.product_id) || !isId(value.draft_id) || draftRevision === undefined || quote === null || acknowledgedBy === null
    || !isDigest(value.calculation_digest) || !isStoredRational(value.valuation_basis) || !isStoredRational(value.exact_net)
    || !isStatementVersion(value.statement_version) || !isUtcInstant(value.created_at)) {
    throw unreadable()
  }
  return {
    id: value.id, productId: value.product_id, draftId: value.draft_id, draftRevision, calculationDigest: value.calculation_digest, quote,
    valuationBasis: value.valuation_basis, exactNet: value.exact_net, statementVersion: value.statement_version,
    acknowledgedBy, acknowledgedAt: value.created_at,
  }
}

/** The product's complete acknowledgement history, for an authenticated active owner only. */
export async function readBasisAcknowledgementsNative(db: Queryable, principal: OwnerPrincipal, productId: number): Promise<BasisAcknowledgementRecord[]> {
  return readProductHistory({ operation: BASIS_ACKNOWLEDGEMENT_HISTORY_OPERATION, sql: BASIS_ACKNOWLEDGEMENT_HISTORY_SQL, fromRow: basisAcknowledgementFromRow }, db, principal, productId)
}
