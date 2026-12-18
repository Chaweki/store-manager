// Native read of one product's making-charge overlap reviews, without Payload.
//
// Serves `readOverlapReviews` (src/cms/calculated-price-reviews.ts). That reader
// went through Payload's Local API before; its former body, kept as a test-only
// reference, has since been retired.
//
// Behaviour preserved from the Payload read:
// - owner only (the collection's `read: isOwner`);
// - every review of the product, unpaginated, ordered by id;
// - the reviewer label is the account e-mail;
// - the history is returned complete or not at all.
//
// Differences, all in the direction of less exposure or stricter checking:
// - one SELECT statement, so the reviews and their authors come from one
//   snapshot; only users.id and users.email are read; `updated_at` is not read;
// - `draft_revision` and `line` are `numeric` columns: they are selected as
//   text and read exactly, never through a float;
// - each column must be in its stored form, and the row must have one of the
//   two line shapes the table's CHECK constraint allows: line 0 is the making
//   charge (identity "making", a scope, an array of included identity keys
//   that only a "specified" scope may fill, no decision); every other line is
//   an itemized charge (another identity, a decision, no scope, no included
//   keys). The Payload mapper decides the variant from the scope and the
//   decision alone;
// - an invalid product id sends no statement (see shared.ts);
// - failures are NativeOperationError values with a fixed message.

import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { NativeOperationError } from '../../security/native-error'
import type { ChargeDecision, MakingScope, OverlapReviewRecord, ReviewDecision } from '../../../components/manager/calculated-price-review-contract'
import { MAX_INT4, authorOf, isDigest, isId, isNullableId, isNullableUtcInstant, isUtcInstant, readProductHistory, revisionOf, wholeNumber, type Row } from './shared'

export const OVERLAP_REVIEW_HISTORY_OPERATION = 'calculated-prices.overlap-reviews'

// Private copies of the contract's vocabulary (src/components/manager/calculated-price-review-contract.ts):
// this module takes only types from there. The unit test pins each copy to the contract's constant, and the
// database enums hold the same labels (migration 20261106_102459_v209_calculated_price_reviews).
export const STORED_MAKING_SCOPES: readonly MakingScope[] = Object.freeze(['none', 'specified', 'unknown'] as const)
export const STORED_CHARGE_DECISIONS: readonly ChargeDecision[] = Object.freeze(['distinct', 'included_in_making', 'partially_included'] as const)
export const STORED_MAKING_LINE = 0
export const STORED_MAKING_IDENTITY_KEY = 'making'

// Timestamps are formatted by PostgreSQL in UTC with millisecond precision,
// independent of the session's TimeZone and of any registered pg type parser.
export const OVERLAP_REVIEW_HISTORY_SQL = `SELECT r.id,
  r.product_id,
  r.draft_id,
  r.draft_revision::text AS draft_revision,
  r.calculation_digest,
  r.line::text AS line,
  r.identity_key,
  r.decision::text AS decision,
  r.making_scope::text AS making_scope,
  r.making_included_keys,
  r.evidence_reference,
  r.reason,
  r.supersedes_id,
  to_char(r.superseded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS superseded_at,
  to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
  u.id AS author_id,
  u.email AS author_email
FROM public.calculated_price_overlap_reviews r
LEFT JOIN public.users u ON u.id = r.reviewed_by_id
WHERE r.product_id = $1::integer
ORDER BY r.id`

function unreadable(): NativeOperationError {
  return new NativeOperationError(OVERLAP_REVIEW_HISTORY_OPERATION, 'unreadable')
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
}

/** The decision a row holds, by its line: the making line carries a scope, an itemized line a decision, never both. */
function reviewOf(line: number, value: Row): ReviewDecision | null {
  const { identity_key: identityKey, decision, making_scope: scope, making_included_keys: keys } = value
  if (line === STORED_MAKING_LINE) {
    if (identityKey !== STORED_MAKING_IDENTITY_KEY || decision !== null || !oneOf(scope, STORED_MAKING_SCOPES)) return null
    if (!Array.isArray(keys) || !keys.every((key) => typeof key === 'string')) return null
    // Only a "specified" scope may include charges.
    if (scope !== 'specified' && keys.length > 0) return null
    return { kind: 'making', makingScope: scope, makingIncludedKeys: [...keys] as string[] }
  }
  if (typeof identityKey !== 'string' || identityKey === STORED_MAKING_IDENTITY_KEY || scope !== null || keys !== null || !oneOf(decision, STORED_CHARGE_DECISIONS)) return null
  return { kind: 'charge', decision }
}

/** Maps one row of OVERLAP_REVIEW_HISTORY_SQL to the record, or throws. */
export function overlapReviewFromRow(row: unknown): OverlapReviewRecord {
  if (typeof row !== 'object' || row === null) throw unreadable()
  const value = row as Row
  const draftRevision = revisionOf(value.draft_revision)
  const line = wholeNumber(value.line)
  const reviewedBy = authorOf(value.author_id, value.author_email)
  const { supersedes_id: supersedes, superseded_at: supersededAt, identity_key: identityKey } = value
  if (!isId(value.id) || !isId(value.product_id) || !isId(value.draft_id) || draftRevision === undefined
    || line === undefined || line < 0 || line > MAX_INT4 || typeof identityKey !== 'string'
    || !isDigest(value.calculation_digest) || reviewedBy === null
    || typeof value.evidence_reference !== 'string' || value.evidence_reference === '' || typeof value.reason !== 'string' || value.reason === ''
    || !isNullableId(supersedes) || !isNullableUtcInstant(supersededAt) || !isUtcInstant(value.created_at)) {
    throw unreadable()
  }
  const review = reviewOf(line, value)
  if (review === null) throw unreadable()
  return {
    id: value.id, productId: value.product_id, draftId: value.draft_id, draftRevision, calculationDigest: value.calculation_digest,
    line, identityKey, review, evidenceReference: value.evidence_reference, reason: value.reason,
    reviewedBy, reviewedAt: value.created_at, supersedes, supersededAt,
  }
}

/** The product's complete overlap-review history, for an authenticated active owner only. */
export async function readOverlapReviewsNative(db: Queryable, principal: OwnerPrincipal, productId: number): Promise<OverlapReviewRecord[]> {
  return readProductHistory({ operation: OVERLAP_REVIEW_HISTORY_OPERATION, sql: OVERLAP_REVIEW_HISTORY_SQL, fromRow: overlapReviewFromRow }, db, principal, productId)
}
