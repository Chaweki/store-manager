// Native read of the owner's photo library (the Photothèque), without Payload.
//
// Equals what the former Payload read `loadManagerMedia(payload, user)` (src/lib/manager-media.ts, then a
// test-only copy, since retired) assembled from five reads:
//   1. every media row: payload.find({ collection: 'jewelry-media', depth: 0, overrideAccess: false, user }), all pages;
//   2. every place a photo is used: the former `readPhotoReferences`, the
//      same four-branch query over the products' main rows and their versions;
//   3. the deletions in progress: the `payload_kv` keys 'jewelry-media-delete:<id>'
//      (`deletionsInProgress`), each suffix read with `Number`;
//   4. the public flag: the media files of `loadCatalog('fr')`, then of a test-only copy of it, since retired
//      (public-eligibility.ts, which notes how this stands outside the storefront identity);
//   5. product names: every product's latest version in French
//      (payload.find({ collection: 'jewelry-products', draft: true, locale: 'fr', fallbackLocale: false })),
//      `name?.trim() || 'Bijou sans nom'`;
// and the photo state, `photoState` of src/cms/media-usage-model.ts, ported
// below as `photoStateOf`. It serves the Photothèque and its two GET routes
// through src/cms/native-reads.ts, switched together with `/jewelry-media/<id>`
// so that both apply the same first-photo rule.
//
// The first-photo rule of the public flag (`firstPhotoRule`, public-eligibility.ts)
// is the caller's: 'payload' is the rule of the former Payload catalogue (`loadCatalog`, then its test-only copy),
// which `loadManagerMedia` and the switched Manager route apply (whether both identities should share one rule is
// still open); 'stored' (the default) is the storefront reader's.
//
// Behaviour preserved, record for record:
// - id, filename (or 'Photo <id>' when unset), createdAt (UTC ISO with
//   milliseconds), width and height (`Number(text)`, or null), owner (the
//   `ownerProduct` id or null), state, references and productNames, exactly as
//   loadManagerMedia builds them;
// - a reference's product is `Number(product_id)`, so a version whose product
//   row is gone (parent_id NULL) is reported as product 0, as Payload's read
//   reports it; such a reference still keeps the photo "in use";
// - a journal key whose suffix `Number` maps to an id marks that id, so
//   'jewelry-media-delete:007' marks photo 7, as in Payload's read;
// - the public flag uses the same injected settings as the delivery route:
//   with the catalogue closed or the fixture as source no photo is public and
//   the store currency is not read; otherwise an unknown store currency
//   refuses the whole read (the catalogue's projection throws, so does this read).
//
// Differences:
// - one statement for all five reads, so the library comes from one snapshot
//   (Payload sends them as separate, paged reads);
// - order: newest photo first by `created_at`, then id (Payload's default sort
//   is `created_at` descending only, its order among equal timestamps is
//   PostgreSQL's). A photo's references come in a defined order (branch, then
//   product, version and row); Payload's query has no ORDER BY;
// - `now` is injected (Payload's code reads the clock itself);
// - the owner principal is re-checked before the statement; invalid options
//   are refused before it as `invalid` (no SQLSTATE); failures are
//   NativeOperationError values with a fixed message.

import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { NativeOperationError } from '../../security/native-error'
import {
  CANDIDATE_FROM, CANDIDATE_JSON, STORE_CURRENCY_SQL, candidatesFromText, isFirstPhotoRule, isPublicCurrencyCode, servesPublicly, type FirstPhotoRule,
} from './public-eligibility'
import { exactObject, failed, failure, isoUtc, jsonArray, nullableId, nullableText, payloadNumber, requireOwner, selectRows, timestamp, unreadable, type Failure } from './shared'

export const OWNER_MEDIA_LIBRARY_OPERATION = 'media.owner-library'

/** An upload this recent may still sit in an open form (`deletionHoldMs` of media-usage-model.ts). */
export const DELETION_HOLD_MS = 24 * 60 * 60 * 1000

export const PHOTO_PLACES = Object.freeze(['main', 'latest', 'older'] as const)
export type PhotoPlace = (typeof PHOTO_PLACES)[number]

