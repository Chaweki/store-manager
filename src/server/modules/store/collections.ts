// Native reads of the collections' main table, without Payload.
//
// The owner read serves the product editor through src/cms/native-reads.ts; the
// public read serves the owner previews there (`readPreviewCatalogRows`).
// Both reads use only `jewelry_collections` and
// `jewelry_collections_locales`. The draft and version read model
// (`_jewelry_collections_v*`, the Manager's lists read with `draft: true`) is
// not here.
//
// 1. `readPublicCollectionsNative` — the successor of the collections statement
//    of the public reader (`SELECT id, stable_id AS "stableId" FROM
//    public.jewelry_collections ORDER BY id`, src/cms/storefront-reader.ts) and
//    of the public catalogue's `find` on `jewelry-collections` with
//    `overrideAccess: true` (src/cms/catalog.ts), which only builds an
//    id → stableId map to label published products.
//
//    Both existing reads return EVERY row of the main table, whatever its
//    `_status`: a collection that was never published is included. This read
//    preserves that exactly; it does not filter on `_status`. `stable_id` is
//    nullable in the table, and the catalogue skips a product whose collection
//    has no string identifier, so null is returned as null rather than refusing
//    the public catalogue.
//
// 2. `readPublishedCollectionsForOwnerNative` — the successor of the product
//    editor's `find({ collection: 'jewelry-collections', locale: 'fr',
//    fallbackLocale: false, overrideAccess: false, user, where: { _status:
//    { equals: 'published' } }, limit: 100, page })` read through `allPages`.
//    It returns the published rows with their French name, newest first
//    (Payload's default `-createdAt`; `id DESC` breaks a tie, which Payload
//    leaves to PostgreSQL), unpaginated. The main table holds the published
//    content: a pending draft of a published collection lives only in the
//    version tables and is not returned. A published row without a French name
//    is returned with `nameFr: null` (no fallback to Arabic), as Payload does;
//    the editor leaves it out.
//
//    The caller is a Manager page, so the read takes an owner principal and
//    re-checks it before any statement. That is stricter than Payload, whose
//    `publishedOnly` access would also show published rows to a visitor.
//
//    The product editor does not always make that read: when the runtime
//    identity (DJS_RUNTIME_IDENTITY) is 'manager' and the database mode
//    (DJS_DATABASE_MODE) is 'local' or 'test', it skips it and lists no
//    collection (src/app/(manager)/manager/[id]/edit/page.tsx, lines 30-31).
//    That branch is the page's, not this module's: a later switch must decide
//    what to do with it.
//
// 3. `readCollectionExistsForOwnerNative` — the successor of the
//    move route's target check (src/app/(manager)/manager/api/collections/[id]/products/route.ts):
//    `findByID({ collection: 'jewelry-collections', id, draft: false, depth: 0,
//    overrideAccess: false, user, disableErrors: true })`, of which the route
//    uses only whether a document came back. For an active owner Payload's
//    `publishedOnly` access is `true`, so that read finds the main row whatever
//    its `_status`: a collection that was never published exists too. This read
//    preserves that: it asks whether the main row with that id exists, and
//    nothing else. It takes an owner principal and re-checks it, and refuses an
//    id that is not a positive int4 (`invalid`) before any statement; the route
//    sends none of those (it answers "Collection not found" first).
//
// 4. `readNamedCollectionsForOwnerNative` — the owner store preview's successor
//    of the storefront's named collections (profile file 21's view,
//    database/v3/profile/21-public-collections.sql): every collection's id and key,
//    whatever its status (as read 1), and both names for a published collection
//    with a key and both names only, by id. Unlike the view, it does not ask
//    for a published piece: the preview lists the owner's draft pieces too, and
//    its projection keeps a collection only when one of the pieces it shows is
//    in it. It answers null, before reading any collection, when file 21 is not
//    installed (an installation made before it): the preview then shows no
//    collection, as the storefront does. Each piece's first publication (file
//    20's table, `readFirstPublicationsForOwnerNative`) orders a collection's
//    pieces.
//
// Enums are cast to text; the status and the locale are bound values. One
// unreadable row refuses the whole result.

import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { NativeOperationError } from '../../security/native-error'
import { distinctIds, positiveId, requireOwner, rowObject, selectRows, unreadable } from './shared'

export const STORE_COLLECTIONS_PUBLIC_OPERATION = 'store.collections.public'
export const STORE_COLLECTIONS_PUBLISHED_OPERATION = 'store.collections.published'
export const STORE_COLLECTION_EXISTS_OPERATION = 'store.collections.exists'
export const STORE_COLLECTIONS_NAMED_OPERATION = 'store.collections.named'
export const STORE_FIRST_PUBLICATIONS_OPERATION = 'store.first-publications'

