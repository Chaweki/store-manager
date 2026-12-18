import { describe, expect, it } from 'vitest'

import { maxProductPhotos, photoRows } from './product-photos'

describe('photo rows', () => {
  it('reads ids from stored and populated rows, in order', () => {
    expect(photoRows([{ id: 'a', media: 3, altFr: 'Une', altAr: 'واحد' }, { media: { id: 4 }, altFr: null, altAr: null }])).toEqual([
      { id: 'a', media: 3, altFr: 'Une', altAr: 'واحد' },
      { media: 4, altFr: null, altAr: null },
    ])
  })

  it('treats a row whose media is gone as absent', () => {
    expect(photoRows([{ media: null }, { media: 5 }])).toEqual([{ media: 5, altFr: null, altAr: null }])
  })

  it('trims descriptions, and an empty one is no description', () => {
    expect(photoRows([{ media: 1, altFr: '  Une  ', altAr: '   ' }])).toEqual([{ media: 1, altFr: 'Une', altAr: null }])
  })

  it('reads anything else as no photos', () => {
    expect(photoRows(undefined)).toEqual([])
    expect(photoRows('photos')).toEqual([])
  })

  it('the limit is the one the owner approved', () => {
    expect(maxProductPhotos).toBe(10)
  })
})
