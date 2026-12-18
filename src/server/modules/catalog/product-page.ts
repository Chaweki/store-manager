// Native read of the Manager's filtered, sorted, paged product list, without Payload.
//
// `readProductPageNative` equals, in `docs` and `totalDocs`, the Manager product
// list page's own query, which is a depth-0 read:
//   payload.find({ collection: 'jewelry-products', draft: true, locale: 'fr', fallbackLocale: false, depth: 0, limit: 25, page,
//                  where: productWhere(filters, liveIds), sort: productSort[filters.sort], overrideAccess: false, user })
// (src/lib/manager-products.ts). `readFilteredProductListNative` equals what the
// page collects with `allPages` for its price sorts (the same query, sort
// ['id'], depth 0).
//
// It does NOT replace the page's status helper (`productStatuses`,
// src/lib/manager-product-status.ts), which reads the same filtered set in
// French at depth 1 (populated collection, scene and media objects) and in
// Arabic by `id in ids` with a `select`. A switch of the page still needs
// those populated objects (media is the media module's) and an Arabic read: this module
// has no by-ids read; the same filters in locale 'ar' are not that read,
// because the search text would then match Arabic names.
// Both serve the Manager through src/cms/native-reads.ts; the status helper is
// `productStatusesNative` (src/lib/manager-product-status.ts) since the switch.
//
// This is not a translator of Payload's `Where`. The filters are a closed,
// typed set, each mapped to one fixed SQL predicate whose value is bound:
// - `q`: the search text. Payload's `contains` on the name of the requested
//   locale or on the slug: `ILIKE '%' || q || '%'`. As in Payload the text is
//   not escaped, so `%`, `_` and `\` keep their LIKE meaning (observed
//   behaviour, reproduced; the value is bound, never part of the statement);
// - `collection`: the latest version's collection id;
// - `status`: 'published' keeps the products visitors can read (a published
//   main row), 'draft' the others. Payload receives those ids as a list read
//   just before (`liveProductIds`); here the same set is read in the same
//   statement, so the list and the status come from one snapshot.
// The sort is one of a closed set mapped to literal ORDER BY clauses
// (PRODUCT_PAGE_ORDER): Payload's `productSort` columns, then the version
// row's `created_at` descending that Payload appends, then the version id.
//
// As in the other lists, a row is a product's version flagged `latest`, and
// its document id is the product id.
//
// Differences from Payload's result:
// - one statement: the count and the page come from one snapshot;
// - only `docs` and `totalDocs` are Payload's facts. `totalPages` here is
//   ceil(totalDocs / limit), which is Payload's value whenever there is at
//   least one match. Without any match Payload answers 1 or 0 depending on
//   whether the query needed a join (a search text or the name sort), and for
//   a page past the end of a joined query it reports no match at all; this
//   read always reports the real total and 0 pages for no match. The Manager
//   page clamps the page with the totals of page 1 and never reads past the
//   end;
// - `limit` must be 1 to 100, `page` a positive safe integer, `q` at most 100
//   characters without a NUL, `collection` a positive 32-bit integer; all are
//   checked before any statement;
// - rows that tie on every sort column are ordered by version id;
// - a `latest` version whose product is gone (`parent_id` NULL) is counted in
//   `totalDocs` and refuses only the page it lands on (the complete lists
//   always refuse; Payload returns a document with `id: null`);
// - every option is read once into a local, and only the locals are checked
//   and bound;
// - failures are NativeOperationError values with a fixed message.

import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import {
  VERSION_PRODUCT_COLUMNS, isCatalogLocale, isRowId, productFromRow, requireArgument, requireOwner, selectRows, unreadable, versionLocaleJoin,
  type CatalogLocale, type ProductRecord,
} from './shared'

export const PRODUCT_PAGE_OPERATION = 'catalog.product-page'
export const PRODUCT_PAGE_MAX_LIMIT = 100
export const PRODUCT_PAGE_MAX_SEARCH_LENGTH = 100

export const PRODUCT_PAGE_SORTS = Object.freeze(['recent', 'oldest', 'name', 'price-asc', 'price-desc', 'id'] as const)
export type ProductPageSort = (typeof PRODUCT_PAGE_SORTS)[number]

