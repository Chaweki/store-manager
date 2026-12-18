import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { CatalogueFrame } from '@/components/catalogue/CatalogueFrame'
import { PieceGrid } from '@/components/catalogue/PieceGrid'
import { catalogueOf, isCatalogueLocale, pageMetadata, piecesOf } from '@/components/catalogue/catalogue-data'
import { messages } from '@/i18n/messages'

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params
  if (!isCatalogueLocale(locale)) return {}
  // The description is used by a live store only (pageMetadata): the catalogue's own neutral lead, never the
  // demonstration description of the layout.
  return pageMetadata(await catalogueOf(locale), locale, undefined, (each) => `/${each}`, messages[locale].catalogueIntro)
}

/** The catalogue: every published piece, by display window (« Nouveautés », « Bagues »…), in the window's order. */
export default async function CataloguePage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params
  if (!isCatalogueLocale(locale)) notFound()
  const catalog = await catalogueOf(locale)
  const t = messages[locale]
  const windows = catalog.scenes.map((scene) => ({ scene, pieces: piecesOf(catalog, scene.productIds, locale) })).filter((entry) => entry.pieces.length > 0)
  return <CatalogueFrame locale={locale} store={catalog.store} section="catalogue" alternates={{ fr: '/fr', ar: '/ar' }}>
    <header className="cat-page-head">
      <h1 className="cat-title">{t.catalogue}</h1>
      <p className="cat-lead">{t.catalogueIntro}</p>
    </header>
    {windows.length === 0 && <p className="cat-empty">{t.emptyCatalogue}</p>}
    {windows.map(({ scene, pieces }) => <section key={scene.id} className="cat-section" aria-labelledby={`window-${scene.id}`}>
      <h2 id={`window-${scene.id}`} className="cat-section__title">{scene.title[locale]} <span className="cat-count">{t.pieces(pieces.length)}</span></h2>
      <PieceGrid pieces={pieces} />
    </section>)}
  </CatalogueFrame>
}
