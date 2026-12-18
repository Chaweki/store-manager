// The answer of `/jewelry-media/<id>`, as data.
//
// `mediaResponse` is a pure function from the decision and the storage result
// to status, headers and body, exactly as the route answers
// (src/app/jewelry-media/[id]/route.ts, read-only reference):
// - every answer carries the same three private headers:
//   Cache-Control: private, no-store, max-age=0
//   X-Robots-Tag: noindex, nofollow
//   X-Content-Type-Options: nosniff
// - 200 adds Content-Type, only ever one of image/jpeg, image/png, image/webp,
//   and carries a copy of the bytes;
// - 404 (absent; stored file missing) and 503 (any failure) carry an empty
//   body and no other header. A private photo, an unknown id and an invalid id
//   therefore get the same 404, byte for byte.
// `deliverMedia` sequences one request the route's way: decide, then read
// storage only for an eligible decision, then answer. Any throw is a 503, as
// the route's catch-all; nothing is logged here (the route's one log line, a
// fixed event and a random correlation id, stays the caller's).
//
// The owner thumbnail (`?preview=1&size=thumb`) needs sharp, which the native
// tree does not import (it lives behind src/cms/image-validation.ts). The
// caller may inject the transformer; it is applied only to an owner-preview
// decision that carries `thumbnail: true` (the request asked for
// `?size=thumb`), and its result is answered as image/webp. Without a transformer
// the original is answered. A transformer failure is a 503, as in the route.
//
// One difference from the route, recorded in local-object-store.ts: a missing
// local file is `missing` here, so 404, where the route answers 503.

import { isMediaContentType, type MediaContentType, type MediaEligibility } from './delivery-rules'
import { OBJECT_FAILED, type MediaObjectResult, type MediaObjectStore } from './object-store'

export const PRIVATE_MEDIA_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'Cache-Control': 'private, no-store, max-age=0',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
})

export type MediaResponse = {
  readonly status: 200 | 404 | 503
  readonly headers: Readonly<Record<string, string>>
  /** The bytes of a 200; null (an empty body) for every other status. */
  readonly body: Uint8Array<ArrayBuffer> | null
}

/** The decision of a request, or the failure of deciding it. */
export type MediaDecision = MediaEligibility | { readonly kind: 'failed' }

export const DECISION_FAILED: MediaDecision = Object.freeze({ kind: 'failed' })

const answer = (status: 404 | 503): MediaResponse => Object.freeze({ status, headers: Object.freeze({ ...PRIVATE_MEDIA_HEADERS }), body: null })

/**
 * The route's answer for a decision and, for an eligible decision, the result
 * of reading storage. Fails closed: an unknown decision or result, an
 * eligible decision without a storage result, or a non-whitelisted content
 * type never produces a 200.
 */
export function mediaResponse(decision: MediaDecision, object: MediaObjectResult | null): MediaResponse {
  const kind = typeof decision === 'object' && decision !== null ? decision.kind : undefined
  if (kind === 'absent') return answer(404)
  if (kind !== 'eligible') return answer(503)
  const { contentType } = decision as Extract<MediaEligibility, { kind: 'eligible' }>
  if (!isMediaContentType(contentType)) return answer(404)
  const result = typeof object === 'object' && object !== null ? object.kind : undefined
  if (result === 'missing') return answer(404)
  if (result !== 'found') return answer(503)
  const { bytes } = object as Extract<MediaObjectResult, { kind: 'found' }>
  if (!(bytes instanceof Uint8Array)) return answer(503)
  return Object.freeze({ status: 200, headers: Object.freeze({ ...PRIVATE_MEDIA_HEADERS, 'Content-Type': contentType }), body: new Uint8Array(bytes) })
}

export type MediaDelivery = {
  /** Decides the request (eligibility.ts, with the caller's principal and settings). A throw is a 503. */
  readonly decide: () => Promise<MediaEligibility>
  readonly store: MediaObjectStore
  /** The owner thumbnail transformer. Applied only to a decision with `thumbnail: true`; it may be passed on every request. */
  readonly thumbnail?: ((bytes: Uint8Array) => Promise<Uint8Array>) | null
}

const THUMBNAIL_TYPE: MediaContentType = 'image/webp'

/** One request, the route's way: storage is read only for an eligible decision. Never throws. */
export async function deliverMedia(delivery: MediaDelivery): Promise<MediaResponse> {
  let decision: MediaEligibility
  try {
    decision = await delivery.decide()
  } catch {
    return mediaResponse(DECISION_FAILED, null)
  }
  if (typeof decision !== 'object' || decision === null || decision.kind !== 'eligible' || !isMediaContentType(decision.contentType)) return mediaResponse(decision, null)
  let object: MediaObjectResult
  try {
    object = await delivery.store.read(decision.filename)
  } catch {
    object = OBJECT_FAILED
  }
  const thumbnail = delivery.thumbnail
  // Only an owner preview that asked for `?size=thumb` (the decision carries it); never visitors, never a plain preview.
  if (decision.mode === 'owner-preview' && decision.thumbnail === true && typeof thumbnail === 'function' && typeof object === 'object' && object !== null && object.kind === 'found') {
    try {
      const small = await thumbnail(object.bytes)
      return mediaResponse({ ...decision, contentType: THUMBNAIL_TYPE }, { kind: 'found', bytes: small })
    } catch {
      return mediaResponse(DECISION_FAILED, null)
    }
  }
  return mediaResponse(decision, object)
}
