import type { Metadata } from 'next'

import { CatalogueNotFound } from '@/components/catalogue/CatalogueNotFound'
import { isCatalogueLocale } from '@/components/catalogue/locales'
import { storeMode } from '@/cms/store-mode'
import { notFoundTitle } from '@/lib/store-branding'

/**
 * Next builds a 404's head from the layouts and this file only, never from the page that called notFound()
 * (next/dist/lib/metadata/resolve-metadata.js), so the title is set here: « Page introuvable » in a live store, with the
 * demonstration qualifier otherwise, in the address's language. A live store's layout gives no default title, so
 * without this its 404 pages had none (WCAG 2.4.2). Never indexed. It reads nothing from the database.
 */
export async function generateMetadata({ params }: { params: Promise<{ locale?: string }> }): Promise<Metadata> {
  const value = (await params)?.locale
  const locale = typeof value === 'string' && isCatalogueLocale(value) ? value : 'fr'
  return { title: { absolute: notFoundTitle(locale, storeMode() === 'live') }, robots: { index: false, follow: false } }
}

/** A missing piece or page, in the page's language. */
export default function NotFound() {
  return <main id="main" className="cat-wrap cat-main"><CatalogueNotFound /></main>
}
