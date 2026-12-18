import { describe, expect, it } from 'vitest'
import { activePriceMinor } from './active-price'
import { sortByActivePrice } from '@/lib/manager-products'
import { collectionProducts } from '@/lib/manager-collections'
import { parseProductDraftInput } from '@/cms/input'

describe('active selling price', () => {
  it('keeps legacy fixed prices and follows fixed → custom → fixed', () => {
    const fixed = { priceMinor: 12000, customPriceMinor: 9000, customPriceReason: 'Owner adjustment' }
    expect(activePriceMinor(fixed)).toBe(12000)
    expect(activePriceMinor({ ...fixed, pricingMethod: 'custom' })).toBe(9000)
    expect(activePriceMinor({ ...fixed, pricingMethod: 'fixed' })).toBe(12000)
    expect(fixed.priceMinor).toBe(12000)
  })
  it.each([
    { pricingMethod: 'custom', priceMinor: 12000 },
    { pricingMethod: 'custom', customPriceMinor: 9000, customPriceReason: 'Adjustment' },
    { pricingMethod: 'custom', priceMinor: 12000, customPriceMinor: 9000, customPriceReason: '  ' },
    { pricingMethod: 'custom', priceMinor: 12000, customPriceMinor: 0, customPriceReason: 'x' },
    { pricingMethod: 'custom', priceMinor: 12000, customPriceMinor: 2.5, customPriceReason: 'x' },
    { pricingMethod: 'unknown', priceMinor: 12000 },
  ])('never falls back to the fixed amount for invalid pricing', (state) => {
    expect(activePriceMinor(state)).toBeNull()
  })
  it('gives the activated amount of a calculated price, with or without a fixed reference', () => {
    expect(activePriceMinor({ pricingMethod: 'calculated', priceMinor: 12000, calculatedPriceMinor: 15825, calculatedActivation: 7 })).toBe(15825)
    expect(activePriceMinor({ pricingMethod: 'calculated', calculatedPriceMinor: 15825, calculatedActivation: { id: 7 } })).toBe(15825)
    expect(activePriceMinor({ pricingMethod: 'calculated', priceMinor: null, calculatedPriceMinor: Number.MAX_SAFE_INTEGER, calculatedActivation: 1 })).toBe(Number.MAX_SAFE_INTEGER)
  })
  it.each([
    { pricingMethod: 'calculated', priceMinor: 12000, calculatedPriceMinor: 15825 },
    { pricingMethod: 'calculated', priceMinor: 12000, calculatedPriceMinor: 15825, calculatedActivation: null },
    { pricingMethod: 'calculated', priceMinor: 12000, calculatedPriceMinor: 15825, calculatedActivation: 0 },
    { pricingMethod: 'calculated', priceMinor: 12000, calculatedPriceMinor: 15825, calculatedActivation: '7' },
    { pricingMethod: 'calculated', priceMinor: 12000, calculatedPriceMinor: 15825, calculatedActivation: { id: 1.5 } },
    { pricingMethod: 'calculated', priceMinor: 12000, calculatedActivation: 7 },
    { pricingMethod: 'calculated', priceMinor: 12000, calculatedPriceMinor: 0, calculatedActivation: 7 },
    { pricingMethod: 'calculated', priceMinor: 12000, calculatedPriceMinor: 158.25, calculatedActivation: 7 },
    { pricingMethod: 'calculated', priceMinor: 12000, calculatedPriceMinor: Number.MAX_SAFE_INTEGER + 1, calculatedActivation: 7 },
    { pricingMethod: 'calculated', priceMinor: 12000, calculatedPriceMinor: '15825', calculatedActivation: 7 },
  ])('a calculated price without its activation or a whole amount is no price, never the fixed reference (%o)', (state) => {
    expect(activePriceMinor(state)).toBeNull()
  })
  it('a fixed or custom version ignores a retained calculated amount', () => {
    expect(activePriceMinor({ pricingMethod: 'fixed', priceMinor: 12000, calculatedPriceMinor: 15825, calculatedActivation: 7 })).toBe(12000)
    expect(activePriceMinor({ pricingMethod: 'custom', priceMinor: 12000, customPriceMinor: 9000, customPriceReason: 'x', calculatedPriceMinor: 15825, calculatedActivation: 7 })).toBe(9000)
  })
})

describe('calculated pricing input', () => {
  it('does not accept a calculated amount or activation supplied by the editor form', () => {
    const form = new FormData()
    for (const [key, value] of Object.entries({ slug: 'test', nameFr: 'Pièce fictive', pricingMethod: 'calculated', calculatedPriceMinor: '1', calculatedActivation: '999' })) form.set(key, value)
    const parsed = parseProductDraftInput(form, false, 'USD')
    expect(parsed).toMatchObject({ pricingMethod: 'calculated' })
    expect(parsed).not.toHaveProperty('calculatedPriceMinor')
    expect(parsed).not.toHaveProperty('calculatedActivation')
  })
})

describe('custom pricing input', () => {
  it.each(['EUR', 'USD', 'AED', 'DZD'] as const)('parses %s in minor units', (currency) => {
    const form = new FormData()
    for (const [key, value] of Object.entries({ slug: 'example', nameFr: 'Test', price: '120.00', pricingMethod: 'custom', customPrice: '80.25', customPriceReason: 'Adjustment' })) form.set(key, value)
    expect(parseProductDraftInput(form, false, currency)).toMatchObject({ priceMinor: 12000, customPriceMinor: 8025, pricingMethod: 'custom', customPriceReason: 'Adjustment' })
    form.set('customPriceReason', ' ')
    expect(typeof parseProductDraftInput(form, false, currency)).toBe('string')
    form.set('customPriceReason', 'Adjustment')
    form.set('customPrice', '0')
    expect(typeof parseProductDraftInput(form, false, currency)).toBe('string')
  })
})

it('sorts and projects the active amount, not the fixed reference', () => {
  const rows = [
    { id: 1, priceMinor: 10000, pricingMethod: 'custom', customPriceMinor: 3000, customPriceReason: 'Adjusted' },
    { id: 2, priceMinor: 5000 },
    { id: 3, priceMinor: 100, pricingMethod: 'custom' },
  ]
  expect(sortByActivePrice(rows, 'price-asc').map((row) => row.id)).toEqual([1, 2, 3])
  expect(sortByActivePrice(rows, 'price-desc').map((row) => row.id)).toEqual([2, 1, 3])
  expect(collectionProducts(rows, []).map((row) => row.priceMinor)).toEqual([3000, 5000, null])
})
