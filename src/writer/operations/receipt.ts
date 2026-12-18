// `product.operationReceipt`: the owner-only lookup of a native product
// mutation's outcome, for a client whose answer was lost. `found: false` means
// "not committed as of now" (never arrived, refused, rolled back, or not yet
// past its wait for 207209): final only once the original request ended. While
// this writer still handles a request with the key, and while a writer holds
// 207209 past the 5 s cap, the answer is a 503 'operation-outcome-pending'.
import { EMPTY_REQUEST, isoOf, WriterContractError, type ProductOperation } from '../product-operations'

const KINDS = new Set(['draft-save', 'publish', 'hide', 'delete', 'restore', 'collection-move', 'calculated-activation'])
const REVISION = /^[0-9a-f]{32}\.[1-9][0-9]{0,18}$/

// Every argument cast to the checked signature, so no other overload can be chosen.
export const RECEIPT_SQL = 'SELECT * FROM public.djs_product_operation_receipt($1::integer, $2::text, $3::uuid)'

export const OPERATION_RECEIPT: ProductOperation<Record<string, never>> = Object.freeze({
  name: 'product.operationReceipt',
  fields: [],
  functions: ['public.djs_product_operation_receipt(integer,text,uuid)'],
  reasons: [],
  lookup: true,
  parse: () => ({}),
  // A lookup grant of its own audience, bound to the operation id only (001 djs_product_operation_receipt).
  grant: () => ({ target: null, expectedRevision: null, ...EMPTY_REQUEST }),
  async execute(tx, session, operationId) {
    const { rows } = await tx.query(RECEIPT_SQL, [session.ownerId, session.sessionId, operationId])
    if (rows.length === 0) return { found: false }
    const row = rows[0]
    const deleted = row.product_deleted
    if (rows.length !== 1 || typeof row.operation_kind !== 'string' || !KINDS.has(row.operation_kind) || !Number.isSafeInteger(row.product_id) || (row.product_id as number) <= 0
      || typeof deleted !== 'boolean' || (deleted ? row.result_revision !== null : typeof row.result_revision !== 'string' || !REVISION.test(row.result_revision))) throw new WriterContractError()
    return { found: true, kind: row.operation_kind, productId: row.product_id, revision: row.result_revision, updatedAt: isoOf(row.result_updated_at), deleted }
  },
})
