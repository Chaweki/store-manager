// Native reads of the complete product lists, without Payload.
//
// Each read equals, document for document, what paging through this Payload
// owner read with `allPages` collects (limit 100 per page until the last one):
//
// 1. every product's latest version, one locale, at depth 0:
//      payload.find({ collection: 'jewelry-products', draft: true, locale, fallbackLocale: false, depth: 0, sort, limit: 100, page, overrideAccess: false, user })
//    - 'updated-desc' = sort ['-updatedAt', '-id']: the dashboard's list (src/lib/manager-dashboard.ts), read at depth 0 there too;
//    - 'name'         = sort 'name': the pricing page's list, depth 0 there too;
//    - 'created-desc' = no sort (Payload's default): the collections page's list, depth 0 there too;
//    - 'id'           = sort 'id': the order of the status helper (src/lib/manager-product-status.ts).
//      The helper itself reads French at depth 1 (populated collection, scene
//      and media objects) and Arabic by `id in ids` with a `select`. This
//      module returns ids only (depth 0) and has no by-ids read: a switch of
//      the helper still needs the populated objects (media is the media module's) and
//      would take the Arabic texts from the complete Arabic list instead;
// 2. the products visitors can read (`liveProductIds`), exactly:
//      payload.find({ ..., draft: false, where: { _status: { equals: 'published' } }, select: { _status: true }, sort: 'id' })
// 3. the published main rows, one locale, at depth 0 (collections page), exactly:
//      payload.find({ ..., draft: false, locale, where: { _status: { equals: 'published' } }, depth: 0 })
// 4. one product's latest version, one locale, at depth 0: the owner's product preview
//    (src/cms/catalog.ts, `previewId`), formerly
//      payload.find({ collection: 'jewelry-products', locale, fallbackLocale: false, draft: true, where: { id: { equals: id } }, limit: 100, page, depth: 0, overrideAccess: false, user })
//    With `draft: true` Payload 3.90.2 turns `where: { id }` into the version row's `parent`
//    (`appendVersionToQueryKey`) and `queryDrafts` adds `latest = true`: the rows of list 1 whose
//    product is `id`, in its default order ('created-desc'). So at most one row in a consistent
//    database, and none for a product without a `latest` version or an unknown id.
//
// The dashboard's "attention" detail reads (findByID at depth 1) are not
// covered by a list. The four serve the Manager through src/cms/native-reads.ts.
//
// What "every product's latest version" is, read from Payload 3.90.2
// (`queryDrafts`) and confirmed by the equivalence tests: the version rows
// flagged `latest`, whatever their status, each returned as a document whose
// id is the product id. This is NOT the rule of the single-product draft read
// (product-draft.ts): a list never looks at the main row. A product without a
// version row flagged `latest` is not in the list.
//
// Order, as Payload builds it (it appends the version row's `created_at`
// descending to every sort): see PRODUCT_LIST_ORDER. Sorting by name uses the
// name of the requested locale; rows without a name come last. Text order is
// the database's collation in both implementations.
//
// Differences, all in the direction of stricter checking:
// - one statement per list: the whole list comes from one snapshot, where
//   `allPages` issues one statement pair per hundred rows;
// - rows that tie on every sort column are ordered by version id here;
//   Payload leaves that order to PostgreSQL;
// - a `latest` version whose product is gone (`parent_id` NULL) refuses the
//   whole list; Payload would return a document with a null id;
// - the sort is one of a closed set mapped to literal ORDER BY clauses, and
//   the locale is checked then bound; amounts, ids, enums and timestamps are
//   checked as in the other reads;
// - failures are NativeOperationError values with a fixed message.

import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import {
  MAIN_PRODUCT_COLUMNS, VERSION_PRODUCT_COLUMNS, isCatalogLocale, isRowId, mainLocaleJoin, productFromRow, requireArgument, requireOwner, selectRows, unreadable,
  versionLocaleJoin, type CatalogLocale, type ProductRecord,
} from './shared'

export const PRODUCT_LIST_OPERATION = 'catalog.product-list'
export const PRODUCT_LATEST_VERSIONS_OPERATION = 'catalog.product-latest-versions'
export const LIVE_PRODUCT_IDS_OPERATION = 'catalog.live-product-ids'
export const PUBLISHED_PRODUCT_LIST_OPERATION = 'catalog.published-product-list'

export const PRODUCT_LIST_SORTS = Object.freeze(['updated-desc', 'name', 'id', 'created-desc'] as const)
export type ProductListSort = (typeof PRODUCT_LIST_SORTS)[number]

/** Literal ORDER BY clauses. The key is validated against this closed set; no input reaches the SQL text. */
export const PRODUCT_LIST_ORDER: Readonly<Record<ProductListSort, string>> = Object.freeze({
  'updated-desc': 'v.version_updated_at DESC, v.parent_id DESC, v.created_at DESC, v.id DESC',
  name: 'l.version_name ASC, v.created_at DESC, v.id DESC',
  id: 'v.parent_id ASC, v.created_at DESC, v.id DESC',
  'created-desc': 'v.version_created_at DESC, v.created_at DESC, v.id DESC',
})

function productListSql(sort: ProductListSort): string {
  return `SELECT v.parent_id AS id,
  ${VERSION_PRODUCT_COLUMNS}
FROM public._jewelry_products_v v
${versionLocaleJoin(1)}
WHERE v.latest = true
ORDER BY ${PRODUCT_LIST_ORDER[sort]}`
}

