import { describe, expect, it } from 'vitest'

import { productDetailView, type ProductDocument } from './product-detail-view'

// What the detail page shows (`productDetailView`), on literal documents and one fixed clock: the visibility
// rules, a calculated price, a generated reference and an unavailable record. Every expected text is written
// out from the rules of product-detail-view.ts and its helpers: money in fr-FR without conversion (product-list-format.ts;
// the amounts are in EUR, whose text product-list-format.test.ts fixes, since the view formats whatever currency the row
// stores), dates in Europe/Paris, the publication lines of product-readiness.ts, the scene titles of src/data/scenes.ts.

/** 22:30 in Paris (CET). */
const NOW = new Date('2026-10-29T21:30:00.000Z')

const collection = { id: 3, stableId: 'collection-fictive-aube', name: 'Collection fictive Aube', _status: 'published' }
const scene = { id: 2, sceneKey: 'rings' }
const media = { id: 9, filename: 'bague-fictive-aube.jpg', width: 480, height: 420 }

const LINES = ['Photo principale et alt FR · AR', 'Nom FR · AR', 'Description FR · AR', 'Collection et scène', 'Prix de vente'] as const
/** The five publication lines, met or not. */
const lines = (...done: boolean[]) => LINES.map((label, index) => ({ label, done: done[index] }))
/** The sixth line, shown only for a generated reference. */
const REFERENCE = { label: 'Référence définitive', done: false }

/** A latest version that may be published: both languages, a final reference, collection, scene, a described photo, a fixed price. */
const complete: ProductDocument = {
  name: 'Bague fictive Aube', description: 'Texte fictif.', slug: 'bague-fictive-aube', stableId: 'DEMO-CMS-0001', priceMinor: 120_000, pricingMethod: 'fixed', currency: 'EUR',
  collection, scene, primaryMedia: media, images: [{ id: 'a', media, altFr: 'Photo fictive', altAr: 'صورة خيالية' }],
  updatedAt: '2026-10-29T09:42:00.000Z', createdAt: '2026-10-27T15:48:00.000Z', _status: 'draft',
}
const arabic: ProductDocument = { name: 'خاتم خيالي', description: 'نص خيالي.' }
/** The main row of a product on sale, as the page reads it (its scene filled in). */
const onSale: ProductDocument = { ...complete, _status: 'published' }

const view = (fr: ProductDocument, published: ProductDocument | null = null, ar: ProductDocument = arabic) => productDetailView(7, fr, ar, published, NOW)
const calculated = (activation: unknown, amount: number | null): ProductDocument => ({ ...complete, pricingMethod: 'calculated', calculatedActivation: activation, calculatedPriceMinor: amount })

