// The Manager's read of product revision tokens, natively.
//
// The writer's product operations (src/writer/operations/*) need the
// product's revision token `<epoch>.<counter>` as their
// `expectedRevision`. The Manager's clients do not carry one, so a switched
// route reads it right before forwarding: the precondition then closes the
// window between this read and the writer's transaction (207209), as the
// Payload routes' own reads did; it does not prove what the owner saw.
//
// Owner only. One statement, one snapshot: for each requested product that
// exists, its token. A product that does not exist is absent from the result
// (the caller answers its own "not found"). A product that exists without a
// revision row, or a database without its epoch, is 'unreadable' (fail
// closed, as revision-guard.ts does).
//
// The connection is injected (`Queryable`): today Payload's pool and role, as
// the revision read of src/cms/product-revisions.ts does. That role must be
// able to read djs_product_revisions and djs_revision_epoch: the migration
// grants them to no runtime role; the staged runtime profile grants SELECT on
// every table to djs_v205_runtime.

import { isOwnerPrincipal, type OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { NativeOperationError, unavailable } from '../../security/native-error'

export const PRODUCT_REVISION_READ_OPERATION = 'products.revision-read'

/** A collection move names at most 100 products (collection-input.ts). */
export const MAX_REVISION_READ = 100

const REVISION = /^[0-9a-f]{32}\.[1-9][0-9]{0,18}$/
const MAX_ROW_ID = 2_147_483_647

// $1: the product ids. The epoch table has exactly one row (its primary key is a constant).
export const REVISION_READ_SQL = `SELECT p.id, e.epoch || '.' || r.revision::text AS revision
FROM public.jewelry_products p
LEFT JOIN public.djs_product_revisions r ON r.product_id = p.id
LEFT JOIN public.djs_revision_epoch e ON true
WHERE p.id = ANY ($1::integer[])
ORDER BY p.id`

const isRowId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_ROW_ID

/** The current revision token of each existing product among `productIds` (1–100 distinct row ids). */
export async function readProductRevisionsNative(db: Queryable, principal: OwnerPrincipal, productIds: readonly number[]): Promise<ReadonlyMap<number, string>> {
  const operation = PRODUCT_REVISION_READ_OPERATION
  if (!isOwnerPrincipal(principal)) throw new NativeOperationError(operation, 'forbidden')
  if (!Array.isArray(productIds) || productIds.length === 0 || productIds.length > MAX_REVISION_READ || !productIds.every(isRowId)
    || new Set(productIds).size !== productIds.length) throw new NativeOperationError(operation, 'invalid')
  let rows: readonly unknown[]
  try {
    rows = (await db.query(REVISION_READ_SQL, [[...productIds]])).rows
  } catch (error) {
    throw unavailable(operation, error)
  }
  if (!Array.isArray(rows)) throw new NativeOperationError(operation, 'unreadable')
  const wanted = new Set(productIds)
  const revisions = new Map<number, string>()
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) throw new NativeOperationError(operation, 'unreadable')
    const { id, revision } = row as { id?: unknown; revision?: unknown }
    if (!isRowId(id) || !wanted.has(id) || revisions.has(id) || typeof revision !== 'string' || !REVISION.test(revision)) throw new NativeOperationError(operation, 'unreadable')
    revisions.set(id, revision)
  }
  return revisions
}
