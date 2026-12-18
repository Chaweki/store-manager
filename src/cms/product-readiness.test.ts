import { describe, expect, it } from 'vitest'

import { countStatuses, publicationChecks, publicationFactsOf, publicationRefusal, publicationStatus, type PublicationFacts } from './product-readiness'

const media = { id: 3, filename: 'bague.jpg', width: 800, height: 800 }
const row = { media, altFr: 'Photo fictive', altAr: 'صورة خيالية' }
const fr = { slug: 'bague-etoile', name: 'Bague', description: 'Texte', collection: { id: 1 }, scene: { id: 2 }, images: [row], priceMinor: 100000 }
const ar = { name: 'خاتم', description: 'وصف' }
const complete = publicationFactsOf(fr, ar)
const missing = (facts: PublicationFacts) => publicationChecks(facts).filter((check) => !check.done).map((check) => check.label)

describe('publication rules', () => {
  it('finds nothing missing on a complete product', () => {
    expect(publicationRefusal(complete)).toBeNull()
    expect(missing(complete)).toEqual([])
    expect(publicationChecks(complete).map((check) => check.label)).toEqual(['Photo principale et alt FR · AR', 'Nom FR · AR', 'Description FR · AR', 'Collection et scène', 'Prix de vente'])
  })

  // The server's own messages, in the order it has always checked them.
  it.each([
    ['a generated reference', publicationFactsOf({ ...fr, slug: 'brouillon-1a2b3c4d' }, ar), 'Publishing requires a final reference', ['Référence définitive']],
    ['the French name', publicationFactsOf({ ...fr, name: '  ' }, ar), 'Publishing requires fr name', ['Nom FR · AR']],
    ['the French description', publicationFactsOf({ ...fr, description: null }, ar), 'Publishing requires fr description', ['Description FR · AR']],
    ['the Arabic name', publicationFactsOf(fr, { ...ar, name: '' }), 'Publishing requires ar name', ['Nom FR · AR']],
    ['the Arabic description', publicationFactsOf(fr, { ...ar, description: ' ' }), 'Publishing requires ar description', ['Description FR · AR']],
    ['an Arabic version', publicationFactsOf(fr, null), 'Publishing requires ar name', ['Nom FR · AR', 'Description FR · AR']],
    ['the collection', publicationFactsOf({ ...fr, collection: null }, ar), 'Publishing requires a collection, scene, primary image and fixed price', ['Collection et scène']],
    ['the scene', publicationFactsOf({ ...fr, scene: null }, ar), 'Publishing requires a collection, scene, primary image and fixed price', ['Collection et scène']],
    ['the photo', publicationFactsOf({ ...fr, images: [] }, ar), 'Publishing requires a collection, scene, primary image and fixed price', ['Photo principale et alt FR · AR']],
    ['the price', publicationFactsOf({ ...fr, priceMinor: null }, ar), 'Publishing requires a collection, scene, primary image and fixed price', ['Prix de vente']],
    ['an available collection', publicationFactsOf({ ...fr, collection: 1 }, ar), 'Publishing requires an available collection, scene and complete image', ['Collection et scène']],
    ['an available scene', publicationFactsOf({ ...fr, scene: 2 }, ar), 'Publishing requires an available collection, scene and complete image', ['Collection et scène']],
    ['an available photo', publicationFactsOf({ ...fr, images: [{ ...row, media: 3 }] }, ar), 'Publishing requires an available collection, scene and complete image', ['Photo principale et alt FR · AR']],
    ['the photo\'s dimensions', publicationFactsOf({ ...fr, images: [{ ...row, media: { ...media, width: null } }] }, ar), 'Publishing requires an available collection, scene and complete image', ['Photo principale et alt FR · AR']],
    ['the photo\'s file', publicationFactsOf({ ...fr, images: [{ ...row, media: { ...media, filename: null } }] }, ar), 'Publishing requires an available collection, scene and complete image', ['Photo principale et alt FR · AR']],
    ['the French alt text', publicationFactsOf({ ...fr, images: [{ ...row, altFr: ' ' }] }, ar), 'Publishing requires an available collection, scene and complete image', ['Photo principale et alt FR · AR']],
    ['the Arabic alt text', publicationFactsOf({ ...fr, images: [{ ...row, altAr: '' }] }, ar), 'Publishing requires an available collection, scene and complete image', ['Photo principale et alt FR · AR']],
    ['a description on a later photo', publicationFactsOf({ ...fr, images: [row, { ...row, altAr: null }] }, ar), 'Publishing requires an available collection, scene and complete image', ['Photo principale et alt FR · AR']],
    ['a later photo\'s file', publicationFactsOf({ ...fr, images: [row, { ...row, media: 9 }] }, ar), 'Publishing requires an available collection, scene and complete image', ['Photo principale et alt FR · AR']],
  ])('without %s, both the refusal and the checklist say so', (_label, facts, refusal, lines) => {
    expect(publicationRefusal(facts)).toBe(refusal)
    expect(missing(facts)).toEqual(lines)
  })

  it('checks the rules in the order the server always has', () => {
    const empty = publicationFactsOf({ slug: 'brouillon-1a2b3c4d' }, null)
    expect(publicationRefusal(empty)).toBe('Publishing requires a final reference')
    expect(publicationRefusal({ ...empty, slug: 'bague' })).toBe('Publishing requires fr name')
    expect(missing(empty)).toHaveLength(6)
  })
})

describe('product status', () => {
  it('a published product with no pending draft is published', () => {
    expect(publicationStatus(true, 'published', complete)).toEqual({ kind: 'published', missing: 0 })
  })

  it('a published product with a pending draft stays published, with its changes noted', () => {
    expect(publicationStatus(true, 'draft', complete)).toEqual({ kind: 'published-pending', missing: 0 })
  })

  it('a pending draft that is incomplete never makes a published product read as unpublished', () => {
    const emptied = publicationFactsOf({ ...fr, description: '' }, ar)
    expect(publicationStatus(true, 'draft', emptied)).toEqual({ kind: 'published-pending', missing: 1 })
  })

  it('an unpublished complete product is a draft, and an incomplete one is to be completed', () => {
    expect(publicationStatus(false, 'draft', complete)).toEqual({ kind: 'draft', missing: 0 })
    const partial = publicationFactsOf({ ...fr, priceMinor: null, images: [] }, ar)
    expect(publicationStatus(false, 'draft', partial)).toEqual({ kind: 'incomplete', missing: 2 })
  })

  it('only the published row decides: a latest version that says published cannot make a product public', () => {
    expect(publicationStatus(false, 'published', complete).kind).toBe('draft')
  })

  it('counts each product once, a pending one as published', () => {
    const statuses = [
      publicationStatus(true, 'published', complete),
      publicationStatus(true, 'draft', complete),
      publicationStatus(false, 'draft', complete),
      publicationStatus(false, 'draft', publicationFactsOf({ ...fr, name: '' }, ar)),
      publicationStatus(false, 'draft', publicationFactsOf({ ...fr, scene: null }, ar)),
    ]
    expect(countStatuses(statuses)).toEqual({ total: 5, published: 2, draft: 1, incomplete: 2 })
    expect(countStatuses([])).toEqual({ total: 0, published: 0, draft: 0, incomplete: 0 })
  })
})
