import type { QueryResultRow } from 'pg'

import { readPublicStoreSettingsNative } from '../server/modules/store/settings'
import { storefrontQueryable, type StorefrontQueryable } from './storefront-pool'

// The pool and the start-up checks live in storefront-pool.ts, which the start-up preflight loads without this module's
// imports. Re-exported for this module's callers: one module, one pool.
export { assertStorefrontReadOnly, assertStorefrontReady, closeStorefrontPool, readLiveStoreFacts, storefrontPool, storefrontQueryable } from './storefront-pool'

// A whole number of minor units as PostgreSQL prints an unconstrained `numeric`. No sign,
// exponent, white space or leading zero; at most 16 digits (2^53 − 1 has 16). A zero-only fraction (`50805.00`) is the
// same whole number: the column keeps the scale it was written with, the views' guard `djs_editor_lifecycle_amount`
// (p = trunc(p)) passes it, and the former `float8` read gave that number. The Manager's `moneyMinor` accepts it too.
const STORED_MINOR_TEXT = /^([1-9][0-9]{0,15})(?:\.0+)?$/
const MAX_STORED_MINOR = 9_007_199_254_740_991n

/**
 * A money column read as `numeric::text`, parsed exactly: a whole number from 1 to 2^53 − 1, or `null` for
 * anything else (an invalid stored amount is treated as missing, so `activePriceMinor` shows no price for that
 * piece, as a non-integer `float8` already did). Numbers are refused: a binary float never becomes a price.
 */
export function readStoredMinorText(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const match = STORED_MINOR_TEXT.exec(value)
  if (!match) return null
  const units = BigInt(match[1])
  return units <= MAX_STORED_MINOR ? Number(units) : null
}

/**
 * Whether the storefront's collections view names the collections: profile file 21 adds `name_fr` and
 * `name_ar` to `public.djs_v3_storefront_collections` and keeps only published collections in it. A catalogue lookup, by
 * relation name (no `public.` relation is named, so neither the V3 rewrite nor the Manager's shop reader changes it). A
 * database without file 21 or a V2 storefront answers false: the catalogue is then read without the collections' names,
 * and no collection is public.
 */
export const COLLECTION_NAMES_PRESENT_SQL = `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'djs_v3_storefront_collections' AND c.relkind = 'v'
    AND a.attname IN ('name_fr', 'name_ar') AND a.attnum > 0 AND NOT a.attisdropped
  HAVING pg_catalog.count(*) = 2) AS present`
/** The published collections with their two names (file 21's view, by its own name). */
export const PUBLIC_COLLECTIONS_SQL = 'SELECT id, stable_id AS "stableId", name_fr AS "nameFr", name_ar AS "nameAr" FROM public.djs_v3_storefront_collections ORDER BY id'
/** Each piece published now and its first publication (file 20's view): the order of a collection's pieces. */
export const FIRST_PUBLICATIONS_SQL = `SELECT id, pg_catalog.to_char(first_published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "firstPublishedAt" FROM public.djs_v3_storefront_first_publications ORDER BY id`

/** `db`: the storefront pool by default; tests pass one checked connection to read through a reused, hostile one. */
export async function readPublicCatalog(db: StorefrontQueryable = storefrontQueryable()) {
  // Under V3 these statements read the storefront's public views (storefront-pool.ts storefrontQueryable).
  // The two locale rows are lateral lookups by product (`(_locale, _parent_id)` is unique: the join's result): a
  // security-barrier view takes the product key of a lateral lookup as an index condition, never a join clause.
  async function pages(sql: string, params: string[] = []) {
    const rows: QueryResultRow[] = []
    for (let offset = 0; ; offset += 100) {
      const page = await db.query(`${sql} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, 100, offset])
      rows.push(...page.rows)
      if (page.rows.length < 100) return { rows }
    }
  }
  // With file 21 the collections are the published ones with their names, and each published piece's first
  // publication orders a collection's pieces; without it, the bare keys and no public collection.
  const named = (await db.query(COLLECTION_NAMES_PRESENT_SQL)).rows[0]?.present === true
  // The saved store settings, through the native public read (exactly the singleton row, its values in their stored
  // form, or a refusal: no default stands in). This login needs SELECT on store_settings.
  const [products, media, scenes, collections, currency, storeSettings, firstPublications] = await Promise.all([
    pages(`SELECT p.id, p.slug, p.stable_id AS "stableId", p.collection_id AS collection, p.scene_id AS scene, p.scene_order::pg_catalog.float8 AS "sceneOrder", p.primary_media_id AS "primaryMedia", p.price_minor::pg_catalog.text AS "priceMinor", p.currency, p.pricing_method AS "pricingMethod", p.custom_price_minor::pg_catalog.text AS "customPriceMinor", p.custom_price_reason AS "customPriceReason", p.calculated_price_minor::pg_catalog.text AS "calculatedPriceMinor", p.calculated_activation_id AS "calculatedActivation", p._status, fr.name AS fr_name, fr.description AS fr_description, ar.name AS ar_name, ar.description AS ar_description, i.media_id AS image_media, i.alt_fr, i.alt_ar FROM public.jewelry_products p LEFT JOIN LATERAL (SELECT name, description FROM public.jewelry_products_locales WHERE _parent_id=p.id AND _locale=$1 LIMIT 1) fr ON true LEFT JOIN LATERAL (SELECT name, description FROM public.jewelry_products_locales WHERE _parent_id=p.id AND _locale=$2 LIMIT 1) ar ON true LEFT JOIN LATERAL (SELECT media_id, alt_fr, alt_ar FROM public.jewelry_products_images WHERE _parent_id=p.id ORDER BY _order, id LIMIT 1) i ON true WHERE p._status=$3 ORDER BY p.id`, ['fr', 'ar', 'published']),
    pages('SELECT id, owner_product_id AS "ownerProduct", filename, width::pg_catalog.float8 AS width, height::pg_catalog.float8 AS height FROM public.jewelry_media ORDER BY id'),
    pages('SELECT id, scene_key AS "sceneKey" FROM public.jewelry_scenes ORDER BY id'),
    pages(named ? PUBLIC_COLLECTIONS_SQL : 'SELECT id, stable_id AS "stableId" FROM public.jewelry_collections ORDER BY id'),
    db.query('SELECT currency FROM public.store_currency ORDER BY id LIMIT 1'),
    readPublicStoreSettingsNative(db),
    named ? pages(FIRST_PUBLICATIONS_SQL) : null,
  ])
  // The three money columns arrive as text and become exact numbers here, before catalog.ts reads them.
  const productRows = products.rows.map((row): QueryResultRow => ({ ...row, priceMinor: readStoredMinorText(row.priceMinor), customPriceMinor: readStoredMinorText(row.customPriceMinor), calculatedPriceMinor: readStoredMinorText(row.calculatedPriceMinor) }))
  const localized = (locale: 'fr' | 'ar') => productRows.map((row) => ({ ...row, name: row[`${locale}_name`], description: row[`${locale}_description`], images: [{ media: row.image_media, altFr: row.alt_fr, altAr: row.alt_ar }] }))
  return {
    frResult: localized('fr'), arResult: localized('ar'), mediaResult: media.rows, scenesResult: scenes.rows, collectionsResult: collections.rows, setting: currency.rows[0] ?? {}, storeSettings,
    ...(firstPublications && { collectionNames: true as const, firstPublications: firstPublications.rows }),
  }
}
