import { describe, expect, it } from 'vitest'

import { catalogueHref } from './catalogue-origin'

describe('catalogueHref', () => {
  it('points at the catalogue process when the launcher names a loopback origin', () => {
    expect(catalogueHref('/fr', { DJS_CATALOGUE_ORIGIN: 'http://127.0.0.1:3431' })).toBe('http://127.0.0.1:3431/fr')
    expect(catalogueHref('/fr/vitrine/rings/bijou/aube', { DJS_CATALOGUE_ORIGIN: 'http://localhost:3431' })).toBe('http://localhost:3431/fr/vitrine/rings/bijou/aube')
  })

  it('keeps the link relative for anything else, so it never leaves the loopback host', () => {
    for (const origin of [undefined, '', 'https://127.0.0.1:3431', 'http://example.com:3431', 'http://127.0.0.1', 'http://127.0.0.1:3431/',
      'http://127.0.0.1:99999', 'http://127.0.0.1:0', 'http://user@127.0.0.1:3431', ' http://127.0.0.1:3431', 'http://127.0.0.2:3431']) {
      expect(catalogueHref('/fr', { DJS_CATALOGUE_ORIGIN: origin }), String(origin)).toBe('/fr')
    }
  })
})
