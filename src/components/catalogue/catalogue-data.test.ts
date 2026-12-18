import { describe, expect, it } from 'vitest'

import { catalog as frame } from '@/data/catalog'
import type { StoreCatalog } from '@/domain/types'
import { robotsTxt, sitemapEntries } from '@/lib/seo'

import { pageMetadata, pieceView, piecesOf } from './catalogue-data'
import { isCatalogueLocale } from './locales'

/** A projected catalogue with two shown pieces, one public collection and a piece without a photo. */
function catalogue(fictional = true): StoreCatalog {
  const piece = (id: string, mediaId: string, amountMinor: number) => ({
    id, reference: `DEMO-CMS-${id}`,
    name: { fr: `Bague ${id}`, ar: `خاتم ${id}`, en: '' }, summary: { fr: '', ar: '', en: '' }, material: { fr: '', ar: '', en: '' },
    description: { fr: `Description ${id}`, ar: `وصف ${id}`, en: '' }, categoryId: 'rings' as const, collectionIds: ['signature'],
    price: { amountMinor, currency: 'EUR' as const }, specs: [],
    images: [{ mediaId, role: 'studio' as const, frame: { focusX: 50, focusY: 50, zoom: 1 }, alt: { fr: `Photo ${id}`, ar: `صورة ${id}`, en: '' } }],
    loupe: { focusX: 50, focusY: 50, zoom: 1 },
  })
  return {
    ...frame,
    store: { ...frame.store, isFictional: fictional },
    media: [{ id: 'cms-1', file: '/jewelry-media/1', width: 1200, height: 1200 }, { id: 'cms-2', file: '/jewelry-media/2', width: 1200, height: 1200 }],
    products: [piece('aube', 'cms-1', 129000), piece('givre', 'cms-2', 245050), piece('sans-photo', 'cms-9', 1000)],
    scenes: frame.scenes.map((scene) => ({ ...scene, productIds: scene.id === 'rings' ? ['givre', 'sans-photo'] : scene.id === 'new-arrivals' ? ['aube'] : [] })),
    publicCollections: [{ ref: 1, id: 'signature', name: { fr: 'Collection Signature', ar: 'مجموعة التوقيع' }, productIds: ['aube', 'givre'] }],
  }
}

describe('the catalogue pages’ data', () => {
  it('serves French and Arabic only, the languages of the products’ texts', () => {
    expect(['fr', 'ar', 'en', 'de', ''].map(isCatalogueLocale)).toEqual([true, true, false, false, false])
  })

  it('shows a piece at its window’s address, with its photo, its description and its price in the page’s language', () => {
    const view = pieceView(catalogue(), catalogue().products[1], 'fr')
    expect(view).toMatchObject({ id: 'givre', reference: 'DEMO-CMS-givre', name: 'Bague givre', href: '/fr/vitrine/rings/bijou/givre', alt: 'Photo givre', price: '2\u00a0450,50\u00a0€' })
    expect(view?.collection?.id).toBe('signature')
    expect(pieceView(catalogue(), catalogue().products[1], 'ar')).toMatchObject({ name: 'خاتم givre', href: '/ar/vitrine/rings/bijou/givre', alt: 'صورة givre' })
  })

  it('leaves out a piece the catalogue cannot show (no photo), and unknown ids, keeping the order', () => {
    expect(piecesOf(catalogue(), ['givre', 'nobody', 'sans-photo', 'aube'], 'fr').map((piece) => piece.id)).toEqual(['givre', 'aube'])
  })

  it('never indexes the demonstration; a live store’s page gets its canonical address and alternates', () => {
    expect(pageMetadata(catalogue(), 'fr', 'Bague aube', (l) => `/${l}/x`)).toEqual({ title: { absolute: 'Bague aube · Maison Ondaine (démonstration)' }, robots: { index: false, follow: false } })
    const previous = { mode: process.env.DJS_STORE_MODE, origin: process.env.DJS_PUBLIC_ORIGIN }
    process.env.DJS_STORE_MODE = 'live'
    process.env.DJS_PUBLIC_ORIGIN = 'https://boutique.example'
    try {
      const live = pageMetadata(catalogue(false), 'ar', 'خاتم', (l) => `/${l}/x`)
      expect(live.robots).toEqual({ index: true, follow: true })
      expect(live.alternates).toEqual({ canonical: 'https://boutique.example/ar/x', languages: { fr: 'https://boutique.example/fr/x', ar: 'https://boutique.example/ar/x', 'x-default': 'https://boutique.example/fr/x' } })
    } finally {
      for (const [key, value] of [['DJS_STORE_MODE', previous.mode], ['DJS_PUBLIC_ORIGIN', previous.origin]] as const) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })

  it('lists in the sitemap the home, each shown piece and the collections, in both languages', () => {
    const locs = sitemapEntries('https://boutique.example', catalogue(false)).map((entry) => entry.loc.replace('https://boutique.example', ''))
    expect(locs).toEqual([
      '/fr', '/ar',
      '/fr/vitrine/new-arrivals/bijou/aube', '/ar/vitrine/new-arrivals/bijou/aube',
      '/fr/vitrine/rings/bijou/givre', '/ar/vitrine/rings/bijou/givre',
      '/fr/collections', '/ar/collections',
      '/fr/collections/signature', '/ar/collections/signature',
    ])
    expect(robotsTxt('https://boutique.example')).toBe('User-agent: *\nAllow: /\nDisallow: /en\n\nSitemap: https://boutique.example/sitemap.xml\n')
    expect(robotsTxt(null)).toBe('User-agent: *\nDisallow: /\n')
  })
})
