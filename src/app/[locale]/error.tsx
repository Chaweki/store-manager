'use client'

import { useParams } from 'next/navigation'
import { useEffect } from 'react'

import { CatalogueMessage } from '@/components/catalogue/CatalogueMessage'
import { isCatalogueLocale } from '@/components/catalogue/locales'

/**
 * A page that failed (the database unavailable, for instance), in the page's language. « Réessayer » is Next.js's
 * `retry`: it fetches the page again from the server, where `reset` would only show the same failed render again.
 */
export default function CatalogueError({ error, retry }: { error: unknown; retry: () => void }) {
  // The error's name only, as the server logs it: never its message, which may hold data.
  useEffect(() => { console.error('Catalogue page failed:', error instanceof Error ? error.name : typeof error) }, [error])
  const value = useParams<{ locale?: string }>()?.locale
  const locale = typeof value === 'string' && isCatalogueLocale(value) ? value : 'fr'
  return <main id="main" className="cat-wrap cat-main"><CatalogueMessage locale={locale} kind="error" onRetry={retry} /></main>
}