describe('productDetailView', () => {
  it('shows every field of a complete draft, all five publication lines met', () => {
    expect(view(complete)).toStrictEqual({
      id: 7, title: 'Bague fictive Aube', status: { kind: 'draft', missing: 0 }, live: false, slug: 'bague-fictive-aube', stableId: 'DEMO-CMS-0001',
      fr: { name: 'Bague fictive Aube', description: 'Texte fictif.' }, ar: { name: 'خاتم خيالي', description: 'نص خيالي.' },
      modified: 'aujourd’hui à 10:42', created: '27 oct., 16:48', priceLabel: '1 200,00 €', priceMethod: 'Prix fixe', priceChange: null, currency: 'EUR',
      collectionName: 'Collection fictive Aube', sceneName: 'Bagues', photo: { id: 9, alt: 'Photo fictive', count: 1 }, storefrontHref: null,
      checks: lines(true, true, true, true, true),
    })
  })

  it('shows an empty draft with a generated reference as incomplete on six lines, and makes nothing up', () => {
    expect(view({ slug: 'brouillon-1a2b3c4d', currency: 'EUR', _status: 'draft' }, null, {})).toStrictEqual({
      id: 7, title: 'Bijou sans nom', status: { kind: 'incomplete', missing: 6 }, live: false, slug: '', stableId: '',
      fr: { name: '', description: '' }, ar: { name: '', description: '' }, modified: null, created: null, priceLabel: null, priceMethod: 'Prix fixe', priceChange: null,
      currency: 'EUR', collectionName: null, sceneName: null, photo: null, storefrontHref: null,
      checks: [...lines(false, false, false, false, false), REFERENCE],
    })
  })

  it('states the publication status from the main row and the latest version', () => {
    expect(view({ ...complete, _status: 'published' }, onSale).status).toStrictEqual({ kind: 'published', missing: 0 })
    expect(view(complete, onSale).status).toStrictEqual({ kind: 'published-pending', missing: 0 })
    // A pending draft leaves the product on sale, and its unmet lines are counted.
    const pending = view({ ...complete, name: '  ' }, onSale)
    expect(pending.status).toStrictEqual({ kind: 'published-pending', missing: 1 })
    expect(pending.checks).toStrictEqual(lines(true, false, true, true, true))
    // A hidden product's main row is a draft: it is not on sale.
    expect(view(complete, { ...onSale, _status: 'draft' })).toMatchObject({ live: false, status: { kind: 'draft', missing: 0 } })
    // Unavailable collection and scene records (bare ids) and a photo without its Arabic description are unmet lines.
    const unavailable = view({ ...complete, collection: 3, scene: 2, images: [{ id: 'a', media, altFr: 'Photo fictive', altAr: '' }] })
    expect(unavailable.status).toStrictEqual({ kind: 'incomplete', missing: 2 })
    expect(unavailable.checks).toStrictEqual(lines(false, true, true, false, true))
    expect([unavailable.collectionName, unavailable.sceneName]).toEqual([null, null])
  })

  it('falls back from the French name to the reference, never a generated one, then to "Bijou sans nom"', () => {
    expect(view({ ...complete, name: '  Bague fictive Aube  ' })).toMatchObject({ title: 'Bague fictive Aube', fr: { name: 'Bague fictive Aube', description: 'Texte fictif.' } })
    expect(view({ ...complete, name: '' }).title).toBe('bague-fictive-aube')
    expect(view({ ...complete, name: undefined, slug: '  bague-fictive-aube  ' }).title).toBe('bague-fictive-aube')
    expect(view({ ...complete, name: null, slug: 'brouillon-1a2b3c4d' }).title).toBe('Bijou sans nom')
    expect(view({ ...complete, name: '   ', slug: null }).title).toBe('Bijou sans nom')
    // The Arabic name is never a fallback.
    expect(view({ ...complete, name: null, slug: null }, null, { name: 'خاتم خيالي' }).title).toBe('Bijou sans nom')
  })

  it('hides a generated reference, and only that exact form', () => {
    const generated = view({ ...complete, slug: 'brouillon-1a2b3c4d' })
    expect(generated).toMatchObject({ slug: '', status: { kind: 'incomplete', missing: 1 } })
    expect(generated.checks).toStrictEqual([...lines(true, true, true, true, true), REFERENCE])
    for (const slug of ['brouillon-1A2B3C4D', 'brouillon-1a2b3c4d5', 'brouillon-1a2b3c4', 'bague-brouillon-1a2b3c4d']) {
      const shown = view({ ...complete, slug })
      expect(shown.slug, slug).toBe(slug)
      expect(shown.checks, slug).toStrictEqual(lines(true, true, true, true, true))
    }
    expect(view({ ...complete, slug: '  bague-fictive-aube  ' }).slug).toBe('bague-fictive-aube')
  })

  it('links to the storefront only for a product on sale, by its main row\'s scene and reference', () => {
    expect(view(complete, onSale)).toMatchObject({ live: true, storefrontHref: '/fr/vitrine/rings/bijou/bague-fictive-aube' })
    // The main row decides, not the latest version: a pending draft in another scene under another reference.
    const moved = view({ ...complete, scene: { id: 4, sceneKey: 'necklaces' }, slug: 'collier-fictif-aube' }, onSale)
    expect(moved).toMatchObject({ slug: 'collier-fictif-aube', sceneName: 'Colliers', storefrontHref: '/fr/vitrine/rings/bijou/bague-fictive-aube' })
    const without: [string, ProductDocument | null][] = [
      ['never published', null],
      ['hidden', { ...onSale, _status: 'draft' }],
      ['scene record unavailable', { ...onSale, scene: 2 }],
      ['no scene', { ...onSale, scene: null }],
      ['blank scene key', { ...onSale, scene: { id: 2, sceneKey: ' ' } }],
      ['no reference', { ...onSale, slug: null }],
      ['blank reference', { ...onSale, slug: '  ' }],
    ]
    for (const [label, published] of without) expect(view(complete, published).storefrontHref, label).toBeNull()
  })

  it('names the collection and the scene from their records, a scene key the storefront does not know as it is', () => {
    expect(view({ ...complete, scene: { id: 6, sceneKey: 'new-arrivals' } }).sceneName).toBe('Nouveautés')
    expect(view({ ...complete, scene: { id: 5, sceneKey: 'atelier-fictif' } }).sceneName).toBe('atelier-fictif')
    expect(view({ ...complete, collection: { id: 3, name: '  Collection fictive Aube  ' } }).collectionName).toBe('Collection fictive Aube')
    expect(view({ ...complete, collection: { id: 3, name: null } }).collectionName).toBeNull()
  })

  it('shows the photo only with its primary media record: its id, the first row\'s French description, the row count', () => {
    expect(view({ ...complete, primaryMedia: null }).photo).toBeNull()
    // A bare id: the media record is unavailable.
    expect(view({ ...complete, primaryMedia: 9 }).photo).toBeNull()
    const two = [{ id: 'a', media, altFr: '  Première photo  ', altAr: 'الصورة الأولى' }, { id: 'b', media: { ...media, id: 10 }, altFr: 'Deuxième photo', altAr: null }]
    expect(view({ ...complete, images: two }).photo).toStrictEqual({ id: 9, alt: 'Première photo', count: 2 })
    expect(view({ ...complete, images: [] }).photo).toStrictEqual({ id: 9, alt: '', count: 0 })
    expect(view({ ...complete, images: null }).photo).toStrictEqual({ id: 9, alt: '', count: 0 })
  })

  it('says "Non définie" for a missing currency, and then shows no price', () => {
    for (const currency of [null, undefined, '', '  ']) expect(view({ ...complete, currency }), String(currency)).toMatchObject({ currency: 'Non définie', priceLabel: null })
    expect(view({ ...complete, currency: 'USD' }).currency).toBe('USD')
  })

  it('names the pricing method, with the activation of a calculated price', () => {
    expect(view(calculated(12, 150_000))).toMatchObject({ priceMethod: 'Prix calculé · activation n° 12', priceLabel: '1 500,00 €' })
    // A populated activation names the same one.
    expect(view(calculated({ id: 12 }, 150_000)).priceMethod).toBe('Prix calculé · activation n° 12')
    // Before any activation no calculated price is on sale.
    expect(view(calculated(null, null))).toMatchObject({ priceMethod: 'Prix calculé', priceLabel: null })
    expect(view({ ...complete, pricingMethod: 'custom', customPriceMinor: 95_000, customPriceReason: 'Remise fictive' })).toMatchObject({ priceMethod: 'Prix personnalisé', priceLabel: '950,00 €' })
    // A custom price without its reason is not the active price.
    expect(view({ ...complete, pricingMethod: 'custom', customPriceMinor: 95_000, customPriceReason: '  ' })).toMatchObject({ priceMethod: 'Prix personnalisé', priceLabel: null })
    expect(view(complete)).toMatchObject({ priceMethod: 'Prix fixe', priceLabel: '1 200,00 €' })
    // A legacy row without a method is fixed.
    expect(view({ ...complete, pricingMethod: null })).toMatchObject({ priceMethod: 'Prix fixe', priceLabel: '1 200,00 €' })
  })

  it('states the price change of a publication when a calculated price is involved, and nothing otherwise', () => {
    const calc12 = calculated(12, 150_000)
    // Not on sale (never published, or hidden): the price publishing would put on sale.
    expect(view(calc12).priceChange).toBe('Prix de vente à la publication : 1 500,00 € (prix calculé, activation n° 12)')
    expect(view(calc12, { ...onSale, _status: 'draft' }).priceChange).toBe('Prix de vente à la publication : 1 500,00 € (prix calculé, activation n° 12)')
    expect(view(calculated(null, null)).priceChange).toBe('Prix de vente à la publication : prix non défini (prix calculé)')
    // On sale: from the price on sale to the latest version's, to or from a calculated price.
    expect(view(calc12, onSale).priceChange).toBe('Prix de vente : 1 200,00 € (prix fixe) → 1 500,00 € (prix calculé, activation n° 12)')
    expect(view(complete, { ...calculated(9, 140_000), _status: 'published' }).priceChange).toBe('Prix de vente : 1 400,00 € (prix calculé, activation n° 9) → 1 200,00 € (prix fixe)')
    // Another activation of the same amount is a change.
    expect(view(calc12, { ...calculated(9, 150_000), _status: 'published' }).priceChange).toBe('Prix de vente : 1 500,00 € (prix calculé, activation n° 9) → 1 500,00 € (prix calculé, activation n° 12)')
    // The same calculated price on sale is no change, whether the activation is an id or a populated record.
    expect(view(calc12, { ...calc12, _status: 'published' }).priceChange).toBeNull()
    expect(view(calc12, { ...calculated({ id: 12 }, 150_000), _status: 'published' }).priceChange).toBeNull()
    // Without a calculated price on either side there is none, even when the price changes.
    expect(view({ ...complete, pricingMethod: 'custom', customPriceMinor: 95_000, customPriceReason: 'Remise fictive' }, onSale).priceChange).toBeNull()
    expect(view(complete).priceChange).toBeNull()
  })

  it('words the modification day as Paris sees it on the clock given, and leaves a missing or invalid date out', () => {
    expect(view({ ...complete, updatedAt: '2026-10-28T17:30:00.000Z' }).modified).toBe('hier à 18:30')
    expect(view({ ...complete, updatedAt: '2026-10-27T15:48:00.000Z' }).modified).toBe('le 27 oct. à 16:48')
    expect(view({ ...complete, updatedAt: '2025-12-24T13:20:00.000Z', createdAt: '2025-12-24T13:20:00.000Z' })).toMatchObject({ modified: 'le 24 déc. 2025 à 14:20', created: '24 déc. 2025, 14:20' })
    // The creation date keeps the list's own words.
    expect(view({ ...complete, createdAt: '2026-10-29T09:42:00.000Z' }).created).toBe('Aujourd’hui, 10:42')
    expect(view({ ...complete, updatedAt: null, createdAt: undefined })).toMatchObject({ modified: null, created: null })
    expect(view({ ...complete, updatedAt: 'not a date', createdAt: 'not a date' })).toMatchObject({ modified: null, created: null })
  })
})
