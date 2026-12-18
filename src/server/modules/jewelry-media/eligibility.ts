// Native delivery eligibility of `/jewelry-media/<id>`, without Payload.
//
// Decides, for one request, whether the route would hand the stored file to
// storage, and with which Content-Type. Since the switch to native delivery
// the route decides with it (src/cms/native-media-delivery.ts); "the route"
// below is the Payload route it replaced.
//
// The two modes, as the route has them (src/app/jewelry-media/[id]/route.ts):
// - owner preview (`?preview=1`): never in storefront identity; otherwise only
//   for an authenticated active owner, and then any stored media row the owner
//   may read (Payload: `findByID` with `isOwner` read access). Authentication
//   stays outside: the caller passes the principal it derived from the
//   already-authenticated user, or null when there is none (the route's null
//   session). The principal is re-checked here before any statement;
// - public: exactly when the public catalogue lists the photo
//   (public-eligibility.ts), with the three environment facts the route reads
//   injected as booleans by the caller. The statement reads no Payload
//   internal table, no version table and no user table, so it runs under the
//   storefront's read-only role, and under a role limited to the columns it
//   names (shown by the integration tests).
// Both modes then apply the stored-row checks of delivery-rules.ts.
//
// Results: `absent` (the route's 404: invalid id, no row, not eligible, unsafe
// stored fields, no owner principal) or `eligible`; failures throw
// NativeOperationError (the route's 503): `unavailable` for the database,
// `unreadable` for a row that breaks a reading rule or a store currency the
// catalogue refuses. `readOwnerPreviewMediaNative` itself throws `forbidden`
// for a value that is not an owner principal; the dispatcher answers such a
// value `absent`, as the route answers a request without an owner session.
//
// Differences from the route. None serves a photo the route would not serve
// (this module always answers less or the same); each is asserted by a test:
// - one statement per decision. The route's public form reads the catalogue
//   (six Payload reads, paged) and then the media row, in separate
//   statements; here the decision and the stored fields come from one
//   snapshot, so a change between the two reads cannot mix states. In
//   Manager identity Payload's paging sorts by `created_at` only (no id
//   tiebreak), so with more than a hundred rows and equal timestamps a page
//   boundary can skip a row; one statement cannot. (The storefront reader
//   pages by id, which is deterministic);
// - the first photo row must hold the primary photo, empty or not
//   (public-eligibility.ts): equal to the storefront route; 404 where the
//   Manager route serves a primary photo behind an empty first row; and 404
//   when the first two rows share the lowest `_order` (direct SQL only), where
//   either route may serve. With `firstPhotoRule: 'payload'` (the switched
//   route in Manager identity) the Manager route's rule applies instead;
// - an id above 2147483647 (no `serial` key can hold it) is absent without a
//   statement, in both forms. The route's owner preview sends Payload's
//   lookup, which PostgreSQL refuses for the int4 key, and its catch-all
//   answers 503. Its public form reads the catalogue first: 404 when that
//   read succeeds, 503 when the database fails or the store currency is
//   unknown;
// - no store currency row: refused (503) here; Payload's global read returns
//   its default (EUR), so the Manager route would go on. The store-currency
//   trigger refuses deleting the row, so this is unreachable through SQL that
//   keeps the triggers;
// - nothing is cached and the module keeps no state between calls.

