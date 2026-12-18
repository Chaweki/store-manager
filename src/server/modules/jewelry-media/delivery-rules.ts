// The request and stored-file rules of `/jewelry-media/<id>`, as pure functions.
//
// Ported from src/app/jewelry-media/[id]/route.ts (read-only reference; not
// imported). Since the switch to native delivery the route uses it
// (src/cms/native-media-delivery.ts).
//
// What the route does today, and where each step lives natively:
// 1. id: `Number(rawId)` must be a safe integer above zero, otherwise 404.
//    `parseMediaRequest` applies exactly that expression, so every spelling the
//    route accepts is accepted here too (' 7', '+7', '7.0', '0x7', '7e0' all
//    name media 7). Ids above the 32-bit key range cannot exist; the reads in
//    eligibility.ts answer them "absent" without a statement (see there);
// 2. mode: `?preview=1` (exactly '1') is the owner preview, anything else the
//    public read; `?size=thumb` (exactly) asks for the owner-only thumbnail;
// 3. the stored row must have a file name matching
//    /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/ without '..', an empty (falsy) `prefix`
//    and `_objectKey`, and a MIME type in the whitelist
//    image/jpeg, image/png, image/webp; otherwise 404. `deliverableMedia`
//    applies the same tests, in the same order, before any storage call.
//    The Content-Type of a 200 is only ever one of the whitelist.

/** What the request asks for. `invalid` answers 404 without any read. */
export type MediaRequest =
  | { readonly kind: 'invalid' }
  | { readonly kind: 'public'; readonly id: number }
  | { readonly kind: 'owner-preview'; readonly id: number; readonly thumbnail: boolean }

const INVALID_REQUEST: MediaRequest = Object.freeze({ kind: 'invalid' })

/**
 * The route's request parsing. `rawId` is the decoded path segment; `preview`
 * and `size` are the query values (`URLSearchParams.get`, so null when absent).
 */
export function parseMediaRequest(rawId: unknown, query: { readonly preview: string | null; readonly size: string | null }): MediaRequest {
  if (typeof rawId !== 'string') return INVALID_REQUEST
  const id = Number(rawId)
  if (!Number.isSafeInteger(id) || id <= 0) return INVALID_REQUEST
  if (query.preview === '1') return Object.freeze({ kind: 'owner-preview', id, thumbnail: query.size === 'thumb' })
  return Object.freeze({ kind: 'public', id })
}

export const MEDIA_CONTENT_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp'] as const)
export type MediaContentType = (typeof MEDIA_CONTENT_TYPES)[number]

export function isMediaContentType(value: unknown): value is MediaContentType {
  return typeof value === 'string' && (MEDIA_CONTENT_TYPES as readonly string[]).includes(value)
}

declare const mediaFilenameBrand: unique symbol
/** A stored file name that passed `isSafeMediaFilename`: the only input an object store accepts. */
export type MediaFilename = string & { readonly [mediaFilenameBrand]: true }

const ROUTE_FILENAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/

/**
 * The route's file-name rule: a plain name, no folder, no traversal. The
 * character class already excludes '/', '\\', ':', NUL, spaces and every
 * non-ASCII character, so no separator, drive, stream or absolute form passes.
 */
export function isSafeMediaFilename(value: unknown): value is MediaFilename {
  return typeof value === 'string' && ROUTE_FILENAME.test(value) && !value.includes('..')
}

/** The decision for one request, before any storage call. */
export type MediaEligibility =
  | { readonly kind: 'absent' }
  | {
    readonly kind: 'eligible'
    readonly mode: 'owner-preview' | 'public'
    readonly filename: MediaFilename
    readonly contentType: MediaContentType
    /** True only for an owner preview that asked for `?size=thumb`; the only decision a thumbnail transformer may apply to. */
    readonly thumbnail: boolean
  }

export const ABSENT: MediaEligibility = Object.freeze({ kind: 'absent' })

/** The four stored fields the delivery reads. Values are as stored (text or null). */
export type StoredDeliveryFields = {
  readonly filename: string | null
  readonly mimeType: string | null
  readonly prefix: string | null
  readonly objectKey: string | null
}

/**
 * The route's checks of the stored row, in its order: file name, then
 * `prefix` and `_objectKey` (any non-empty value refuses), then MIME type.
 * Every refusal is `absent`, so an unsafe row is indistinguishable from a
 * missing one. `thumbnail` is kept only for the owner preview: visitors
 * always receive the original.
 */
export function deliverableMedia(fields: StoredDeliveryFields, mode: 'owner-preview' | 'public', thumbnail = false): MediaEligibility {
  const { filename, mimeType, prefix, objectKey } = fields
  if (!filename || !isSafeMediaFilename(filename) || prefix || objectKey) return ABSENT
  if (!isMediaContentType(mimeType)) return ABSENT
  return Object.freeze({ kind: 'eligible', mode, filename, contentType: mimeType, thumbnail: mode === 'owner-preview' && thumbnail === true })
}