/** Every id of the table is a PostgreSQL `serial` (int4) value. */
const MAX_INT4 = 2_147_483_647

/** $1 = the collection id. The main row only: whether it exists, whatever its status. */
export const STORE_COLLECTION_EXISTS_SQL = `SELECT c.id
FROM public.jewelry_collections c
WHERE c.id = $1`

export const STORE_COLLECTIONS_PUBLIC_SQL = `SELECT c.id,
  c.stable_id
FROM public.jewelry_collections c
ORDER BY c.id`

export const STORE_COLLECTIONS_PUBLISHED_SQL = `SELECT c.id,
  l.name AS name_fr
FROM public.jewelry_collections c
LEFT JOIN public.jewelry_collections_locales l ON l._parent_id = c.id AND l._locale::text = $2
WHERE c._status::text = $1
ORDER BY c.created_at DESC, c.id DESC`

/**
 * Whether profile file 21 is installed: the storefront's collections view has both name columns. The same lookup as
 * src/cms/storefront-reader.ts COLLECTION_NAMES_PRESENT_SQL (which this module cannot import; collections.test.ts compares them).
 */
export const STORE_COLLECTION_NAMES_PRESENT_SQL = `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'djs_v3_storefront_collections' AND c.relkind = 'v'
    AND a.attname IN ('name_fr', 'name_ar') AND a.attnum > 0 AND NOT a.attisdropped
  HAVING pg_catalog.count(*) = 2) AS present`

/** $1 = 'published'. Every collection's id and key; both names for a published one with a key and both names, by id. */
export const STORE_COLLECTIONS_NAMED_SQL = `SELECT c.id, c.stable_id,
  CASE WHEN c._status::text = $1 AND c.stable_id IS NOT NULL AND fr.name IS NOT NULL AND ar.name IS NOT NULL THEN fr.name END AS name_fr,
  CASE WHEN c._status::text = $1 AND c.stable_id IS NOT NULL AND fr.name IS NOT NULL AND ar.name IS NOT NULL THEN ar.name END AS name_ar
FROM public.jewelry_collections c
LEFT JOIN public.jewelry_collections_locales fr ON fr._parent_id = c.id AND fr._locale::text = 'fr'
LEFT JOIN public.jewelry_collections_locales ar ON ar._parent_id = c.id AND ar._locale::text = 'ar'
ORDER BY c.id`

/** Every recorded first publication (profile file 20's table), by piece, as fixed-format UTC text. */
export const STORE_FIRST_PUBLICATIONS_SQL = `SELECT f.product_id AS id, pg_catalog.to_char(f.first_published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS first_published_at
FROM public.djs_v3_product_first_publication f
ORDER BY f.product_id`

const UTC_TEXT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

/** The bound values of STORE_COLLECTIONS_PUBLISHED_SQL: the status, then the locale of the name. */
export const STORE_COLLECTIONS_PUBLISHED_VALUES: readonly [string, string] = ['published', 'fr']

export type PublicCollectionRecord = { readonly id: number; readonly stableId: string | null }
/** A collection's id and key (null when it has none); both names when it is public (published, a key, both names), else neither. */
export type NamedCollectionRecord = { readonly id: number; readonly stableId: string | null; readonly nameFr: string | null; readonly nameAr: string | null }
export type FirstPublicationRecord = { readonly id: number; readonly firstPublishedAt: string }
export type PublishedCollectionRecord = { readonly id: number; readonly nameFr: string | null }

/** Maps one row of STORE_COLLECTIONS_PUBLIC_SQL to a record, or throws a NativeOperationError. */
export function publicCollectionFromRow(row: unknown, operation: string = STORE_COLLECTIONS_PUBLIC_OPERATION): PublicCollectionRecord {
  const { id, stable_id: stableId } = rowObject(row, operation)
  if (!positiveId(id) || !(stableId === null || typeof stableId === 'string')) throw unreadable(operation)
  return { id, stableId }
}

/** Maps one row of STORE_COLLECTIONS_PUBLISHED_SQL to a record, or throws a NativeOperationError. */
export function publishedCollectionFromRow(row: unknown, operation: string = STORE_COLLECTIONS_PUBLISHED_OPERATION): PublishedCollectionRecord {
  const { id, name_fr: nameFr } = rowObject(row, operation)
  if (!positiveId(id) || !(nameFr === null || typeof nameFr === 'string')) throw unreadable(operation)
  return { id, nameFr }
}

