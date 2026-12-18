import type { User } from './owner-user'

import { ownerPrincipalFrom, type OwnerPrincipal } from '../server/auth/owner-principal'
import type { Queryable } from '../server/db/queryable'
import { readCollectionDraftListNative, readCollectionUsesNative } from '../server/modules/catalog/collection-list'
import { readProductDraftNative } from '../server/modules/catalog/product-draft'
import { readLiveProductIdsNative, readProductLatestVersionsNative, readProductListNative, readPublishedProductListNative } from '../server/modules/catalog/product-list'
import { readFilteredProductListNative, readProductPageNative } from '../server/modules/catalog/product-page'
import { readProductPublishedNative } from '../server/modules/catalog/product-published'
import { readProductHasPublishedVersionNative, readProductVersionsNative } from '../server/modules/catalog/product-versions'
import { readOwnerMediaLibraryNative } from '../server/modules/jewelry-media/library'
import { readOwnerMediaRecordsNative } from '../server/modules/jewelry-media/owner-media'
import { readCollectionExistsForOwnerNative, readFirstPublicationsForOwnerNative, readNamedCollectionsForOwnerNative, readPublicCollectionsNative, readPublishedCollectionsForOwnerNative } from '../server/modules/store/collections'
import { readStoreCurrencyForOwnerNative, readStoreCurrencyLockedForOwnerNative } from '../server/modules/store/currency'
import { readStoreSettingsForOwnerNative } from '../server/modules/store/settings'
import { readPublicScenesNative, readScenesNewestFirstNative } from '../server/modules/store/scenes'
import { NativeOperationError } from '../server/security/native-error'

// The Manager's reads, native: the Manager's runtime reaches the catalog,
// media-library and store read modules through this file only.
//
// Every read takes the request's authenticated owner session, as
// `ownerSession()` (session.ts) returns it, and runs on its `db`: the Manager's
// native database (`managerDatabase` in native-database.ts), the
// Manager's own database login. The owner principal is built from the
// session's user with `ownerPrincipalFrom`, and each module re-checks it before
// its statement. No Payload instance exists at runtime (tests pass a scripted
// pool as `db`).
//
// What each read replaces is stated in its module's header; the pages and
// libraries keep their own shaping (src/lib/manager-*.ts). Errors are the
// modules' `NativeOperationError` values with a fixed message: a page that
// caught the former Payload failure catches these the same way, and a page
// that let it reach the error boundary lets these reach it.
//
// Relations. A Payload read at depth 1 or more (the default depth is 2)
// replaces a relationship id with the related document when that document is
// found, and leaves the bare id when it is not. `withDraftRelations` does the
// same for what the Manager reads from those documents, for a product read
// with `draft: true`:
// - `collection`: the collection's latest version in the product's locale
//   (Payload populates a drafts-enabled collection with `draft: true`, which
//   reads the version flagged `latest`), as `readCollectionDraftListNative`
//   returns it: id, stableId, name, timestamps, _status;
// - `scene`: the scene row (id, sceneKey);
// - `primaryMedia` and each `images[].media`: the stored media record
//   (`readOwnerMediaRecordsNative`), of which the Manager reads filename,
//   width and height.
// `calculatedActivation` stays an id: every Manager reader takes the id from
// either form. The populated objects carry these fields only, not every field
// of Payload's documents.

export const NATIVE_READS_OPERATION = 'manager.native-reads'

/** The request's owner session, as `ownerSession()` returns it. Only its `db` and the user are used. */
export type NativeReadSession = { readonly db: Queryable; readonly user: User }

export type NativeLocale = 'fr' | 'ar'
export type NativeProduct = NonNullable<Awaited<ReturnType<typeof readProductDraftNative>>>
export type NativeProductImage = NativeProduct['images'][number]
export type NativeProductPage = Awaited<ReturnType<typeof readProductPageNative>>
export type NativeProductPageOptions = Parameters<typeof readProductPageNative>[2]
export type NativeProductFilters = NativeProductPageOptions['filters']
export type NativeFilteredListOptions = Parameters<typeof readFilteredProductListNative>[2]
export type NativeProductListOptions = Parameters<typeof readProductListNative>[2]
export type NativeProductVersions = Awaited<ReturnType<typeof readProductVersionsNative>>
export type NativeCollectionDraft = Awaited<ReturnType<typeof readCollectionDraftListNative>>[number]
export type NativeCollectionUse = Awaited<ReturnType<typeof readCollectionUsesNative>>[number]
export type NativePublishedCollection = Awaited<ReturnType<typeof readPublishedCollectionsForOwnerNative>>[number]
export type NativeScene = Awaited<ReturnType<typeof readScenesNewestFirstNative>>[number]
export type NativeStoreCurrency = Awaited<ReturnType<typeof readStoreCurrencyForOwnerNative>>
export type NativeStoreSettings = Awaited<ReturnType<typeof readStoreSettingsForOwnerNative>>
export type NativeMediaRecord = Awaited<ReturnType<typeof readOwnerMediaRecordsNative>> extends ReadonlyMap<number, infer R> ? R : never
export type NativeLibraryPhoto = Awaited<ReturnType<typeof readOwnerMediaLibraryNative>>[number]

