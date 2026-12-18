// `productStatusesNative` on mocked native reads.
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { NativeReadSession } from '@/cms/native-reads'

const mocks = vi.hoisted(() => ({ filtered: vi.fn(), list: vi.fn(), populate: vi.fn() }))
vi.mock('@/cms/native-reads', () => ({ readFilteredProductList: mocks.filtered, readLatestProductList: mocks.list, withDraftRelations: mocks.populate }))

import { ALL_PRODUCTS, productStatusesNative } from './manager-product-status'

const session = { db: {}, user: {} } as unknown as NativeReadSession
const media = { id: 9, filename: 'p9.jpg', width: 800, height: 600 }
const complete = (id: number, status: 'draft' | 'published') => ({
  id, slug: `bague-${id}`, name: 'Bague fictive', description: 'Texte fictif.', collection: { id: 3, name: 'Collection' }, scene: { id: 2, sceneKey: 'rings' },
  images: [{ id: 'a', media, altFr: 'Photo', altAr: 'صورة' }], priceMinor: 1000, pricingMethod: 'fixed', _status: status,
})
const arabic = (id: number) => ({ id, name: 'خاتم', description: 'نص' })

beforeEach(() => {
  vi.resetAllMocks()
  mocks.filtered.mockResolvedValue([{ id: 1 }, { id: 2 }, { id: 3 }])
  mocks.populate.mockResolvedValue([complete(1, 'published'), complete(2, 'draft'), { ...complete(3, 'draft'), images: [] }])
  mocks.list.mockResolvedValue([arabic(1), arabic(2), arabic(3), arabic(4)])
})

describe('native reads · product statuses', () => {
  it('reads the filtered latest versions by id with their relations, and the Arabic texts of the same versions', async () => {
    const filters = { q: 'bague', collection: 3, status: 'all' as const }
    const statuses = await productStatusesNative(session, filters, [1, 2])
    expect(mocks.filtered).toHaveBeenCalledWith(session, { locale: 'fr', sort: 'id', filters })
    expect(mocks.populate).toHaveBeenCalledWith(session, [{ id: 1 }, { id: 2 }, { id: 3 }], 'fr')
    expect(mocks.list).toHaveBeenCalledWith(session, { locale: 'ar', sort: 'id' })
    // Live and latest published; live with a pending draft; not live, one check missing (the photo).
    expect([...statuses]).toEqual([[1, { kind: 'published', missing: 0 }], [2, { kind: 'published-pending', missing: 0 }], [3, { kind: 'incomplete', missing: 1 }]])
  })

  it('counts missing Arabic texts, and reads no Arabic list when nothing matched', async () => {
    mocks.list.mockResolvedValue([arabic(1), { id: 2, name: null }])
    const statuses = await productStatusesNative(session, ALL_PRODUCTS, [])
    expect(statuses.get(2)).toEqual({ kind: 'incomplete', missing: 2 })
    expect(statuses.get(3)!.missing).toBe(3)
    mocks.filtered.mockResolvedValue([])
    mocks.populate.mockResolvedValue([])
    mocks.list.mockClear()
    expect((await productStatusesNative(session, ALL_PRODUCTS, [])).size).toBe(0)
    expect(mocks.list).not.toHaveBeenCalled()
  })

  it('propagates a read failure', async () => {
    mocks.populate.mockRejectedValue(new Error('unavailable'))
    await expect(productStatusesNative(session, ALL_PRODUCTS, [])).rejects.toThrow('unavailable')
  })
})
