// The native photo upload's record and stored object, without Payload.
//
// The successor of POST /manager/api/photos's
// `payload.create({ collection: 'jewelry-media', data: {}, file, overrideAccess: false, user })`
// (Payload 3.90.2), whose Payload path is retired. Wired only through
// src/cms/native-photo-upload.ts, which validates and sanitizes the file as the
// Media hooks did, and computes the stored bytes and values as Payload's
// upload pipeline does for this collection (`generateFileData`).
//
// One READ COMMITTED transaction (`withTransaction`), in this order:
// 1. which path the database offers (schema-qualified `to_regprocedure`; no
//    configuration chooses): the reviewed definer `djs_media_create`
//    (database/v3/profile/09-050-media-create.sql) where it is installed,
//    the only path, which needs the session id; elsewhere (a database where the
//    Manager's role owns the tables) the same INSERT directly, after the
//    principal check;
// 2. lock waits capped at 5 s, unless the session's cap is stricter;
// 3. the file name, as Payload's `getSafeFileName` chooses it: the uploaded
//    name, then Payload's numeric suffix (`incrementName`: name-1.jpg,
//    name-2.jpg, …) while a photo row has the name or storage holds an object
//    under it. Each candidate is first reserved for this transaction
//    (`pg_try_advisory_xact_lock(210, hashtext(name))`, never waiting: a name
//    another upload holds is skipped like a taken one). The reservation lasts
//    until the transaction ends, so no two native uploads store or record one
//    name at once (Payload's local path could overwrite another upload's file);
// 4. the object is stored (storage port, below);
// 5. the row: the definer (which takes the same reservation again, never
//    waiting, then the owner and live session rows FOR SHARE) or the direct
//    INSERT, both ON CONFLICT (filename) DO NOTHING.
//
// Failure between the stored object and the row:
// - the object could not be stored: anything partly stored under the name is
//   removed, still under the reservation; nothing is recorded;
// - the row was refused or failed (a signed-out session, a lock wait past the
//   cap, a name recorded meanwhile by a writer outside this protocol): the
//   object is removed before the transaction ends, still under the reservation
//   (no other native upload can be storing or recording that name, and none
//   recorded it: the check ran under the reservation). A removal that fails
//   leaves the object as an unrecorded file in `findOrphans`' report.
//   Correction (verified on PostgreSQL 16.15 and 17.12):
//   a refusal raised by a statement (the definer's refusals, a lock wait past
//   the cap, any SQL error) aborts the transaction, and PostgreSQL releases an
//   aborted transaction's locks at once, before the ROLLBACK; for those, the
//   reservation has already ended when the removal runs. Another upload that
//   reserves the name meanwhile still finds the object in storage and moves to
//   the next name (`chooseName`), so nothing of its own is overwritten or
//   removed. A refusal without a SQL error (no row returned, an unreadable
//   answer) and a failed store keep the reservation until the removal;
// - the COMMIT failed or its outcome is unknown: nothing is removed. Once the
//   transaction has ended the reservation is gone, so another upload may
//   already own the name, and the row may even exist. A rolled-back record
//   leaves an unrecorded file in the orphan report (no file is ever removed
//   automatically after the fact).
//
// Differences from Payload, each stricter:
// - the storage order: Payload's local storage wrote the file before the
//   insert; here the object is stored after the reservation and before the
//   row;
// - a name the stored-file rules refuse is refused (Payload stored a reserved
//   Windows device name as '.jpg', which no route serves).
//
// Errors are NativeOperationError values with a fixed message and a declared
// reason: never a driver message, SQL, a file name or a storage key.

import { AUTHORITY_RATE_WINDOW_SECONDS, holdOwnerSession, isAuthorityFenced, isAuthorityRateLimited, isAuthorityRefused } from '../../auth/authority-hold'
import type { OwnerPrincipal } from '../../auth/owner-principal'
import { SESSION_ID_PATTERN } from '../../auth/session-token'
import type { ConnectionProvider } from '../../db/connection'
import type { Queryable } from '../../db/queryable'
import { withTransaction } from '../../db/transaction'
import { NativeOperationError, nativeReasons, sqlStateOf } from '../../security/native-error'
import { isRowId, LOCK_TIMEOUT_SQL, LOCK_TIMEOUT_STRICTER_SQL, one, requireOwner, run } from '../catalog-writes/shared'
import { isMediaContentType, isSafeMediaFilename, type MediaContentType } from './delivery-rules'

