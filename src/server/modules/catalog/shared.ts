// Private helpers of the native catalog read models.
//
// Used only by the modules of this folder; nothing outside it imports this
// file. The record types here describe what Payload's Local API returns for an
// owner at depth 0 (relationships are ids), one locale at a time.
//
// Reading rules shared by every read of this folder:
// - enums are cast to text and checked against their closed sets (the sets of
//   the database enum types, so every storable value is accepted);
// - the three money columns (`price_minor`, `custom_price_minor`,
//   `calculated_price_minor`) are read as `numeric::text` and parsed exactly
//   to whole numbers from 1 to Number.MAX_SAFE_INTEGER: no float8, no
//   parseFloat. The price triggers guarantee that form, and Payload's
//   adapter (`Number(text)`) gives the same number for every such value;
// - `scene_order` is an ordering weight, not money: a plain `numeric` with no
//   trigger. Payload's database adapter reads it with `Number(text)` (drizzle's
//   numeric "number" mode). The contract is "the same number Payload returns",
//   and nothing more. It is read as `numeric::text`; the text must be a plain
//   decimal (an optional minus sign, digits, an optional fraction, no
//   exponent) of any length, which covers every finite value PostgreSQL
//   prints, or exactly `NaN`, `Infinity` or `-Infinity`, PostgreSQL's spelling
//   of its special values. The result is `Number(text)`. Consequences, exactly
//   as in Payload: a stored decimal with more digits than a double carries is
//   returned as the nearest double; one too large for a double is returned as
//   an infinity; the special values are returned as NaN and the infinities.
//   Payload's own saves can store them: its number field turns text into a
//   number with parseFloat, its validator lets NaN through on a field that is
//   not required and `min: 0` lets Infinity through, and a draft save skips
//   validation altogether. So a published row can hold NaN or Infinity.
//   Refused: an exponent form, any other spelling of the special values, any
//   other text, and anything that is not text;
// - timestamps are formatted by PostgreSQL in UTC with millisecond precision;
// - image rows are aggregated by PostgreSQL as JSON *text* and parsed here, so
//   no pg type parser registered by another library takes part;
// - one row that breaks a rule refuses the whole result (`unreadable`).
//
// Invalid arguments are refused before any statement, as `invalid` with no
// SQLSTATE and zero statements (the category of security/native-error.ts for
// arguments refused before anything was sent). The Manager's reads use these
// modules through src/cms/native-reads.ts. `forbidden` stays reserved for the
// principal and `unreadable` for rows.
//
// Known differences from Payload. The first four need SQL run outside the
// application, or data Payload itself does not write:
// - a version flagged `latest` whose `parent_id` is NULL (its product or
//   collection row is gone): Payload lists a document with `id: null`. The
//   complete lists refuse the whole result. The paged product list counts the
//   row in `totalDocs` and refuses only a page the row lands on;
// - a version image row whose `_uuid` is NULL or empty: Payload falls back to
//   the row's serial id; the result is refused here;
// - rows that tie on every sort column Payload uses: Payload's order is then
//   whatever PostgreSQL returns; here the version id (or row id) decides;
// - a timestamp outside the years 0001 to 9999, or infinite: refused here;
//   Payload prints an extended-year ISO string, or throws on infinity;
// - an `options` object whose accessor (or Proxy) throws: its own error
//   propagates, after the principal check and before any statement, instead
//   of a NativeOperationError. An accessor that answers is read exactly once.

