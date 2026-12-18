// Native read of one page of a product's version history, without Payload.
//
// Intended successor of the owner reads of the Manager's history page
//   payload.findVersions({ collection: 'jewelry-products', where: { parent: { equals: id } }, sort: '-id', limit, page, depth: 0, overrideAccess: false, user })
// (limit 1 for the newest version id the restore request must name, limit 25
// for the list). It serves that page through src/cms/native-reads.ts, and it
// changes nothing on the restore path: it only reads.
//
// `readProductHasPublishedVersionNative` is the second read of
// the former `isNeverPublished`, which the
// detail page asks through the same adapter:
//   payload.findVersions({ collection: 'jewelry-products', where: { and: [{ parent: { equals: id } }, { 'version._status': { equals: 'published' } }] }, limit: 1, depth: 0, overrideAccess: false, user })
// whose `totalDocs > 0` it answers, as one EXISTS: no version row is parsed.
//
// Behaviour preserved from the Payload read:
// - owner only (the collection's read access gates its versions);
// - every version row of the product, newest id first: drafts, published
//   versions, and the rows a restore or an activation wrote;
// - each entry carries the version row's own id, `createdAt`, `updatedAt`,
//   `latest`, `snapshot` and `publishedLocale`, and under `version` the
//   product fields that version stored, with that version's own locale row
//   and image rows (a historical revision keeps its own texts and photos);
// - one locale, no fallback, as in the other reads of this folder. The
//   Manager's call names no locale and so reads the default one, 'fr';
// - the paging facts are Payload's: `totalDocs`, `totalPages` (1 when there
//   is no version at all), `page`, `limit`, `pagingCounter`, `hasPrevPage`,
//   `hasNextPage`, `prevPage`, `nextPage`. A page past the end has no entry
//   and keeps the real totals.
//
// Differences, all in the direction of stricter checking:
// - one statement: the count and the page come from one snapshot (Payload
//   counts in a second statement);
// - `limit` must be 1 to 100 and `page` a positive safe integer; Payload's
//   "limit 0 = everything" is not offered;
// - the number of entries must be the one the count implies;
// - amounts, ids, enums and timestamps are checked as in the other reads;
// - failures are NativeOperationError values with a fixed message.

import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import {
  CATALOG_LOCALES, VERSION_PRODUCT_COLUMNS, isCatalogLocale, isIsoUtcMillis, isRowId, isoUtc, productFieldsFromRow, requireArgument, requireOwner, selectRows,
  unreadable, versionLocaleJoin, type CatalogLocale, type ProductFieldsRecord,
} from './shared'

export const PRODUCT_VERSIONS_OPERATION = 'catalog.product-versions'
export const PRODUCT_VERSIONS_MAX_LIMIT = 100

export type ProductVersionRecord = {
  /** The version row's id: what a restore names. */
  id: number
  /** The product id (depth 0). */
  parent: number
  version: ProductFieldsRecord
  createdAt: string
  updatedAt: string
  snapshot: boolean | null
  publishedLocale: CatalogLocale | null
  latest: boolean | null
}

export type ProductVersionsPage = {
  docs: ProductVersionRecord[]
  totalDocs: number
  totalPages: number
  page: number
  limit: number
  pagingCounter: number
  hasPrevPage: boolean
  hasNextPage: boolean
  prevPage: number | null
  nextPage: number | null
}

/**
 * $1 = product id, $2 = locale, $3 = limit, $4 = page.
 * Always at least one row: the count, joined to the page's rows when it has any.
 */
export const PRODUCT_VERSIONS_SQL = `WITH total AS (
  SELECT count(*)::integer AS total_docs FROM public._jewelry_products_v t WHERE t.parent_id = $1
), entries AS (
  SELECT v.id AS version_id,
    v.parent_id AS parent_id,
    ${isoUtc('v.created_at')} AS row_created_at,
    ${isoUtc('v.updated_at')} AS row_updated_at,
    v.snapshot AS snapshot,
    v.published_locale::text AS published_locale,
    v.latest AS latest,
    ${VERSION_PRODUCT_COLUMNS}
  FROM public._jewelry_products_v v
  ${versionLocaleJoin(2)}
  WHERE v.parent_id = $1
  ORDER BY v.id DESC
  LIMIT $3::bigint OFFSET ($4::bigint - 1) * $3::bigint
)
SELECT total.total_docs, entries.*
FROM total
LEFT JOIN entries ON true
ORDER BY entries.version_id DESC NULLS LAST`

function nullableBoolean(value: unknown): value is boolean | null {
  return value === null || typeof value === 'boolean'
}

