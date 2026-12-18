import { catalog as fixture } from '@/data/catalog'
import { activePriceMinor } from '@/domain/active-price'
import { isStoredStoreSettings, STORE_SETTINGS_FIELDS, type StoreSettingsValues } from '@/domain/store-settings'
import { isCurrencyCode } from '@/domain/currency'
import type { Locale, MediaAsset, Product, PublicCollection, Scene, StoreCatalog } from '@/domain/types'
import { withStoreSettings } from '@/lib/store-branding'
import { isComplete, orderedSceneProductIds, relationshipId, type RawMedia, type RawProduct } from './catalog-model'
import type { NativeReadSession } from './native-reads'
import { photoRows } from './product-photos'
import { assertLiveData, storeMode } from './store-mode'

/** CMS pieces have French and Arabic texts only: English is hidden on the CMS store. */
const CMS_LANGUAGES: readonly Locale[] = ['fr', 'ar']

// The catalogue without Payload.
//
// - The public catalogue comes from the storefront identity only: the Manager identity never serves it. Outside the
//   storefront identity, in the Manager identity and in a local run without an identity, a visitor's catalogue is the
//   closed one, as when DJS_PUBLIC_CATALOG_ENABLED is not 'true'. The fixture source stays what it was. The storefront
//   identity is unchanged: its own SQL reader (storefront-reader.ts).
// - The owner's previews read natively, on the owner session's pool and login (`readPreviewCatalogRows`,
//   native-reads.ts): the successors of the six Payload reads they used. Their result goes through the same projection
//   below, so the catalogue they build is the one Payload's rows built (the former reads it was compared with went
//   with the Payload tests).
// The projection below the reads is unchanged.

/** The rows the projection reads: the storefront reader's, or the owner preview's native reads. */
export type CatalogRows = {
  readonly frResult: readonly unknown[]
  readonly arResult: readonly unknown[]
  readonly mediaResult: readonly unknown[]
  readonly scenesResult: readonly { readonly id?: unknown; readonly sceneKey?: unknown }[]
  readonly collectionsResult: readonly { readonly id?: unknown; readonly stableId?: unknown; readonly nameFr?: unknown; readonly nameAr?: unknown }[]
  readonly setting: { readonly currency?: unknown }
  /** The saved store settings (the native reads' record: the five values and the revision). */
  readonly storeSettings: unknown
  /**
   * True when `collectionsResult` also names the collections the shop may name (profile file 21's view, or the owner
   * preview's read of the same rule): the keys of every collection, as in the keys-only form, and both names for a
   * published one with a key and both names only. A published piece of a draft collection keeps its scene and is listed
   * under no collection; a piece whose collection has no key is left out in both forms, as the photo route does.
   * Absent: the rows are keys only.
   */
  readonly collectionNames?: true
  /** Each published piece's first publication (fixed-format UTC text, or null): the order of a collection's pieces. */
  readonly firstPublications?: readonly { readonly id?: unknown; readonly firstPublishedAt?: unknown }[]
}

/** A collection key: what the Manager accepts (src/server/modules/collections/collection-input.ts), and an address segment. */
const COLLECTION_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const UTC_TEXT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const isName = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

/** Piece references, newest first publication first (a piece never published last), then the highest reference. */
function newestFirst(pieces: readonly { ref: number; firstPublishedAt: string | null }[]): number[] {
  return pieces
    .slice()
    .sort((a, b) => {
      if (a.firstPublishedAt !== b.firstPublishedAt) {
        if (a.firstPublishedAt === null) return 1
        if (b.firstPublishedAt === null) return -1
        const at = Date.parse(a.firstPublishedAt)
        const bt = Date.parse(b.firstPublishedAt)
        if (at !== bt) return bt - at
      }
      return b.ref - a.ref
    })
    .map((piece) => piece.ref)
}

/**
 * The public collections of a projected catalogue: each named collection that lists at least one piece the shop shows
 * (a scene lists it: its canonical address), its pieces newest first publication first (`newestFirst`), the collections
 * in the order of their names in the page's language. Pure.
 */
