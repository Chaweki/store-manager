// When the public catalogue serves a photo: the rule, ported, and the rows it reads.
//
// History. The rule below was ported from `loadCatalog('fr')` as it stood when the catalogue still read through
// Payload; that code became a test-only reference (since retired), and the storefront identity's catalogue applies the
// same loop to its own reader. Since then a visitor's catalogue outside the storefront identity is closed whatever
// DJS_PUBLIC_CATALOG_ENABLED says. The Manager's `/jewelry-media/<id>` and the Photothèque's public flag, which apply
// this rule, still follow DJS_PUBLIC_CATALOG_ENABLED there: with it on, the Manager still serves a published product's
// primary photo to a visitor, as the storefront does (except for the first-photo difference described below), though
// its own catalogue lists nothing. Whether that branch should close too is still open. "Lists" below means the
// catalogue as this rule computes it.
//
// The public form of `/jewelry-media/<id>` serves a photo exactly when the
// public catalogue lists it (`loadCatalog('fr')` in src/cms/catalog.ts, its
// per-product loop and `isComplete` in src/cms/catalog-model.ts; read-only
// references, not imported). For one published product (main row) the loop:
// 1. takes the stored media row of its `primaryMedia` ("stored");
// 2. takes its first photo row whose media is set (`photoRows(images)[0]`,
//    descriptions trimmed to text or null; see the stricter rule below);
// 3. skips the product unless stored exists, stored.ownerProduct is the
//    product, and that first photo row is the stored media;
// 4. skips it unless `isComplete`: published, a kebab-case slug, a stable id
//    starting with 'DEMO-CMS-', French and Arabic name and description that are
//    not blank (JavaScript `trim`), collection, scene and primary photo set, an
//    active price (`activePriceMinor`), a known currency, and on the photo a
//    file name, a non-zero width and height (as numbers) and both descriptions
//    of the first photo row not blank;
// 5. skips it unless the scene's key is one of the storefront's scenes and the
//    collection has a stable id;
// 6. otherwise lists `/jewelry-media/<stored.id>`.
// The catalogue is first emptied when DJS_PUBLIC_CATALOG_ENABLED is not
// exactly 'true', replaced by the fixture (which lists no CMS photo) when
// DJS_CATALOG_SOURCE is exactly 'fixture', and refused (the route answers 503)
// when the store currency is not a known code. The route always asks for
// 'fr'; the English branch of `loadCatalog` never applies to it.
//
// How the native read decides it:
// - one statement returns the published products whose primary photo is the
//   one asked for (or every published product, for the library's flag) AND
//   whose primary media row is owned by that product: steps 1 and 3's
//   ownership test are a join, so a photo that is not some published product's
//   own primary photo yields no row. (A product's own primary photo that then
//   fails steps 2 to 5 does come back to the process, with its file name,
//   type and the product's prices; nothing of it reaches a response);
// - `servesPublicly` below applies steps 2 to 5 to each row with the same
//   JavaScript expressions (the same `trim`, the same regular expression, the
//   same `Number` conversion of numeric columns Payload's adapter applies), so
//   the rule cannot drift through a SQL re-implementation of string or number
//   semantics;
// - nothing is cached: each call reads the rows as they are now, so
//   unpublishing, a new owner, a new primary photo or a deleted product takes
//   effect on the next read.
//
// Step 2 is the one place where this module is stricter than one of the
// route's two identities, on purpose. The route's catalogue has two sources
// that disagree when a product's first photo row (by `_order`, then id) has
// no media (an FK SET NULL after an out-of-band media deletion; the
// application refuses every media deletion):
// - Manager identity (Payload's read, `photoRows(images)[0]`) skips the empty
//   row and takes the next one, so it can serve the primary photo;
// - storefront identity (`readPublicCatalog` in src/cms/storefront-reader.ts)
//   takes the first row, empty or not, so it never does.
// By default this module takes the stricter rule in every identity: the first
// stored row must hold the primary photo (`firstStoredPhoto`). It equals the
// storefront route there, and answers 404 where the Manager route answers
// 200: less, never more. When the first two rows share the lowest `_order`
// (direct SQL only), Payload's first row is undefined (it sorts by `_order`
// alone) and the storefront reader's is the lower id: nothing is listed then,
// less than either.
//
// The switched route keeps each identity's own rule: a caller may ask for
// Payload's rule (`firstPhotoRule: 'payload'`, `firstPayloadPhoto`), which the
// Manager identity's catalogue and Photothèque still apply. That rule equals
// the Manager catalogue's loop on every product whose photo rows have distinct
// `_order` values, and lists nothing on a tie among the first photo rows that
// have media (where Payload's answer is PostgreSQL's order).