export const PHOTO_CREATE_OPERATION = 'media.create'

export const PHOTO_CREATE_REASONS = nativeReasons('photo-input-invalid', 'photo-name-unavailable', 'photo-storage-unavailable', 'photo-name-taken', 'photo-busy', 'photo-rate-limited')
const R = PHOTO_CREATE_REASONS

/** When an upload refused with 'photo-rate-limited' fits again, in seconds: the V3 hold's window. */
export const PHOTO_RATE_LIMIT_RETRY_SECONDS = AUTHORITY_RATE_WINDOW_SECONDS

/** The reviewed definer's refusals (050-media-create.sql): fixed SQLSTATEs, no values. */
export const PHOTO_CREATE_DEFINER_STATES = Object.freeze({ invalid: 'DM001', authority: 'DM002', nameTaken: 'DM006' })

/** The advisory key class of a file name's reservation (two-key form: no overlap with 207209 or the editor's 209). */
export const PHOTO_NAME_LOCK_CLASS = 210

/** Payload's dedupe loop has no bound; this one gives up after this many candidates. */
export const MAX_NAME_CANDIDATES = 100

/** The stored-bytes cap of src/cms/image-validation.ts (`MAX_STORED_BYTES`). */
export const MAX_STORED_PHOTO_BYTES = 4_400_000
export const MIN_PHOTO_SIDE = 400
export const MAX_PHOTO_SIDE = 8000
/** Payload's `defaultMaxTextLength` for a text field (the descriptions). */
export const MAX_DESCRIPTION_LENGTH = 40_000
/** A stored name, suffix included; Payload's `sanitize-filename` caps names at 255 bytes. */
export const MAX_STORED_NAME_LENGTH = 255

const EXTENSIONS: Readonly<Record<MediaContentType, RegExp>> = Object.freeze({ 'image/jpeg': /\.jpe?g$/i, 'image/png': /\.png$/i, 'image/webp': /\.webp$/i })
/** The names Windows maps to a device (sanitize-filename's `windowsReservedRe`), whatever follows the first dot. */
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/i

export type NativePhotoRecord = {
  /** The first name to try: Payload's `getSanitizedUploadFilename` of the upload. */
  readonly filename: string
  readonly mimeType: MediaContentType
  /** The stored object's size in bytes. */
  readonly filesize: number
  readonly width: number
  readonly height: number
  readonly altFr: string | null
  readonly altAr: string | null
}

/**
 * Object storage as this operation uses it. The caller binds the bytes and
 * their type to `store`. Every method may throw; this module never reads its
 * error.
 */
export interface PhotoObjectStorage {
  /** True when storage holds an object under this name, false when it answers that it does not. */
  exists(filename: string): Promise<boolean>
  /** Stores the upload's bytes under this name. */
  store(filename: string): Promise<void>
  /** Removes the object; one already gone is success. */
  remove(filename: string): Promise<void>
}

export type PhotoCreated = { readonly id: number; readonly filename: string }

export const PHOTO_CREATE_SQL = Object.freeze({
  definerInstalled: "SELECT pg_catalog.to_regprocedure('public.djs_media_create(integer,pg_catalog.text,pg_catalog.text,pg_catalog.text,integer,integer,integer,pg_catalog.text,pg_catalog.text)') IS NOT NULL AS installed",
  reserveName: `SELECT pg_catalog.pg_try_advisory_xact_lock(${PHOTO_NAME_LOCK_CLASS}, pg_catalog.hashtext($1::text)) AS reserved`,
  nameRecorded: 'SELECT EXISTS (SELECT 1 FROM public.jewelry_media WHERE filename = $1::text) AS recorded',
  byDefiner: 'SELECT public.djs_media_create($1::integer, $2::text, $3::text, $4::text, $5::integer, $6::integer, $7::integer, $8::text, $9::text) AS id',
  // The definer's row, for a database without it ($1 name, $2 type, $3 size, $4 width, $5 height, $6 French, $7 Arabic).
  insert: `INSERT INTO public.jewelry_media (alt_fr, alt_ar, updated_at, created_at, url, filename, mime_type, filesize, width, height, focal_x, focal_y, prefix)
SELECT $6::text, $7::text, t.now, t.now, '/api/jewelry-media/file/' || $1::text, $1::text, $2::text, $3::integer, $4::integer, $5::integer, 50, 50, ''
FROM (SELECT date_trunc('milliseconds', clock_timestamp()) AS now) AS t
ON CONFLICT (filename) DO NOTHING RETURNING id`,
})
const S = PHOTO_CREATE_SQL

