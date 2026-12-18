import { describe, expect, it } from 'vitest'

import { isComplete, orderedSceneProductIds, type RawMedia, type RawProduct } from './catalog-model'
import { parsePriceMinor, parseProductInput } from './input'

const fr: RawProduct = { id: 1, slug: 'bague-test', stableId: 'DEMO-CMS-123', name: 'Bague test', description: 'Pièce fictive', collection: 2, scene: 3, primaryMedia: 4, priceMinor: 12345, currency: 'EUR', _status: 'published' }
const ar: RawProduct = { ...fr, name: 'خاتم تجريبي', description: 'قطعة خيالية' }
const media: RawMedia = { id: 4, filename: 'test.jpg', width: 800, height: 800, altFr: 'Bague fictive', altAr: 'خاتم خيالي' }

describe('publication boundary', () => {
  it('rejects drafts, incomplete Arabic and missing media', () => {
    expect(isComplete(fr, ar, media)).toBe(true)
    expect(isComplete({ ...fr, _status: 'draft' }, ar, media)).toBe(false)
    expect(isComplete(fr, { ...ar, description: '' }, media)).toBe(false)
    expect(isComplete(fr, ar, undefined)).toBe(false)
    for (const currency of ['EUR', 'USD', 'AED', 'DZD']) expect(isComplete({ ...fr, currency }, ar, media)).toBe(true)
    expect(isComplete({ ...fr, currency: 'JPY' }, ar, media)).toBe(false)
  })
  it('accepts complete custom prices and refuses invalid custom prices without falling back', () => {
    expect(isComplete({ ...fr, pricingMethod: 'custom', customPriceMinor: 9000, customPriceReason: 'Adjustment' }, ar, media)).toBe(true)
    expect(isComplete({ ...fr, pricingMethod: 'custom', customPriceMinor: null }, ar, media)).toBe(false)
  })
  it('keeps scene order deterministic', () => {
    expect(orderedSceneProductIds([{ id: 'z', order: 2 }, { id: 'b', order: 1 }, { id: 'a', order: 1 }])).toEqual(['a', 'b', 'z'])
  })
})

describe('product input', () => {
  it('parses money exactly in minor units', () => {
    for (const code of ['EUR', 'USD', 'AED', 'DZD'] as const) expect(parsePriceMinor('12.34', code)).toBe(1234)
    expect(parsePriceMinor('12.34')).toBe(1234)
    expect(parsePriceMinor('12.3')).toBe(1230)
    expect(parsePriceMinor('0')).toBeNull()
    expect(parsePriceMinor('12.345')).toBeNull()
    expect(parsePriceMinor('-5')).toBeNull()
  })
  it('requires both locales and a safe slug', () => {
    const form = new FormData()
    for (const [key, value] of Object.entries({ slug: 'bague-test', nameFr: 'Bague', nameAr: 'خاتم', descriptionFr: 'Fiction', descriptionAr: 'خيالي', altFr: 'Image', altAr: 'صورة', collection: '2', scene: '3', price: '12.34' })) form.set(key, value)
    expect(parseProductInput(form)).toMatchObject({ slug: 'bague-test', priceMinor: 1234 })
    form.set('nameAr', '')
    expect(parseProductInput(form)).toMatch(/Both languages/)
    form.set('nameAr', 'خاتم'); form.set('slug', '../draft')
    expect(parseProductInput(form)).toMatch(/slug/)
  })
})