/** Maps one row of PRODUCT_VERSIONS_SQL that carries a version to its entry, or throws. */
export function productVersionFromRow(row: Record<string, unknown>): ProductVersionRecord {
  const version = productFieldsFromRow(row)
  const publishedLocale = row.published_locale
  if (version === null || !isRowId(row.version_id) || !isRowId(row.parent_id)
    || !isIsoUtcMillis(row.row_created_at) || !isIsoUtcMillis(row.row_updated_at)
    || !nullableBoolean(row.snapshot) || !nullableBoolean(row.latest)
    || !(publishedLocale === null || isCatalogLocale(publishedLocale))) {
    throw unreadable(PRODUCT_VERSIONS_OPERATION)
  }
  return {
    id: row.version_id, parent: row.parent_id, version, createdAt: row.row_created_at, updatedAt: row.row_updated_at,
    snapshot: row.snapshot, publishedLocale, latest: row.latest,
  }
}

/** One page of a product's versions in one locale, newest first, for an authenticated active owner only. */
export async function readProductVersionsNative(
  db: Queryable, principal: OwnerPrincipal, id: number, options: { limit: number; page: number; locale?: CatalogLocale },
): Promise<ProductVersionsPage> {
  requireOwner(PRODUCT_VERSIONS_OPERATION, principal)
  requireArgument(PRODUCT_VERSIONS_OPERATION, typeof options === 'object' && options !== null)
  // Each option is read once: what is checked is what is bound.
  const { limit, page, locale: givenLocale } = options
  const locale = givenLocale === undefined ? CATALOG_LOCALES[0] : givenLocale
  requireArgument(PRODUCT_VERSIONS_OPERATION, isRowId(id) && isCatalogLocale(locale)
    && Number.isSafeInteger(limit) && limit >= 1 && limit <= PRODUCT_VERSIONS_MAX_LIMIT
    && Number.isSafeInteger(page) && page >= 1)
  const rows = await selectRows(db, PRODUCT_VERSIONS_OPERATION, PRODUCT_VERSIONS_SQL, [id, locale, limit, page])
  if (rows.length === 0) throw unreadable(PRODUCT_VERSIONS_OPERATION)
  const totalDocs = rows[0].total_docs
  if (typeof totalDocs !== 'number' || !Number.isSafeInteger(totalDocs) || totalDocs < 0) throw unreadable(PRODUCT_VERSIONS_OPERATION)
  if (rows.some((row) => row.total_docs !== totalDocs)) throw unreadable(PRODUCT_VERSIONS_OPERATION)
  const docs = rows.length === 1 && rows[0].version_id === null ? [] : rows.map(productVersionFromRow)
  // One snapshot: the page holds exactly the entries the count leaves after the offset.
  const offset = (page - 1) * limit
  const expected = Number.isSafeInteger(offset) ? Math.max(0, Math.min(limit, totalDocs - offset)) : 0
  if (docs.length !== expected || docs.some((entry) => entry.parent !== id)) throw unreadable(PRODUCT_VERSIONS_OPERATION)
  for (let index = 1; index < docs.length; index++) if (docs[index].id >= docs[index - 1].id) throw unreadable(PRODUCT_VERSIONS_OPERATION)
  // Payload's paging facts (@payloadcms/drizzle findMany): without any version the result is "page 1 of 1".
  const paged = totalDocs > 0
  const totalPages = paged ? Math.ceil(totalDocs / limit) : 1
  const hasPrevPage = paged && page > 1
  const hasNextPage = paged && totalPages > page
  return {
    docs, totalDocs, totalPages, page, limit, pagingCounter: paged ? offset + 1 : 1,
    hasPrevPage, hasNextPage, prevPage: hasPrevPage ? page - 1 : null, nextPage: hasNextPage ? page + 1 : null,
  }
}

export const PRODUCT_PUBLISHED_VERSION_OPERATION = 'catalog.product-published-version'

/** $1 = product id. Exactly one row: whether any version of the product was stored as published. */
export const PRODUCT_PUBLISHED_VERSION_SQL = `SELECT EXISTS (
  SELECT 1 FROM public._jewelry_products_v v WHERE v.parent_id = $1::integer AND v.version__status = 'published'
) AS published`

/** True when any retained version of the product is a published one (see the header), for an authenticated active owner only. */
export async function readProductHasPublishedVersionNative(db: Queryable, principal: OwnerPrincipal, id: number): Promise<boolean> {
  requireOwner(PRODUCT_PUBLISHED_VERSION_OPERATION, principal)
  requireArgument(PRODUCT_PUBLISHED_VERSION_OPERATION, isRowId(id))
  const rows = await selectRows(db, PRODUCT_PUBLISHED_VERSION_OPERATION, PRODUCT_PUBLISHED_VERSION_SQL, [id])
  const published = rows.length === 1 ? rows[0].published : undefined
  if (typeof published !== 'boolean') throw unreadable(PRODUCT_PUBLISHED_VERSION_OPERATION)
  return published
}