import { exactObject, failed, failure, jsonArray, nullableId, nullableText, payloadNumber, type Failure } from './shared'

/** The storefront's scene ids (`catalog.scenes` of src/data/catalog.ts); a product in another scene is not listed. */
export const PUBLIC_SCENE_KEYS = Object.freeze(['new-arrivals', 'rings', 'necklaces', 'bracelets', 'promotions'] as const)
/** The store currencies (`currencyPrecision` of src/domain/currency.ts). */
export const PUBLIC_CURRENCY_CODES = Object.freeze(['EUR', 'USD', 'AED', 'DZD'] as const)

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function isPublicCurrencyCode(value: unknown): boolean {
  return typeof value === 'string' && (PUBLIC_CURRENCY_CODES as readonly string[]).includes(value)
}

/** A photo row's description as `photoRows` trims it: the trimmed text, or null when blank. */
const photoDescription = (value: string | null) => typeof value === 'string' && value.trim() ? value.trim() : null

/** One photo row of a product, as stored, in stored order. */
export type CandidateImage = { readonly media: number | null; readonly order: number; readonly altFr: string | null; readonly altAr: string | null }

/** The stored media row of the product's primary photo (owned by the product, by the join). */
export type CandidateMedia = {
  readonly id: number
  readonly owner: number | null
  readonly filename: string | null
  readonly mimeType: string | null
  readonly prefix: string | null
  readonly objectKey: string | null
  /** `Number(text)` of the stored numeric, as Payload returns it. */
  readonly width: number | null
  readonly height: number | null
}

/** One published product with its primary photo, as the statement returns it. */
export type PublicCandidate = {
  readonly id: number
  readonly status: string | null
  readonly slug: string | null
  readonly stableId: string | null
  readonly collection: number | null
  readonly scene: number | null
  readonly primaryMedia: number | null
  readonly priceMinor: number | null
  readonly pricingMethod: string | null
  readonly customPriceMinor: number | null
  readonly customPriceReason: string | null
  readonly calculatedPriceMinor: number | null
  readonly calculatedActivation: number | null
  readonly currency: string | null
  readonly nameFr: string | null
  readonly descriptionFr: string | null
  readonly nameAr: string | null
  readonly descriptionAr: string | null
  readonly sceneKey: string | null
  readonly collectionKeyed: boolean
  readonly images: readonly CandidateImage[]
  readonly media: CandidateMedia
}

const isAmount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0

/** `activePriceMinor` of src/domain/active-price.ts, for the depth-0 fields (the activation is an id). */
export function activePriceOf(candidate: Pick<PublicCandidate, 'pricingMethod' | 'priceMinor' | 'customPriceMinor' | 'customPriceReason' | 'calculatedPriceMinor' | 'calculatedActivation'>): number | null {
  const method = candidate.pricingMethod ?? 'fixed'
  if (method === 'calculated') {
    const activation = candidate.calculatedActivation
    const named = typeof activation === 'number' && Number.isSafeInteger(activation) && activation > 0
    return named && isAmount(candidate.calculatedPriceMinor) ? candidate.calculatedPriceMinor : null
  }
  if (method !== 'fixed' && method !== 'custom') return null
  const amount = method === 'custom' ? candidate.customPriceMinor : candidate.priceMinor
  if (method === 'custom' && (typeof candidate.priceMinor !== 'number' || !Number.isSafeInteger(candidate.priceMinor) || candidate.priceMinor <= 0
    || typeof candidate.customPriceReason !== 'string' || !candidate.customPriceReason.trim())) return null
  return isAmount(amount) ? amount : null
}