/** A relationship as Payload returns it at depth 1 or more: the related record when found, the bare id when not, null when unset. */
export type NativeRelation<T> = T | number | null

export type PopulatedProductImage = Omit<NativeProductImage, 'media'> & { media: NativeRelation<NativeMediaRecord> }

/** A product read with `draft: true` at depth 1 or more, for the fields the Manager reads (see the header). */
export type PopulatedProduct = Omit<NativeProduct, 'collection' | 'scene' | 'primaryMedia' | 'images'> & {
  collection: NativeRelation<NativeCollectionDraft>
  scene: NativeRelation<NativeScene>
  primaryMedia: NativeRelation<NativeMediaRecord>
  images: PopulatedProductImage[]
}

/** A main row read at depth 1, for the one relation the detail page reads from it (see `withSceneRelation`). */
export type ProductWithScene = Omit<NativeProduct, 'scene'> & { scene: NativeRelation<NativeScene> }

/** The connection and principal of a session; refused before any statement when the user is no active owner. */
function context(session: NativeReadSession): { db: Queryable; principal: OwnerPrincipal } {
  const principal = ownerPrincipalFrom(session.user)
  if (!principal) throw new NativeOperationError(NATIVE_READS_OPERATION, 'forbidden')
  const db = session.db
  if (!db) throw new NativeOperationError(NATIVE_READS_OPERATION, 'unavailable')
  return { db, principal }
}

/** `liveProductIds` (src/lib/manager-product-status.ts): the products visitors can read, ascending. */
export async function readLiveProductIds(session: NativeReadSession): Promise<number[]> {
  const { db, principal } = context(session)
  return readLiveProductIdsNative(db, principal)
}

/** One page of the Manager product list's query (src/app/(manager)/manager/page.tsx). */
export async function readProductPage(session: NativeReadSession, options: NativeProductPageOptions): Promise<NativeProductPage> {
  const { db, principal } = context(session)
  return readProductPageNative(db, principal, options)
}

/** Every match of the product list's query, in the given order (its price sorts and its status helper). */
export async function readFilteredProductList(session: NativeReadSession, options: NativeFilteredListOptions): Promise<NativeProduct[]> {
  const { db, principal } = context(session)
  return readFilteredProductListNative(db, principal, options)
}

/** Every product's latest version in one locale (the dashboard, pricing, collections and status reads). */
export async function readLatestProductList(session: NativeReadSession, options: NativeProductListOptions): Promise<NativeProduct[]> {
  const { db, principal } = context(session)
  return readProductListNative(db, principal, options)
}

/** The published main rows in one locale, newest first (the collections page). */
export async function readPublishedProductList(session: NativeReadSession, locale: NativeLocale): Promise<NativeProduct[]> {
  const { db, principal } = context(session)
  return readPublishedProductListNative(db, principal, locale)
}

/** A product's latest draft at depth 0; null when it does not exist (`findByID` with `disableErrors: true`). */
export async function readProductDraft(session: NativeReadSession, id: number, locale: NativeLocale): Promise<NativeProduct | null> {
  const { db, principal } = context(session)
  return readProductDraftNative(db, principal, id, locale)
}

/** A product's main row at depth 0; null when it does not exist. */
export async function readProductPublished(session: NativeReadSession, id: number, locale: NativeLocale): Promise<NativeProduct | null> {
  const { db, principal } = context(session)
  return readProductPublishedNative(db, principal, id, locale)
}

/** One page of a product's versions, newest id first, in the default locale ('fr'), as the history page reads it. */
export async function readProductVersions(session: NativeReadSession, id: number, options: { limit: number; page: number; locale?: NativeLocale }): Promise<NativeProductVersions> {
  const { db, principal } = context(session)
  // The history also reads the Arabic texts of a page (locale 'ar'); without one, the default locale, 'fr'.
  return readProductVersionsNative(db, principal, id, options.locale === undefined ? { limit: options.limit, page: options.page } : { limit: options.limit, page: options.page, locale: options.locale })
}

/**
 * The former Payload-era `isNeverPublished`, natively and in the same two steps: false when the product is
 * unknown or its main row is published; otherwise true exactly when no retained version is a published one.
 */