export const PRODUCT_PAGE_STATUSES = Object.freeze(['all', 'published', 'draft'] as const)
export type ProductPageStatus = (typeof PRODUCT_PAGE_STATUSES)[number]

export type ProductPageFilters = {
  /** Search text, or null for no search. */
  q: string | null
  /** Collection id of the latest version, or null for every collection. */
  collection: number | null
  status: ProductPageStatus
}

export type ProductPage = {
  docs: ProductRecord[]
  totalDocs: number
  totalPages: number
  page: number
  limit: number
}

/** Literal ORDER BY clauses. The key is validated against this closed set; no input reaches the SQL text. */
export const PRODUCT_PAGE_ORDER: Readonly<Record<ProductPageSort, string>> = Object.freeze({
  recent: 'v.version_updated_at DESC, v.parent_id DESC, v.created_at DESC, v.id DESC',
  oldest: 'v.version_updated_at ASC, v.parent_id ASC, v.created_at DESC, v.id DESC',
  name: 'l.version_name ASC, v.parent_id ASC, v.created_at DESC, v.id DESC',
  'price-asc': 'v.version_price_minor ASC, v.parent_id ASC, v.created_at DESC, v.id DESC',
  'price-desc': 'v.version_price_minor DESC, v.parent_id DESC, v.created_at DESC, v.id DESC',
  id: 'v.parent_id ASC, v.created_at DESC, v.id DESC',
})

const LIVE = `SELECT live.id FROM public.jewelry_products live WHERE live._status = 'published'`

function productPageSql(sort: ProductPageSort): string {
  return `WITH matched AS (
  SELECT v.id AS version_id, row_number() OVER (ORDER BY ${PRODUCT_PAGE_ORDER[sort]}) AS position
  FROM public._jewelry_products_v v
  ${versionLocaleJoin(1)}
  WHERE v.latest = true
    AND ($2::text IS NULL OR (l.version_name ILIKE '%' || $2::text || '%' OR v.version_slug ILIKE '%' || $2::text || '%'))
    AND ($3::integer IS NULL OR v.version_collection_id = $3::integer)
    AND ($4::text = 'all'
      OR ($4::text = 'published' AND v.parent_id IN (${LIVE}))
      OR ($4::text = 'draft' AND (v.parent_id NOT IN (${LIVE}) OR v.parent_id IS NULL)))
), total AS (
  SELECT count(*)::integer AS total_docs FROM matched
), entries AS (
  SELECT m.position AS position, v.parent_id AS id,
  ${VERSION_PRODUCT_COLUMNS}
  FROM matched m
  JOIN public._jewelry_products_v v ON v.id = m.version_id
  ${versionLocaleJoin(1)}
  WHERE m.position > ($6::bigint - 1) * $5::bigint AND m.position <= $6::bigint * $5::bigint
)
SELECT total.total_docs, entries.position::text AS position_text, entries.*
FROM total
LEFT JOIN entries ON true
ORDER BY entries.position`
}

/**
 * One constant statement per sort.
 * $1 = locale, $2 = search text or NULL, $3 = collection id or NULL, $4 = status, $5 = limit, $6 = page.
 * Always at least one row: the count, joined to the page's rows when it has any.
 */
export const PRODUCT_PAGE_SQL: Readonly<Record<ProductPageSort, string>> = Object.freeze({
  recent: productPageSql('recent'),
  oldest: productPageSql('oldest'),
  name: productPageSql('name'),
  'price-asc': productPageSql('price-asc'),
  'price-desc': productPageSql('price-desc'),
  id: productPageSql('id'),
})

function member<T extends string>(value: unknown, members: readonly T[]): value is T {
  return typeof value === 'string' && (members as readonly string[]).includes(value)
}

function validSearch(q: unknown): boolean {
  return q === null || (typeof q === 'string' && q.length >= 1 && q.length <= PRODUCT_PAGE_MAX_SEARCH_LENGTH && !q.includes('\0'))
}

type PageArguments = { locale: CatalogLocale; sort: ProductPageSort; q: string | null; collection: number | null; status: ProductPageStatus; limit: number; page: number }