/** Every row of the main collections table, by id, for the public catalogue. No principal. */
export async function readPublicCollectionsNative(db: Queryable): Promise<PublicCollectionRecord[]> {
  const rows = await selectRows(db, STORE_COLLECTIONS_PUBLIC_OPERATION, STORE_COLLECTIONS_PUBLIC_SQL)
  return distinctIds(STORE_COLLECTIONS_PUBLIC_OPERATION, rows.map((row) => publicCollectionFromRow(row)))
}

/** The published collections with their French name, newest first, for an authenticated active owner only. */
export async function readPublishedCollectionsForOwnerNative(db: Queryable, principal: OwnerPrincipal): Promise<PublishedCollectionRecord[]> {
  requireOwner(STORE_COLLECTIONS_PUBLISHED_OPERATION, principal)
  const rows = await selectRows(db, STORE_COLLECTIONS_PUBLISHED_OPERATION, STORE_COLLECTIONS_PUBLISHED_SQL, STORE_COLLECTIONS_PUBLISHED_VALUES)
  return distinctIds(STORE_COLLECTIONS_PUBLISHED_OPERATION, rows.map((row) => publishedCollectionFromRow(row)))
}

/**
 * Whether the collection's main row exists, whatever its status, for an authenticated active owner only. At most one
 * row can match (the primary key); a row that is not that id, or two rows, refuse the result (`unreadable`).
 */
export async function readCollectionExistsForOwnerNative(db: Queryable, principal: OwnerPrincipal, id: number): Promise<boolean> {
  requireOwner(STORE_COLLECTION_EXISTS_OPERATION, principal)
  if (!positiveId(id) || id > MAX_INT4) throw new NativeOperationError(STORE_COLLECTION_EXISTS_OPERATION, 'invalid')
  const rows = await selectRows(db, STORE_COLLECTION_EXISTS_OPERATION, STORE_COLLECTION_EXISTS_SQL, [id])
  if (rows.length > 1 || rows.some((row) => row.id !== id)) throw unreadable(STORE_COLLECTION_EXISTS_OPERATION)
  return rows.length === 1
}

/**
 * Every collection's id and key, with both names for a public one, for an authenticated active owner only (the
 * store preview), or null when profile file 21 is not installed. A row that is not that shape refuses the result.
 */
export async function readNamedCollectionsForOwnerNative(db: Queryable, principal: OwnerPrincipal): Promise<NamedCollectionRecord[] | null> {
  requireOwner(STORE_COLLECTIONS_NAMED_OPERATION, principal)
  const present = await selectRows(db, STORE_COLLECTIONS_NAMED_OPERATION, STORE_COLLECTION_NAMES_PRESENT_SQL)
  if (present.length !== 1 || typeof present[0].present !== 'boolean') throw unreadable(STORE_COLLECTIONS_NAMED_OPERATION)
  if (!present[0].present) return null
  const rows = await selectRows(db, STORE_COLLECTIONS_NAMED_OPERATION, STORE_COLLECTIONS_NAMED_SQL, ['published'])
  return distinctIds(STORE_COLLECTIONS_NAMED_OPERATION, rows.map((row) => {
    const { id, stable_id: stableId, name_fr: nameFr, name_ar: nameAr } = rowObject(row, STORE_COLLECTIONS_NAMED_OPERATION)
    const named = typeof nameFr === 'string' && typeof nameAr === 'string'
    if (!positiveId(id) || (stableId !== null && typeof stableId !== 'string') || !(named || (nameFr === null && nameAr === null)) || (named && stableId === null)) throw unreadable(STORE_COLLECTIONS_NAMED_OPERATION)
    return { id, stableId, nameFr, nameAr }
  }))
}

/** Every recorded first publication, for an authenticated active owner only (profile file 20 must be installed). */
export async function readFirstPublicationsForOwnerNative(db: Queryable, principal: OwnerPrincipal): Promise<FirstPublicationRecord[]> {
  requireOwner(STORE_FIRST_PUBLICATIONS_OPERATION, principal)
  const rows = await selectRows(db, STORE_FIRST_PUBLICATIONS_OPERATION, STORE_FIRST_PUBLICATIONS_SQL)
  return distinctIds(STORE_FIRST_PUBLICATIONS_OPERATION, rows.map((row) => {
    const { id, first_published_at: firstPublishedAt } = rowObject(row, STORE_FIRST_PUBLICATIONS_OPERATION)
    if (!positiveId(id) || typeof firstPublishedAt !== 'string' || !UTC_TEXT.test(firstPublishedAt)) throw unreadable(STORE_FIRST_PUBLICATIONS_OPERATION)
    return { id, firstPublishedAt }
  }))
}
