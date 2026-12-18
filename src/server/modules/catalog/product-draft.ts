// Native read of a product's latest draft, without Payload.
//
// Equals, as a whole document, the depth-0 owner read
//   payload.findByID({ collection: 'jewelry-products', id, draft: true, locale, fallbackLocale: false, depth: 0, overrideAccess: false, user, disableErrors: true })
// Relationships are ids: `collection`, `scene`, `primaryMedia`,
// `calculatedActivation` and each `images[].media`.
//
// Which Manager reads that is, and which it is not:
// - the same read, depth 0: the history page and the calculated-price page
//   (the history page names no locale: Payload's default, 'fr');
// - the same row, but read at Payload's default depth (populated objects): the
//   detail page and the edit page, in both locales. The edit page takes the
//   photo's `filename` from the populated media document;
// - the same row at depth 1: the dashboard's "attention" reads in French
//   (src/lib/manager-dashboard.ts), whose Arabic read is depth 0.
// Since the switch to the native reads every one of them reads this module
// through src/cms/native-reads.ts, whose `withDraftRelations` fills in the
// collection, scene and media objects the default-depth and depth-1 consumers
// read (media through the media module's owner-media.ts).
//
// What "the latest draft" is, read from Payload 3.90.2 (findByID, then
// `replaceWithDraftIfAvailable`) and confirmed by the equivalence tests:
// 1. the main row must exist; without it the result is null, whatever the
//    version table holds;
// 2. among the product's version rows whose own status is 'draft', and that
//    are either flagged `latest` or were written after the main row
//    (`_v.updated_at` > main `updated_at`), the most recently written one
//    (`_v.updated_at`, then `_v.created_at`, descending) replaces the main row;
// 3. when no such version exists the main row itself is returned. That is the
//    case of a product whose latest version is its published one.
// So a published product edited as a draft reads as the draft (`_status`
// 'draft', latest ≠ published), and a hidden product reads as its hiding
// version. The document id is always the product id, never the version id.
//
// Locale rows belong to the row that was chosen: a version has its own locale
// rows and its own image rows. One locale, no fallback: `name` and
// `description` are `undefined` when the chosen row has no locale row for that
// locale, `null` when it has one without a value.
//
// Differences, all in the direction of stricter checking:
// - one statement, so the choice and the chosen row come from one snapshot;
//   Payload reads the main row, then the version, in two statements;
// - when two candidate versions share both timestamps, the higher version id
//   wins here; Payload leaves that order to PostgreSQL;
// - a version image row without its array row id (`_uuid` NULL or empty)
//   refuses the result; Payload falls back to the row's serial id;
// - the three amounts must be whole numbers in the safe-integer range; the
//   id must be a positive 32-bit integer and the locale 'fr' or 'ar', checked
//   before any statement. (The scene order is no difference: it is the number
//   Payload returns for every stored value, NaN and the infinities included;
//   see shared.ts);
// - failures are NativeOperationError values with a fixed message.

import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import {
  MAIN_PRODUCT_COLUMNS, VERSION_PRODUCT_COLUMNS, isCatalogLocale, isRowId, mainLocaleJoin, productFromRow, requireArgument, requireOwner, selectRows, unreadable,
  versionLocaleJoin, type CatalogLocale, type ProductRecord,
} from './shared'

export const PRODUCT_DRAFT_OPERATION = 'catalog.product-draft'

/** $1 = product id, $2 = locale. At most one row: the chosen version, or else the main row. */
export const PRODUCT_DRAFT_SQL = `WITH main AS (
  SELECT m.id, m.updated_at FROM public.jewelry_products m WHERE m.id = $1
), chosen AS (
  SELECT c.id
  FROM public._jewelry_products_v c
  JOIN main ON c.parent_id = main.id
  WHERE c.version__status = 'draft' AND (c.updated_at > main.updated_at OR c.latest = true)
  ORDER BY c.updated_at DESC, c.created_at DESC, c.id DESC
  LIMIT 1
)
SELECT main.id AS id,
  ${VERSION_PRODUCT_COLUMNS}
FROM main
JOIN chosen ON true
JOIN public._jewelry_products_v v ON v.id = chosen.id
${versionLocaleJoin(2)}
UNION ALL
SELECT p.id AS id,
  ${MAIN_PRODUCT_COLUMNS}
FROM public.jewelry_products p
${mainLocaleJoin(2)}
WHERE p.id = $1 AND NOT EXISTS (SELECT 1 FROM chosen)`

/** The latest draft of one product in one locale, for an authenticated active owner only; null when the product does not exist. */
export async function readProductDraftNative(db: Queryable, principal: OwnerPrincipal, id: number, locale: CatalogLocale): Promise<ProductRecord | null> {
  requireOwner(PRODUCT_DRAFT_OPERATION, principal)
  requireArgument(PRODUCT_DRAFT_OPERATION, isRowId(id) && isCatalogLocale(locale))
  const rows = await selectRows(db, PRODUCT_DRAFT_OPERATION, PRODUCT_DRAFT_SQL, [id, locale])
  if (rows.length === 0) return null
  if (rows.length !== 1) throw unreadable(PRODUCT_DRAFT_OPERATION)
  const product = productFromRow(PRODUCT_DRAFT_OPERATION, rows[0])
  if (product.id !== id) throw unreadable(PRODUCT_DRAFT_OPERATION)
  return product
}
