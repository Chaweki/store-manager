import { cache } from 'react'
import type { Metadata } from 'next'

import { loadCatalog } from '@/cms/catalog'
import { formatMoney } from '@/domain/money'
import type { Locale, MediaAsset, Product, PublicCollection, Scene, StoreCatalog } from '@/domain/types'
import { productHref } from '@/lib/routes'
import { isShownPiece, liveOrigin, livePageMetadata, metaDescription, productScene, type LiveLocale } from '@/lib/seo'
import { storeTitle } from '@/lib/store-branding'

export { CATALOGUE_LOCALES, isCatalogueLocale } from './locales'

/** The published catalogue in one language, read once per request (the layout and the page share it). */
export const catalogueOf = cache((locale: LiveLocale): Promise<StoreCatalog> => loadCatalog(locale))

/** A piece as a card or a page shows it: its address, its primary photo and its price text. */
export type PieceView = {
  readonly id: string
  /** The product's stored reference (`Product.reference`), shown on the piece page. */
  readonly reference: string
  readonly name: string
  readonly description: string
  readonly href: string
  readonly scene: Scene
  readonly media: MediaAsset
  readonly alt: string
  readonly price: string
  readonly collection: PublicCollection | undefined
}

export function pieceView(catalog: StoreCatalog, product: Product, locale: LiveLocale): PieceView | null {
  const scene = productScene(catalog, product)
  const image = product.images[0]
  const media = image && catalog.media.find((asset) => asset.id === image.mediaId)
  if (!scene || !image || !media || !product.price || !isShownPiece(catalog, product)) return null
  const collection = (catalog.publicCollections ?? []).find((entry) => product.collectionIds.includes(entry.id))
  return {
    id: product.id, reference: product.reference, name: product.name[locale], description: product.description[locale], href: productHref(locale, scene.id, product.id),
    scene, media, alt: image.alt[locale], price: formatMoney(product.price, locale), collection,
  }
}

/** The pieces a list of product ids names, in that order, that the catalogue can show. */
export function piecesOf(catalog: StoreCatalog, ids: readonly string[], locale: LiveLocale): PieceView[] {
  return ids.flatMap((id) => {
    const product = catalog.products.find((entry) => entry.id === id)
    const view = product && pieceView(catalog, product, locale)
    return view ? [view] : []
  })
}

/**
 * A page's metadata: a live store's verified catalogue is indexable, with its canonical address and alternates; the
 * demonstration is never indexed.
 */
export function pageMetadata(catalog: StoreCatalog, locale: Locale, page: string | undefined, build: (locale: LiveLocale) => string, description?: string): Metadata {
  const title = storeTitle(catalog.store, locale, page)
  const origin = liveOrigin(catalog)
  if (origin) return livePageMetadata({ origin, store: catalog.store, locale, title, build, ...(description && { description: metaDescription(description) }) })
  return { title: { absolute: title }, robots: { index: false, follow: false } }
}