/** `PhotoReference` of media-usage-model.ts. */
export type NativePhotoReference = {
  product: number
  place: PhotoPlace
  primary: boolean
  productPublished: boolean
  altFr: string | null
  altAr: string | null
}

export type NativePhotoState = 'public' | 'published' | 'draft' | 'history' | 'removed' | 'recent' | 'unattached' | 'deleting'

/** `LibraryPhoto` of src/lib/manager-media.ts. */
export type NativeLibraryPhoto = {
  id: number
  filename: string
  createdAt: string
  width: number | null
  height: number | null
  owner: number | null
  state: NativePhotoState
  references: NativePhotoReference[]
  productNames: Record<number, string>
}

export type PhotoFacts = {
  references: readonly NativePhotoReference[]
  owner: number | null
  createdAt: string | Date
  isPublic: boolean
  deleting: boolean
}

/** `photoState` of src/cms/media-usage-model.ts. */
export function photoStateOf({ references, owner, createdAt, isPublic, deleting }: PhotoFacts, now: Date): NativePhotoState {
  if (deleting) return 'deleting'
  if (isPublic) return 'public'
  if (references.some((reference) => reference.place === 'main' && reference.productPublished)) return 'published'
  if (references.some((reference) => reference.place !== 'older')) return 'draft'
  if (references.length > 0) return 'history'
  if (owner !== null) return 'removed'
  return now.getTime() - new Date(createdAt).getTime() < DELETION_HOLD_MS ? 'recent' : 'unattached'
}

const JOURNAL_PREFIX = 'jewelry-media-delete:'

// The four branches of `readPhotoReferences`, with the keys of a defined order. A constant. A photo with no row here
// is unreferenced.
export const PHOTO_REFERENCES_SQL = `SELECT i.media_id AS media_id, i._parent_id AS product_id, 'main'::text AS place, (i.media_id = m.primary_media_id) AS is_primary,
    i.alt_fr AS alt_fr, i.alt_ar AS alt_ar, 1 AS branch, 0 AS version_id, i._order AS position, i.id::text AS row_id
  FROM public.jewelry_products_images i JOIN public.jewelry_products m ON m.id = i._parent_id
  UNION ALL
  SELECT m.primary_media_id, m.id, 'main', true, NULL, NULL, 2, 0, 0, ''
  FROM public.jewelry_products m
  UNION ALL
  SELECT i.media_id, v.parent_id, CASE WHEN v.latest THEN 'latest' ELSE 'older' END, (i.media_id = v.version_primary_media_id),
    i.alt_fr, i.alt_ar, 3, v.id, i._order, i.id::text
  FROM public._jewelry_products_v_version_images i JOIN public._jewelry_products_v v ON v.id = i._parent_id
  UNION ALL
  SELECT v.version_primary_media_id, v.parent_id, CASE WHEN v.latest THEN 'latest' ELSE 'older' END, true, NULL, NULL, 4, v.id, 0, ''
  FROM public._jewelry_products_v v`

const LIBRARY_COLUMNS = `(SELECT COALESCE(json_agg(json_build_object('id', m.id, 'filename', m.filename, 'createdAt', ${isoUtc('m.created_at')},
      'width', m.width::text, 'height', m.height::text, 'owner', m.owner_product_id) ORDER BY m.created_at DESC, m.id DESC), '[]'::json)::text
    FROM public.jewelry_media m) AS media,
  (SELECT COALESCE(json_agg(json_build_object('media', r.media_id, 'product', r.product_id, 'place', r.place, 'primary', r.is_primary,
      'altFr', r.alt_fr, 'altAr', r.alt_ar, 'productStatus', rp._status::text)
      ORDER BY r.media_id, r.branch, r.product_id, r.version_id, r.position, r.row_id), '[]'::json)::text
    FROM (${PHOTO_REFERENCES_SQL}) r LEFT JOIN public.jewelry_products rp ON rp.id = r.product_id
    WHERE r.media_id IS NOT NULL) AS uses,
  (SELECT COALESCE(json_agg(substr(k.key, ${JOURNAL_PREFIX.length + 1}) ORDER BY k.id), '[]'::json)::text
    FROM public.payload_kv k WHERE k.key LIKE '${JOURNAL_PREFIX}%') AS deleting,
  (SELECT COALESCE(json_agg(json_build_object('product', v.parent_id, 'name', l.version_name)
      ORDER BY v.version_created_at DESC, v.created_at DESC, v.id DESC), '[]'::json)::text
    FROM public._jewelry_products_v v
    LEFT JOIN public._jewelry_products_v_locales l ON l._parent_id = v.id AND l._locale = 'fr'
    WHERE v.latest = true) AS names`

