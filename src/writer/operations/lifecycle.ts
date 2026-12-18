// The writer's native product lifecycle operations:
// publish, hide, delete (never-published drafts only) and version restore.
// Each calls one SECURITY DEFINER function of
// 010 (database/v3/profile/05-010-lifecycle.sql), owned by djs_product_editor,
// which checks the owner's authority, the operation key and the revision in the
// database, applies the route's checks and the hook's rules under 207209,
// writes, and stores the receipt. Local/test and native hosted mode, like the rest of src/writer.
//
// Wire bodies (besides version, operation, ownerId and operationId):
// - product.publish, product.hide, product.deleteDraft: productId, expectedRevision;
// - product.restoreVersion: productId, expectedRevision, versionId, expectedLatestId
//   (the newest version id the history showed).
// Besides the definers' own checks:
// - a publication, or a restore that runs the publication rules, first asks
//   djs_product_calculated_state and runs the calculated-price evaluator
//   (calculated.ts); the publication then decides whether a calculated price
//   may go on sale with that confirmation;
// - a restore that changes the photos: djs_product_restore_photo_files, the
//   stored-file check of the photos it names (draft-files.ts, one 5 s budget,
//   while the transaction holds 207209), then the restore with the digests of the
//   files found (the draft save's pattern). Without a checker, a restore that
//   brings a photo new to the product is refused
//   ('product-photo-storage-unavailable').
// `expectedRevision` is the product's revision token `<epoch>.<counter>`.
// A missing product, or a restore's missing or foreign version, is 404. Rule
// refusals are 409 with the reason; every reason a function can raise is
// listed in its operation (any other DJ006 is a 503).
import { EMPTY_REQUEST, isoOf, WriterContractError, type GrantBinding, type ProductOperation, type WriterRow, type WriterTransaction } from '../product-operations'
import { CALCULATED_FUNCTIONS, confirmedActivation } from './calculated'
import { confirmPhotoFiles, photoFilesOf, type ConfirmedFiles, type MediaFileCheck } from './draft-files'

const MAX_ROW_ID = 2_147_483_647
const REVISION = /^[0-9a-f]{32}\.[1-9][0-9]{0,18}$/

const isRowId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_ROW_ID

/** `regprocedure` text of each definer function. */
export const LIFECYCLE_FUNCTIONS = Object.freeze({
  publish: 'public.djs_product_publish(integer,text,uuid,integer,text,integer)',
  hide: 'public.djs_product_hide(integer,text,uuid,integer,text)',
  deleteDraft: 'public.djs_product_delete_draft(integer,text,uuid,integer,text)',
  restoreFiles: 'public.djs_product_restore_photo_files(integer,text,uuid,integer,text,integer,integer)',
  restoreVersion: 'public.djs_product_restore_version(integer,text,uuid,integer,text,integer,integer,integer,integer[],text[])',
})

/** The statements, every argument cast to the checked signature (no other overload can be chosen). */
export const LIFECYCLE_SQL = Object.freeze({
  publish: 'SELECT * FROM public.djs_product_publish($1::integer, $2::text, $3::uuid, $4::integer, $5::text, $6::integer)',
  hide: 'SELECT * FROM public.djs_product_hide($1::integer, $2::text, $3::uuid, $4::integer, $5::text)',
  deleteDraft: 'SELECT * FROM public.djs_product_delete_draft($1::integer, $2::text, $3::uuid, $4::integer, $5::text)',
  restoreFiles: 'SELECT media_id, media_filename, stop_after FROM public.djs_product_restore_photo_files($1::integer, $2::text, $3::uuid, $4::integer, $5::text, $6::integer, $7::integer)',
  restoreVersion: 'SELECT * FROM public.djs_product_restore_version($1::integer, $2::text, $3::uuid, $4::integer, $5::text, $6::integer, $7::integer, $8::integer, $9::integer[], $10::text[])',
})

/** The database's refusals of a lifecycle write (010-lifecycle.sql djs_editor_lifecycle_database_refusal). */
export const DATABASE_REASONS = ['product-currency-or-price-refused', 'product-calculated-price-refused', 'product-calculated-drafts', 'product-slug-taken', 'product-fields-invalid'] as const
/** The hook's rules for a write of `_status` alone (draftSaveRefusal with nothing written). */
export const STATUS_WRITE_REASONS = [
  'product-slug-format', 'product-store-currency-unavailable', 'product-currency-mismatch', 'product-stored-currency-mismatch', 'product-pricing-method-invalid',
  'product-custom-reason-too-long', 'product-custom-price-invalid', 'product-custom-reason-required', 'product-price-invalid',
] as const
/** The hook's publication rules (custom pricing, a calculated price going on sale, readiness). */
export const PUBLICATION_REASONS = [
  'product-custom-pricing-incomplete', 'product-calculated-price-refused', 'product-final-reference-required',
  'product-fr-name-required', 'product-fr-description-required', 'product-ar-name-required', 'product-ar-description-required', 'product-publication-incomplete',
  'product-publication-unavailable',
] as const

