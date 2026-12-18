import { activePriceMinor, type PricingState } from '@/domain/active-price'
import { isDraftSlug } from '@/cms/input'

import { relationshipId } from '@/cms/catalog-model'
import { readCollectionDraftList, readCollectionUses, readLatestProductList, readPublishedProductList, type NativeReadSession } from '@/cms/native-reads'

/** Who refers to a collection: products by ID, and whether a version without a product does. */
export type CollectionUse = { products: number[]; orphanVersions: boolean }

// What the collection pages show. A product belongs to a collection by its
// latest version, and also by its published version when that differs: both are shown.
// "Publié" counts the published versions. Deletion is refused more widely:
// while any product row or retained version still refers to the collection.

export type ProductState = 'published' | 'pending' | 'draft'

export type CollectionProduct = {
  id: number
  name: string
  slug: string
  priceMinor: number | null
  currency: string | null
  mediaId: number | null
  state: ProductState
  /** Its latest version's collection, the one the Manager shows. */
  collectionId: number | null
  /** Its published version's collection, when it is published. */
  publishedCollectionId: number | null
}

export type CollectionSummary = {
  id: number
  nameFr: string
  nameAr: string
  stableId: string
  published: boolean
  updatedAt: string | null
  products: CollectionProduct[]
  publishedCount: number
  /** Other products that still refer to it, through an older version or an unpublished main row. */
  historyCount: number
  /** True while a delete would be refused. */
  inUse: boolean
}

type RawCollection = { id: unknown; name?: string | null; stableId?: string | null; _status?: string | null; updatedAt?: string | null }
type RawProduct = PricingState & { id: unknown; name?: string | null; slug?: string | null; priceMinor?: number | null; currency?: string | null; primaryMedia?: unknown; collection?: unknown; _status?: string | null }

export function collectionProducts(latest: RawProduct[], published: RawProduct[]): CollectionProduct[] {
  const live = new Map(published.map((doc) => [doc.id, relationshipId(doc.collection) ?? null]))
  return latest.map((doc) => {
    const isLive = live.has(doc.id)
    return {
      id: doc.id as number,
      name: doc.name?.trim() || (doc.slug && !isDraftSlug(doc.slug) ? doc.slug : 'Bijou sans nom'),
      slug: doc.slug ?? '',
      priceMinor: activePriceMinor(doc),
      currency: doc.currency ?? null,
      mediaId: relationshipId(doc.primaryMedia) ?? null,
      state: !isLive ? 'draft' : doc._status === 'published' ? 'published' : 'pending',
      collectionId: relationshipId(doc.collection) ?? null,
      publishedCollectionId: isLive ? live.get(doc.id) ?? null : null,
    }
  })
}

export function summarizeCollections(fr: RawCollection[], ar: RawCollection[], products: CollectionProduct[], uses: Map<number, CollectionUse> = new Map()): CollectionSummary[] {
  const arabic = new Map(ar.map((doc) => [doc.id, doc.name ?? '']))
  return fr.map((doc) => {
    const id = doc.id as number
    const shown = products.filter((product) => product.collectionId === id || product.publishedCollectionId === id)
    const listed = new Set(shown.map((product) => product.id))
    const use = uses.get(id)
    const historyCount = (use?.products ?? []).filter((product) => !listed.has(product)).length
    return {
      id,
      nameFr: doc.name?.trim() || doc.stableId || String(id),
      nameAr: arabic.get(doc.id)?.trim() ?? '',
      stableId: doc.stableId ?? '',
      published: doc._status === 'published',
      updatedAt: doc.updatedAt ?? null,
      products: shown,
      publishedCount: products.filter((product) => product.publishedCollectionId === id).length,
      historyCount,
      inUse: shown.length > 0 || historyCount > 0 || use?.orphanVersions === true,
    }
  })
}

/**
 * What the collection pages read, natively (src/cms/native-reads.ts): every collection's latest
 * version in both locales by name, every product's latest version in French (Payload's default order, newest first),
 * the published main rows in French and the references to each collection.
 */
export async function loadCollectionsNative(session: NativeReadSession): Promise<{ collections: CollectionSummary[]; products: CollectionProduct[] }> {
  const [fr, ar, latest, published, uses] = await Promise.all([
    readCollectionDraftList(session, 'fr'),
    readCollectionDraftList(session, 'ar'),
    readLatestProductList(session, { locale: 'fr', sort: 'created-desc' }),
    readPublishedProductList(session, 'fr'),
    readCollectionUses(session),
  ])
  const products = collectionProducts(latest, published)
  const references = new Map<number, CollectionUse>(uses.map((use) => [use.collection, { products: use.products, orphanVersions: use.orphanVersions }]))
  return { collections: summarizeCollections(fr, ar, products, references), products }
}
