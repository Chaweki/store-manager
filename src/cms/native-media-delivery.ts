import { randomUUID } from 'node:crypto'

import { ownerPrincipalFrom, type OwnerPrincipal } from '../server/auth/owner-principal'
import type { Queryable } from '../server/db/queryable'
import { withTransaction } from '../server/db/transaction'
import { parseMediaRequest, type MediaEligibility, type MediaRequest } from '../server/modules/jewelry-media/delivery-rules'
import { readMediaEligibilityNative, type MediaDeliverySettings } from '../server/modules/jewelry-media/eligibility'
import { createLocalMediaObjectStore } from '../server/modules/jewelry-media/local-object-store'
import { OBJECT_FAILED, type MediaObjectResult, type MediaObjectStore } from '../server/modules/jewelry-media/object-store'
import { deliverMedia, PRIVATE_MEDIA_HEADERS } from '../server/modules/jewelry-media/response'
import { photoThumbnail } from './image-validation'
import { localMediaDirectory, mediaStorage } from './media-storage'
import { nativeOwnerUser, type OwnerUser } from './native-auth'
// Already loaded through ./session (its static import); named here for the owner preview's transaction.
import { managerDatabase } from './native-database'
import { databaseAuthority } from './runtime-boundary'
import { ownerPreviewSession, sessionCookieToken } from './session'
import { isLiveReference, storeMode } from './store-mode'

// `/jewelry-media/<id>` (owner preview and public delivery of
// jewelry photos) runs on the native media modules
// (src/server/modules/jewelry-media): no Payload Local API read, no
// `loadCatalog`, no `findByID`.
//
// - Request: `parseMediaRequest` (the route's id rule, `?preview=1`,
//   `?size=thumb`).
// - Owner: the native session (src/cms/native-auth.ts; `ownerPreviewSession`, one
//   database check of the `users_sessions` row and the active owner on every
//   request), turned into an `OwnerPrincipal`; asked only for an owner preview
//   outside storefront identity. A signed-out or deactivated owner is refused
//   on the next request.
// - Decision: `readMediaEligibilityNative`, one statement per request, nothing
//   cached: hiding a product stops its photo being public on the next request.
// - Connection: the Manager's native database in the Manager and legacy
//   identities (`managerDatabase`: the login the route already used, now with
//   the native identity policy and no Payload instance; where the Manager has
//   no database, a request that needs a statement fails closed with the
//   logged 503); the existing read-only
//   storefront pool in storefront identity (as the route's `readPublicMedia`
//   did). Opened only when a statement is sent. No new credential, role,
//   variable or grant.
// - Bytes: the native media modules' local store (`mediaStorage()` accepts local mode only); the owner
//   thumbnail through `photoThumbnail` (sharp stays in src/cms).
// - Answer: `deliverMedia`: `private, no-store, max-age=0`, `noindex`,
//   `nosniff` on every answer, as before; 200, 404 or 503 with an empty body.
// - Log: one fixed line with a random correlation id when the decision fails
//   (session, database), as the route logged; nothing for storage failures,
//   as before; never an error, path, value or SQL.
//
// Behaviour kept from the Payload route where the native media modules record
// a difference from it:
// - a missing local file stays a 503;
// - an owner preview of an id above the 32-bit key range stays a logged 503
//   for a signed-in owner (404 without a session, as before);
// - the Manager identity keeps Payload's first-photo rule
//   (`firstPhotoRule: 'payload'`); the storefront identity keeps its reader's.
//
// On the V3 Manager (the session-guarded provider, pool.ts `sessionGuard`), an
// owner preview whose request carries a session cookie sends its three reads
// in ONE guarded read transaction (`withTransaction`, READ COMMITTED READ ONLY;
// the lease adds the session guard's prologue to its BEGIN): the session check
// (`AUTHENTICATE_SQL`, its expiry on `clock_timestamp()`), the profile and the
// media row, unchanged and in the same order, then COMMIT. That is 5 round trips
// instead of 9 (each `query()` is BEGIN with the guard, the statement, COMMIT).
// - per request: a new transaction for every request, nothing kept between
//   requests or connections; the transaction sets nothing and ends before the
//   answer is built;
// - authorization first: Storage is read only after the decision is eligible
//   and its transaction has committed (`deliverMedia` reads Storage after
//   `decide`); the connection is released before any Storage request;
// - the same answers: a refused session or a missing row sends no further
//   statement and is the same 404; a failure anywhere rolls back, releases (or
//   discards) the connection and is the same logged 503;
// - unchanged elsewhere: no cookie (no statement, as before), public delivery,
//   the storefront identity and every V2 or local-development provider keep `query()`.

/** The highest id a `serial` key holds; the Payload route's lookup failed above it. */
const MAX_MEDIA_KEY = 2_147_483_647

/** The one diagnostic of a failed request: a fixed event and a random correlation id. Reporting never throws. */
export function reportPrivateMediaFailure(): void {
  try { console.error('Private media request failed', randomUUID()) } catch { /* reporting is best effort */ }
}

/** The empty private 503 of a request that failed outside `deliverMedia`; reported once. */
export function privateMediaFailure(): Response {
  reportPrivateMediaFailure()
  return new Response(null, { status: 503, headers: PRIVATE_MEDIA_HEADERS })
}

