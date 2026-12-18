// Every native product operation of the writer. Each group of operations owns
// its own file; this list is the contract's and changes only with it.
import type { ProductOperation } from '../product-operations'
import { PRODUCT_ACTIVATE_CALCULATED_PRICE } from './calculated'
import { createDraftOperations, DRAFT_OPERATIONS, type DraftOperationDependencies } from './draft'
import { createLifecycleOperations, LIFECYCLE_OPERATIONS } from './lifecycle'
import { OPERATION_RECEIPT } from './receipt'

export const PRODUCT_OPERATIONS: readonly ProductOperation[] = [
  OPERATION_RECEIPT,
  ...LIFECYCLE_OPERATIONS,
  ...DRAFT_OPERATIONS,
  // The calculated-price activation (070-calculated-activation.sql).
  PRODUCT_ACTIVATE_CALCULATED_PRICE,
]

/**
 * The same operations with the media store's file check (injected by src/writer/v3-operations.ts): the draft save's and
 * the restore's (a restore that changes the photos).
 */
export function productOperationsWith(deps: DraftOperationDependencies): readonly ProductOperation[] {
  return [OPERATION_RECEIPT, ...createLifecycleOperations(deps), ...createDraftOperations(deps), PRODUCT_ACTIVATE_CALCULATED_PRICE]
}