import { isOwnerPrincipal, type OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { NativeOperationError, unavailable } from '../../security/native-error'

export const CATALOG_LOCALES = Object.freeze(['fr', 'ar'] as const)
export type CatalogLocale = (typeof CATALOG_LOCALES)[number]

export const PRODUCT_STATUSES = Object.freeze(['draft', 'published'] as const)
export type ProductStatus = (typeof PRODUCT_STATUSES)[number]

export const PRODUCT_PRICING_METHODS = Object.freeze(['fixed', 'custom', 'calculated'] as const)
export type ProductPricingMethod = (typeof PRODUCT_PRICING_METHODS)[number]

export const PRODUCT_CURRENCIES = Object.freeze(['EUR', 'USD', 'AED', 'DZD'] as const)
export type ProductCurrency = (typeof PRODUCT_CURRENCIES)[number]

/** One row of the product's `images` array, in its stored order. `media` is the media id (depth 0). */
export type ProductImageRecord = {
  id: string
  media: number | null
  altFr: string | null
  altAr: string | null
}

/**
 * The fields of one product version or main row, for one locale.
 *
 * `name` and `description` are `undefined` when the row has no locale row for
 * the requested locale, and `null` when that locale row exists with no value:
 * exactly what Payload returns with `fallbackLocale: false`.
 */
export type ProductFieldsRecord = {
  stableId: string | null
  slug: string | null
  name: string | null | undefined
  description: string | null | undefined
  collection: number | null
  scene: number | null
  sceneOrder: number | null
  primaryMedia: number | null
  images: ProductImageRecord[]
  priceMinor: number | null
  pricingMethod: ProductPricingMethod | null
  customPriceMinor: number | null
  customPriceReason: string | null
  calculatedPriceMinor: number | null
  calculatedActivation: number | null
  currency: ProductCurrency | null
  updatedAt: string | null
  createdAt: string | null
  _status: ProductStatus | null
}

/** A product as a document: its id and the fields of the row that was read. */
export type ProductRecord = ProductFieldsRecord & { id: number }

/** Keys are 32-bit `serial` columns. */
export const MAX_ROW_ID = 2_147_483_647
const ISO_UTC_MILLIS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
// A stored whole number: PostgreSQL prints `numeric` without an exponent; a zero-only scale is accepted.
const WHOLE_NUMERIC = /^(0|[1-9]\d{0,15})(?:\.0+)?$/
// A finite `numeric` as PostgreSQL prints it: an optional minus sign, digits, an optional fraction; no exponent; any length.
const PLAIN_DECIMAL = /^-?\d+(?:\.\d+)?$/
// The three special values a PostgreSQL 16 `numeric` can hold, exactly as it prints them.
const NUMERIC_SPECIALS: ReadonlySet<string> = new Set(['NaN', 'Infinity', '-Infinity'])

export function isRowId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_ROW_ID
}

export function isCatalogLocale(value: unknown): value is CatalogLocale {
  return typeof value === 'string' && (CATALOG_LOCALES as readonly string[]).includes(value)
}

export function isIsoUtcMillis(value: unknown): value is string {
  return typeof value === 'string' && ISO_UTC_MILLIS.test(value)
}

// The private marker of a column that broke a reading rule (never a column value).
declare const failureBrand: unique symbol
type Failure = { readonly [failureBrand]: true }
const failure = Object.freeze({}) as Failure
const failed = (value: unknown): value is Failure => value === failure

/** A money column read as `numeric::text`: null, or a whole number from 1 to Number.MAX_SAFE_INTEGER. */
function moneyMinor(value: unknown): number | null | Failure {
  if (value === null) return null
  if (typeof value !== 'string') return failure
  const match = WHOLE_NUMERIC.exec(value)
  if (!match) return failure
  const parsed = Number(match[1])
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : failure
}

/**
 * The scene order read as `numeric::text`: null, or `Number(text)`, the number
 * Payload returns for the same stored value (see the header), NaN and the two
 * infinities included. Returns `undefined` for any other text (an exponent
 * form, another spelling of a special value) and for anything that is not
 * text; never throws.
 *
 * No special case for a negative zero: PostgreSQL never prints "-0" for a
 * `numeric`, and a negative decimal too small for a double becomes -0 here as
 * it does in Payload, so the two always agree.
 */
export function sceneOrderFromText(value: unknown): number | null | undefined {
  if (value === null) return null
  if (typeof value !== 'string' || !(PLAIN_DECIMAL.test(value) || NUMERIC_SPECIALS.has(value))) return undefined
  return Number(value)
}

function sceneOrder(value: unknown): number | null | Failure {
  const parsed = sceneOrderFromText(value)
  return parsed === undefined ? failure : parsed
}

function nullableId(value: unknown): number | null | Failure {
  return value === null ? null : isRowId(value) ? value : failure
}

