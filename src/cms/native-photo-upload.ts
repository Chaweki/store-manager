import sharp from 'sharp'

import { ownerPrincipalFrom } from '../server/auth/owner-principal'
import { createPhotoNative, isStorablePhotoName, MAX_STORED_PHOTO_BYTES, PHOTO_CREATE_REASONS, PHOTO_RATE_LIMIT_RETRY_SECONDS, type NativePhotoRecord } from '../server/modules/jewelry-media/photo-create'
import { isMediaContentType, type MediaContentType } from '../server/modules/jewelry-media/delivery-rules'
import { NativeOperationError, nativeReasons } from '../server/security/native-error'
import { sanitizeImage, validateImageUpload } from './image-validation'
import { mediaObjectExists, removeMediaObject, writeMediaObject } from './media-storage'
import type { ManagerDatabase } from './manager-database'
import type { OwnerUser } from './native-auth'
import { NATIVE_WRITES_UNAVAILABLE, nativeRuntimeWritesActive } from './native-runtime-writes'
import { OwnerFacingError, ownerFacingMessage } from './owner-facing-error'
import { rateLimitedAnswer } from './product-write-answers'
import { managerGeneration } from './runtime-generation'

// The Manager's photo upload, native.
//
// Every upload of the Manager comes through `createUploadedPhoto`: POST
// /manager/api/photos (the draft save's single-photo upload is retired:
// PUT /manager/api/products/:id refuses a file). Payload's create of
// `jewelry-media` was retired in the same change (Media.ts `create: () => false`),
// and the collection has since been removed.
//
// Node does what Payload's create did for this collection, in its order:
// 1. the Media hooks: `validateImageUpload` (type, size, name, pixels, a full
//    decode), then `sanitizeImage` (orientation applied, metadata dropped);
// 2. Payload's upload pipeline (`generateFileData`, 3.90.2) for this
//    collection's configuration (sharp, no image sizes, no resize or format
//    options, focal point on):
//    - JPEG and PNG: the sanitized bytes as they are; width and height from
//      sharp's metadata; the size is the byte count; the type and the
//      extension are the upload's;
//    - WebP (an "animated" type to Payload): sharp re-encodes the sanitized
//      bytes (`sharp(data, { animated: true }).rotate().toBuffer()`); width,
//      height and size are the re-encoded image's, the extension 'webp';
//    - the name: `getSanitizedUploadFilename(name, extension)`, which keeps a
//      validated name as it is (JPEG, PNG) or gives it the extension 'webp';
//      a reserved Windows device name is refused here (Payload stored it as
//      '.jpg');
// 3. the native module (src/server/modules/jewelry-media/photo-create.ts)
//    chooses the free name, stores the object (media-storage.ts) and records
//    the row, through the reviewed definer where it is installed.
//
// Active only in test mode, outside Vercel, on the marked disposable database
// (native-runtime-writes.ts); anywhere else a fixed 503, nothing validated,
// stored or recorded.
//
// Answers are today's texts: a rule failure is the rule's own message (400), a
// session the database no longer accepts is 'Sign in as the owner' (401), the
// V3 hold's rate limit is the product writes' 429 with a Retry-After (nothing
// was written), and everything else is the existing 500 text, which
// says the file may remain in storage without a record. Logs are static event names only.

export type UploadedPhoto = { readonly data: Buffer; readonly name: string; readonly mimetype: string; readonly size: number }
export type UploadedPhotoRecord = { readonly id: number; readonly filename: string; readonly width: number; readonly height: number }
export type PhotoDescriptions = { readonly altFr?: string | null; readonly altAr?: string | null }

const safeName = 'Use a safe image filename of at most 121 characters'
const invalidImage = 'Upload a valid JPEG, PNG or WebP image between 400 and 8000 pixels per side'
const tooLarge = 'Image is empty, incomplete or exceeds 4 MB'
/** The existing 500 text of POST /manager/api/photos. */
export const PHOTO_SAVE_FAILED = 'The photo could not be saved. It may remain in media storage without a record and needs manual review.'
const signIn = 'Sign in as the owner'
const INACTIVE = nativeReasons('native-writes-inactive')['native-writes-inactive']

/** sanitize-filename's `windowsReservedRe`, which Payload applies to the part before the extension. */
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/i

/** The bytes, type and values Payload's `generateFileData` gives a sanitized upload of this collection. */
export type StoredPhotoFile = { readonly bytes: Buffer; readonly record: Omit<NativePhotoRecord, 'altFr' | 'altAr'> }

