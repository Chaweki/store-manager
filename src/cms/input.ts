import { currencyPrecision, type CurrencyCode } from '../domain/currency'

export interface ProductInput {
  slug: string
  nameFr: string
  nameAr: string
  descriptionFr: string
  descriptionAr: string
  altFr: string
  altAr: string
  collection: number
  scene: number
  priceMinor: number | null
  pricingMethod: 'fixed' | 'custom' | 'calculated'
  customPriceMinor: number | null
  customPriceReason: string
}

/** What a draft may hold: every field may be missing, and what is present must be valid. */
export interface ProductDraftInput {
  slug: string
  nameFr: string
  nameAr: string
  descriptionFr: string
  descriptionAr: string
  altFr: string
  altAr: string
  collection: number | null
  scene: number | null
  priceMinor: number | null
  pricingMethod: 'fixed' | 'custom' | 'calculated'
  customPriceMinor: number | null
  customPriceReason: string
}

/** The product's photos in the order the owner chose; the first is the primary. */
export type PhotoListItem = { id: number; altFr: string; altAr: string }

const maxPhotos = 10

/** The form's `photos` list, null when the form has none, or the refusal. */
export function parsePhotoList(form: FormData): PhotoListItem[] | null | string {
  const raw = form.get('photos')
  if (raw === null) return null
  let list: unknown
  try { list = JSON.parse(String(raw)) } catch { return 'Some product fields are invalid. Please check your entries.' }
  if (!Array.isArray(list)) return 'Some product fields are invalid. Please check your entries.'
  if (list.length > maxPhotos) return `A product can have at most ${maxPhotos} photos`
  const photos: PhotoListItem[] = []
  for (const item of list as Record<string, unknown>[]) {
    const id = item?.id
    if (!Number.isSafeInteger(id) || (id as number) <= 0 || typeof item.altFr !== 'string' || typeof item.altAr !== 'string') return 'Some product fields are invalid. Please check your entries.'
    if (item.altFr.trim().length > 200 || item.altAr.trim().length > 200) return 'Text exceeds the allowed length'
    photos.push({ id: id as number, altFr: item.altFr.trim(), altAr: item.altAr.trim() })
  }
  if (new Set(photos.map((photo) => photo.id)).size !== photos.length) return 'A photo can appear only once on a product'
  return photos
}

const draftSlugPattern = /^brouillon-[a-f0-9]{8}$/

/** The reference a form gives a draft before it has a name. It keeps a retry a duplicate, and cannot be published. */
export function isDraftSlug(slug: string): boolean {
  return draftSlugPattern.test(slug)
}

export function parsePriceMinor(raw: string, currency: CurrencyCode = 'EUR'): number | null {
  const digits = currencyPrecision[currency]
  const match = /^(0|[1-9]\d{0,7})(?:\.(\d+))?$/.exec(raw)
  if (!match || (match[2]?.length ?? 0) > digits) return null
  const amount = BigInt(match[1]) * (10n ** BigInt(digits)) + BigInt((match[2] ?? '').padEnd(digits, '0') || '0')
  return amount > 0n && amount <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(amount) : null
}

/**
 * `calculated` means "keep the activated calculated price": the form never carries a calculated
 * amount or activation, and the route accepts it only when the latest version already sells one.
 */
function parsePricing(form: FormData, currency: CurrencyCode, strict: boolean): { pricingMethod: 'fixed' | 'custom' | 'calculated'; customPriceMinor: number | null; customPriceReason: string } | string {
  const method = String(form.get('pricingMethod') ?? 'fixed')
  if (method !== 'fixed' && method !== 'custom' && method !== 'calculated') return 'Invalid pricing method'
  const raw = String(form.get('customPrice') ?? '').trim()
  const customPriceMinor = raw ? parsePriceMinor(raw, currency) : null
  const customPriceReason = String(form.get('customPriceReason') ?? '').trim()
  if (raw && customPriceMinor === null) return 'Enter a valid positive custom price'
  if (customPriceReason.length > 2000) return 'Custom price reason is too long'
  if ((strict && method === 'custom' && customPriceMinor === null) || (customPriceMinor !== null && !customPriceReason)) return 'Custom price requires an amount and reason'
  return { pricingMethod: method, customPriceMinor, customPriceReason }
}