/** A name this operation may store and record: the delivery route's rule, the type's extension, no device name, at most 255 characters. */
export function isStorablePhotoName(name: unknown, mimeType: MediaContentType): name is string {
  return typeof name === 'string' && name.length <= MAX_STORED_NAME_LENGTH && isSafeMediaFilename(name) && EXTENSIONS[mimeType].test(name)
    && !WINDOWS_DEVICE.test(name)
}

/** Payload 3.90.2's `incrementName` (uploads/getSafeFilename.js), for names that are already sanitized: name.jpg → name-1.jpg → name-2.jpg. */
export function incrementPhotoName(name: string): string {
  const extension = name.split('.').pop()
  const base = name.substring(0, name.lastIndexOf('.')) || name
  const found = /(.*)-(\d+)$/.exec(base)
  return found === null ? `${base}-1.${extension}` : `${found[1]}-${Number(found[2]) + 1}.${extension}`
}

const isSide = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= MIN_PHOTO_SIDE && (value as number) <= MAX_PHOTO_SIDE
const isDescription = (value: unknown) => value === null || (typeof value === 'string' && value.length <= MAX_DESCRIPTION_LENGTH)

function checkRecord(operation: string, record: NativePhotoRecord): void {
  const valid = typeof record === 'object' && record !== null && isMediaContentType(record.mimeType) && isStorablePhotoName(record.filename, record.mimeType)
    && Number.isSafeInteger(record.filesize) && record.filesize >= 1 && record.filesize <= MAX_STORED_PHOTO_BYTES
    && isSide(record.width) && isSide(record.height) && isDescription(record.altFr) && isDescription(record.altAr)
  if (!valid) throw new NativeOperationError(operation, 'invalid', null, R['photo-input-invalid'])
}

const storageUnavailable = (operation: string) => new NativeOperationError(operation, 'unavailable', null, R['photo-storage-unavailable'])

/** The first candidate that this transaction reserved, no row records and storage does not hold. */
async function chooseName(tx: Queryable, operation: string, record: NativePhotoRecord, storage: PhotoObjectStorage): Promise<string> {
  let candidate = record.filename
  for (let attempt = 0; attempt < MAX_NAME_CANDIDATES; attempt += 1, candidate = incrementPhotoName(candidate)) {
    if (!isStorablePhotoName(candidate, record.mimeType)) break
    const { reserved } = await one(tx, operation, S.reserveName, [candidate])
    if (typeof reserved !== 'boolean') throw new NativeOperationError(operation, 'unreadable')
    if (!reserved) continue
    const { recorded } = await one(tx, operation, S.nameRecorded, [candidate])
    if (typeof recorded !== 'boolean') throw new NativeOperationError(operation, 'unreadable')
    if (recorded) continue
    let stored: boolean
    try {
      stored = await storage.exists(candidate)
    } catch {
      throw storageUnavailable(operation)
    }
    if (stored !== false) continue
    return candidate
  }
  throw new NativeOperationError(operation, 'unavailable', null, R['photo-name-unavailable'])
}

/** The row's failure as this module reports it; anything else propagates (rolled back, SQLSTATE only). */
function rowFailure(operation: string, error: unknown): unknown {
  if (error instanceof NativeOperationError) return error
  const state = sqlStateOf(error)
  const D = PHOTO_CREATE_DEFINER_STATES
  if (state === D.authority) return new NativeOperationError(operation, 'forbidden')
  if (state === D.nameTaken) return new NativeOperationError(operation, 'conflict', null, R['photo-name-taken'])
  if (state === D.invalid) return new NativeOperationError(operation, 'invalid', null, R['photo-input-invalid'])
  if (state === '55P03') return new NativeOperationError(operation, 'conflict', '55P03', R['photo-busy'])
  return error
}

