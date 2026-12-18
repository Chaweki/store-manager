import type { Metadata } from 'next'
import Image from 'next/image'
import { notFound } from 'next/navigation'

import { CatalogueFrame } from '@/components/catalogue/CatalogueFrame'
import { catalogueOf, isCatalogueLocale, pageMetadata, pieceView, type PieceView } from '@/components/catalogue/catalogue-data'
import type { StoreCatalog } from '@/domain/types'
import { messages } from '@/i18n/messages'
import { collectionHref, productHref } from '@/lib/routes'
import type { LiveLocale } from '@/lib/seo'
import { notFoundTitle } from '@/lib/store-branding'
import { storeMode } from '@/cms/store-mode'

type Params = { locale: string; scene: string; slug: string }

/** The piece at this address, or null: a published piece of this window only (its canonical address). */
function pieceAt(catalog: StoreCatalog, locale: LiveLocale, scene: string, slug: string): PieceView | null {
  const product = catalog.products.find((entry) => entry.id === slug)
  const view = product ? pieceView(catalog, product, locale) : null
  return view && view.scene.id === scene ? view : null
}

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { locale, scene, slug } = await params
  if (!isCatalogueLocale(locale)) return {}
  const catalog = await catalogueOf(locale)
  const piece = pieceAt(catalog, locale, scene, decodeURIComponent(slug))
  if (!piece) return { title: { absolute: notFoundTitle(locale, storeMode() === 'live') }, robots: { index: false, follow: false } }
  return pageMetadata(catalog, locale, piece.name, (each) => productHref(each, piece.scene.id, piece.id), piece.description)
}

/** One published piece: its photo, name, price, description, reference and collection. */
export default async function PiecePage({ params }: { params: Promise<Params> }) {
  const { locale, scene, slug } = await params
  if (!isCatalogueLocale(locale)) notFound()
  const catalog = await catalogueOf(locale)
  const piece = pieceAt(catalog, locale, scene, decodeURIComponent(slug))
  if (!piece) notFound()
  const t = messages[locale]
  return <CatalogueFrame locale={locale} store={catalog.store} section={null} alternates={{ fr: productHref('fr', piece.scene.id, piece.id), ar: productHref('ar', piece.scene.id, piece.id) }}>
    <p className="cat-back"><a href={`/${locale}`}>{t.backToCatalogue}</a></p>
    <article className="cat-piece">
      <div className="cat-piece__media">
        <Image src={piece.media.file} alt={piece.alt} width={piece.media.width} height={piece.media.height} priority sizes="(min-width: 900px) 50vw, 100vw" />
      </div>
      <div className="cat-piece__body">
        <p className="cat-kicker">{piece.scene.title[locale]}</p>
        <h1 className="cat-title cat-piece__name">{piece.name}</h1>
        <p className="cat-piece__price"><bdi>{piece.price}</bdi></p>
        <p className="cat-piece__text">{piece.description}</p>
        <dl className="cat-facts">
          <div><dt>{t.reference}</dt><dd><bdi dir="ltr">{piece.reference}</bdi></dd></div>
          {piece.collection && <div><dt>{t.collection}</dt><dd><a href={collectionHref(locale, piece.collection.id)}>{piece.collection.name[locale]}</a></dd></div>}
        </dl>
      </div>
    </article>
  </CatalogueFrame>
}