/** No parameter. The library without the public flag (catalogue closed, or the fixture as source). */
export const OWNER_MEDIA_LIBRARY_SQL = `SELECT ${LIBRARY_COLUMNS}`

/** No parameter. The library with the store currency and every published product's own primary photo. */
export const OWNER_MEDIA_LIBRARY_WITH_PUBLIC_SQL = `SELECT ${LIBRARY_COLUMNS},
  ${STORE_CURRENCY_SQL} AS store_currency,
  (SELECT COALESCE(json_agg(${CANDIDATE_JSON} ORDER BY p.id), '[]'::json)::text
    ${CANDIDATE_FROM}) AS candidates`

type MediaEntry = { id: number; filename: string | null; createdAt: string; width: number | null; height: number | null; owner: number | null }
type ReferenceEntry = { media: number; reference: NativePhotoReference }

function mediaEntries(value: unknown): MediaEntry[] | Failure {
  const list = jsonArray(value)
  if (failed(list)) return failure
  const entries: MediaEntry[] = []
  for (const item of list) {
    const row = exactObject(item, ['id', 'filename', 'createdAt', 'width', 'height', 'owner'])
    if (failed(row)) return failure
    const id = nullableId(row.id), filename = nullableText(row.filename), createdAt = timestamp(row.createdAt)
    const width = payloadNumber(row.width), height = payloadNumber(row.height), owner = nullableId(row.owner)
    if (failed(id) || id === null || failed(filename) || failed(createdAt) || failed(width) || failed(height) || failed(owner)) return failure
    entries.push({ id, filename, createdAt, width, height, owner })
  }
  return new Set(entries.map((entry) => entry.id)).size === entries.length ? entries : failure
}

function referenceEntries(value: unknown): ReferenceEntry[] | Failure {
  const list = jsonArray(value)
  if (failed(list)) return failure
  const entries: ReferenceEntry[] = []
  for (const item of list) {
    const row = exactObject(item, ['media', 'product', 'place', 'primary', 'altFr', 'altAr', 'productStatus'])
    if (failed(row)) return failure
    const media = nullableId(row.media), product = nullableId(row.product), altFr = nullableText(row.altFr), altAr = nullableText(row.altAr), status = nullableText(row.productStatus)
    const place = row.place, primary = row.primary
    if (failed(media) || media === null || failed(product) || failed(altFr) || failed(altAr) || failed(status)) return failure
    if (typeof place !== 'string' || !(PHOTO_PLACES as readonly string[]).includes(place) || (primary !== null && typeof primary !== 'boolean')) return failure
    // As Payload's read: `Number(row.product_id)`, so 0 for a version without its product.
    entries.push({ media, reference: { product: Number(product), place: place as PhotoPlace, primary: primary === true, productPublished: status === 'published', altFr, altAr } })
  }
  return entries
}

function deletingIds(value: unknown): Set<number> | Failure {
  const list = jsonArray(value)
  if (failed(list) || list.some((entry) => typeof entry !== 'string')) return failure
  return new Set((list as string[]).map((suffix) => Number(suffix)))
}

function productNames(value: unknown): Map<number | null, string> | Failure {
  const list = jsonArray(value)
  if (failed(list)) return failure
  // In Payload's order; a later row for the same product wins, as `new Map(...)` does there.
  const names = new Map<number | null, string>()
  for (const item of list) {
    const row = exactObject(item, ['product', 'name'])
    if (failed(row)) return failure
    const product = nullableId(row.product), name = nullableText(row.name)
    if (failed(product) || failed(name)) return failure
    names.set(product, name?.trim() || 'Bijou sans nom')
  }
  return names
}