function nullableText(value: unknown): string | null | Failure {
  return value === null || typeof value === 'string' ? value : failure
}

function nullableMember<T extends string>(value: unknown, members: readonly T[]): T | null | Failure {
  if (value === null) return null
  return typeof value === 'string' && (members as readonly string[]).includes(value) ? value as T : failure
}

function nullableTimestamp(value: unknown): string | null | Failure {
  return value === null ? null : isIsoUtcMillis(value) ? value : failure
}

const IMAGE_KEYS = ['altAr', 'altFr', 'id', 'media']

function imagesFromText(value: unknown): ProductImageRecord[] | Failure {
  if (typeof value !== 'string') return failure
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch { return failure }
  if (!Array.isArray(parsed)) return failure
  const images: ProductImageRecord[] = []
  for (const entry of parsed as unknown[]) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return failure
    const row = entry as Record<string, unknown>
    if (Object.keys(row).sort().join() !== IMAGE_KEYS.join()) return failure
    const media = nullableId(row.media), altFr = nullableText(row.altFr), altAr = nullableText(row.altAr)
    // A main row's id is its primary key (any text); a version row's `_uuid` comes as NULL when missing or empty.
    if (typeof row.id !== 'string' || failed(media) || failed(altFr) || failed(altAr)) return failure
    images.push({ id: row.id, media, altFr, altAr })
  }
  return images
}

/**
 * Maps the product columns of one row (the aliases of the column lists below) to the
 * record, or returns null when any column breaks a reading rule.
 */
export function productFieldsFromRow(value: Record<string, unknown>): ProductFieldsRecord | null {
  const hasLocale = value.has_locale
  const name = nullableText(value.name), description = nullableText(value.description)
  const fields = {
    stableId: nullableText(value.stable_id),
    slug: nullableText(value.slug),
    collection: nullableId(value.collection_id),
    scene: nullableId(value.scene_id),
    sceneOrder: sceneOrder(value.scene_order),
    primaryMedia: nullableId(value.primary_media_id),
    images: imagesFromText(value.images),
    priceMinor: moneyMinor(value.price_minor),
    pricingMethod: nullableMember(value.pricing_method, PRODUCT_PRICING_METHODS),
    customPriceMinor: moneyMinor(value.custom_price_minor),
    customPriceReason: nullableText(value.custom_price_reason),
    calculatedPriceMinor: moneyMinor(value.calculated_price_minor),
    calculatedActivation: nullableId(value.calculated_activation_id),
    currency: nullableMember(value.currency, PRODUCT_CURRENCIES),
    updatedAt: nullableTimestamp(value.updated_at),
    createdAt: nullableTimestamp(value.created_at),
    _status: nullableMember(value.status, PRODUCT_STATUSES),
  }
  if (typeof hasLocale !== 'boolean' || failed(name) || failed(description)) return null
  // Without a locale row the join gives no value at all.
  if (!hasLocale && (name !== null || description !== null)) return null
  if (Object.values(fields).some(failed)) return null
  return {
    ...(fields as { [K in keyof typeof fields]: Exclude<(typeof fields)[K], Failure> }),
    name: hasLocale ? name : undefined,
    description: hasLocale ? description : undefined,
  }
}