/** One constant statement per sort. $1 = locale. */
export const PRODUCT_LIST_SQL: Readonly<Record<ProductListSort, string>> = Object.freeze({
  'updated-desc': productListSql('updated-desc'),
  name: productListSql('name'),
  id: productListSql('id'),
  'created-desc': productListSql('created-desc'),
})

export function isProductListSort(value: unknown): value is ProductListSort {
  return typeof value === 'string' && (PRODUCT_LIST_SORTS as readonly string[]).includes(value)
}

/** Every product's latest version in one locale, complete and ordered, for an authenticated active owner only. */
export async function readProductListNative(db: Queryable, principal: OwnerPrincipal, options: { locale: CatalogLocale; sort: ProductListSort }): Promise<ProductRecord[]> {
  requireOwner(PRODUCT_LIST_OPERATION, principal)
  requireArgument(PRODUCT_LIST_OPERATION, typeof options === 'object' && options !== null)
  // Each option is read once: what is checked is what is used.
  const { locale, sort }: { locale: unknown; sort: unknown } = options
  requireArgument(PRODUCT_LIST_OPERATION, isCatalogLocale(locale) && isProductListSort(sort))
  const rows = await selectRows(db, PRODUCT_LIST_OPERATION, PRODUCT_LIST_SQL[sort as ProductListSort], [locale])
  return rows.map((row) => productFromRow(PRODUCT_LIST_OPERATION, row))
}

/** $1 = locale, $2 = product id. The rows of PRODUCT_LIST_SQL['created-desc'] whose product is $2, in the same order. */
export const PRODUCT_LATEST_VERSIONS_SQL = `SELECT v.parent_id AS id,
  ${VERSION_PRODUCT_COLUMNS}
FROM public._jewelry_products_v v
${versionLocaleJoin(1)}
WHERE v.latest = true AND v.parent_id = $2
ORDER BY ${PRODUCT_LIST_ORDER['created-desc']}`

/**
 * One product's latest version in one locale (list 4 in the header): every version row of that product flagged
 * `latest`, as documents whose id is the product id, for an authenticated active owner only. Empty for a product
 * without such a row or an unknown id; an id that is not a positive int4 is refused before any statement.
 */
export async function readProductLatestVersionsNative(db: Queryable, principal: OwnerPrincipal, options: { locale: CatalogLocale; id: number }): Promise<ProductRecord[]> {
  requireOwner(PRODUCT_LATEST_VERSIONS_OPERATION, principal)
  requireArgument(PRODUCT_LATEST_VERSIONS_OPERATION, typeof options === 'object' && options !== null)
  // Each option is read once: what is checked is what is used.
  const { locale, id }: { locale: unknown; id: unknown } = options
  requireArgument(PRODUCT_LATEST_VERSIONS_OPERATION, isCatalogLocale(locale) && isRowId(id))
  const rows = await selectRows(db, PRODUCT_LATEST_VERSIONS_OPERATION, PRODUCT_LATEST_VERSIONS_SQL, [locale, id])
  return rows.map((row) => {
    const product = productFromRow(PRODUCT_LATEST_VERSIONS_OPERATION, row)
    if (product.id !== id) throw unreadable(PRODUCT_LATEST_VERSIONS_OPERATION)
    return product
  })
}

/** No parameter. */
export const LIVE_PRODUCT_IDS_SQL = `SELECT p.id AS id
FROM public.jewelry_products p
WHERE p._status = 'published'
ORDER BY p.id`

/** The ids of the products visitors can read (published main rows), ascending, for an authenticated active owner only. */
export async function readLiveProductIdsNative(db: Queryable, principal: OwnerPrincipal): Promise<number[]> {
  requireOwner(LIVE_PRODUCT_IDS_OPERATION, principal)
  const rows = await selectRows(db, LIVE_PRODUCT_IDS_OPERATION, LIVE_PRODUCT_IDS_SQL, [])
  const ids: number[] = []
  for (const row of rows) {
    const id = row.id
    if (!isRowId(id) || (ids.length > 0 && id <= ids[ids.length - 1])) throw unreadable(LIVE_PRODUCT_IDS_OPERATION)
    ids.push(id)
  }
  return ids
}

/** $1 = locale. Payload's default order for a list without a sort: newest main row first. */
export const PUBLISHED_PRODUCT_LIST_SQL = `SELECT p.id AS id,
  ${MAIN_PRODUCT_COLUMNS}
FROM public.jewelry_products p
${mainLocaleJoin(1)}
WHERE p._status = 'published'
ORDER BY p.created_at DESC, p.id DESC`

/** The published main rows in one locale, newest first, for an authenticated active owner only. */
export async function readPublishedProductListNative(db: Queryable, principal: OwnerPrincipal, locale: CatalogLocale): Promise<ProductRecord[]> {
  requireOwner(PUBLISHED_PRODUCT_LIST_OPERATION, principal)
  requireArgument(PUBLISHED_PRODUCT_LIST_OPERATION, isCatalogLocale(locale))
  const rows = await selectRows(db, PUBLISHED_PRODUCT_LIST_OPERATION, PUBLISHED_PRODUCT_LIST_SQL, [locale])
  return rows.map((row) => {
    const product = productFromRow(PUBLISHED_PRODUCT_LIST_OPERATION, row)
    if (product._status !== 'published' || product.updatedAt === null || product.createdAt === null) throw unreadable(PUBLISHED_PRODUCT_LIST_OPERATION)
    return product
  })
}