// One page that no list can exceed: positions are counted by PostgreSQL, the bound is a 32-bit count.
const WHOLE_LIST_LIMIT = 2_147_483_647

/**
 * Reads every option exactly once into locals and validates the locals, so that
 * what is checked is what is bound (an options object may be backed by accessors).
 * `paged` takes `limit` (1 to PRODUCT_PAGE_MAX_LIMIT) and `page` from the caller.
 */
function pageArguments(options: unknown, paged: boolean): PageArguments {
  requireArgument(PRODUCT_PAGE_OPERATION, typeof options === 'object' && options !== null)
  const given = options as { locale?: unknown; sort?: unknown; filters?: unknown; limit?: unknown; page?: unknown }
  const locale = given.locale, sort = given.sort, filters = given.filters
  const limit = paged ? given.limit : WHOLE_LIST_LIMIT
  const page = paged ? given.page : 1
  requireArgument(PRODUCT_PAGE_OPERATION, typeof filters === 'object' && filters !== null)
  const { q, collection, status } = filters as { q?: unknown; collection?: unknown; status?: unknown }
  requireArgument(PRODUCT_PAGE_OPERATION, isCatalogLocale(locale) && member(sort, PRODUCT_PAGE_SORTS)
    && validSearch(q) && (collection === null || isRowId(collection)) && member(status, PRODUCT_PAGE_STATUSES)
    && typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 1 && (!paged || limit <= PRODUCT_PAGE_MAX_LIMIT)
    && typeof page === 'number' && Number.isSafeInteger(page) && page >= 1)
  return { locale, sort, q, collection, status, limit, page } as PageArguments
}

async function read(db: Queryable, { locale, sort, q, collection, status, limit, page }: PageArguments): Promise<ProductPage> {
  const rows = await selectRows(db, PRODUCT_PAGE_OPERATION, PRODUCT_PAGE_SQL[sort], [locale, q, collection, status, limit, page])
  if (rows.length === 0) throw unreadable(PRODUCT_PAGE_OPERATION)
  const totalDocs = rows[0].total_docs
  if (typeof totalDocs !== 'number' || !Number.isSafeInteger(totalDocs) || totalDocs < 0) throw unreadable(PRODUCT_PAGE_OPERATION)
  if (rows.some((row) => row.total_docs !== totalDocs)) throw unreadable(PRODUCT_PAGE_OPERATION)
  const empty = rows.length === 1 && rows[0].position_text === null
  const docs = empty ? [] : rows.map((row) => productFromRow(PRODUCT_PAGE_OPERATION, row))
  // One snapshot: the page holds exactly the rows the count leaves after the offset, at consecutive positions.
  const offset = (page - 1) * limit
  const expected = Number.isSafeInteger(offset) ? Math.max(0, Math.min(limit, totalDocs - offset)) : 0
  if (docs.length !== expected) throw unreadable(PRODUCT_PAGE_OPERATION)
  // `position` is a bigint, read as text so that no driver type parser takes part.
  if (!empty && rows.some((row, index) => row.position_text !== String(offset + index + 1))) throw unreadable(PRODUCT_PAGE_OPERATION)
  return { docs, totalDocs, totalPages: Math.ceil(totalDocs / limit), page, limit }
}

/** One page of the filtered, sorted list of latest versions, for an authenticated active owner only. */
export async function readProductPageNative(
  db: Queryable, principal: OwnerPrincipal, options: { locale: CatalogLocale; sort: ProductPageSort; filters: ProductPageFilters; limit: number; page: number },
): Promise<ProductPage> {
  requireOwner(PRODUCT_PAGE_OPERATION, principal)
  return read(db, pageArguments(options, true))
}

/** Every match of the same filters in the same order (what the Manager reads with `allPages`), for an authenticated active owner only. */
export async function readFilteredProductListNative(
  db: Queryable, principal: OwnerPrincipal, options: { locale: CatalogLocale; sort: ProductPageSort; filters: ProductPageFilters },
): Promise<ProductRecord[]> {
  requireOwner(PRODUCT_PAGE_OPERATION, principal)
  return (await read(db, pageArguments(options, false))).docs
}
