// Native owner read of one media record, without Payload.
//
// Equals, field by field, the depth-0 owner read
//   payload.findByID({ collection: 'jewelry-media', id, depth: 0, overrideAccess: false, user, disableErrors: true })
// for every stored field.
//
// `readOwnerMediaRecordsNative` reads the same record for several ids in one
// statement: the media documents Payload populates (its dataloader batches one
// `find` per collection, `where: { id: { in: ids } }`) when the Manager reads a
// product at depth 1 or more, of which the Manager uses `filename`, `width` and
// `height`. It serves them through src/cms/native-reads.ts. An id without a row
// is absent from the result, where Payload leaves the bare id in the document.
//
// Behaviour preserved from the Payload read:
// - owner only (the collection's read access is `isOwner`);
// - every stored column, under Payload's field names; `ownerProduct` is an id
//   (depth 0); numeric columns are `Number(text)`, as Payload's adapter gives
//   them; timestamps are UTC ISO text with milliseconds;
// - an unknown id gives null, as `disableErrors: true` does.
//
// Differences:
// - Payload adds two computed fields, `url` and `thumbnailURL`, which are links
//   to its own file endpoint (`/api/jewelry-media/file/<filename>`, retired with
//   the admin). They are not stored columns and are not produced here;
//   the designed delivery route is `/jewelry-media/<id>`;
// - an id that no `serial` key can hold (not an integer from 1 to 2147483647)
//   gives null without a statement, the typed "absent" answer of this folder;
// - one statement; failures are NativeOperationError values with a fixed message.

import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { NativeOperationError } from '../../security/native-error'
import { failed, isRowId, isoUtc, nullableId, nullableText, payloadNumber, requireOwner, selectRows, timestamp, unreadable, type Failure } from './shared'

export const OWNER_MEDIA_RECORD_OPERATION = 'media.owner-record'

/** The stored fields of one media row, under Payload's names. */
export type OwnerMediaRecord = {
  id: number
  altFr: string | null
  altAr: string | null
  ownerProduct: number | null
  prefix: string | null
  _objectKey: string | null
  updatedAt: string
  createdAt: string
  filename: string | null
  mimeType: string | null
  filesize: number | null
  width: number | null
  height: number | null
  focalX: number | null
  focalY: number | null
}

/** Every stored column but `url` and `thumbnail_u_r_l` (see the header). A constant: it contains no input. */
const OWNER_MEDIA_COLUMNS = `m.id AS id,
  m.alt_fr AS alt_fr,
  m.alt_ar AS alt_ar,
  m.owner_product_id AS owner_product_id,
  m.prefix AS prefix,
  m._objectkey AS object_key,
  ${isoUtc('m.updated_at')} AS updated_at,
  ${isoUtc('m.created_at')} AS created_at,
  m.filename AS filename,
  m.mime_type AS mime_type,
  m.filesize::text AS filesize,
  m.width::text AS width,
  m.height::text AS height,
  m.focal_x::text AS focal_x,
  m.focal_y::text AS focal_y`

/** $1 = media id. */
export const OWNER_MEDIA_RECORD_SQL = `SELECT ${OWNER_MEDIA_COLUMNS}
FROM public.jewelry_media m
WHERE m.id = $1`

export const OWNER_MEDIA_RECORDS_OPERATION = 'media.owner-records'

/** $1 = the media ids, distinct and ascending, as an integer array. */
export const OWNER_MEDIA_RECORDS_SQL = `SELECT ${OWNER_MEDIA_COLUMNS}
FROM public.jewelry_media m
WHERE m.id = ANY($1::integer[])
ORDER BY m.id`

function recordFromRow(row: Readonly<Record<string, unknown>>): OwnerMediaRecord | null {
  const fields = {
    id: nullableId(row.id),
    altFr: nullableText(row.alt_fr),
    altAr: nullableText(row.alt_ar),
    ownerProduct: nullableId(row.owner_product_id),
    prefix: nullableText(row.prefix),
    _objectKey: nullableText(row.object_key),
    updatedAt: timestamp(row.updated_at),
    createdAt: timestamp(row.created_at),
    filename: nullableText(row.filename),
    mimeType: nullableText(row.mime_type),
    filesize: payloadNumber(row.filesize),
    width: payloadNumber(row.width),
    height: payloadNumber(row.height),
    focalX: payloadNumber(row.focal_x),
    focalY: payloadNumber(row.focal_y),
  }
  if (Object.values(fields).some(failed) || fields.id === null) return null
  return fields as { [K in keyof typeof fields]: Exclude<(typeof fields)[K], Failure> } as OwnerMediaRecord
}

/** One media record for an authenticated active owner; null for an unknown id or an id no key can hold. */
export async function readOwnerMediaRecordNative(db: Queryable, principal: OwnerPrincipal, id: number): Promise<OwnerMediaRecord | null> {
  requireOwner(OWNER_MEDIA_RECORD_OPERATION, principal)
  if (!isRowId(id)) return null
  const rows = await selectRows(db, OWNER_MEDIA_RECORD_OPERATION, OWNER_MEDIA_RECORD_SQL, [id])
  if (rows.length === 0) return null
  if (rows.length !== 1) throw unreadable(OWNER_MEDIA_RECORD_OPERATION)
  const record = recordFromRow(rows[0])
  if (record === null || record.id !== id) throw unreadable(OWNER_MEDIA_RECORD_OPERATION)
  return record
}

/**
 * The records of `ids` (any order, repeats allowed) for an authenticated active owner, by id, ascending; an id
 * without a row is absent. No statement for an empty list. The ids are the caller's own checked keys (the media ids
 * of rows already read), so one that no key can hold is a programming error, refused before any statement.
 */
export async function readOwnerMediaRecordsNative(db: Queryable, principal: OwnerPrincipal, ids: readonly number[]): Promise<Map<number, OwnerMediaRecord>> {
  requireOwner(OWNER_MEDIA_RECORDS_OPERATION, principal)
  // Copied once: what is checked is what is bound.
  const given: unknown[] | null = Array.isArray(ids) ? [...(ids as readonly unknown[])] : null
  if (given === null || !given.every(isRowId)) throw new NativeOperationError(OWNER_MEDIA_RECORDS_OPERATION, 'invalid')
  const wanted = [...new Set(given as number[])].sort((left, right) => left - right)
  const records = new Map<number, OwnerMediaRecord>()
  if (wanted.length === 0) return records
  const rows = await selectRows(db, OWNER_MEDIA_RECORDS_OPERATION, OWNER_MEDIA_RECORDS_SQL, [wanted])
  const requested = new Set(wanted)
  let previous = 0
  for (const row of rows) {
    const record = recordFromRow(row)
    if (record === null || !requested.has(record.id) || record.id <= previous) throw unreadable(OWNER_MEDIA_RECORDS_OPERATION)
    previous = record.id
    records.set(record.id, record)
  }
  return records
}