/**
 * The first stored photo row (stored order: `_order`, then id), empty or not,
 * descriptions trimmed to text or null as `photoRows` trims them. The
 * storefront reader's rule (`LIMIT 1` by `_order, id`, then `photoRows`), and
 * stricter than Payload's `photoRows(images)[0]`, which skips rows without
 * media (see the header).
 *
 * Undefined, so nothing is listed, when there is no row, or when the first two
 * rows share the lowest `_order`. Payload sorts photo rows by `_order` only
 * (`@payloadcms/drizzle`, find/traverseFields.js), so for such a tie its first
 * row is whichever PostgreSQL returns; the storefront reader breaks the tie by
 * id. Refusing is the only answer that is never more than either. Payload
 * writes distinct `_order` values; a tie needs direct SQL.
 */
export function firstStoredPhoto(images: readonly CandidateImage[]): { media: number | null; altFr: string | null; altAr: string | null } | undefined {
  const [row, next] = images
  if (row === undefined || (next !== undefined && next.order === row.order)) return undefined
  return { media: row.media || null, altFr: photoDescription(row.altFr), altAr: photoDescription(row.altAr) }
}

/**
 * Payload's first photo (`photoRows(images)[0]`, the Manager identity's
 * catalogue): the first stored row whose media is set; rows without media are
 * skipped. Undefined when no row has media, or when the first two rows with
 * media share their `_order` (Payload sorts by `_order` alone, so its first
 * row is then PostgreSQL's choice; refusing is never more than Payload).
 */
export function firstPayloadPhoto(images: readonly CandidateImage[]): { media: number; altFr: string | null; altAr: string | null } | undefined {
  const [row, next] = images.filter((image) => Boolean(image.media))
  if (row === undefined || !row.media || (next !== undefined && next.order === row.order)) return undefined
  return { media: row.media, altFr: photoDescription(row.altFr), altAr: photoDescription(row.altAr) }
}

/** Which first-photo rule decides step 2: the stored row (default, the storefront's) or Payload's (the Manager identity's). */
export type FirstPhotoRule = 'stored' | 'payload'

export function isFirstPhotoRule(value: unknown): value is FirstPhotoRule {
  return value === 'stored' || value === 'payload'
}

/**
 * Which references the public catalogue accepts (step 4's reference): by default the demonstration's, `DEMO-CMS-…`.
 * A storefront in live mode passes its own rule (src/cms/store-mode.ts `isLiveReference`, through the delivery settings),
 * as its catalogue does (src/cms/catalog-model.ts `isComplete`), so a listed piece's photo is served and no other.
 */
export type ReferenceRule = (stableId: unknown) => boolean

export const DEMONSTRATION_REFERENCES: ReferenceRule = (stableId) => typeof stableId === 'string' && stableId.startsWith('DEMO-CMS-')

/** Steps 2 to 5 of the header for one published product: true when the catalogue lists its primary photo. */
export function servesPublicly(candidate: PublicCandidate, rule: FirstPhotoRule = 'stored', references: ReferenceRule = DEMONSTRATION_REFERENCES): boolean {
  const stored = candidate.media
  const primary = rule === 'payload' ? firstPayloadPhoto(candidate.images) : firstStoredPhoto(candidate.images)
  if (!stored || stored.owner !== candidate.id || primary?.media !== stored.id) return false
  const complete = Boolean(candidate.status === 'published' &&
    candidate.slug && SLUG.test(candidate.slug) && references(candidate.stableId) &&
    candidate.nameFr?.trim() && candidate.nameAr?.trim() && candidate.descriptionFr?.trim() && candidate.descriptionAr?.trim() &&
    candidate.collection && candidate.scene && candidate.primaryMedia &&
    activePriceOf(candidate) !== null && isPublicCurrencyCode(candidate.currency) &&
    stored.filename && stored.width && stored.height && primary.altFr?.trim() && primary.altAr?.trim())
  if (!complete) return false
  return typeof candidate.sceneKey === 'string' && (PUBLIC_SCENE_KEYS as readonly string[]).includes(candidate.sceneKey) && candidate.collectionKeyed === true
}

