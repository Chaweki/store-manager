// Strict parsers of the draft save and collection move bodies. Every key is
// required and no other is accepted: the legacy `altFr`/`altAr` of the route
// object, the upload's `primaryMedia`, an `id` in a photo row or any other key
// refuses the body (400), so no field is dropped silently. Values are only
// typed here; every rule is the database's (020-draft-move.sql), which answers
// its reasons.
import { isCurrencyCode, type CurrencyCode } from '../../domain/currency'
import type { WriterRow } from '../product-operations'

export const DRAFT_SAVE_FIELDS = ['productId', 'expectedRevision', 'slug', 'nameFr', 'descriptionFr', 'nameAr', 'descriptionAr', 'collection', 'scene',
  'priceMinor', 'pricingMethod', 'customPriceMinor', 'customPriceReason', 'currency', 'expectedUpdatedAt', 'expectedCalculatedActivation', 'images'] as const
/** The move's body, and the move lookup's: the whole original request. */
export const MOVE_FIELDS = ['collectionId', 'items'] as const
const ENVELOPE = ['version', 'operation', 'ownerId', 'operationId'] as const

/** Payload's maxRows is 10 (the database refuses more as 'product-photo-limit'); a longer list is not a photo list. */
export const MAX_SENT_PHOTOS = 100
/** collection-input.ts `moveLimit`. */
export const MAX_MOVE_PRODUCTS = 100

export const REVISION = /^[0-9a-f]{32}\.[1-9][0-9]{0,18}$/
const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

export type DraftPhoto = { readonly media: number; readonly altFr: string; readonly altAr: string }
export type DraftSaveArgs = {
  readonly productId: number
  readonly expectedRevision: string
  readonly slug: string
  readonly nameFr: string
  readonly descriptionFr: string
  readonly nameAr: string
  readonly descriptionAr: string
  readonly collection: number | null
  readonly scene: number | null
  readonly priceMinor: number | null
  readonly pricingMethod: 'fixed' | 'custom' | 'calculated'
  readonly customPriceMinor: number | null
  readonly customPriceReason: string
  readonly currency: CurrencyCode
  /** The latest draft's `updatedAt` the form started from (UTC ISO with milliseconds); null skips the check. */
  readonly expectedUpdatedAt: string | null
  /** The activation id the form showed ('' for none); null when the form did not send the field. */
  readonly expectedCalculatedActivation: string | null
  /** The photo list as the editor sends it; null keeps the merge base's photos. */
  readonly images: readonly DraftPhoto[] | null
}
export type MoveItem = { readonly productId: number; readonly expectedRevision: string }
export type MoveArgs = { readonly collectionId: number; readonly items: readonly MoveItem[] }

/** The value of an own data property, or `undefined` (absent, or an accessor that is never run). */
function own(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key)
  return descriptor && 'value' in descriptor ? descriptor.value : undefined
}

/** A plain object whose own keys (symbols included) are exactly `keys`, every one a data property. */
function exactly(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const actual = Reflect.ownKeys(value)
  return actual.length === keys.length && keys.every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    return descriptor !== undefined && 'value' in descriptor
  })
}

/** A dense array of own data elements, at most `max` long; null otherwise. */
function listOf(value: unknown, max: number): unknown[] | null {
  if (!Array.isArray(value)) return null
  const length = own(value, 'length')
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length > max) return null
  const items: unknown[] = []
  for (let index = 0; index < length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
    if (!descriptor || !('value' in descriptor)) return null
    items.push(descriptor.value)
  }
  return items
}

const isRowId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647
// PostgreSQL text holds no NUL.
const isText = (value: unknown): value is string => typeof value === 'string' && !value.includes('\u0000')
const isAmount = (value: unknown): value is number | null => value === null || (typeof value === 'number' && Number.isFinite(value))
const isInstant = (value: unknown): value is string => typeof value === 'string' && ISO_MS.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value

function photosOf(value: unknown): DraftPhoto[] | null {
  const rows = listOf(value, MAX_SENT_PHOTOS)
  if (rows === null) return null
  const photos: DraftPhoto[] = []
  for (const row of rows) {
    if (!exactly(row, ['media', 'altFr', 'altAr'])) return null
    const [media, altFr, altAr] = [own(row, 'media'), own(row, 'altFr'), own(row, 'altAr')]
    if (!isRowId(media) || !isText(altFr) || !isText(altAr)) return null
    photos.push(Object.freeze({ media, altFr, altAr }))
  }
  return Object.freeze(photos) as DraftPhoto[]
}

/** The draft save body (envelope included, its keys exactly), or null. */
export function parseDraftSave(body: WriterRow): DraftSaveArgs | null {
  if (!exactly(body, [...ENVELOPE, ...DRAFT_SAVE_FIELDS])) return null
  const value = Object.fromEntries(DRAFT_SAVE_FIELDS.map((key) => [key, own(body, key)])) as Record<(typeof DRAFT_SAVE_FIELDS)[number], unknown>
  const texts = [value.slug, value.nameFr, value.descriptionFr, value.nameAr, value.descriptionAr, value.customPriceReason]
  if (!isRowId(value.productId) || typeof value.expectedRevision !== 'string' || !REVISION.test(value.expectedRevision) || !texts.every(isText)) return null
  if (!(value.collection === null || isRowId(value.collection)) || !(value.scene === null || isRowId(value.scene))) return null
  if (!isAmount(value.priceMinor) || !isAmount(value.customPriceMinor)) return null
  if (value.pricingMethod !== 'fixed' && value.pricingMethod !== 'custom' && value.pricingMethod !== 'calculated') return null
  if (!isCurrencyCode(value.currency)) return null
  if (!(value.expectedUpdatedAt === null || isInstant(value.expectedUpdatedAt))) return null
  if (!(value.expectedCalculatedActivation === null || isText(value.expectedCalculatedActivation))) return null
  const images = value.images === null ? null : photosOf(value.images)
  if (value.images !== null && images === null) return null
  return Object.freeze({
    productId: value.productId, expectedRevision: value.expectedRevision, slug: value.slug as string, nameFr: value.nameFr as string,
    descriptionFr: value.descriptionFr as string, nameAr: value.nameAr as string, descriptionAr: value.descriptionAr as string,
    collection: value.collection, scene: value.scene, priceMinor: value.priceMinor, pricingMethod: value.pricingMethod,
    customPriceMinor: value.customPriceMinor, customPriceReason: value.customPriceReason as string, currency: value.currency,
    expectedUpdatedAt: value.expectedUpdatedAt, expectedCalculatedActivation: value.expectedCalculatedActivation as string | null, images,
  })
}

/** The collection move body: 1–100 items, each product once, each with its expected revision; or null. */
export function parseMove(body: WriterRow): MoveArgs | null {
  if (!exactly(body, [...ENVELOPE, ...MOVE_FIELDS])) return null
  const collectionId = own(body, 'collectionId')
  const list = listOf(own(body, 'items'), MAX_MOVE_PRODUCTS)
  if (!isRowId(collectionId) || list === null || list.length === 0) return null
  const items: MoveItem[] = []
  for (const item of list) {
    if (!exactly(item, ['productId', 'expectedRevision'])) return null
    const [productId, expectedRevision] = [own(item, 'productId'), own(item, 'expectedRevision')]
    if (!isRowId(productId) || typeof expectedRevision !== 'string' || !REVISION.test(expectedRevision)) return null
    items.push(Object.freeze({ productId, expectedRevision }))
  }
  if (new Set(items.map((item) => item.productId)).size !== items.length) return null
  return Object.freeze({ collectionId, items: Object.freeze(items) })
}
