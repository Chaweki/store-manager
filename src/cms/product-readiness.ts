import { activePriceMinor, type PricingState } from '../domain/active-price'
import { relationshipId } from './catalog-model'
import { isDraftSlug } from './input'

// The one statement of what publishing requires. The Payload hook of `Products.ts`
// enforced it until the collection was removed (the native writer's publication
// checks it natively, src/writer/operations/lifecycle.ts), and the Manager
// shows it, from the same facts, so the two cannot disagree.

type Image = { filename?: unknown; width?: unknown; height?: unknown }

/** One photo row of the product, with its media record as read; empty when it is unavailable. */
export type PublicationPhoto = { mediaId: number | undefined; media: Image | null | undefined; altFr: unknown; altAr: unknown }

export type PublicationFacts = {
  slug: unknown
  texts: Record<'fr' | 'ar', { name: string; description: string }>
  collectionId: number | undefined
  sceneId: number | undefined
  photos: PublicationPhoto[]
  priceMinor: unknown
  /** The related records as read; empty when they are unavailable. */
  collection: unknown
  scene: unknown
}

export type PublicationCheck = { label: string; done: boolean }

const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const completePhoto = ({ media, altFr, altAr }: PublicationPhoto) => Boolean(media?.filename && media.width && media.height && text(altFr) && text(altAr))
const draftReference = (slug: unknown) => typeof slug === 'string' && isDraftSlug(slug)

/** The first rule the product fails, as the server words it, or null when it may be published. */
export function publicationRefusal(facts: PublicationFacts): string | null {
  if (draftReference(facts.slug)) return 'Publishing requires a final reference'
  for (const target of ['fr', 'ar'] as const) {
    for (const field of ['name', 'description'] as const) {
      if (!facts.texts[target][field]) return `Publishing requires ${target} ${field}`
    }
  }
  if (!facts.collectionId || !facts.sceneId || !facts.photos.length || !facts.priceMinor) return 'Publishing requires a collection, scene, primary image and fixed price'
  if (!facts.collection || !facts.scene || !facts.photos.every(completePhoto)) return 'Publishing requires an available collection, scene and complete image'
  return null
}

/** The five lines of `hlWCT`, and a sixth for a generated reference, which appears only then. */
export function publicationChecks(facts: PublicationFacts): PublicationCheck[] {
  const { fr, ar } = facts.texts
  return [
    { label: 'Photo principale et alt FR · AR', done: facts.photos.length > 0 && facts.photos.every(completePhoto) },
    { label: 'Nom FR · AR', done: Boolean(fr.name && ar.name) },
    { label: 'Description FR · AR', done: Boolean(fr.description && ar.description) },
    { label: 'Collection et scène', done: Boolean(facts.collectionId && facts.sceneId && facts.collection && facts.scene) },
    { label: 'Prix de vente', done: typeof facts.priceMinor === 'number' && facts.priceMinor > 0 },
    ...(draftReference(facts.slug) ? [{ label: 'Référence définitive', done: false }] : []),
  ]
}

type ProductTexts = { name?: string | null; description?: string | null }
type ProductDocument = ProductTexts & PricingState & { slug?: unknown; collection?: unknown; scene?: unknown; images?: unknown; priceMinor?: unknown }

const populated = (value: unknown) => value && typeof value === 'object' ? value : null

/** From the latest version in both languages, read with its relations populated: a bare id means the record is unavailable. */
export function publicationFactsOf(fr: ProductDocument, ar: ProductTexts | null | undefined): PublicationFacts {
  const rows = Array.isArray(fr.images) ? fr.images as { media?: unknown; altFr?: unknown; altAr?: unknown }[] : []
  return {
    slug: fr.slug,
    texts: { fr: { name: text(fr.name), description: text(fr.description) }, ar: { name: text(ar?.name), description: text(ar?.description) } },
    collectionId: relationshipId(fr.collection),
    sceneId: relationshipId(fr.scene),
    photos: rows.map((row) => ({ mediaId: relationshipId(row.media), media: populated(row.media) as Image | null, altFr: row.altFr, altAr: row.altAr })),
    priceMinor: activePriceMinor(fr),
    collection: populated(fr.collection),
    scene: populated(fr.scene),
  }
}

export type PublicationStatusKind = 'published' | 'published-pending' | 'draft' | 'incomplete'
export type PublicationStatus = { kind: PublicationStatusKind; missing: number }

/**
 * `live` is the main row's status, the only thing visitors can read. The latest version says
 * whether a draft is pending, and never decides what is public: it stays a draft after any
 * draft save, and the published version may have left the 20 versions Payload keeps.
 */
export function publicationStatus(live: boolean, latestStatus: unknown, facts: PublicationFacts): PublicationStatus {
  const missing = publicationChecks(facts).filter((check) => !check.done).length
  if (live) return { kind: latestStatus === 'published' ? 'published' : 'published-pending', missing }
  return { kind: missing ? 'incomplete' : 'draft', missing }
}

export type PublicationCounts = { total: number; published: number; draft: number; incomplete: number }

/** Each product counts once: one with a pending draft is published, as visitors see it. */
export function countStatuses(statuses: Iterable<PublicationStatus>): PublicationCounts {
  const counts: PublicationCounts = { total: 0, published: 0, draft: 0, incomplete: 0 }
  for (const { kind } of statuses) {
    counts.total += 1
    if (kind === 'incomplete') counts.incomplete += 1
    else if (kind === 'draft') counts.draft += 1
    else counts.published += 1
  }
  return counts
}
