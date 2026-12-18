import { describe, expect, it } from 'vitest'

import { parseProductFilters, productListHref, productPageFilters, productSort } from './manager-products'

describe('Manager product query state', () => {
  it('accepts only bounded, supported URL values', () => {
    expect(parseProductFilters({ page: '0', collection: '-1', status: 'hidden', sort: 'gold' })).toEqual({ q: '', collection: null, status: 'all', sort: 'recent', page: 1 })
    expect(parseProductFilters({ page: '9007199254740992', q: ['ignored'], collection: '2' }).page).toBe(1)
  })

  it('combines search, collection and publication status before pagination', () => {
    const filters = parseProductFilters({ q: '  bague  ', collection: '12', status: 'draft', sort: 'price-desc', page: '3' })
    expect(productSort[filters.sort]).toEqual(['-priceMinor', '-id'])
    expect(productListHref(filters, 4)).toBe('/manager?q=bague&collection=12&status=draft&sort=price-desc&page=4')
  })

  it('keeps default URLs short and resettable', () => {
    expect(productListHref(parseProductFilters({}), 1)).toBe('/manager')
  })
})

describe('the filters of the native list read', () => {
  it('keeps the search, collection and status, with no search as null', () => {
    expect(productPageFilters(parseProductFilters({ q: '  bague  ', collection: '12', status: 'draft', sort: 'price-desc', page: '3' }))).toEqual({ q: 'bague', collection: 12, status: 'draft' })
    expect(productPageFilters(parseProductFilters({}))).toEqual({ q: null, collection: null, status: 'all' })
    expect(productPageFilters(parseProductFilters({ q: '   ', status: 'published' }))).toEqual({ q: null, collection: null, status: 'published' })
    // The search keeps parseProductFilters' bound of 100 characters, the native read's own limit.
    expect(productPageFilters(parseProductFilters({ q: 'x'.repeat(150) })).q).toHaveLength(100)
  })
})
