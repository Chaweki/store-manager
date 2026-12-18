// `loadCollectionsNative` on mocked native reads: the five lists it reads and the model it builds from them.
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { NativeReadSession } from '@/cms/native-reads'

const mocks = vi.hoisted(() => ({ drafts: vi.fn(), uses: vi.fn(), latest: vi.fn(), published: vi.fn() }))
vi.mock('@/cms/native-reads', () => ({ readCollectionDraftList: mocks.drafts, readCollectionUses: mocks.uses, readLatestProductList: mocks.latest, readPublishedProductList: mocks.published }))

import { collectionProducts, loadCollectionsNative, summarizeCollections } from './manager-collections'

const session = { db: {}, user: {} } as unknown as NativeReadSession
const collection = (id: number, name: string | null | undefined, status = 'published') => ({ id, stableId: `collection-${id}`, name, updatedAt: '2026-11-15T08:00:00.000Z', createdAt: '2026-11-14T08:00:00.000Z', _status: status })
const product = (id: number, collectionId: number | null, status: 'draft' | 'published') => ({
  id, name: `Bijou ${id}`, slug: `bijou-${id}`, collection: collectionId, primaryMedia: 9, priceMinor: 1000, pricingMethod: 'fixed', currency: 'EUR', _status: status,
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.drafts.mockImplementation(async (_session: unknown, locale: string) => locale === 'fr' ? [collection(3, 'Soleil'), collection(4, undefined, 'draft')] : [collection(3, 'شمس'), collection(4, null, 'draft')])
  mocks.latest.mockResolvedValue([product(1, 3, 'draft'), product(2, 4, 'draft')])
  mocks.published.mockResolvedValue([product(1, 3, 'published')])
  mocks.uses.mockResolvedValue([{ collection: 3, products: [1, 5], orphanVersions: false }, { collection: 4, products: [2], orphanVersions: true }])
})

describe('native reads · the collections pages', () => {
  it('reads the five lists natively and builds the same model from them', async () => {
    const model = await loadCollectionsNative(session)
    expect(mocks.drafts.mock.calls.map(([, locale]) => locale)).toEqual(['fr', 'ar'])
    expect(mocks.latest).toHaveBeenCalledWith(session, { locale: 'fr', sort: 'created-desc' })
    expect(mocks.published).toHaveBeenCalledWith(session, 'fr')
    expect(mocks.uses).toHaveBeenCalledWith(session)
    const products = collectionProducts(await mocks.latest(), await mocks.published())
    expect(model).toStrictEqual({
      collections: summarizeCollections([collection(3, 'Soleil'), collection(4, undefined, 'draft')], [collection(3, 'شمس'), collection(4, null, 'draft')], products,
        new Map([[3, { products: [1, 5], orphanVersions: false }], [4, { products: [2], orphanVersions: true }]])),
      products,
    })
    const [sun, draft] = model.collections
    expect(sun).toMatchObject({ id: 3, nameFr: 'Soleil', nameAr: 'شمس', published: true, publishedCount: 1, historyCount: 1, inUse: true })
    expect(draft).toMatchObject({ id: 4, nameFr: 'collection-4', nameAr: '', published: false, inUse: true })
    expect(model.products.find((entry) => entry.id === 1)).toMatchObject({ state: 'pending', collectionId: 3, publishedCollectionId: 3 })
  })

  it('propagates a read failure', async () => {
    mocks.uses.mockRejectedValue(new Error('unavailable'))
    await expect(loadCollectionsNative(session)).rejects.toThrow('unavailable')
  })
})