/**
 * One published product with its owned primary media row, as JSON. Every
 * numeric is text (converted in JavaScript like Payload does), every id an
 * integer. A constant: it contains no input.
 */
export const CANDIDATE_JSON = `json_build_object(
    'id', p.id,
    'status', p._status::pg_catalog.text,
    'slug', p.slug,
    'stableId', p.stable_id,
    'collection', p.collection_id,
    'scene', p.scene_id,
    'primaryMedia', p.primary_media_id,
    'priceMinor', p.price_minor::pg_catalog.text,
    'pricingMethod', p.pricing_method::pg_catalog.text,
    'customPriceMinor', p.custom_price_minor::pg_catalog.text,
    'customPriceReason', p.custom_price_reason,
    'calculatedPriceMinor', p.calculated_price_minor::pg_catalog.text,
    'calculatedActivation', p.calculated_activation_id,
    'currency', p.currency::pg_catalog.text,
    'nameFr', fr.name,
    'descriptionFr', fr.description,
    'nameAr', ar.name,
    'descriptionAr', ar.description,
    'sceneKey', sc.scene_key::pg_catalog.text,
    'collectionKeyed', (co.stable_id IS NOT NULL),
    'images', (SELECT COALESCE(json_agg(json_build_object('media', i.media_id, 'order', i._order, 'altFr', i.alt_fr, 'altAr', i.alt_ar) ORDER BY i._order, i.id), '[]'::pg_catalog.json)
      FROM public.jewelry_products_images i WHERE i._parent_id = p.id),
    'media', json_build_object('id', cm.id, 'owner', cm.owner_product_id, 'filename', cm.filename, 'mimeType', cm.mime_type,
      'prefix', cm.prefix, 'objectKey', cm._objectkey, 'width', cm.width::pg_catalog.text, 'height', cm.height::pg_catalog.text)
  )`

/**
 * The published products whose primary media row exists and is owned by them,
 * with their two locale rows, scene and collection. A constant; callers append
 * only literal conditions on `p`.
 *
 * Each locale row is a lateral lookup by its product (at most
 * one row: `(_locale, _parent_id)` is unique, so the result is the join's).
 * Under V3 the storefront reads its security-barrier views, which take the
 * product key of a lateral lookup as an index condition but cannot take a
 * join clause: a join would read the whole locale view once per product.
 */
export const CANDIDATE_FROM = `FROM public.jewelry_products p
  JOIN public.jewelry_media cm ON cm.id = p.primary_media_id AND cm.owner_product_id = p.id
  LEFT JOIN LATERAL (SELECT l.name, l.description FROM public.jewelry_products_locales l WHERE l._parent_id = p.id AND l._locale = 'fr' LIMIT 1) fr ON true
  LEFT JOIN LATERAL (SELECT l.name, l.description FROM public.jewelry_products_locales l WHERE l._parent_id = p.id AND l._locale = 'ar' LIMIT 1) ar ON true
  LEFT JOIN public.jewelry_scenes sc ON sc.id = p.scene_id
  LEFT JOIN public.jewelry_collections co ON co.id = p.collection_id
  WHERE p._status = 'published'`

/** The store currency, as the catalogue reads it (one row, the singleton). */
export const STORE_CURRENCY_SQL = '(SELECT s.currency::pg_catalog.text FROM public.store_currency s ORDER BY s.id LIMIT 1)'