export type OwnerMediaLibraryOptions = {
  /** The clock of the photo state. */
  readonly now: Date
  /** DJS_PUBLIC_CATALOG_ENABLED === 'true'. */
  readonly publicCatalogueEnabled: boolean
  /** DJS_CATALOG_SOURCE === 'fixture'. */
  readonly fixtureCatalogue: boolean
  /** The public flag's first-photo rule (see the header); 'stored' when absent. The Manager passes 'payload'. */
  readonly firstPhotoRule?: FirstPhotoRule
}

/** Refuses invalid options (a programming error of the caller) before any statement. */
function requireOptions(valid: boolean): void {
  if (!valid) throw new NativeOperationError(OWNER_MEDIA_LIBRARY_OPERATION, 'invalid')
}

/** Every photo of the library with its uses and state, for an authenticated active owner only. */
export async function readOwnerMediaLibraryNative(db: Queryable, principal: OwnerPrincipal, options: OwnerMediaLibraryOptions): Promise<NativeLibraryPhoto[]> {
  requireOwner(OWNER_MEDIA_LIBRARY_OPERATION, principal)
  requireOptions(typeof options === 'object' && options !== null)
  // Each option is read once: what is checked is what is used.
  const { now, publicCatalogueEnabled, fixtureCatalogue, firstPhotoRule }: { now: unknown; publicCatalogueEnabled: unknown; fixtureCatalogue: unknown; firstPhotoRule?: unknown } = options
  requireOptions(now instanceof Date && Number.isFinite(now.getTime()) && typeof publicCatalogueEnabled === 'boolean' && typeof fixtureCatalogue === 'boolean')
  requireOptions(firstPhotoRule === undefined || isFirstPhotoRule(firstPhotoRule))
  const rule: FirstPhotoRule = firstPhotoRule === undefined ? 'stored' : firstPhotoRule as FirstPhotoRule
  const withPublic = publicCatalogueEnabled === true && fixtureCatalogue === false
  const rows = await selectRows(db, OWNER_MEDIA_LIBRARY_OPERATION, withPublic ? OWNER_MEDIA_LIBRARY_WITH_PUBLIC_SQL : OWNER_MEDIA_LIBRARY_SQL, [])
  if (rows.length !== 1) throw unreadable(OWNER_MEDIA_LIBRARY_OPERATION)
  const row = rows[0]
  const media = mediaEntries(row.media), uses = referenceEntries(row.uses), deleting = deletingIds(row.deleting), names = productNames(row.names)
  if (failed(media) || failed(uses) || failed(deleting) || failed(names)) throw unreadable(OWNER_MEDIA_LIBRARY_OPERATION)
  const publicIds = new Set<number>()
  if (withPublic) {
    if (!isPublicCurrencyCode(row.store_currency)) throw unreadable(OWNER_MEDIA_LIBRARY_OPERATION)
    const candidates = candidatesFromText(row.candidates)
    if (failed(candidates)) throw unreadable(OWNER_MEDIA_LIBRARY_OPERATION)
    for (const candidate of candidates) if (servesPublicly(candidate, rule)) publicIds.add(candidate.media.id)
  }
  const referencesOf = new Map<number, NativePhotoReference[]>()
  for (const use of uses) {
    const list = referencesOf.get(use.media)
    if (list) list.push(use.reference)
    else referencesOf.set(use.media, [use.reference])
  }
  const clock = now as Date
  return media.map((item) => {
    const references = referencesOf.get(item.id) ?? []
    return {
      id: item.id,
      filename: item.filename ?? `Photo ${item.id}`,
      createdAt: item.createdAt,
      width: item.width,
      height: item.height,
      owner: item.owner,
      state: photoStateOf({ references, owner: item.owner, createdAt: item.createdAt, deleting: deleting.has(item.id), isPublic: publicIds.has(item.id) }, clock),
      references,
      productNames: Object.fromEntries(references.flatMap((reference) => names.has(reference.product) ? [[reference.product, names.get(reference.product)!]] : [])),
    }
  })
}