function publicCollections(results: CatalogRows, locale: 'fr' | 'ar', pieces: readonly { id: string; ref: number; collection: number | undefined }[], scenes: readonly Scene[]): PublicCollection[] {
  const shown = new Set(scenes.flatMap((scene) => scene.productIds))
  const published = new Map<number, string | null>()
  for (const row of results.firstPublications ?? []) {
    if (typeof row.id === 'number' && (row.firstPublishedAt === null || (typeof row.firstPublishedAt === 'string' && UTC_TEXT.test(row.firstPublishedAt)))) published.set(row.id, row.firstPublishedAt)
  }
  const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true })
  const seen = new Set<string>()
  const collections: PublicCollection[] = []
  for (const row of results.collectionsResult) {
    const { id: ref, stableId, nameFr, nameAr } = row
    if (typeof ref !== 'number' || !Number.isSafeInteger(ref) || ref < 1 || typeof stableId !== 'string' || !COLLECTION_KEY.test(stableId) || seen.has(stableId) || !isName(nameFr) || !isName(nameAr)) continue
    seen.add(stableId)
    const members = pieces.filter((piece) => piece.collection === ref && shown.has(piece.id))
    if (members.length === 0) continue
    const slugs = new Map(members.map((piece) => [piece.ref, piece.id]))
    const order = newestFirst(members.map((piece) => ({ ref: piece.ref, firstPublishedAt: published.get(piece.ref) ?? null })))
    collections.push({ ref, id: stableId, name: { fr: nameFr, ar: nameAr }, productIds: order.map((pieceRef) => slugs.get(pieceRef)!) })
  }
  return collections.sort((a, b) => collator.compare(a.name[locale], b.name[locale]) || a.ref - b.ref)
}

/**
 * The five saved values of a settings record, or null when it is not exactly their stored form. The
 * native reads already refuse such a row; checked again here, where the storefront's frame is built.
 */
function savedSettings(record: unknown): StoreSettingsValues | null {
  if (typeof record !== 'object' || record === null) return null
  const values = Object.fromEntries(STORE_SETTINGS_FIELDS.map((field) => [field, (record as Record<string, unknown>)[field]]))
  return isStoredStoreSettings(values) ? values : null
}

/** A visitor's catalogue while the public catalogue is closed: the fixture's frame without any product. */
function closedCatalog(): StoreCatalog {
  return { ...fixture, products: [], media: [], scenes: fixture.scenes.map((scene) => ({ ...scene, productIds: [] })) }
}

/** The fixture remains an explicit, isolated visual-regression source. */
export async function loadCatalog(locale: Locale, options?: { previewId?: number; previewStore?: boolean; session?: NativeReadSession }): Promise<StoreCatalog> {
  const privatePreview = Boolean(options?.previewId || options?.previewStore)
  const user = options?.session?.user
  if (privatePreview && (!user || user.collection !== 'users' || user.role !== 'owner' || user.active !== true)) throw new Error('Private preview requires an authenticated owner')
  // Public catalog stays closed until explicitly enabled after content review.
  // Owner-authenticated previews remain available without publishing products.
  if (!privatePreview && process.env.DJS_PUBLIC_CATALOG_ENABLED !== 'true') return closedCatalog()
  if (!options?.previewStore && process.env.DJS_CATALOG_SOURCE === 'fixture') return fixture
  const storefront = process.env.DJS_RUNTIME_IDENTITY === 'storefront'
  if (storefront && privatePreview) throw new Error('Private preview unavailable')
  // No public catalogue outside the storefront identity.
  if (!storefront && !privatePreview) return closedCatalog()
  let results: CatalogRows
  if (storefront) results = await (await import('./storefront-reader')).readPublicCatalog()
  else if (options?.session) results = await (await import('./native-reads')).readPreviewCatalogRows(options.session, options.previewId)
  else throw new Error('Private preview requires an authenticated owner')
  // The storefront's public catalogue in live mode (start-up already refused every demonstration setting).
  return projectCatalog(results, locale, privatePreview, storefront && !privatePreview && storeMode() === 'live')
}

/**
 * The catalogue the rows make: the storefront's projection of its public rows, or the owner's private preview. Pure: the
 * fixture's frame and the rows, nothing else.
 */
