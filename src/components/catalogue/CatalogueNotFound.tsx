'use client'

import { useParams } from 'next/navigation'

import { CatalogueMessage } from './CatalogueMessage'
import { isCatalogueLocale } from './locales'

/** The 404 message in the address's language: a not-found page receives no params, so the language is read here. */
export function CatalogueNotFound() {
  const value = useParams<{ locale?: string }>()?.locale
  const locale = typeof value === 'string' && isCatalogueLocale(value) ? value : 'fr'
  return <CatalogueMessage locale={locale} kind="not-found" />
}