async function insertRow(tx: Queryable, operation: string, principal: OwnerPrincipal, record: NativePhotoRecord, filename: string, definer: boolean, sessionId: string): Promise<number> {
  const rows = definer
    ? await run(tx, operation, S.byDefiner, [principal.userId, sessionId, filename, record.mimeType, record.filesize, record.width, record.height, record.altFr, record.altAr])
    : await run(tx, operation, S.insert, [filename, record.mimeType, record.filesize, record.width, record.height, record.altFr, record.altAr])
  if (rows.length === 0) throw new NativeOperationError(operation, 'conflict', null, R['photo-name-taken'])
  if (rows.length !== 1 || !isRowId(rows[0].id)) throw new NativeOperationError(operation, 'unreadable')
  return rows[0].id
}

/**
 * Where the reviewed definers are installed, the restore fence at the Manager's external generation, the owner and the
 * session are locked first (040's runtime authority hold), before any name is chosen or any object stored. A revoked
 * session is 'forbidden'; a closed fence or another generation 'unavailable' (503): nothing is written.
 * With the V3 profile, the V3 hold's 60/session or 300/owner limit per 60 s (DG008, AuthorityRateLimited) is kept
 * apart, as 'unavailable' with the reason 'photo-rate-limited', so the route answers it as product writes do (429).
 * Nothing is written either: the hold, its limits and its place before the name and the object are unchanged.
 */
async function holdAuthority(tx: Queryable, operation: string, principal: OwnerPrincipal, sessionId: string, generation: number | null | undefined): Promise<void> {
  try {
    await holdOwnerSession(tx, principal.userId, sessionId, generation)
  } catch (error) {
    if (isAuthorityRefused(error)) throw new NativeOperationError(operation, 'forbidden')
    // A kind of AuthorityFenced: tested first.
    if (isAuthorityRateLimited(error)) throw new NativeOperationError(operation, 'unavailable', error.code, R['photo-rate-limited'])
    if (isAuthorityFenced(error)) throw new NativeOperationError(operation, 'unavailable')
    throw error
  }
}

/**
 * Stores the upload's object and records its photo row, for an authenticated
 * active owner. Returns the row's id and the stored name. See the header for
 * what is left behind on each failure.
 */
export async function createPhotoNative(provider: ConnectionProvider, principal: OwnerPrincipal, record: NativePhotoRecord, options: { readonly sessionId?: string; readonly generation?: number | null; readonly storage: PhotoObjectStorage }): Promise<PhotoCreated> {
  const operation = PHOTO_CREATE_OPERATION
  requireOwner(operation, principal)
  checkRecord(operation, record)
  const { storage, sessionId } = options
  return withTransaction(provider, operation, async (tx) => {
    const { installed } = await one(tx, operation, S.definerInstalled)
    if (typeof installed !== 'boolean') throw new NativeOperationError(operation, 'unreadable')
    // The definer checks the session row; without the session's id there is nothing to check: refused, nothing stored.
    if (installed && (typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId))) throw new NativeOperationError(operation, 'forbidden')
    if (installed) await holdAuthority(tx, operation, principal, sessionId ?? '', options.generation)
    const { stricter } = await one(tx, operation, LOCK_TIMEOUT_STRICTER_SQL)
    if (typeof stricter !== 'boolean') throw new NativeOperationError(operation, 'unreadable')
    if (!stricter) await tx.query(LOCK_TIMEOUT_SQL)
    const filename = await chooseName(tx, operation, record, storage)
    // From here until the transaction ends, this upload alone may store or record `filename`. A failed store or a
    // refused row removes the object before the transaction ends (header).
    const discard = () => storage.remove(filename).catch(() => undefined)
    try {
      await storage.store(filename)
    } catch {
      await discard()
      throw storageUnavailable(operation)
    }
    let id: number
    try {
      id = await insertRow(tx, operation, principal, record, filename, installed, sessionId ?? '')
    } catch (error) {
      await discard()
      throw rowFailure(operation, error)
    }
    return { id, filename }
  })
}
