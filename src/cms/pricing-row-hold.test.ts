import { describe, expect, it } from 'vitest'

import {
  holdPricingRows, PRICING_HOLD_INSTALLED_SQL, PRICING_HOLD_SQL, PRODUCT_KEY_SHARE_SQL, PRODUCT_SHARE_SQL, STORE_CURRENCY_SHARE_SQL,
} from './pricing-row-hold'

// The pricing hold's two paths. The PostgreSQL behaviour (the definer's locks, the staged runtime's refused direct locks)
// was checked by an integration test that is not part of this repository.

function client(installed: boolean, answers: { held?: unknown; product?: number } = {}) {
  const sent: { text: string; values?: unknown[] }[] = []
  return {
    sent,
    query: async (text: string, values?: unknown[]) => {
      sent.push({ text, values })
      if (text === PRICING_HOLD_INSTALLED_SQL) return { rows: [{ installed }] }
      if (text === PRICING_HOLD_SQL) return { rows: [{ held: 'held' in answers ? answers.held : true }] }
      if (text === PRODUCT_KEY_SHARE_SQL || text === PRODUCT_SHARE_SQL) return { rows: Array.from({ length: answers.product ?? 1 }, () => ({ id: 7 })) }
      if (text === STORE_CURRENCY_SHARE_SQL) return { rows: [{ currency: 'USD' }] }
      throw new Error(`unexpected statement: ${text}`)
    },
  }
}

describe('holdPricingRows', () => {
  it('takes the locks through the reviewed definer where it is installed, with the product and the two modes', async () => {
    for (const hold of [{ share: false, store: false }, { share: false, store: true }, { share: true, store: true }]) {
      const tx = client(true)
      expect(await holdPricingRows(tx, 7, hold)).toBe(true)
      expect(tx.sent).toEqual([{ text: PRICING_HOLD_INSTALLED_SQL, values: undefined }, { text: PRICING_HOLD_SQL, values: [7, hold.share, hold.store] }])
    }
  })

  it('answers false for a missing product, and anything but true is not held', async () => {
    for (const held of [false, null, 'true', 1]) {
      expect({ held, result: await holdPricingRows(client(true, { held }), 7, { share: true, store: true }) }).toEqual({ held, result: false })
    }
    expect(await holdPricingRows(client(true, { held: true }), 7, { share: true, store: true })).toBe(true)
  })

  it('runs the services\' own lock statements where the definer is not installed', async () => {
    const keyShare = client(false)
    expect(await holdPricingRows(keyShare, 7, { share: false, store: true })).toBe(true)
    expect(keyShare.sent.map((each) => each.text)).toEqual([PRICING_HOLD_INSTALLED_SQL, PRODUCT_KEY_SHARE_SQL, STORE_CURRENCY_SHARE_SQL])
    const share = client(false)
    expect(await holdPricingRows(share, 7, { share: true, store: false })).toBe(true)
    expect(share.sent.map((each) => each.text)).toEqual([PRICING_HOLD_INSTALLED_SQL, PRODUCT_SHARE_SQL])
    const missing = client(false, { product: 0 })
    expect(await holdPricingRows(missing, 7, { share: false, store: true })).toBe(false)
    expect(missing.sent.map((each) => each.text)).toEqual([PRICING_HOLD_INSTALLED_SQL, PRODUCT_KEY_SHARE_SQL])
  })

  it('refuses an invalid product before any statement', async () => {
    for (const id of [0, -1, 1.5, Number.NaN, 2_147_483_648]) {
      const tx = client(true)
      await expect(holdPricingRows(tx, id, { share: false, store: false })).rejects.toThrow('A pricing hold needs a product')
      expect(tx.sent).toEqual([])
    }
  })

  it('lets a database failure through: the caller\'s transaction aborts and the route answers its static text', async () => {
    const failing = { query: async () => { throw Object.assign(new Error('permission denied for table jewelry_products'), { code: '42501' }) } }
    await expect(holdPricingRows(failing, 7, { share: false, store: false })).rejects.toMatchObject({ code: '42501' })
  })
})