export async function readProductNeverPublished(session: NativeReadSession, id: number): Promise<boolean> {
  const { db, principal } = context(session)
  const main = await readProductPublishedNative(db, principal, id, 'fr')
  if (!main || main._status === 'published') return false
  return !(await readProductHasPublishedVersionNative(db, principal, id))
}

/** Every collection's latest version in one locale, by name (the collections page, the product list's filter). */
export async function readCollectionDraftList(session: NativeReadSession, locale: NativeLocale): Promise<NativeCollectionDraft[]> {
  const { db, principal } = context(session)
  return readCollectionDraftListNative(db, principal, locale)
}

/** The former Payload-era `collectionUses`: who still refers to each collection. */
export async function readCollectionUses(session: NativeReadSession): Promise<NativeCollectionUse[]> {
  const { db, principal } = context(session)
  return readCollectionUsesNative(db, principal)
}

/** The published collections with their French name, newest first (the product editor). */
export async function readPublishedCollections(session: NativeReadSession): Promise<NativePublishedCollection[]> {
  const { db, principal } = context(session)
  return readPublishedCollectionsForOwnerNative(db, principal)
}

/**
 * Whether a collection's main row exists, whatever its status: the move route's target check, formerly
 * `findByID({ collection: 'jewelry-collections', id, draft: false, depth: 0, overrideAccess: false, user, disableErrors: true })`.
 */
export async function readCollectionExists(session: NativeReadSession, id: number): Promise<boolean> {
  const { db, principal } = context(session)
  return readCollectionExistsForOwnerNative(db, principal, id)
}

/** Every scene, newest first (the product editor). Scenes are public; the session is still required. */
export async function readScenes(session: NativeReadSession): Promise<NativeScene[]> {
  const { db } = context(session)
  return readScenesNewestFirstNative(db)
}

/**
 * The store currency, always an authorized code. Where Payload's `findGlobal` gave the field default 'EUR' for an
 * absent row, this read refuses (`unreadable`); the migration inserts the row and a trigger refuses its deletion.
 */
export async function readStoreCurrency(session: NativeReadSession): Promise<NativeStoreCurrency> {
  const { db, principal } = context(session)
  return readStoreCurrencyForOwnerNative(db, principal)
}

/**
 * The store settings for « Paramètres » (src/server/modules/store/settings.ts): exactly the singleton
 * row, with the revision a save presents; a broken or missing row is refused (`unreadable`), never replaced by store.ts.
 */
export async function readStoreSettings(session: NativeReadSession): Promise<NativeStoreSettings> {
  const { db, principal } = context(session)
  return readStoreSettingsForOwnerNative(db, principal)
}

/**
 * Whether any product row or version holds a fixed or custom price (the currency page's "locked" state),
 * formerly `storeCurrencyLocked` through Payload's drizzle handle. An informative snapshot: the database's price guard
 * stays authoritative when the currency is changed.
 */
export async function readStoreCurrencyLocked(session: NativeReadSession): Promise<boolean> {
  const { db, principal } = context(session)
  return readStoreCurrencyLockedForOwnerNative(db, principal)
}

/** The rows of an owner preview, in the form the catalogue projection reads (src/cms/catalog.ts). */
export type NativePreviewCatalogRows = {
  readonly frResult: NativeProduct[]
  readonly arResult: NativeProduct[]
  readonly mediaResult: NativeMediaRecord[]
  readonly scenesResult: Awaited<ReturnType<typeof readPublicScenesNative>>
  readonly collectionsResult: Awaited<ReturnType<typeof readPublicCollectionsNative>>
  readonly setting: NativeStoreCurrency
  /** The saved store settings, read as the owner (the preview shows what the storefront will show). */
  readonly storeSettings: NativeStoreSettings
  /** With profile file 21: `collectionsResult` holds the named published collections (src/cms/catalog.ts CatalogRows). */
  readonly collectionNames?: true
  readonly firstPublications?: Awaited<ReturnType<typeof readFirstPublicationsForOwnerNative>>
}

/**
 * The rows of the owner's previews (`loadCatalog` with `previewId` or `previewStore`, src/cms/catalog.ts),
 * formerly six Payload reads paged with `allPages`. Each native read is the successor of one of them:
 * - the products, in French and in Arabic: every product's latest version for the store preview, that product's
 *   latest version for a product preview, at depth 0 with no fallback locale (product-list.ts, lists 1 and 4);
 * - the media: the stored records of the products' primary photos (owner-media.ts). Payload read every media row;
 *   the projection looks up only the French rows' `primaryMedia`, so the catalogue it builds is the same;
 * - the scenes and the collections: every row, as the former `overrideAccess: true` reads (store/scenes.ts,
 *   store/collections.ts);
 * - the store currency: the owner read (store/currency.ts). Payload's `findGlobal` gave 'EUR' for a missing row; the
 *   native read refuses it (`unreadable`), which the migration's singleton trigger makes unreachable.
 * On the session's pool and login, as every read here. A failure is a `NativeOperationError` with a fixed message;
 * the previews' loader turns it into the unavailable view (preview-catalog.ts).
 */
