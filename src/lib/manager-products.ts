import type { NativeProductFilters } from '@/cms/native-reads'
import { activePriceMinor, type PricingState } from '@/domain/active-price'

type SearchParams = Record<string, string | string[] | undefined>

export type ProductFilters = {
  q: string
  collection: number | null
  status: 'all' | 'published' | 'draft'
  sort: 'recent' | 'oldest' | 'name' | 'price-asc' | 'price-desc'
  page: number
}

function single(value: string | string[] | undefined): string {
  return typeof value === 'string' ? value : ''
}

export function parseProductFilters(params: SearchParams): ProductFilters {
  const rawPage = single(params.page)
  const parsedPage = /^[1-9]\d*$/.test(rawPage) ? Number(rawPage) : 1
  const rawCollection = single(params.collection)
  const parsedCollection = /^[1-9]\d*$/.test(rawCollection) ? Number(rawCollection) : 0
  const rawStatus = single(params.status)
  const rawSort = single(params.sort)
  return {
    q: single(params.q).trim().slice(0, 100),
    collection: Number.isSafeInteger(parsedCollection) && parsedCollection > 0 ? parsedCollection : null,
    status: rawStatus === 'published' || rawStatus === 'draft' ? rawStatus : 'all',
    sort: rawSort === 'oldest' || rawSort === 'name' || rawSort === 'price-asc' || rawSort === 'price-desc' ? rawSort : 'recent',
    page: Number.isSafeInteger(parsedPage) ? parsedPage : 1,
  }
}

/**
 * The filters of the native list read (src/cms/native-reads.ts), which reads the set of products visitors can read
 * in its own statement. No search is null there. The list reads latest versions, where a published product with a
 * pending draft says "draft", so the status filter goes by what visitors can read: "published" includes it, and
 * "draft" means unpublished.
 */
export function productPageFilters(filters: ProductFilters): NativeProductFilters {
  return { q: filters.q || null, collection: filters.collection, status: filters.status }
}

export const productSort: Record<ProductFilters['sort'], string[]> = {
  recent: ['-updatedAt', '-id'],
  oldest: ['updatedAt', 'id'],
  name: ['name', 'id'],
  'price-asc': ['priceMinor', 'id'],
  'price-desc': ['-priceMinor', '-id'],
}

export function productListHref(filters: ProductFilters, page: number): string {
  const params = new URLSearchParams()
  if (filters.q) params.set('q', filters.q)
  if (filters.collection) params.set('collection', String(filters.collection))
  if (filters.status !== 'all') params.set('status', filters.status)
  if (filters.sort !== 'recent') params.set('sort', filters.sort)
  if (page > 1) params.set('page', String(page))
  const query = params.toString()
  return query ? `/manager?${query}` : '/manager'
}

/** Sort the complete filtered set before pagination; missing or invalid prices stay last. */
export function sortByActivePrice<T extends PricingState & { id: number }>(rows: T[], direction: 'price-asc' | 'price-desc'): T[] {
  return [...rows].sort((a, b) => {
    const left = activePriceMinor(a), right = activePriceMinor(b)
    if (left === null || right === null) return left === right ? a.id - b.id : left === null ? 1 : -1
    return (direction === 'price-asc' ? left - right : right - left) || a.id - b.id
  })
}
