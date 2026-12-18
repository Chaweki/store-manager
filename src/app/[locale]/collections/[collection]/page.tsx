import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { CatalogueFrame } from '@/components/catalogue/CatalogueFrame'
import { PieceGrid } from '@/components/catalogue/PieceGrid'
import { catalogueOf, isCatalogueLocale, pageMetadata, piecesOf } from '@/components/catalogue/catalogue-data'
import { storeMode } from '@/cms/store-mode'
import { publicCollectionById } from '@/domain/queries'
import { messages } from '@/i18n/messages'
import { collectionHref, collectionsHref } from '@/lib/routes'
import { isIndexedCollection } from '@/lib/seo'
import { notFoundTitle } from '@/lib/store-branding'

type Params = { locale: string; collection: string }

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { locale, collection: key } = await params
  if (!isCatalogueLocale(locale)) return {}
  const catalog = await catalogueOf(locale)
  const collection = publicCollectionById(catalog, decodeURIComponent(key))
  if (!collection || !isIndexedCollection(collection)) return { title: { absolute: notFoundTitle(locale, storeMode() === 'live') }, robots: { index: false, follow: false } }
  return pageMetadata(catalog, locale, collection.name[locale], (each) => collectionHref(each, collection.id))
}

/** One published collection and its pieces on display, newest first publication first. */
export default async function CollectionPage({ params }: { params: Promise<Params> }) {
  const { locale, collection: key } = await params
  if (!isCatalogueLocale(locale)) notFound()
  const catalog = await catalogueOf(locale)
  const collection = publicCollectionById(catalog, decodeURIComponent(key))
  const pieces = collection ? piecesOf(catalog, collection.productIds, locale) : []
  if (!collection || pieces.length === 0) notFound()
  const t = messages[locale]
  return <CatalogueFrame locale={locale} store={catalog.store} section="collections" alternates={{ fr: collectionHref('fr', collection.id), ar: collectionHref('ar', collection.id) }}>
    <p className="cat-back"><a href={collectionsHref(locale)}>{t.collections}</a></p>
    <header className="cat-page-head">
      <h1 className="cat-title">{collection.name[locale]}</h1>
      <p className="cat-lead">{t.pieces(pieces.length)}</p>
    </header>
    <PieceGrid pieces={pieces} />
  </CatalogueFrame>
}