export function projectCatalog(results: CatalogRows, locale: Locale, privatePreview: boolean, live = false): StoreCatalog {
  const { frResult, arResult, mediaResult, scenesResult, collectionsResult, setting, storeSettings } = results
  if (!isCurrencyCode(setting.currency)) throw new Error('Store currency is unavailable')
  // The saved name and contact values replace the fixture's; a missing or broken record fails the catalogue,
  // as the currency does (the storefront's error view, the preview's unavailable view): never the fixture's name instead.
  const saved = savedSettings(storeSettings)
  if (!saved) throw new Error('Store settings are unavailable')
  const frRows = frResult as RawProduct[]
  // A live store's catalogue fails closed, whole, while its public rows hold fictional data: the fictional
  // store's name, or any published piece (shown or not) with a demonstration reference or slug. Checked on every read, as
  // a piece can be published after start-up. Only then is the store not fictional (no disclosure, contacts as links).
  if (live) assertLiveData({ nameFr: saved.nameFr, nameAr: saved.nameAr, products: frRows.map((row) => ({ reference: row.stableId, slug: row.slug })) })
  const savedStore = withStoreSettings({ ...fixture.store, currency: setting.currency }, saved)
  const store = live ? { ...savedStore, isFictional: false } : savedStore
  const arById = new Map((arResult as RawProduct[]).map((doc) => [doc.id, doc]))
  const mediaById = new Map((mediaResult as RawMedia[]).map((doc) => [doc.id, doc]))
  const sceneKeys = new Map(scenesResult.map((doc) => [doc.id, doc.sceneKey]))
  const collectionKeys = new Map(collectionsResult.map((doc) => [doc.id, doc.stableId]))
  const named = results.collectionNames === true
  const namedRefs = new Set(collectionsResult.flatMap((doc) => typeof doc.id === 'number' && isName(doc.nameFr) && isName(doc.nameAr) ? [doc.id] : []))
  const sceneProductIds = new Map<string, { id: string; order: number }[]>()
  const products: Product[] = []
  const media: MediaAsset[] = []
  const pieces: { id: string; ref: number; collection: number | undefined }[] = []
  for (const fr of frRows) {
    const ar = arById.get(fr.id)
    const stored = mediaById.get(relationshipId(fr.primaryMedia) ?? -1)
    // The storefront shows the primary photo only; its descriptions are on the product's row.
    const primary = photoRows(fr.images)[0]
    // The public media route trusts this projection. Fail closed for legacy,
    // conflicting or unattached references; private owner previews stay private.
    if (!privatePreview && (!stored || relationshipId(stored.ownerProduct) !== fr.id || primary?.media !== stored.id)) continue
    const image = stored && { ...stored, altFr: primary?.altFr, altAr: primary?.altAr }
    if (!isComplete(fr, ar, image, privatePreview, live ? 'live' : 'demonstration') || !isCurrencyCode(fr.currency)) continue
    const scene = sceneKeys.get(relationshipId(fr.scene) ?? -1)
    const collectionRef = relationshipId(fr.collection)
    const collection = collectionKeys.get(collectionRef ?? -1)
    // A piece whose collection has no key is left out, as the public photo route leaves it out (public-eligibility.ts
    // collectionKeyed). With named collections, a piece of a draft collection (its row has no names) keeps its scene and
    // is listed under no collection.
    if (typeof scene !== 'string' || !fixture.scenes.some((entry) => entry.id === scene) || typeof collection !== 'string') continue
    const id = fr.slug!
    const mediaId = `cms-${image!.id}`
    const imageFile = `/jewelry-media/${image!.id}${privatePreview ? '?preview=1' : ''}`
    media.push({ id: mediaId, file: imageFile, width: image!.width!, height: image!.height! })
    products.push({
      id, reference: fr.stableId!,
      name: { fr: fr.name!, ar: ar!.name!, en: '' },
      summary: { fr: fr.description!, ar: ar!.description!, en: '' },
      material: { fr: '', ar: '', en: '' },
      description: { fr: fr.description!, ar: ar!.description!, en: '' },
      categoryId: scene === 'rings' ? 'rings' : scene === 'necklaces' ? 'necklaces' : scene === 'bracelets' ? 'bracelets' : 'rings',
      collectionIds: !named || namedRefs.has(collectionRef!) ? [collection] : [],
      price: { amountMinor: activePriceMinor(fr)!, currency: fr.currency },
      specs: [],
      images: [{ mediaId, role: 'studio', frame: { focusX: 50, focusY: 50, zoom: 1 }, alt: { fr: image!.altFr!, ar: image!.altAr!, en: '' } }],
      loupe: { focusX: 50, focusY: 50, zoom: 1 },
    })
    sceneProductIds.set(scene, [...(sceneProductIds.get(scene) ?? []), { id, order: fr.sceneOrder ?? 0 }])
    if (typeof fr.id === 'number') pieces.push({ id, ref: fr.id, collection: typeof collection === 'string' ? collectionRef : undefined })
  }
  const scenes: Scene[] = fixture.scenes.map((scene) => ({
    ...scene,
    // A window's description is the fixture's copy about its pieces (« Solitaires et pierres de
    // couleur… »), which nothing verifies for a live store: a live catalogue has none, and its pages show none.
    ...(live && { description: { fr: '', en: '', ar: '' } }),
    productIds: orderedSceneProductIds(sceneProductIds.get(scene.id) ?? []),
  }))
  // English has no CMS translation. It keeps its route, but never shows a French fallback.
  // English is hidden on the CMS store: the header offers French and Arabic only.
  // English has no public collection either (no content, no French fallback).
  if (locale === 'en') return { ...fixture, store, languages: CMS_LANGUAGES, products: [], media: [], scenes: scenes.map((scene) => ({ ...scene, productIds: [] })) }
  return { ...fixture, store, languages: CMS_LANGUAGES, products, media, scenes, ...(named && { publicCollections: publicCollections(results, locale, pieces, scenes) }) }
}
