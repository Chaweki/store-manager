import { activePriceMinor, type PricingState } from '@/domain/active-price'
import { isDraftSlug } from '@/cms/input'
import { publicationChecks, publicationFactsOf, publicationStatus, type PublicationCheck, type PublicationStatus } from '@/cms/product-readiness'

import { formatModified, formatPrice, modifiedDay } from './product-list-format'
import { sceneLabel } from './product-editor-model'
import type { ManagerLanguage } from './language'

// What the detail page shows, from the two reads the page already makes.
// A relation is populated by those reads; a bare id means its record is unavailable.

type Related = { id?: unknown; name?: unknown; sceneKey?: unknown; altFr?: unknown; altAr?: unknown; filename?: unknown; width?: unknown; height?: unknown }

export type ProductDocument = PricingState & {
  name?: string | null
  description?: string | null
  slug?: string | null
  stableId?: string | null
  priceMinor?: number | null
  currency?: string | null
  collection?: unknown
  scene?: unknown
  primaryMedia?: unknown
  images?: unknown
  updatedAt?: string | null
  createdAt?: string | null
  _status?: string | null
}

export type ProductDetailView = {
  id: number
  title: string
  status: PublicationStatus
  /** Visitors can read this product. */
  live: boolean
  slug: string
  stableId: string
  fr: { name: string; description: string }
  ar: { name: string; description: string }
  modified: string | null
  created: string | null
  priceLabel: string | null
  priceMethod: string
  /**
   * What "Publier" does to the price on sale, when it changes it with or to a calculated price:
   * "Prix de vente : X → Y (prix calculé, activation n° V)". Null when the price on sale stays as it is.
   */
  priceChange: string | null
  currency: string
  collectionName: string | null
  sceneName: string | null
  photo: { id: number; alt: string; count: number } | null
  storefrontHref: string | null
  checks: PublicationCheck[]
}

const related = (value: unknown): Related | null => value && typeof value === 'object' ? value as Related : null
const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''

/** "aujourd’hui à 10:42", "hier à 10:42", "le 27 oct. à 10:42"; in English "today at 10:42 AM", "on Oct 27 at 10:42 AM". */
function modifiedPhrase(updatedAt: string | null | undefined, now: Date, language: ManagerLanguage): string | null {
  const modified = formatModified(updatedAt, now, language)
  if (!modified) return null
  if (language === 'en') {
    const day = modified.date === 'Aujourd’hui' ? 'today' : modified.date === 'Hier' ? 'yesterday' : `on ${modified.date}`
    return `${day} at ${modified.time}`
  }
  const day = modified.date === 'Aujourd’hui' ? 'aujourd’hui' : modified.date === 'Hier' ? 'hier' : `le ${modified.date}`
  return `${day} à ${modified.time}`
}

const methodName = (method: unknown) => method === 'custom' ? 'Prix personnalisé' : method === 'calculated' ? 'Prix calculé' : 'Prix fixe'

function activationOf(value: unknown): number | null {
  const id = value && typeof value === 'object' ? (value as { id?: unknown }).id : value
  return typeof id === 'number' ? id : null
}

const METHOD_NAMES_EN = { custom: 'custom price', calculated: 'calculated price', fixed: 'fixed price' } as const

/** "X (prix fixe)" or "Y (prix calculé, activation n° V)"; in English "X (fixed price)", "Y (calculated price, activation no. V)". */
function priceWithMethod(document: ProductDocument, language: ManagerLanguage): string {
  const english = language === 'en'
  const amount = formatPrice(activePriceMinor(document), document.currency, language) ?? (english ? 'price not set' : 'prix non défini')
  const activation = document.pricingMethod === 'calculated' ? activationOf(document.calculatedActivation) : null
  const method = english ? METHOD_NAMES_EN[document.pricingMethod === 'custom' || document.pricingMethod === 'calculated' ? document.pricingMethod : 'fixed'] : methodName(document.pricingMethod).toLowerCase()
  // The value sits inside a catalogued sentence ("Prix de vente : {0}"), which translates its frame only: the English is
  // written here, the French is the catalogued fragment.
  const activationText = !activation ? '' : english ? ', activation no. ' + activation : `, activation n° ${activation}`
  return `${amount} (${method}${activationText})`
}

/** The price change a publication makes, when a calculated price is involved; null otherwise. */
function priceChangeOf(latest: ProductDocument, published: ProductDocument | null, language: ManagerLanguage): string | null {
  const live = published?._status === 'published' ? published : null
  if (latest.pricingMethod !== 'calculated' && live?.pricingMethod !== 'calculated') return null
  if (!live) return `Prix de vente à la publication : ${priceWithMethod(latest, language)}`
  const same = activePriceMinor(latest) === activePriceMinor(live) && latest.pricingMethod === live.pricingMethod && activationOf(latest.calculatedActivation) === activationOf(live.calculatedActivation)
  return same ? null : `Prix de vente : ${priceWithMethod(live, language)} → ${priceWithMethod(latest, language)}`
}

/** `published` is the main row, read with its scene populated: what visitors see, whatever the latest version says. */
export function productDetailView(id: number, fr: ProductDocument, ar: ProductDocument, published: ProductDocument | null, now: Date, language: ManagerLanguage = 'fr'): ProductDetailView {
  const media = related(fr.primaryMedia)
  const rows = Array.isArray(fr.images) ? fr.images as { altFr?: unknown }[] : []
  const sceneKey = text(related(fr.scene)?.sceneKey)
  const slug = text(fr.slug)
  const live = published?._status === 'published'
  const facts = publicationFactsOf(fr, ar)
  const liveSceneKey = text(related(published?.scene)?.sceneKey)
  const liveSlug = text(published?.slug)
  const created = formatModified(fr.createdAt, now, language)
  return {
    id,
    title: text(fr.name) || (isDraftSlug(slug) ? '' : slug) || 'Bijou sans nom',
    status: publicationStatus(live, fr._status, facts),
    live,
    slug: isDraftSlug(slug) ? '' : slug,
    stableId: text(fr.stableId),
    fr: { name: text(fr.name), description: text(fr.description) },
    ar: { name: text(ar.name), description: text(ar.description) },
    modified: modifiedPhrase(fr.updatedAt, now, language),
    created: created && `${modifiedDay(created.date, language)}, ${created.time}`,
    priceLabel: formatPrice(activePriceMinor(fr), fr.currency, language),
    priceMethod: fr.pricingMethod === 'calculated' && activationOf(fr.calculatedActivation) ? `Prix calculé · activation n° ${activationOf(fr.calculatedActivation)}` : methodName(fr.pricingMethod),
    priceChange: priceChangeOf(fr, published, language),
    currency: text(fr.currency) || 'Non définie',
    collectionName: text(related(fr.collection)?.name) || null,
    sceneName: sceneKey ? sceneLabel(sceneKey) : null,
    photo: typeof media?.id === 'number' ? { id: media.id, alt: text(rows[0]?.altFr), count: rows.length } : null,
    storefrontHref: live && liveSceneKey && liveSlug ? `/fr/vitrine/${liveSceneKey}/bijou/${liveSlug}` : null,
    checks: publicationChecks(facts),
  }
}