/** Payload 3.90.2 `getSanitizedUploadFilename(name, extension)` for a name `validateImageUpload` accepted. */
export function payloadUploadFilename(name: string, extension: string): string {
  const base = name.substring(0, name.lastIndexOf('.')) || name
  if (WINDOWS_DEVICE.test(base)) throw new OwnerFacingError(safeName)
  return `${base}.${extension}`
}

/** Step 2 of the header, on the sanitized bytes. Throws only OwnerFacingError for a rule. */
export async function storedPhotoFile(sanitized: Buffer, mimetype: string, name: string): Promise<StoredPhotoFile> {
  if (!isMediaContentType(mimetype)) throw new OwnerFacingError(invalidImage)
  let bytes: Buffer
  let width: number | undefined
  let height: number | undefined
  let extension: string
  if (mimetype === 'image/webp') {
    const file = sharp(sanitized, { animated: true }).rotate()
    const metadata = await file.metadata()
    const output = await file.toBuffer({ resolveWithObject: true })
    bytes = output.data
    width = output.info.width
    height = metadata.pages ? output.info.height / metadata.pages : output.info.height
    extension = 'webp'
  } else {
    const metadata = await sharp(sanitized).metadata()
    bytes = sanitized
    width = metadata.width
    height = metadata.height
    extension = name.split('.').pop() ?? ''
  }
  if (bytes.length > MAX_STORED_PHOTO_BYTES) throw new OwnerFacingError(tooLarge)
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)) throw new OwnerFacingError(invalidImage)
  const filename = payloadUploadFilename(name, extension)
  const mimeType: MediaContentType = mimetype
  if (!isStorablePhotoName(filename, mimeType)) throw new OwnerFacingError(safeName)
  return { bytes, record: { filename, mimeType, filesize: bytes.length, width: width as number, height: height as number } }
}

/**
 * Validates, sanitizes, stores and records one upload for the signed-in owner.
 * Throws OwnerFacingError for a rule, NativeOperationError for the rest.
 */
export async function createUploadedPhoto(db: ManagerDatabase, user: OwnerUser, file: UploadedPhoto, descriptions: PhotoDescriptions = {}): Promise<UploadedPhotoRecord> {
  if (!await nativeRuntimeWritesActive()) throw new NativeOperationError('media.create', 'unavailable', null, INACTIVE)
  const principal = ownerPrincipalFrom(user)
  if (!principal) throw new NativeOperationError('media.create', 'forbidden')
  await validateImageUpload(file)
  const sanitized = await sanitizeImage(file.data)
  const { bytes, record } = await storedPhotoFile(sanitized, file.mimetype, file.name)
  const created = await createPhotoNative(db, principal, { ...record, altFr: descriptions.altFr ?? null, altAr: descriptions.altAr ?? null }, {
    sessionId: user._sid,
    // The restore fence's generation, the issuer's and the writer's file.
    generation: await managerGeneration(),
    storage: {
      exists: mediaObjectExists,
      store: (filename) => writeMediaObject(filename, bytes, record.mimeType),
      remove: async (filename) => {
        // 'deleted' or 'absent' leave nothing behind; a refusal (a disabled storage identity answers 403), an outage or a
        // time-out throws and is reported here, without the file name (the orphan report finds it).
        try {
          await removeMediaObject(filename)
        } catch (error) {
          console.error('Manager photo cleanup failed; storage may hold an unreferenced file')
          throw error
        }
      },
    },
  })
  return { id: created.id, filename: created.filename, width: record.width, height: record.height }
}

function json(body: object, status: number): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

/** POST /manager/api/photos's answer for a failed upload: today's texts and statuses. */
export function photoUploadFailure(error: unknown): Response {
  const rule = ownerFacingMessage(error)
  if (rule) return json({ error: rule }, 400)
  if (error instanceof NativeOperationError && error.category === 'forbidden') return json({ error: signIn }, 401)
  if (error instanceof NativeOperationError && error.reason === INACTIVE) return json({ error: NATIVE_WRITES_UNAVAILABLE }, 503)
  // The V3 hold's rate limit (DG008), taken before any name is chosen or object stored: nothing was written. The
  // product writes' answer (429, their text), with the hold's window as Retry-After.
  if (error instanceof NativeOperationError && error.reason === PHOTO_CREATE_REASONS['photo-rate-limited']) return rateLimitedAnswer(PHOTO_RATE_LIMIT_RETRY_SECONDS)
  console.error('Manager photo upload failed; storage may hold an unreferenced file')
  return json({ error: PHOTO_SAVE_FAILED }, 500)
}
