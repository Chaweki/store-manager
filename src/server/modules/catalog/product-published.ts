// Native read of a product's main row (the version visitors read), without Payload.
//
// Equals, as a whole document, the depth-0 owner read
//   payload.findByID({ collection: 'jewelry-products', id, draft: false, locale, fallbackLocale: false, depth: 0, overrideAccess: false, user, disableErrors: true })
// Relationships are ids.
//
// Which Manager reads that is, and which it is not:
// - the same read, depth 0: the edit page's and the calculated-price page's
//   main-row reads (they name no locale: Payload's default, 'fr');
// - the same row at depth 1: the detail page's published read, which needs
//   the populated collection, scene and media objects (media is the media module's) and
//   is not replaced by this module alone.
// It serves the depth-0 reads, and with its scene filled in the detail page's,
// through src/cms/native-reads.ts.
//
// Behaviour preserved from the Payload read:
// - owner only. Payload's `publishedOnly` access lets an owner read the main
//   row whatever its status; this module is not a visitor read and has no
//   published-only filter;
// - the main row is returned with its own `_status`: 'published' when the
//   product is on sale, 'draft' when it never was or has been hidden. A newer
//   draft version never shows here (latest ≠ published);
// - one locale, no fallback: `name` and `description` are `undefined` when the
//   main row has no locale row for that locale, `null` when it has one without
//   a value;
// - relationships are ids (depth 0); images come in their stored order;
// - an unknown id gives null, as `disableErrors: true` does.
//
// Differences, all in the direction of stricter checking:
// - one SELECT statement: the row, its locale row and its image rows come from
//   one snapshot (Payload reads them in one statement too, through drizzle);
// - the three amounts must be whole numbers in the safe-integer range (the
//   price triggers guarantee it). (The scene order is no difference: it is the
//   number Payload returns for every stored value, NaN and the infinities
//   included; see shared.ts);
// - the id argument must be a positive 32-bit integer and the locale 'fr' or
//   'ar', checked before any statement;
// - failures are NativeOperationError values with a fixed message.

import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import {
  MAIN_PRODUCT_COLUMNS, isCatalogLocale, isRowId, mainLocaleJoin, productFromRow, requireArgument, requireOwner, selectRows, unreadable,
  type CatalogLocale, type ProductRecord,
} from './shared'

export const PRODUCT_PUBLISHED_OPERATION = 'catalog.product-published'

/** $1 = product id, $2 = locale. */
export const PRODUCT_PUBLISHED_SQL = `SELECT p.id AS id,
  ${MAIN_PRODUCT_COLUMNS}
FROM public.jewelry_products p
${mainLocaleJoin(2)}
WHERE p.id = $1`

/** The main row of one product in one locale, for an authenticated active owner only; null when the product does not exist. */
export async function readProductPublishedNative(db: Queryable, principal: OwnerPrincipal, id: number, locale: CatalogLocale): Promise<ProductRecord | null> {
  requireOwner(PRODUCT_PUBLISHED_OPERATION, principal)
  requireArgument(PRODUCT_PUBLISHED_OPERATION, isRowId(id) && isCatalogLocale(locale))
  const rows = await selectRows(db, PRODUCT_PUBLISHED_OPERATION, PRODUCT_PUBLISHED_SQL, [id, locale])
  if (rows.length === 0) return null
  if (rows.length !== 1) throw unreadable(PRODUCT_PUBLISHED_OPERATION)
  const product = productFromRow(PRODUCT_PUBLISHED_OPERATION, rows[0])
  // The main row's timestamps are NOT NULL columns.
  if (product.id !== id || product.updatedAt === null || product.createdAt === null) throw unreadable(PRODUCT_PUBLISHED_OPERATION)
  return product
}
