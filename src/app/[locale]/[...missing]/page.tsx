import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { isCatalogueLocale } from '@/components/catalogue/catalogue-data'
import { storeMode } from '@/cms/store-mode'
import { notFoundTitle } from '@/lib/store-branding'

// Any other path under a language answers the catalogue's own 404 page (not-found.tsx), in that language: each language
// is its own root layout, so no root not-found file catches unmatched paths. Never indexed.
export const dynamic = 'force-dynamic'
export const dynamicParams = true

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params
  return { title: { absolute: notFoundTitle(isCatalogueLocale(locale) ? locale : 'fr', storeMode() === 'live') }, robots: { index: false, follow: false } }
}

export default function MissingPage(): never {
  notFound()
}
