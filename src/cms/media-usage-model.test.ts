import { describe, expect, it } from 'vitest'

import { attachedRefusal, deletionHoldMs, deletionRefusal, isPlainMediaFilename, photoState, pickableBy, recentRefusal, usedRefusal, type PhotoFacts, type PhotoReference } from './media-usage-model'

const now = new Date('2026-10-31T12:00:00Z')
const old = new Date(now.getTime() - deletionHoldMs - 1).toISOString()
const fresh = new Date(now.getTime() - deletionHoldMs + 60_000).toISOString()
const reference = (change: Partial<PhotoReference> = {}): PhotoReference => ({ product: 1, place: 'main', primary: false, productPublished: false, altFr: null, altAr: null, ...change })
const facts = (change: Partial<PhotoFacts> = {}): PhotoFacts => ({ references: [], owner: null, createdAt: old, isPublic: false, deleting: false, ...change })

describe('photoState', () => {
  it.each<[string, Partial<PhotoFacts>, string]>([
    ['served by the public catalogue', { isPublic: true, references: [reference({ productPublished: true, primary: true })] }, 'public'],
    ['on a published main row, not public', { references: [reference({ productPublished: true })] }, 'published'],
    ['on the main row of a draft product', { references: [reference()] }, 'draft'],
    ['on the latest version only', { references: [reference({ place: 'latest', productPublished: true })] }, 'draft'],
    ['in an older version only', { references: [reference({ place: 'older', productPublished: true })] }, 'history'],
    ['owned, used nowhere', { owner: 7 }, 'removed'],
    ['no owner, used nowhere, under the hold', { createdAt: fresh }, 'recent'],
    ['no owner, used nowhere, past the hold', {}, 'unattached'],
    ['journaled for deletion, whatever else is true', { deleting: true, owner: 7, isPublic: true }, 'deleting'],
  ])('%s', (_, change, state) => {
    expect(photoState(facts(change), now)).toBe(state)
  })
})

describe('deletionRefusal', () => {
  it('refuses a photo with any reference, even one older version', () => {
    for (const place of ['main', 'latest', 'older'] as const) expect(deletionRefusal(facts({ references: [reference({ place })], createdAt: old }), now)).toBe(usedRefusal)
  })

  it('holds a recent upload that has no owner, and not one that has', () => {
    expect(deletionRefusal(facts({ createdAt: fresh }), now)).toBe(recentRefusal)
    expect(deletionRefusal(facts({ createdAt: fresh, owner: 3 }), now)).toBeNull()
  })

  it('allows a photo past the hold that nothing uses', () => {
    expect(deletionRefusal(facts(), now)).toBeNull()
    expect(deletionRefusal(facts({ owner: 3 }), now)).toBeNull()
  })

  it('a discard ignores the hold, and refuses anything that reached a product', () => {
    expect(deletionRefusal(facts({ createdAt: fresh }), now, { discard: true })).toBeNull()
    expect(deletionRefusal(facts({ owner: 3 }), now, { discard: true })).toBe(attachedRefusal)
    expect(deletionRefusal(facts({ references: [reference({ place: 'older' })] }), now, { discard: true })).toBe(attachedRefusal)
  })
})

describe('pickableBy', () => {
  it('offers a free photo to any product, a new one included', () => {
    expect(pickableBy(facts(), 5)).toBe(true)
    expect(pickableBy(facts(), null)).toBe(true)
  })

  it('offers an owned photo to its product only', () => {
    expect(pickableBy(facts({ owner: 5 }), 5)).toBe(true)
    expect(pickableBy(facts({ owner: 5 }), 6)).toBe(false)
    expect(pickableBy(facts({ owner: 5 }), null)).toBe(false)
  })

  it('offers an older shared photo only to a product that alone uses it', () => {
    expect(pickableBy(facts({ references: [reference({ product: 5 })] }), 5)).toBe(true)
    expect(pickableBy(facts({ references: [reference({ product: 5 }), reference({ product: 6 })] }), 5)).toBe(false)
  })

  it('never offers a photo being deleted', () => {
    expect(pickableBy(facts({ deleting: true }), 5)).toBe(false)
  })
})

describe('isPlainMediaFilename', () => {
  it('accepts a plain stored name and refuses a path', () => {
    expect(isPlainMediaFilename('etoile-carre-1.jpg')).toBe(true)
    for (const name of ['../secret.jpg', 'a/b.jpg', 'a\\b.jpg', '.hidden', 'a..b.jpg', '', null]) expect(isPlainMediaFilename(name)).toBe(false)
  })
})
