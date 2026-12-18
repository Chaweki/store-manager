import type { User } from './owner-user'

import { ownerPrincipalFrom } from '../server/auth/owner-principal'
import type { Queryable } from '../server/db/queryable'
import { PRODUCT_REVISION_READ_OPERATION, readProductRevisionsNative } from '../server/modules/products/revision-read'
import { NativeOperationError } from '../server/security/native-error'

/**
 * The current revision token of each existing product among `productIds`, read natively
 * (src/server/modules/products/revision-read.ts) on the Manager's native database (the Manager's own login),
 * for the active owner the session authenticated (as the gold-quote read does, src/cms/gold-quotes.ts). A product that does not
 * exist is absent from the result. Throws `NativeOperationError` only; callers answer a static text.
 */
export async function readProductRevisions(db: Queryable, user: User, productIds: readonly number[]): Promise<ReadonlyMap<number, string>> {
  const principal = ownerPrincipalFrom(user)
  if (!principal) throw new NativeOperationError(PRODUCT_REVISION_READ_OPERATION, 'forbidden')
  return readProductRevisionsNative(db, principal, productIds)
}