const CANDIDATE_KEYS = ['id', 'status', 'slug', 'stableId', 'collection', 'scene', 'primaryMedia', 'priceMinor', 'pricingMethod', 'customPriceMinor', 'customPriceReason',
  'calculatedPriceMinor', 'calculatedActivation', 'currency', 'nameFr', 'descriptionFr', 'nameAr', 'descriptionAr', 'sceneKey', 'collectionKeyed', 'images', 'media']
const IMAGE_KEYS = ['media', 'order', 'altFr', 'altAr']
const MEDIA_KEYS = ['id', 'owner', 'filename', 'mimeType', 'prefix', 'objectKey', 'width', 'height']

function imageFrom(value: unknown): CandidateImage | Failure {
  const row = exactObject(value, IMAGE_KEYS)
  if (failed(row)) return failure
  const media = nullableId(row.media), altFr = nullableText(row.altFr), altAr = nullableText(row.altAr), order = row.order
  // `_order` is an integer NOT NULL column.
  if (failed(media) || failed(altFr) || failed(altAr) || typeof order !== 'number' || !Number.isSafeInteger(order)) return failure
  return { media, order, altFr, altAr }
}

function mediaFrom(value: unknown): CandidateMedia | Failure {
  const row = exactObject(value, MEDIA_KEYS)
  if (failed(row)) return failure
  const id = nullableId(row.id), owner = nullableId(row.owner)
  const filename = nullableText(row.filename), mimeType = nullableText(row.mimeType), prefix = nullableText(row.prefix), objectKey = nullableText(row.objectKey)
  const width = payloadNumber(row.width), height = payloadNumber(row.height)
  if (failed(id) || id === null || failed(owner) || failed(filename) || failed(mimeType) || failed(prefix) || failed(objectKey) || failed(width) || failed(height)) return failure
  return { id, owner, filename, mimeType, prefix, objectKey, width, height }
}

function candidateFrom(value: unknown): PublicCandidate | Failure {
  const row = exactObject(value, CANDIDATE_KEYS)
  if (failed(row)) return failure
  if (!Array.isArray(row.images) || typeof row.collectionKeyed !== 'boolean') return failure
  const images: CandidateImage[] = []
  for (const entry of row.images as unknown[]) {
    const image = imageFrom(entry)
    if (failed(image)) return failure
    images.push(image)
  }
  const media = mediaFrom(row.media)
  const fields = {
    id: nullableId(row.id),
    status: nullableText(row.status),
    slug: nullableText(row.slug),
    stableId: nullableText(row.stableId),
    collection: nullableId(row.collection),
    scene: nullableId(row.scene),
    primaryMedia: nullableId(row.primaryMedia),
    priceMinor: payloadNumber(row.priceMinor),
    pricingMethod: nullableText(row.pricingMethod),
    customPriceMinor: payloadNumber(row.customPriceMinor),
    customPriceReason: nullableText(row.customPriceReason),
    calculatedPriceMinor: payloadNumber(row.calculatedPriceMinor),
    calculatedActivation: nullableId(row.calculatedActivation),
    currency: nullableText(row.currency),
    nameFr: nullableText(row.nameFr),
    descriptionFr: nullableText(row.descriptionFr),
    nameAr: nullableText(row.nameAr),
    descriptionAr: nullableText(row.descriptionAr),
    sceneKey: nullableText(row.sceneKey),
  }
  if (failed(media) || Object.values(fields).some(failed) || fields.id === null) return failure
  return { ...(fields as { [K in keyof typeof fields]: Exclude<(typeof fields)[K], Failure> }), id: fields.id as number, collectionKeyed: row.collectionKeyed, images, media }
}

/** Parses the candidates column (JSON text of CANDIDATE_JSON objects); a failure when any value breaks a rule. */
export function candidatesFromText(value: unknown): PublicCandidate[] | Failure {
  const list = jsonArray(value)
  if (failed(list)) return failure
  const candidates: PublicCandidate[] = []
  for (const entry of list) {
    const candidate = candidateFrom(entry)
    if (failed(candidate)) return failure
    candidates.push(candidate)
  }
  return candidates
}
