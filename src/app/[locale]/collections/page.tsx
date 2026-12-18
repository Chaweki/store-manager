import type { Metadata } from 'next'
import Image from 'next/image'
import { notFound } from 'next/navigation'

import { CatalogueFrame } from '@/components/catalogue/CatalogueFrame'
import { catalogueOf, isCatalogueLocale, pageMetadata, piecesOf } from '@/components/catalogue/catalogue-data'
import { messages } from '@/i18n/messages'
import { collectionHref, collectionsHref } from '@/lib/routes'
import { indexedCollections, liveOrigin } from '@/lib/seo'
import { storeTitle } from '@/lib/store-branding'

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params
  if (!isCatalogueLocale(locale)) return {}
  const catalog = await catalogueOf(locale)
  // A live store indexes this page exactly when its sitemap lists it (src/lib/seo.ts sitemapEntries): while at least one
  // collection is public. Until then: not indexed, links followed, no canonical URL or alternates.
  if (liveOrigin(catalog) && indexedCollections(catalog).length === 0) {
    return { title: { absolute: storeTitle(catalog.store, locale, messages[locale].collections) }, robots: { index: false, follow: true } }
  }
  return pageMetadata(catalog, locale, messages[locale].collections, collectionsHref)
}

/** The published collections that list at least one piece on display, in the order of their names. */
export default async function CollectionsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params
  if (!isCatalogueLocale(locale)) notFound()
  const catalog = await catalogueOf(locale)
  const t = messages[locale]
  const collections = indexedCollections(catalog).map((collection) => ({ collection, pieces: piecesOf(catalog, collection.productIds, locale) })).filter((entry) => entry.pieces.length > 0)
  return <CatalogueFrame locale={locale} store={catalog.store} section="collections" alternates={{ fr: collectionsHref('fr'), ar: collectionsHref('ar') }}>
    <header className="cat-page-head">
      <h1 className="cat-title">{t.collections}</h1>
      <p className="cat-lead">{t.collectionsIntro}</p>
    </header>
    {collections.length === 0 && <p className="cat-empty">{t.noCollections}</p>}
    <ul className="cat-collections">
      {collections.map(({ collection, pieces }) => <li key={collection.id} className="cat-collection">
        <a className="cat-collection__link" href={collectionHref(locale, collection.id)}>
          <span className="cat-collection__media">
            {pieces.slice(0, 3).map((piece) => <Image key={piece.id} src={piece.media.file} alt="" width={piece.media.width} height={piece.media.height} sizes="(min-width: 900px) 15vw, 30vw" />)}
          </span>
          <span className="cat-collection__name">{collection.name[locale]}</span>
          <span className="cat-count">{t.pieces(pieces.length)}</span>
        </a>
      </li>)}
    </ul>
  </CatalogueFrame>
}
