// A live store's search metadata, from the verified public catalogue only:
// - canonical URLs on the configured public origin (DJS_PUBLIC_ORIGIN, src/cms/store-mode.ts);
// - hreflang alternates for French and Arabic, and `x-default` (French, the store's default language). The products'
//   texts are French and Arabic only, so English has no alternate, no sitemap entry and no catalogue page;
// - Open Graph and Twitter cards (title and description);
// - robots.txt and sitemap.xml, listing the home, each shown piece and the collections: the public projection's own
//   (src/cms/catalog.ts), so a hidden, draft, incomplete or unpublished piece is never listed. A page is indexable exactly
//   when the sitemap lists it.
// In the demonstration none of this runs: every page keeps `noindex` and no sitemap is served.
// The builders are pure (the origin is passed in); `liveOrigin` reads the environment.
import type { Metadata } from 'next'

import { publicOrigin, storeMode } from '@/cms/store-mode'
import type { Locale, Product, PublicCollection, Scene, StoreBranding, StoreCatalog } from '@/domain/types'
import { collectionHref, collectionsHref, productHref } from '@/lib/routes'
import { storeName } from '@/lib/store-branding'

export type LiveLocale = 'fr' | 'ar'
export const LIVE_LOCALES: readonly LiveLocale[] = Object.freeze(['fr', 'ar'])
const X_DEFAULT: LiveLocale = 'fr'

type Env = Readonly<Record<string, string | undefined>>

/**
 * The public origin when this page's catalogue is a live store's verified one (`isFictional` false only then) and the
 * deployment is in live mode; null otherwise, and then the page keeps its demonstration metadata.
 */
export function liveOrigin(catalog: StoreCatalog, env: Env = process.env): string | null {
  return !catalog.store.isFictional && storeMode(env) === 'live' ? publicOrigin(env) : null
}

/**
 * Whether a public collection has its own page, indexable in a live store and listed by the sitemap: it lists a piece the
 * shop shows (the page answers 404 otherwise). One rule for the page, its metadata and the sitemap.
 */
export function isIndexedCollection(collection: PublicCollection): boolean {
  return collection.productIds.length > 0
}

/** A live store's public collections that have their own indexable page. */
export function indexedCollections(catalog: StoreCatalog): PublicCollection[] {
  return (catalog.publicCollections ?? []).filter(isIndexedCollection)
}

/**
 * Why a live robots.txt or sitemap.xml is unavailable, for the server log: the refusal's codes (never a value), or a
 * fixed reason. A database error's own message is not logged here (the pages' errors are logged by Next).
 */
export function liveFailureReason(error: unknown): string {
  if (error === null) return 'not a live store catalogue'
  if (error instanceof Error && /^Live store mode refused: [a-z-]+(?:, [a-z-]+)*$/.test(error.message)) return error.message
  return 'catalogue unreadable'
}

export function absoluteUrl(origin: string, path: string): string {
  return new URL(path, `${origin}/`).href
}

/** The canonical URL of the page's language and its French, Arabic and x-default alternates. */
export function liveAlternates(origin: string, locale: Locale, build: (locale: LiveLocale) => string) {
  const languages: Record<string, string> = Object.fromEntries(LIVE_LOCALES.map((l) => [l, absoluteUrl(origin, build(l))]))
  languages['x-default'] = absoluteUrl(origin, build(X_DEFAULT))
  return { canonical: absoluteUrl(origin, build(locale === 'ar' ? 'ar' : 'fr')), languages }
}

/** A description of at most `max` characters (code points), cut at a word where it can be, with an ellipsis. */
export function metaDescription(text: string, max = 160): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  const chars = [...flat]
  if (chars.length <= max) return flat
  const cut = chars.slice(0, max - 1).join('')
  const space = cut.lastIndexOf(' ')
  return `${(space > cut.length / 2 ? cut.slice(0, space) : cut).trimEnd()}…`
}

/** Whether the catalogue can show a piece on its own page: it has a price and its primary photo. One rule for the pages and the sitemap. */
export function isShownPiece(catalog: StoreCatalog, product: Product): boolean {
  const image = product.images[0]
  return product.price !== undefined && image !== undefined && catalog.media.some((asset) => asset.id === image.mediaId)
}

/** The scene a piece is listed in (its public URL's), or undefined. */
export function productScene(catalog: StoreCatalog, product: Product): Scene | undefined {
  return catalog.scenes.find((scene) => scene.productIds.includes(product.id))
}

/** A live page's metadata: indexable, with its canonical URL, alternates, Open Graph and Twitter card. */
export function livePageMetadata({ origin, store, locale, title, build, description }: {
  origin: string; store: StoreBranding; locale: Locale; title: string; build: (locale: LiveLocale) => string; description?: string
}): Metadata {
  const alternates = liveAlternates(origin, locale, build)
  return {
    title: { absolute: title },
    ...(description && { description }),
    alternates,
    robots: { index: true, follow: true },
    openGraph: { type: 'website', url: alternates.canonical, siteName: storeName(store, locale).text, title, ...(description && { description }) },
    twitter: { card: 'summary', title, ...(description && { description }) },
  }
}

export type SitemapEntry = { readonly loc: string; readonly alternates: Readonly<Record<string, string>> }

/**
 * The sitemap's pages, in French and Arabic: the home, each shown piece at its window's URL, then the collections page and
 * each public collection while there is one. From one public catalogue: French and Arabic show the same pieces (a piece
 * is shown only when both its texts are complete, src/cms/catalog-model.ts) and the same collections (a public collection
 * has both names).
 */
export function sitemapEntries(origin: string, catalog: StoreCatalog): SitemapEntry[] {
  const builds: ((locale: LiveLocale) => string)[] = [(l) => `/${l}`]
  for (const scene of catalog.scenes) {
    for (const id of scene.productIds) if (catalog.products.some((product) => product.id === id && isShownPiece(catalog, product))) builds.push((l) => productHref(l, scene.id, id))
  }
  const collections = indexedCollections(catalog)
  if (collections.length > 0) builds.push((l) => collectionsHref(l))
  for (const collection of collections) builds.push((l) => collectionHref(l, collection.id))
  return builds.flatMap((build) => {
    const { languages } = liveAlternates(origin, 'fr', build)
    return LIVE_LOCALES.map((locale) => ({ loc: absoluteUrl(origin, build(locale)), alternates: languages }))
  })
}

const xml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

export function sitemapXml(entries: readonly SitemapEntry[]): string {
  const urls = entries.map((entry) => `<url><loc>${xml(entry.loc)}</loc>${Object.entries(entry.alternates).map(([lang, href]) => `<xhtml:link rel="alternate" hreflang="${xml(lang)}" href="${xml(href)}"/>`).join('')}</url>`)
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join('\n')}${urls.length ? '\n' : ''}</urlset>\n`
}

/** robots.txt: with a live store's origin, everything but English, and the sitemap; without one (the live catalogue failed closed: sent with 503), nothing. */
export function robotsTxt(origin: string | null): string {
  if (origin === null) return 'User-agent: *\nDisallow: /\n'
  return `User-agent: *\nAllow: /\nDisallow: /en\n\nSitemap: ${absoluteUrl(origin, '/sitemap.xml')}\n`
}