/** Formats a timestamp column as UTC ISO text with milliseconds. Only for literal column names of this folder. */
export const isoUtc = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`

/**
 * The product columns of a main row (`p`, locale row `l`), under the aliases
 * `productFieldsFromRow` reads. A constant: it contains no input.
 */
export const MAIN_PRODUCT_COLUMNS = `p.stable_id AS stable_id,
  p.slug AS slug,
  (l.id IS NOT NULL) AS has_locale,
  l.name AS name,
  l.description AS description,
  p.collection_id AS collection_id,
  p.scene_id AS scene_id,
  p.scene_order::text AS scene_order,
  p.primary_media_id AS primary_media_id,
  (SELECT COALESCE(json_agg(json_build_object('id', i.id, 'media', i.media_id, 'altFr', i.alt_fr, 'altAr', i.alt_ar) ORDER BY i._order, i.id), '[]'::json)::text
    FROM public.jewelry_products_images i WHERE i._parent_id = p.id) AS images,
  p.price_minor::text AS price_minor,
  p.pricing_method::text AS pricing_method,
  p.custom_price_minor::text AS custom_price_minor,
  p.custom_price_reason AS custom_price_reason,
  p.calculated_price_minor::text AS calculated_price_minor,
  p.calculated_activation_id AS calculated_activation_id,
  p.currency::text AS currency,
  ${isoUtc('p.updated_at')} AS updated_at,
  ${isoUtc('p.created_at')} AS created_at,
  p._status::text AS status`

/**
 * The same columns of a version row (`v`, locale row `l`). A version's image
 * rows carry the array row id in `_uuid`. A constant: it contains no input.
 */
export const VERSION_PRODUCT_COLUMNS = `v.version_stable_id AS stable_id,
  v.version_slug AS slug,
  (l.id IS NOT NULL) AS has_locale,
  l.version_name AS name,
  l.version_description AS description,
  v.version_collection_id AS collection_id,
  v.version_scene_id AS scene_id,
  v.version_scene_order::text AS scene_order,
  v.version_primary_media_id AS primary_media_id,
  (SELECT COALESCE(json_agg(json_build_object('id', NULLIF(i._uuid, ''), 'media', i.media_id, 'altFr', i.alt_fr, 'altAr', i.alt_ar) ORDER BY i._order, i.id), '[]'::json)::text
    FROM public._jewelry_products_v_version_images i WHERE i._parent_id = v.id) AS images,
  v.version_price_minor::text AS price_minor,
  v.version_pricing_method::text AS pricing_method,
  v.version_custom_price_minor::text AS custom_price_minor,
  v.version_custom_price_reason AS custom_price_reason,
  v.version_calculated_price_minor::text AS calculated_price_minor,
  v.version_calculated_activation_id AS calculated_activation_id,
  v.version_currency::text AS currency,
  ${isoUtc('v.version_updated_at')} AS updated_at,
  ${isoUtc('v.version_created_at')} AS created_at,
  v.version__status::text AS status`

/** Joins the locale row of the bound locale parameter (`$n`, cast to the locale enum) to a main row `p`. */
export const mainLocaleJoin = (parameter: 1 | 2 | 3) => `LEFT JOIN public.jewelry_products_locales l ON l._parent_id = p.id AND l._locale = $${parameter}::public._locales`
/** Joins the locale row of the bound locale parameter to a version row `v`. */
export const versionLocaleJoin = (parameter: 1 | 2 | 3) => `LEFT JOIN public._jewelry_products_v_locales l ON l._parent_id = v.id AND l._locale = $${parameter}::public._locales`

export function unreadable(operation: string): NativeOperationError {
  return new NativeOperationError(operation, 'unreadable')
}

/** Maps one row carrying `id` and the product columns to a document, or throws. */
export function productFromRow(operation: string, row: Record<string, unknown>): ProductRecord {
  const fields = productFieldsFromRow(row)
  if (fields === null || !isRowId(row.id)) throw unreadable(operation)
  return { id: row.id, ...fields }
}

/** Refuses, before any statement, anything `isOwnerPrincipal` does not accept (see its limits in auth/owner-principal.ts). */
export function requireOwner(operation: string, principal: OwnerPrincipal): void {
  if (!isOwnerPrincipal(principal)) throw new NativeOperationError(operation, 'forbidden')
}

/** Refuses an invalid argument before any statement: `invalid`, no SQLSTATE (see the header). */
export function requireArgument(operation: string, valid: boolean): void {
  if (!valid) throw new NativeOperationError(operation, 'invalid')
}

/** Runs one statement; a driver failure becomes a sanitized `unavailable` error. */
export async function selectRows(db: Queryable, operation: string, text: string, values: unknown[]): Promise<Record<string, unknown>[]> {
  let rows: readonly unknown[]
  try {
    rows = (await db.query(text, values)).rows
  } catch (error) {
    throw unavailable(operation, error)
  }
  if (!Array.isArray(rows)) throw unreadable(operation)
  for (const row of rows) if (typeof row !== 'object' || row === null) throw unreadable(operation)
  return rows as Record<string, unknown>[]
}
