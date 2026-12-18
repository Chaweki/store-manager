import type { Metadata, Viewport } from 'next'
import { notFound } from 'next/navigation'
import type { ReactNode } from 'react'

import { CATALOGUE_LOCALES, isCatalogueLocale } from '@/components/catalogue/catalogue-data'
import { storeMode } from '@/cms/store-mode'
import { store } from '@/data/store'
import { fontVariables } from '@/lib/fonts'
import { storeDescription, storeTitle } from '@/lib/store-branding'

import '../globals.css'
import './catalogue.css'

// The published catalogue, one root layout per language (French and Arabic, the languages of the products' texts). Every
// page reads the database per request: it is rendered per request, which also gives each response its own CSP nonce
// (src/proxy.ts). Light and dark follow the visitor's system setting, in CSS alone: the catalogue runs no inline script.
export const dynamic = 'force-dynamic'
export const dynamicParams = false

export function generateStaticParams() {
  return CATALOGUE_LOCALES.map((locale) => ({ locale }))
}

/** The default title and description; never indexed (only a live store's verified pages are, by their own metadata). */
export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale: value } = await params
  const locale = isCatalogueLocale(value) ? value : 'fr'
  if (storeMode() === 'live') return { robots: { index: false, follow: false } }
  return { title: storeTitle(store, locale), description: storeDescription(locale), robots: { index: false, follow: false } }
}

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#F3EFE8' },
    { media: '(prefers-color-scheme: dark)', color: '#15110D' },
  ],
}

export default async function CatalogueLayout({ children, params }: { children: ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params
  if (!isCatalogueLocale(locale)) notFound()
  return <html lang={locale} dir={locale === 'ar' ? 'rtl' : 'ltr'} className={fontVariables}>
    <body className="cat-body">{children}</body>
  </html>
}
