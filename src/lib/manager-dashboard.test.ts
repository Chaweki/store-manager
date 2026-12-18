import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NativeReadSession } from '@/cms/native-reads'
import { loadDashboard } from './manager-dashboard'

const mocks = vi.hoisted(() => ({ live: vi.fn(), list: vi.fn(), draft: vi.fn(), populate: vi.fn(), statuses: vi.fn() }))

vi.mock('@/cms/native-reads', () => ({ readLiveProductIds: mocks.live, readLatestProductList: mocks.list, readProductDraft: mocks.draft, withDraftRelations: mocks.populate }))
vi.mock('@/lib/manager-product-status', () => ({ ALL_PRODUCTS: { q: null, collection: null, status: 'all' }, productStatusesNative: mocks.statuses }))

const session = { db: {}, user: {} } as unknown as NativeReadSession

beforeEach(() => {
  vi.resetAllMocks()
  mocks.live.mockResolvedValue([1])
  mocks.statuses.mockResolvedValue(new Map([
    [1, { kind: 'published-pending', missing: 1 }],
    [2, { kind: 'incomplete', missing: 1 }],
    [3, { kind: 'draft', missing: 0 }],
  ]))
  mocks.list.mockResolvedValue([{ id: 2, name: 'Incomplete', updatedAt: '2026-11-03T00:00:00.000Z' }, { id: 1, name: 'Published', updatedAt: '2026-11-02T00:00:00.000Z' }, { id: 3, name: 'Draft', updatedAt: '2026-11-01T00:00:00.000Z' }])
  mocks.draft.mockImplementation(async (_session: unknown, id: number) => ({ id, name: 'Incomplete', description: '', slug: 'draft-test', images: [] }))
  mocks.populate.mockImplementation(async (_session: unknown, products: unknown[]) => products)
})

describe('dashboard data', () => {
  it('counts incomplete as a subset of drafts and reads every product in recent order, natively', async () => {
    const data = await loadDashboard(session)
    expect(mocks.statuses).toHaveBeenCalledWith(session, { q: null, collection: null, status: 'all' }, [1])
    expect(mocks.list).toHaveBeenCalledWith(session, { locale: 'fr', sort: 'updated-desc' })
    expect(data.counts).toEqual({ total: 3, published: 1, drafts: 2, incomplete: 1 })
    expect(data.recent.map((row) => row.id)).toEqual([2, 1, 3])
    // Published pieces with unpublished changes, and every product for the signals, newest change first.
    expect(data.pending).toEqual([{ id: 1, name: 'Published', updatedAt: '2026-11-02T00:00:00.000Z' }])
    expect(data.products.map((row) => row.id)).toEqual([2, 1, 3])
    // The incomplete draft is read in both languages, French with its relations.
    expect(mocks.draft.mock.calls.map(([, id, locale]) => [id, locale]).sort()).toEqual([[2, 'ar'], [2, 'fr']])
    expect(mocks.populate).toHaveBeenCalledWith(session, [expect.objectContaining({ id: 2 })], 'fr')
    expect(data.attention[0].missing.length).toBeGreaterThan(0)
  })

  it('propagates read failures instead of reporting zero', async () => {
    mocks.list.mockRejectedValue(new Error('unavailable'))
    await expect(loadDashboard(session)).rejects.toThrow('unavailable')
  })

  it('fails, as the former findByID did, when a listed draft is gone before its detail is read', async () => {
    mocks.draft.mockResolvedValue(null)
    await expect(loadDashboard(session)).rejects.toThrow('Dashboard product not found')
  })
})