function settingsFromEnvironment(): MediaDeliverySettings {
  const storefront = process.env.DJS_RUNTIME_IDENTITY === 'storefront'
  return {
    storefront,
    publicCatalogueEnabled: process.env.DJS_PUBLIC_CATALOG_ENABLED === 'true',
    fixtureCatalogue: process.env.DJS_CATALOG_SOURCE === 'fixture',
    // Each identity keeps its catalogue's first-photo rule (a kept difference; see the header).
    firstPhotoRule: storefront ? 'stored' : 'payload',
    // A live storefront's catalogue lists pieces with a live reference only (src/cms/catalog.ts); its photos follow the
    // same rule, so a listed piece's photo is served and a demonstration piece's is not. Elsewhere, the demonstration's rule.
    ...(storefront && storeMode() === 'live' ? { references: isLiveReference } : {}),
  }
}

async function managerPool(): Promise<Queryable> {
  return (await import('./native-database')).managerDatabase()
}

/** The connection of this request's decision, resolved only when a statement is sent (an absent request sends none). */
function deliveryDatabase(storefront: boolean): Queryable {
  return {
    async query(text, values) {
      // The storefront's statement goes through storefrontQueryable (its public views under V3).
      const db: Queryable = storefront ? (await import('./storefront-reader')).storefrontQueryable() : await managerPool()
      return db.query(text, values)
    },
  }
}

/** The owner principal of a session check's user, or null; an owner preview of an id above the key range throws. */
function previewPrincipal(request: MediaRequest, user: OwnerUser | null): OwnerPrincipal | null {
  const principal = user ? ownerPrincipalFrom(user) : null
  // A kept difference: Payload's lookup of such an id failed in PostgreSQL, a logged 503.
  if (principal && request.kind === 'owner-preview' && request.id > MAX_MEDIA_KEY) throw new Error('Media id outside the key range')
  return principal
}

/** The owner principal of this request's native session, or null. A session check that cannot answer throws. */
async function ownerPrincipalOf(request: MediaRequest): Promise<OwnerPrincipal | null> {
  const session = await ownerPreviewSession()
  return previewPrincipal(request, session ? session.user : null)
}

/** The operation named by the owner preview's read transaction (its errors are sanitized under it). */
export const OWNER_PREVIEW_DECISION_OPERATION = 'media.owner-preview-decision'

/**
 * The same session check as `ownerPrincipalOf`, on the transaction's handle: the same nulls, and the same
 * generic error when it cannot answer (`ownerPreviewSession`'s).
 */
async function ownerPrincipalIn(transaction: Queryable, request: MediaRequest, token: string): Promise<OwnerPrincipal | null> {
  let user: OwnerUser | null
  try {
    user = await nativeOwnerUser(transaction, token)
  } catch {
    throw new Error('Preview session unavailable')
  }
  return previewPrincipal(request, user)
}

/**
 * This request's decision. A V3 Manager owner preview with a session cookie decides in one guarded read
 * transaction (see the header); every other request as before, each statement through `query()`.
 */
async function decideDelivery(request: MediaRequest, settings: MediaDeliverySettings): Promise<MediaEligibility> {
  if (request.kind === 'owner-preview' && !settings.storefront && databaseAuthority() === 'v3') {
    const token = await sessionCookieToken()
    if (token) {
      const provider = await managerDatabase()
      return withTransaction(provider, OWNER_PREVIEW_DECISION_OPERATION,
        (transaction) => readMediaEligibilityNative(transaction, request, () => ownerPrincipalIn(transaction, request, token), settings),
        { readOnly: true })
    }
  }
  return readMediaEligibilityNative(deliveryDatabase(settings.storefront), request, () => ownerPrincipalOf(request), settings)
}

/** The configured store (`mediaStorage()`, read per request as `readMediaObject` did); throws on a refused configuration. */
function configuredStore(): { readonly store: MediaObjectStore; readonly local: boolean } {
  mediaStorage()
  return { store: createLocalMediaObjectStore({ root: localMediaDirectory() }), local: true }
}

/** Reads through the configured store, built only for an eligible decision. Never throws; a refused configuration is a failure (503). */
function deliveryStore(): MediaObjectStore {
  return {
    async read(filename): Promise<MediaObjectResult> {
      let configured: ReturnType<typeof configuredStore>
      try { configured = configuredStore() } catch { return OBJECT_FAILED }
      const result = await configured.store.read(filename)
      // A kept difference: the Payload route answered a missing local file 503 (a Node error is named 'Error').
      return configured.local && result.kind === 'missing' ? OBJECT_FAILED : result
    },
  }
}

/** One request to `/jewelry-media/<rawId>`. Never throws: every failure is an empty private 503. */
export async function deliverJewelryMedia(rawId: string, query: URLSearchParams): Promise<Response> {
  const request = parseMediaRequest(rawId, { preview: query.get('preview'), size: query.get('size') })
  const settings = settingsFromEnvironment()
  const answer = await deliverMedia({
    decide: async () => {
      try {
        return await decideDelivery(request, settings)
      } catch (error) {
        reportPrivateMediaFailure()
        throw error
      }
    },
    store: deliveryStore(),
    // Applied only to an owner preview that asked for `?size=thumb`; visitors always receive the original.
    thumbnail: async (bytes) => new Uint8Array(await photoThumbnail(bytes)),
  })
  return new Response(answer.body, { status: answer.status, headers: answer.headers })
}