export async function readPreviewCatalogRows(session: NativeReadSession, previewId?: number): Promise<NativePreviewCatalogRows> {
  const { db, principal } = context(session)
  const products = (locale: NativeLocale) => previewId ? readProductLatestVersionsNative(db, principal, { locale, id: previewId }) : readProductListNative(db, principal, { locale, sort: 'created-desc' })
  // With profile file 21, the store preview names the published collections as the storefront does.
  const named = previewId ? null : await readNamedCollectionsForOwnerNative(db, principal)
  const [frResult, arResult, scenesResult, collectionsResult, setting, storeSettings, firstPublications] = await Promise.all([
    products('fr'), products('ar'), readPublicScenesNative(db), named ?? readPublicCollectionsNative(db), readStoreCurrencyForOwnerNative(db, principal),
    readStoreSettingsForOwnerNative(db, principal), named ? readFirstPublicationsForOwnerNative(db, principal) : null,
  ])
  const primaries = frResult.flatMap((product) => product.primaryMedia === null ? [] : [product.primaryMedia])
  const media = await readOwnerMediaRecordsNative(db, principal, primaries)
  return { frResult, arResult, mediaResult: [...media.values()], scenesResult, collectionsResult, setting, storeSettings, ...(firstPublications && { collectionNames: true as const, firstPublications }) }
}

/**
 * The Photothèque (`loadManagerMedia`), on the clock `now`. The public flag follows the same environment facts and
 * first-photo rule as the switched `/jewelry-media/<id>` route (native-media-delivery.ts).
 */
export async function readMediaLibrary(session: NativeReadSession, now: Date): Promise<NativeLibraryPhoto[]> {
  const { db, principal } = context(session)
  return readOwnerMediaLibraryNative(db, principal, {
    now,
    publicCatalogueEnabled: process.env.DJS_PUBLIC_CATALOG_ENABLED === 'true',
    fixtureCatalogue: process.env.DJS_CATALOG_SOURCE === 'fixture',
    firstPhotoRule: process.env.DJS_RUNTIME_IDENTITY === 'storefront' ? 'stored' : 'payload',
  })
}

function related<T>(found: ReadonlyMap<number, T>, id: number | null): NativeRelation<T> {
  return id === null ? null : found.get(id) ?? id
}

function sceneMap(scenes: readonly NativeScene[]): ReadonlyMap<number, NativeScene> {
  return new Map(scenes.map((scene) => [scene.id, scene]))
}

/**
 * The relations of products read with `draft: true` in `locale`, as Payload populates them at depth 1 or more
 * (see the header). Each kind is read once for all products, and only when a product names one.
 */
export async function withDraftRelations(session: NativeReadSession, products: readonly NativeProduct[], locale: NativeLocale): Promise<PopulatedProduct[]> {
  const { db, principal } = context(session)
  let collections = false, scenes = false
  const media = new Set<number>()
  for (const product of products) {
    collections ||= product.collection !== null
    scenes ||= product.scene !== null
    if (product.primaryMedia !== null) media.add(product.primaryMedia)
    for (const image of product.images) if (image.media !== null) media.add(image.media)
  }
  const [collectionList, sceneList, mediaById] = await Promise.all([
    collections ? readCollectionDraftListNative(db, principal, locale) : Promise.resolve<NativeCollectionDraft[]>([]),
    scenes ? readScenesNewestFirstNative(db) : Promise.resolve<NativeScene[]>([]),
    readOwnerMediaRecordsNative(db, principal, [...media]),
  ])
  const collectionById = new Map(collectionList.map((collection) => [collection.id, collection]))
  const sceneById = sceneMap(sceneList)
  return products.map((product) => ({
    ...product,
    collection: related(collectionById, product.collection),
    scene: related(sceneById, product.scene),
    primaryMedia: related(mediaById, product.primaryMedia),
    images: product.images.map((image) => ({ ...image, media: related(mediaById, image.media) })),
  }))
}

/**
 * A main row with its scene, as the detail page's depth-1 `draft: false` read gives it. That page reads no other
 * relation of the main row, so the others stay ids.
 */
export async function withSceneRelation(session: NativeReadSession, product: NativeProduct): Promise<ProductWithScene> {
  const { db } = context(session)
  const sceneById = product.scene === null ? new Map<number, NativeScene>() : sceneMap(await readScenesNewestFirstNative(db))
  return { ...product, scene: related(sceneById, product.scene) }
}