export function parseProductInput(form: FormData, currency: CurrencyCode = 'EUR'): ProductInput | string {
  const field = (key: string) => String(form.get(key) ?? '').trim()
  const slug = field('slug')
  if (slug.length > 120 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return 'Use a lowercase Latin slug with hyphens (120 characters maximum)'
  const nameFr = field('nameFr'), nameAr = field('nameAr')
  const descriptionFr = field('descriptionFr'), descriptionAr = field('descriptionAr')
  const altFr = field('altFr'), altAr = field('altAr')
  // With a `photos` list, the descriptions are on each photo, and the list is checked here too.
  const photos = parsePhotoList(form)
  if (typeof photos === 'string') return photos
  if (![nameFr, nameAr, descriptionFr, descriptionAr, ...(photos ? [] : [altFr, altAr])].every(Boolean)) return 'Both languages and image descriptions are required'
  if (photos && photos.length === 0) return 'A published product keeps at least one photo'
  if (photos?.some((photo) => !photo.altFr || !photo.altAr)) return 'Every photo needs both image descriptions'
  if ([nameFr, nameAr].some((value) => value.length > 120) || [descriptionFr, descriptionAr].some((value) => value.length > 2000) || [altFr, altAr].some((value) => value.length > 200)) return 'Text exceeds the allowed length'
  const collection = Number(field('collection')), scene = Number(field('scene'))
  if (!Number.isSafeInteger(collection) || collection <= 0 || !Number.isSafeInteger(scene) || scene <= 0) return 'Choose a collection and scene'
  const pricing = parsePricing(form, currency, true)
  if (typeof pricing === 'string') return pricing
  const rawPrice = field('price')
  const priceMinor = rawPrice ? parsePriceMinor(rawPrice, currency) : null
  // A calculated price needs no fixed reference; one that is given must still be valid.
  if (priceMinor === null && (pricing.pricingMethod !== 'calculated' || rawPrice)) return 'Enter a positive fixed price with at most two decimals'
  return { slug, nameFr, nameAr, descriptionFr, descriptionAr, altFr, altAr, collection, scene, priceMinor, ...pricing }
}

/**
 * The save of a product that has never gone public. Each value present must
 * be valid, and one real value is required, so an empty form still changes nothing.
 * Publication keeps its own, complete rules (product-readiness.ts; the writer's publication checks them).
 */
export function parseProductDraftInput(form: FormData, hasPhoto = false, currency: CurrencyCode = 'EUR'): ProductDraftInput | string {
  const field = (key: string) => String(form.get(key) ?? '').trim()
  const slug = field('slug')
  if (slug.length > 120 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return 'Use a lowercase Latin slug with hyphens (120 characters maximum)'
  const nameFr = field('nameFr'), nameAr = field('nameAr')
  const descriptionFr = field('descriptionFr'), descriptionAr = field('descriptionAr')
  const altFr = field('altFr'), altAr = field('altAr')
  const photos = parsePhotoList(form)
  if (typeof photos === 'string') return photos
  if ([nameFr, nameAr].some((value) => value.length > 120) || [descriptionFr, descriptionAr].some((value) => value.length > 2000) || [altFr, altAr].some((value) => value.length > 200)) return 'Text exceeds the allowed length'
  const relation = (key: string) => field(key) ? Number(field(key)) : null
  const collection = relation('collection'), scene = relation('scene')
  if ([collection, scene].some((value) => value !== null && (!Number.isSafeInteger(value) || value <= 0))) return 'Choose a collection and scene'
  const pricing = parsePricing(form, currency, false)
  if (typeof pricing === 'string') return pricing
  const price = field('price')
  const priceMinor = price ? parsePriceMinor(price, currency) : null
  if (price && priceMinor === null) return 'Enter a positive fixed price with at most two decimals'
  if (!hasPhoto && !photos?.length && ![nameFr, nameAr, descriptionFr, descriptionAr, collection, scene, priceMinor, pricing.customPriceMinor].some(Boolean)) return 'Enter at least one detail before saving'
  return { slug, nameFr, nameAr, descriptionFr, descriptionAr, altFr, altAr, collection, scene, priceMinor, ...pricing }
}