/** product-photos.ts applyPhotoRules for a restore that changes the photos (djs_editor_lifecycle_restore_photos), and the file check. */
const RESTORE_PHOTO_REASONS = [
  'product-photo-unavailable', 'product-photo-limit', 'product-photo-duplicate', 'product-photo-description-too-long', 'product-photo-owned',
  'product-photo-storage-unavailable',
] as const

const unique = (...lists: readonly (readonly string[])[]): readonly string[] => Object.freeze([...new Set(lists.flat())])

export const LIFECYCLE_REASONS = Object.freeze({
  publish: unique(STATUS_WRITE_REASONS, PUBLICATION_REASONS, ['product-slug-taken', 'product-fields-invalid'], DATABASE_REASONS),
  hide: unique(['product-not-published'], STATUS_WRITE_REASONS, ['product-slug-taken', 'product-fields-invalid'], DATABASE_REASONS),
  deleteDraft: unique(['product-ever-published', 'product-calculated-drafts'], DATABASE_REASONS),
  restoreVersion: unique(['product-changed', 'product-stable-id-changed'], STATUS_WRITE_REASONS, RESTORE_PHOTO_REASONS, PUBLICATION_REASONS, DATABASE_REASONS),
})

export type LifecycleTarget = { readonly productId: number; readonly expectedRevision: string }
export type RestoreTarget = LifecycleTarget & { readonly versionId: number; readonly expectedLatestId: number }

/** Strict parse of the product id and revision token; null is a 400. */
export function parseTarget(body: WriterRow): LifecycleTarget | null {
  const { productId, expectedRevision } = body
  if (!isRowId(productId) || typeof expectedRevision !== 'string' || !REVISION.test(expectedRevision)) return null
  return Object.freeze({ productId, expectedRevision })
}

/** Strict parse of a restore: the target plus the two version ids as row ids; null is a 400. */
export function parseRestore(body: WriterRow): RestoreTarget | null {
  const target = parseTarget(body)
  const { versionId, expectedLatestId } = body
  if (target === null || !isRowId(versionId) || !isRowId(expectedLatestId)) return null
  return Object.freeze({ ...target, versionId, expectedLatestId })
}

const sameKeys = (row: WriterRow, keys: readonly string[]) => {
  const actual = Object.keys(row).sort()
  return actual.length === keys.length && [...keys].sort().every((key, index) => key === actual[index])
}

/** The one row of a writing function: `{ replayed, revision, updated_at }`; anything else is a contract breach (503, nothing committed). */
function writtenRow(rows: readonly WriterRow[]): { replayed: boolean; revision: string; updatedAt: string } {
  const row = rows[0]
  if (rows.length !== 1 || !sameKeys(row, ['replayed', 'revision', 'updated_at']) || typeof row.replayed !== 'boolean'
    || typeof row.revision !== 'string' || !REVISION.test(row.revision) || row.updated_at === null) throw new WriterContractError()
  const updatedAt = isoOf(row.updated_at)
  if (updatedAt === null) throw new WriterContractError()
  return { replayed: row.replayed, revision: row.revision, updatedAt }
}

/** Publish, hide and delete bind the product and its revision; their request is the empty object (010). */
export const targetGrant = (target: LifecycleTarget): GrantBinding => ({ target: target.productId, expectedRevision: target.expectedRevision, ...EMPTY_REQUEST })

/** The restore's canonical request over its two values: versionId, expectedLatestId. */
export const RESTORE_REQUEST_SQL = "pg_catalog.jsonb_build_object('versionId', $1::integer, 'expectedLatestId', $2::integer)"

/** A restore binds the version and the newest version id, as djs_product_restore_version's request (010). */
export const restoreGrant = (target: RestoreTarget): GrantBinding => ({
  target: target.productId, expectedRevision: target.expectedRevision, requestSql: RESTORE_REQUEST_SQL, requestValues: [target.versionId, target.expectedLatestId],
})

async function callTarget(tx: WriterTransaction, sql: string, ownerId: number, sessionId: string, operationId: string, target: LifecycleTarget) {
  return (await tx.query(sql, [ownerId, sessionId, operationId, target.productId, target.expectedRevision])).rows
}

export const PRODUCT_PUBLISH: ProductOperation<LifecycleTarget> = Object.freeze({
  name: 'product.publish',
  fields: ['productId', 'expectedRevision'],
  functions: [CALCULATED_FUNCTIONS.state, LIFECYCLE_FUNCTIONS.publish],
  reasons: LIFECYCLE_REASONS.publish,
  parse: parseTarget,
  grant: targetGrant,
  async execute(tx, session, operationId, target) {
    // The evaluator's confirmation of a calculated price going on sale (null when none is needed or it refuses).
    const confirmed = await confirmedActivation(tx, session, operationId, target.productId, target.expectedRevision, null)
    const { rows } = await tx.query(LIFECYCLE_SQL.publish, [session.ownerId, session.sessionId, operationId, target.productId, target.expectedRevision, confirmed])
    const written = writtenRow(rows)
    return { productId: target.productId, status: 'published', revision: written.revision, updatedAt: written.updatedAt, replayed: written.replayed }
  },
})

