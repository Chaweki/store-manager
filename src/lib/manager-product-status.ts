import { readFilteredProductList, readLatestProductList, withDraftRelations, type NativeProductFilters, type NativeReadSession } from '@/cms/native-reads'
import { publicationFactsOf, publicationStatus, type PublicationStatus } from '@/cms/product-readiness'

// What the product list reads to state each product's status. The publication rules are those of
// product-readiness.ts (a Payload `Products.ts` hook applied them before the native API); this file only gathers
// their facts.
//
// The Manager reads these facts natively (`productStatusesNative`, and `readLiveProductIds` in
// src/cms/native-reads.ts). The former Payload reads `liveProductIds` and `productStatuses` no longer exist.

/** Every product, as the dashboard counts them (`productStatuses` with an empty `where`). */
export const ALL_PRODUCTS: NativeProductFilters = Object.freeze({ q: null, collection: null, status: 'all' })

/**
 * `productStatuses`, natively: the same filtered set in French by id, with the relations Payload's depth-1 read
 * populates (`withDraftRelations`), and the Arabic texts of the same latest versions. `filters` are the list's own
 * (`productPageFilters`); `liveIds` decide "published" exactly as before.
 */
export async function productStatusesNative(session: NativeReadSession, filters: NativeProductFilters, liveIds: readonly number[]): Promise<Map<number, PublicationStatus>> {
  const fr = await withDraftRelations(session, await readFilteredProductList(session, { locale: 'fr', sort: 'id', filters }), 'fr')
  const ids = new Set(fr.map((doc) => doc.id))
  // The search reads French names, so the Arabic texts are those of the same latest versions, by id.
  const ar = ids.size ? (await readLatestProductList(session, { locale: 'ar', sort: 'id' })).filter((doc) => ids.has(doc.id)) : []
  const arabic = new Map(ar.map((doc) => [doc.id, doc]))
  const live = new Set(liveIds)
  return new Map(fr.map((doc) => [doc.id, publicationStatus(live.has(doc.id), doc._status, publicationFactsOf(doc, arabic.get(doc.id)))]))
}
