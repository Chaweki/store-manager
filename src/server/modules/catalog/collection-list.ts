// Native reads behind the Manager's collection lists, without Payload.
//
// Intended successors of two owner reads (src/lib/manager-collections.ts and
// the Manager product list page):
//
// 1. every collection's latest version, one locale, by name:
//      payload.find({ collection: 'jewelry-collections', draft: true, locale, fallbackLocale: false, depth: 0, sort: 'name', limit: 100, page, overrideAccess: false, user })
//    paged through with `allPages`;
// 2. who refers to each collection (the former `collectionUses`, already one SQL
//    statement run through Payload's database handle).
//
// Both serve the Manager through src/cms/native-reads.ts. The published collection rows (the
// main table) are not read here: that read belongs to the store module.
//
// Behaviour preserved:
// - a collection's latest version is its version row flagged `latest`,
//   whatever its status (Payload's `queryDrafts`); the document id is the
//   collection id. A collection published and then renamed as a draft shows
//   the draft name and `_status` 'draft';
// - one locale, no fallback: `name` is `undefined` without a locale row for
//   that locale, `null` with an empty one;
// - order: the name in the requested locale ascending (nameless last), then
//   the version row's `created_at` descending, which Payload appends;
// - references: for each collection that any product main row or any product
//   version names, the distinct product ids, and whether a version without a
//   product (`parent_id` NULL) names it.
//
// Differences, all in the direction of stricter checking:
// - one statement per read, so each comes from one snapshot;
// - ties on name and `created_at` are ordered by version id;
// - a `latest` version whose collection is gone (`parent_id` NULL) refuses the
//   list; Payload would return a document with a null id;
// - product ids are returned ascending and as checked integers;
// - failures are NativeOperationError values with a fixed message.

import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import {
  PRODUCT_STATUSES, isCatalogLocale, isIsoUtcMillis, isRowId, isoUtc, requireArgument, requireOwner, selectRows, unreadable,
  type CatalogLocale, type ProductStatus,
} from './shared'

export const COLLECTION_DRAFT_LIST_OPERATION = 'catalog.collection-draft-list'
export const COLLECTION_USES_OPERATION = 'catalog.collection-uses'

export type CollectionDraftRecord = {
  id: number
  stableId: string | null
  /** `undefined` without a locale row for the requested locale; `null` with an empty one. */
  name: string | null | undefined
  updatedAt: string | null
  createdAt: string | null
  _status: ProductStatus | null
}

export type CollectionUseRecord = {
  collection: number
  /** Products whose main row or any version names the collection, ascending. */
  products: number[]
  /** True when a product version without a product names the collection. */
  orphanVersions: boolean
}

/** $1 = locale. */
export const COLLECTION_DRAFT_LIST_SQL = `SELECT v.parent_id AS id,
  v.version_stable_id AS stable_id,
  (l.id IS NOT NULL) AS has_locale,
  l.version_name AS name,
  ${isoUtc('v.version_updated_at')} AS updated_at,
  ${isoUtc('v.version_created_at')} AS created_at,
  v.version__status::text AS status
FROM public._jewelry_collections_v v
LEFT JOIN public._jewelry_collections_v_locales l ON l._parent_id = v.id AND l._locale = $1::public._locales
WHERE v.latest = true
ORDER BY l.version_name ASC, v.created_at DESC, v.id DESC`

const nullableText = (value: unknown): value is string | null => value === null || typeof value === 'string'
const nullableTimestamp = (value: unknown): value is string | null => value === null || isIsoUtcMillis(value)

/** Maps one row of COLLECTION_DRAFT_LIST_SQL to the record, or throws. */
export function collectionDraftFromRow(row: Record<string, unknown>): CollectionDraftRecord {
  const { id, stable_id: stableId, has_locale: hasLocale, name, updated_at: updatedAt, created_at: createdAt, status } = row
  if (!isRowId(id) || !nullableText(stableId) || typeof hasLocale !== 'boolean' || !nullableText(name) || (!hasLocale && name !== null)
    || !nullableTimestamp(updatedAt) || !nullableTimestamp(createdAt)
    || !(status === null || (typeof status === 'string' && (PRODUCT_STATUSES as readonly string[]).includes(status)))) {
    throw unreadable(COLLECTION_DRAFT_LIST_OPERATION)
  }
  return { id, stableId, name: hasLocale ? name : undefined, updatedAt, createdAt, _status: status as ProductStatus | null }
}

/** Every collection's latest version in one locale, by name, for an authenticated active owner only. */
export async function readCollectionDraftListNative(db: Queryable, principal: OwnerPrincipal, locale: CatalogLocale): Promise<CollectionDraftRecord[]> {
  requireOwner(COLLECTION_DRAFT_LIST_OPERATION, principal)
  requireArgument(COLLECTION_DRAFT_LIST_OPERATION, isCatalogLocale(locale))
  const rows = await selectRows(db, COLLECTION_DRAFT_LIST_OPERATION, COLLECTION_DRAFT_LIST_SQL, [locale])
  return rows.map(collectionDraftFromRow)
}

/** No parameter. Product ids are aggregated as JSON text and parsed by this module. */
export const COLLECTION_USES_SQL = `SELECT r.collection_id AS collection_id,
  COALESCE(array_to_json(array_agg(DISTINCT r.product_id ORDER BY r.product_id) FILTER (WHERE r.product_id IS NOT NULL)), '[]'::json)::text AS products,
  bool_or(r.product_id IS NULL) AS orphan_versions
FROM (
  SELECT p.collection_id AS collection_id, p.id AS product_id FROM public.jewelry_products p WHERE p.collection_id IS NOT NULL
  UNION ALL
  SELECT v.version_collection_id AS collection_id, v.parent_id AS product_id FROM public._jewelry_products_v v WHERE v.version_collection_id IS NOT NULL
) r
GROUP BY r.collection_id
ORDER BY r.collection_id`

/** Maps one row of COLLECTION_USES_SQL to the record, or throws. */
export function collectionUseFromRow(row: Record<string, unknown>): CollectionUseRecord {
  const { collection_id: collection, products: text, orphan_versions: orphanVersions } = row
  let products: unknown
  try { products = typeof text === 'string' ? JSON.parse(text) : undefined } catch { products = undefined }
  if (!isRowId(collection) || typeof orphanVersions !== 'boolean' || !Array.isArray(products)
    || !products.every((id, index) => isRowId(id) && (index === 0 || id > (products as number[])[index - 1]))) {
    throw unreadable(COLLECTION_USES_OPERATION)
  }
  return { collection, products: products as number[], orphanVersions }
}

/** The references to every collection that has any, by collection id, for an authenticated active owner only. */
export async function readCollectionUsesNative(db: Queryable, principal: OwnerPrincipal): Promise<CollectionUseRecord[]> {
  requireOwner(COLLECTION_USES_OPERATION, principal)
  const rows = await selectRows(db, COLLECTION_USES_OPERATION, COLLECTION_USES_SQL, [])
  const uses = rows.map(collectionUseFromRow)
  for (let index = 1; index < uses.length; index++) if (uses[index].collection <= uses[index - 1].collection) throw unreadable(COLLECTION_USES_OPERATION)
  return uses
}