import { isOwnerPrincipal, type OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { ABSENT, deliverableMedia, type MediaEligibility, type MediaRequest } from './delivery-rules'
import { CANDIDATE_FROM, CANDIDATE_JSON, DEMONSTRATION_REFERENCES, STORE_CURRENCY_SQL, candidatesFromText, isFirstPhotoRule, isPublicCurrencyCode, servesPublicly, type FirstPhotoRule, type ReferenceRule } from './public-eligibility'
import { failed, isRowId, nullableText, requireArgument, requireOwner, selectRows, unreadable } from './shared'

export const OWNER_PREVIEW_MEDIA_OPERATION = 'media.owner-preview'
export const PUBLIC_MEDIA_OPERATION = 'media.public'
export const MEDIA_ELIGIBILITY_OPERATION = 'media.eligibility'

/**
 * The environment facts the route reads, as the caller computes them:
 * - `storefront`: DJS_RUNTIME_IDENTITY === 'storefront';
 * - `publicCatalogueEnabled`: DJS_PUBLIC_CATALOG_ENABLED === 'true';
 * - `fixtureCatalogue`: DJS_CATALOG_SOURCE === 'fixture'.
 * `firstPhotoRule` (optional, default 'stored') selects the public rule's
 * first photo row (public-eligibility.ts): 'payload' is the Manager identity's
 * catalogue rule, which the switched route keeps; whether both identities
 * should share one rule is still open.
 * This module reads no environment variable.
 */
export type MediaDeliverySettings = {
  readonly storefront: boolean
  readonly publicCatalogueEnabled: boolean
  readonly fixtureCatalogue: boolean
  readonly firstPhotoRule?: FirstPhotoRule
  /** The references the public catalogue accepts; the demonstration's (`DEMO-CMS-…`) unless a live storefront passes its own. */
  readonly references?: ReferenceRule
}

type CheckedSettings = Required<MediaDeliverySettings>

/** Reads each setting once and checks it is a boolean (or a known rule); what is checked is what is used. */
function settingsOf(operation: string, settings: MediaDeliverySettings): CheckedSettings {
  requireArgument(operation, typeof settings === 'object' && settings !== null)
  const { storefront, publicCatalogueEnabled, fixtureCatalogue, firstPhotoRule, references }: { storefront: unknown; publicCatalogueEnabled: unknown; fixtureCatalogue: unknown; firstPhotoRule?: unknown; references?: unknown } = settings
  requireArgument(operation, typeof storefront === 'boolean' && typeof publicCatalogueEnabled === 'boolean' && typeof fixtureCatalogue === 'boolean')
  requireArgument(operation, firstPhotoRule === undefined || isFirstPhotoRule(firstPhotoRule))
  requireArgument(operation, references === undefined || typeof references === 'function')
  return {
    storefront: storefront as boolean, publicCatalogueEnabled: publicCatalogueEnabled as boolean, fixtureCatalogue: fixtureCatalogue as boolean,
    firstPhotoRule: firstPhotoRule === undefined ? 'stored' : firstPhotoRule as FirstPhotoRule,
    references: references === undefined ? DEMONSTRATION_REFERENCES : references as ReferenceRule,
  }
}

/** $1 = media id. The four stored fields delivery needs; nothing else of the row. */
export const OWNER_PREVIEW_MEDIA_SQL = `SELECT m.filename AS filename,
  m.mime_type AS mime_type,
  m.prefix AS prefix,
  m._objectkey AS object_key
FROM public.jewelry_media m
WHERE m.id = $1`

/**
 * The owner preview's decision for one media id: any stored media row the
 * owner may read, subject to the stored-row checks. Absent for an id no row
 * can have and for a missing row. `thumbnail` (the request's `?size=thumb`)
 * is carried into the decision; nothing else depends on it.
 */
export async function readOwnerPreviewMediaNative(db: Queryable, principal: OwnerPrincipal, id: number, options?: { readonly thumbnail?: boolean }): Promise<MediaEligibility> {
  requireOwner(OWNER_PREVIEW_MEDIA_OPERATION, principal)
  const thumbnail = typeof options === 'object' && options !== null && options.thumbnail === true
  if (!isRowId(id)) return ABSENT
  const rows = await selectRows(db, OWNER_PREVIEW_MEDIA_OPERATION, OWNER_PREVIEW_MEDIA_SQL, [id])
  if (rows.length === 0) return ABSENT
  if (rows.length !== 1) throw unreadable(OWNER_PREVIEW_MEDIA_OPERATION)
  const row = rows[0]
  const filename = nullableText(row.filename), mimeType = nullableText(row.mime_type), prefix = nullableText(row.prefix), objectKey = nullableText(row.object_key)
  if (failed(filename) || failed(mimeType) || failed(prefix) || failed(objectKey)) throw unreadable(OWNER_PREVIEW_MEDIA_OPERATION)
  return deliverableMedia({ filename, mimeType, prefix, objectKey }, 'owner-preview', thumbnail)
}

/**
 * $1 = media id. Always one row: the store currency and the published
 * products whose own primary photo is that media (at most one: a media row has
 * one owner). A media row that is no such photo contributes nothing.
 */
export const PUBLIC_MEDIA_SQL = `SELECT ${STORE_CURRENCY_SQL} AS store_currency,
  (SELECT COALESCE(json_agg(${CANDIDATE_JSON} ORDER BY p.id), '[]'::pg_catalog.json)::pg_catalog.text
    ${CANDIDATE_FROM}
      AND p.primary_media_id = $1) AS candidates`

/**
 * The public decision for one media id: eligible exactly when the public
 * catalogue lists `/jewelry-media/<id>` (public-eligibility.ts, which also notes
 * how this stands outside the storefront identity), subject to the
 * stored-row checks. No statement when the id cannot exist, the catalogue is
 * closed or the fixture is the catalogue source.
 */
export async function readPublicMediaNative(db: Queryable, id: number, settings: MediaDeliverySettings): Promise<MediaEligibility> {
  const { publicCatalogueEnabled, fixtureCatalogue, firstPhotoRule, references } = settingsOf(PUBLIC_MEDIA_OPERATION, settings)
  if (!isRowId(id) || !publicCatalogueEnabled || fixtureCatalogue) return ABSENT
  const rows = await selectRows(db, PUBLIC_MEDIA_OPERATION, PUBLIC_MEDIA_SQL, [id])
  if (rows.length !== 1) throw unreadable(PUBLIC_MEDIA_OPERATION)
  const row = rows[0]
  // The catalogue refuses a store currency it does not know before it lists anything: the route answers 503.
  if (!isPublicCurrencyCode(row.store_currency)) throw unreadable(PUBLIC_MEDIA_OPERATION)
  const candidates = candidatesFromText(row.candidates)
  if (failed(candidates)) throw unreadable(PUBLIC_MEDIA_OPERATION)
  const listed = candidates.find((candidate) => candidate.primaryMedia === id && candidate.media.id === id && servesPublicly(candidate, firstPhotoRule, references))
  if (!listed) return ABSENT
  return deliverableMedia(listed.media, 'public')
}

/** What the caller knows about the owner: nothing, a principal, or a lazy provider of one (the session check). */
export type OwnerPrincipalSource =
  | OwnerPrincipal
  | null
  | undefined
  | (() => Promise<OwnerPrincipal | null | undefined> | OwnerPrincipal | null | undefined)

/**
 * The route's decision for a parsed request, in the route's order: an invalid
 * request is absent; the owner preview is absent in storefront identity
 * (before any principal is asked for: a provider is never called there) and
 * without an owner principal (null, undefined, or any value
 * `isOwnerPrincipal` refuses: the route's request without an owner session);
 * otherwise the mode's read. A provider is called at most once, only for an
 * owner preview outside storefront identity; if it throws, the throw
 * propagates (the route answers a failing session check 503). No statement
 * for the absent cases.
 */
export async function readMediaEligibilityNative(db: Queryable, request: MediaRequest, principal: OwnerPrincipalSource, settings: MediaDeliverySettings): Promise<MediaEligibility> {
  const checked = settingsOf(MEDIA_ELIGIBILITY_OPERATION, settings)
  requireArgument(MEDIA_ELIGIBILITY_OPERATION, typeof request === 'object' && request !== null)
  const { kind } = request
  if (kind === 'owner-preview') {
    const { id, thumbnail } = request
    if (checked.storefront) return ABSENT
    const resolved: unknown = typeof principal === 'function' ? await principal() : principal
    if (!isOwnerPrincipal(resolved)) return ABSENT
    return readOwnerPreviewMediaNative(db, resolved, id, { thumbnail: thumbnail === true })
  }
  if (kind === 'public') return readPublicMediaNative(db, request.id, checked)
  return ABSENT
}
