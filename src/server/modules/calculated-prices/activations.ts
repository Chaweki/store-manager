// Native read of one product's calculated-price activations, without Payload.
//
// Serves `readCalculatedPriceActivations` (src/cms/calculated-price-activations.ts).
// That reader went through Payload's Local API before; its former body was kept
// as a test-only reference until it was retired.
//
// Behaviour preserved from the Payload read:
// - owner only (the collection's `read: isOwner`);
// - every activation of the product, unpaginated, ordered by id;
// - the activator label is the account e-mail;
// - the history is returned complete or not at all.
//
// Differences, all in the direction of less exposure or stricter checking:
// - one SELECT statement, so the activations and their authors come from one
//   snapshot; only users.id and users.email are read;
// - `auth_session_ref` (the SHA-256 of the activating session's id) is never
//   selected; Payload loads it with the whole row although no record exposes
//   it. `pricing_currency` and `updated_at` are not read either;
// - `amount_minor` is a `numeric` column: it is selected as text and read
//   exactly, never through a float;
// - each column must be in its stored form (the table's CHECK constraint
//   already guarantees it): the `gross` basis, a whole amount of at least one
//   cent within the safe integer range, a statement version, a SHA-256 digest;
// - an invalid product id sends no statement (see shared.ts);
// - failures are NativeOperationError values with a fixed message.

import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { NativeOperationError } from '../../security/native-error'
import type { CalculatedPriceActivationRecord } from '../../../components/manager/calculated-price-activation-contract'
import { authorOf, isDigest, isId, isStatementVersion, isUtcInstant, readProductHistory, wholeNumber, type Row } from './shared'

export const CALCULATED_PRICE_ACTIVATION_HISTORY_OPERATION = 'calculated-prices.activations'

// A private copy of the contract's ACTIVATION_AMOUNT_BASIS (src/components/manager/calculated-price-activation-contract.ts):
// this module takes only types from there. The unit test pins the copy to the contract's constant.
export const STORED_ACTIVATION_AMOUNT_BASIS = 'gross'

// Timestamps are formatted by PostgreSQL in UTC with millisecond precision,
// independent of the session's TimeZone and of any registered pg type parser.
export const CALCULATED_PRICE_ACTIVATION_HISTORY_SQL = `SELECT t.id,
  t.product_id,
  t.approval_id,
  t.amount_basis,
  t.amount_minor::text AS amount_minor,
  t.statement_version,
  t.statement_digest,
  to_char(t.auth_signed_in_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS auth_signed_in_at,
  to_char(t.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
  u.id AS author_id,
  u.email AS author_email
FROM public.calculated_price_activations t
LEFT JOIN public.users u ON u.id = t.activated_by_id
WHERE t.product_id = $1::integer
ORDER BY t.id`

function unreadable(): NativeOperationError {
  return new NativeOperationError(CALCULATED_PRICE_ACTIVATION_HISTORY_OPERATION, 'unreadable')
}

/** Maps one row of CALCULATED_PRICE_ACTIVATION_HISTORY_SQL to the record, or throws. */
export function activationFromRow(row: unknown): CalculatedPriceActivationRecord {
  if (typeof row !== 'object' || row === null) throw unreadable()
  const value = row as Row
  const amountMinor = wholeNumber(value.amount_minor)
  const activatedBy = authorOf(value.author_id, value.author_email)
  if (!isId(value.id) || !isId(value.product_id) || !isId(value.approval_id) || activatedBy === null
    || value.amount_basis !== STORED_ACTIVATION_AMOUNT_BASIS || amountMinor === undefined || amountMinor < 1
    || !isStatementVersion(value.statement_version) || !isDigest(value.statement_digest)
    || !isUtcInstant(value.auth_signed_in_at) || !isUtcInstant(value.created_at)) {
    throw unreadable()
  }
  return {
    id: value.id, productId: value.product_id, approvalId: value.approval_id, amountBasis: STORED_ACTIVATION_AMOUNT_BASIS, amountMinor,
    statementVersion: value.statement_version, statementDigest: value.statement_digest, authSignedInAt: value.auth_signed_in_at,
    activatedBy, activatedAt: value.created_at,
  }
}

/** The product's complete activation history, for an authenticated active owner only. */
export async function readCalculatedPriceActivationsNative(db: Queryable, principal: OwnerPrincipal, productId: number): Promise<CalculatedPriceActivationRecord[]> {
  return readProductHistory({ operation: CALCULATED_PRICE_ACTIVATION_HISTORY_OPERATION, sql: CALCULATED_PRICE_ACTIVATION_HISTORY_SQL, fromRow: activationFromRow }, db, principal, productId)
}