export const PRODUCT_HIDE: ProductOperation<LifecycleTarget> = Object.freeze({
  name: 'product.hide',
  fields: ['productId', 'expectedRevision'],
  functions: [LIFECYCLE_FUNCTIONS.hide],
  reasons: LIFECYCLE_REASONS.hide,
  parse: parseTarget,
  grant: targetGrant,
  async execute(tx, session, operationId, target) {
    const written = writtenRow(await callTarget(tx, LIFECYCLE_SQL.hide, session.ownerId, session.sessionId, operationId, target))
    return { productId: target.productId, status: 'draft', revision: written.revision, updatedAt: written.updatedAt, replayed: written.replayed }
  },
})

export const PRODUCT_DELETE_DRAFT: ProductOperation<LifecycleTarget> = Object.freeze({
  name: 'product.deleteDraft',
  fields: ['productId', 'expectedRevision'],
  functions: [LIFECYCLE_FUNCTIONS.deleteDraft],
  reasons: LIFECYCLE_REASONS.deleteDraft,
  parse: parseTarget,
  grant: targetGrant,
  async execute(tx, session, operationId, target) {
    const rows = await callTarget(tx, LIFECYCLE_SQL.deleteDraft, session.ownerId, session.sessionId, operationId, target)
    const row = rows[0]
    if (rows.length !== 1 || !sameKeys(row, ['replayed', 'deleted']) || typeof row.replayed !== 'boolean' || row.deleted !== true) throw new WriterContractError()
    return { productId: target.productId, deleted: true, replayed: row.replayed }
  },
})

export type LifecycleOperationDependencies = {
  /**
   * The media store's existence check, for a restore that brings a photo new to the product. Absent: that restore is
   * refused. Read once, when the operations are created, and called as a plain function (draft.ts's rule).
   */
  readonly fileExists?: MediaFileCheck
  /** Tests only: the file-check budget and clock (draft-files.ts). */
  readonly fileCheck?: { readonly budgetMs?: number; readonly now?: () => number }
}

function nativeRestoreOperation(deps: LifecycleOperationDependencies): ProductOperation<RestoreTarget> {
  const check = deps.fileExists
  const fileExists = typeof check === 'function' ? check : null
  const fileCheck = deps.fileCheck ?? {}
  return Object.freeze({
    name: 'product.restoreVersion',
    fields: ['productId', 'expectedRevision', 'versionId', 'expectedLatestId'],
    functions: [LIFECYCLE_FUNCTIONS.restoreFiles, CALCULATED_FUNCTIONS.state, LIFECYCLE_FUNCTIONS.restoreVersion],
    reasons: LIFECYCLE_REASONS.restoreVersion,
    parse: parseRestore,
    grant: restoreGrant,
    async execute(tx, session, operationId, target) {
      const head = [session.ownerId, session.sessionId, operationId, target.productId, target.expectedRevision, target.versionId, target.expectedLatestId]
      // The photo rules' file checks come first (applyPhotoRules runs before the publication rules), under 207209.
      const files = (await tx.query(LIFECYCLE_SQL.restoreFiles, head)).rows
      const checked: ConfirmedFiles = files.length > 0 ? await confirmPhotoFiles(photoFilesOf(files), fileExists, fileCheck) : { media: [], files: [] }
      const confirmed = await confirmedActivation(tx, session, operationId, target.productId, target.expectedRevision, target.versionId)
      const { rows } = await tx.query(LIFECYCLE_SQL.restoreVersion, [...head, confirmed, checked.media, checked.files])
      const written = writtenRow(rows)
      return { productId: target.productId, versionId: target.versionId, restored: true, revision: written.revision, updatedAt: written.updatedAt, replayed: written.replayed }
    },
  })
}

/** The restore without a file check: a restore that brings a photo new to the product is refused (fail closed). */
export const PRODUCT_RESTORE_VERSION: ProductOperation<RestoreTarget> = nativeRestoreOperation({})

/**
 * This file's operations, the restore with the media store's file check (tests and src/writer/v3-operations.ts inject
 * one).
 */
export function createLifecycleOperations(deps: LifecycleOperationDependencies = {}): readonly ProductOperation[] {
  return Object.freeze([PRODUCT_PUBLISH, PRODUCT_HIDE, PRODUCT_DELETE_DRAFT, nativeRestoreOperation(deps)])
}

export const LIFECYCLE_OPERATIONS: readonly ProductOperation[] = Object.freeze([PRODUCT_PUBLISH, PRODUCT_HIDE, PRODUCT_DELETE_DRAFT, PRODUCT_RESTORE_VERSION])
