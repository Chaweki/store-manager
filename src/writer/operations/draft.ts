// The writer operations of the native draft save and the collection move (020,
// database/v3/profile/06-020-draft-move.sql).
//
// - `product.saveDraft`: text fields and photo changes of existing library
//   photos. In the operation's one transaction: djs_product_draft_photo_files
//   (authority, then 207209, then the save's checks, read-only), the stored-file
//   check of the photos it names (draft-files.ts, one 5 s budget, while the
//   transaction holds 207209), then djs_product_save_draft with the digests of
//   the files found. Without a checker, a save that attaches a photo new to the
//   product is refused ('product-photo-storage-unavailable'); text-only saves,
//   reorders, removals and alt-text edits need none.
// - `product.moveToCollection`: one envelope operation id. In the database the
//   lowest product's operation id is the envelope id itself and the others are
//   derived from it (djs_editor_dm_members), and every member's fingerprint
//   covers the whole request: a retry of the same request replays every
//   member; the envelope reused for anything else (another set, target or
//   revisions, or a draft save) is refused as 'mutation-key-reused';
//   `product.operationReceipt` with the envelope id finds the move (its lowest
//   product's receipt).
// - `product.moveReceipt`: the owner-only lookup of a move, with the same body
//   as the move (lookup: answered 'operation-outcome-pending' while the move is
//   in flight here). It answers what a retry of that exact request would find:
//   every member (found), none (not found), or 'mutation-key-reused' when the
//   envelope was used for another request, a subset of the move's products
//   included.
// - A published product (no pending draft) moves too: the database
//   publishes it again into the target, as moveProductsToCollection did.
import { isoOf, WriterContractError, type GrantBinding, type ProductOperation, type WriterRow } from '../product-operations'
import { confirmPhotoFiles, photoFilesOf, type ConfirmedFiles, type MediaFileCheck } from './draft-files'
import { DRAFT_SAVE_FIELDS, MOVE_FIELDS, REVISION, parseDraftSave, parseMove, type DraftSaveArgs, type MoveArgs } from './draft-input'
import { DATABASE_REASONS, PUBLICATION_REASONS, STATUS_WRITE_REASONS } from './lifecycle'

export type { MediaFileCheck } from './draft-files'

const DRAFT_ARGUMENTS = 'integer,text,uuid,integer,text,text,text,text,text,text,integer,integer,numeric,text,numeric,text,text,text,text,integer[],text[],text[]'
export const DRAFT_FUNCTIONS = Object.freeze({
  files: `public.djs_product_draft_photo_files(${DRAFT_ARGUMENTS})`,
  save: `public.djs_product_save_draft(${DRAFT_ARGUMENTS},integer[],text[])`,
  move: 'public.djs_product_move_to_collection(integer,text,uuid,integer,integer[],text[])',
  moveReceipts: 'public.djs_product_move_receipts(integer,text,uuid,integer,integer[],text[])',
})

// Every argument cast to the checked signature, so no other overload can be chosen.
const DRAFT_CASTS = '$1::integer, $2::text, $3::uuid, $4::integer, $5::text, $6::text, $7::text, $8::text, $9::text, $10::text, $11::integer, $12::integer, $13::numeric, $14::text, $15::numeric, $16::text, $17::text, $18::text, $19::text, $20::integer[], $21::text[], $22::text[]'
export const DRAFT_SQL = Object.freeze({
  files: `SELECT media_id, media_filename, stop_after FROM public.djs_product_draft_photo_files(${DRAFT_CASTS})`,
  save: `SELECT replayed, saved_revision, saved_at FROM public.djs_product_save_draft(${DRAFT_CASTS}, $23::integer[], $24::text[])`,
  move: 'SELECT moved_product, moved, replayed, moved_revision, moved_at FROM public.djs_product_move_to_collection($1::integer, $2::text, $3::uuid, $4::integer, $5::integer[], $6::text[])',
  moveReceipts: 'SELECT receipt_product, receipt_found, receipt_revision, receipt_at FROM public.djs_product_move_receipts($1::integer, $2::text, $3::uuid, $4::integer, $5::integer[], $6::text[])',
})

/** DJ006 reasons of the draft save (020-draft-move.sql and draft-files.ts). */
export const DRAFT_SAVE_REASONS = Object.freeze([
  'product-photo-limit', 'product-photo-duplicate', 'product-photo-description-too-long', 'product-photo-unavailable', 'product-photo-owned',
  'product-photo-storage-unavailable', 'product-changed', 'product-parent-unavailable', 'product-currency-or-price-refused', 'product-calculated-price-refused',
  'product-slug-format', 'product-store-currency-unavailable', 'product-currency-mismatch', 'product-stored-currency-mismatch', 'product-calculated-fields-refused',
  'product-pricing-method-invalid', 'product-custom-reason-too-long', 'product-custom-price-invalid', 'product-custom-reason-required', 'product-price-invalid',
])

/**
 * DJ006 reasons of the collection move. A published product's move is a publication into the target
 * (010-lifecycle.sql djs_editor_lifecycle_publication), with the publication's own rules and database refusals.
 */
export const MOVE_REASONS = Object.freeze([...new Set([
  'collection-move-target-not-found', 'collection-move-product-not-found', 'collection-move-pending-draft', 'collection-move-target-draft',
  'collection-move-replay-mixed', 'product-currency-or-price-refused', 'product-calculated-price-refused',
  'product-slug-format', 'product-store-currency-unavailable', 'product-currency-mismatch', 'product-stored-currency-mismatch', 'product-calculated-fields-refused',
  'product-pricing-method-invalid', 'product-custom-reason-too-long', 'product-custom-price-invalid', 'product-custom-reason-required', 'product-price-invalid',
  ...STATUS_WRITE_REASONS, ...PUBLICATION_REASONS, 'product-slug-taken', 'product-fields-invalid', ...DATABASE_REASONS,
])])

export type DraftOperationDependencies = {
  /**
   * The media store's existence check (the caller wires it; it is not wired here). Absent: attaching a new photo is
   * refused. Read once, when the operations are created, and called as a plain function, without `this`: bind a method
   * before passing it.
   */
  readonly fileExists?: MediaFileCheck
  /** Tests only: the file-check budget and clock (draft-files.ts). */
  readonly fileCheck?: { readonly budgetMs?: number; readonly now?: () => number }
}

const isRevision = (value: unknown): value is string => typeof value === 'string' && REVISION.test(value)

/** The arguments both draft functions take, in their order. */
function draftValues(ownerId: number, sessionId: string, operationId: string, args: DraftSaveArgs): unknown[] {
  const images = args.images
  return [ownerId, sessionId, operationId, args.productId, args.expectedRevision, args.slug, args.nameFr, args.descriptionFr, args.nameAr, args.descriptionAr,
    args.collection, args.scene, args.priceMinor, args.pricingMethod, args.customPriceMinor, args.customPriceReason, args.currency, args.expectedUpdatedAt,
    args.expectedCalculatedActivation, images === null ? null : images.map((photo) => photo.media), images === null ? null : images.map((photo) => photo.altFr),
    images === null ? null : images.map((photo) => photo.altAr)]
}

/**
 * The draft save binds the product, its revision and every field the save reads, as djs_editor_dm_save's
 * canonical request (020): the same values, cast as DRAFT_SQL casts them, in the same jsonb shape.
 */
/** The draft save's canonical request over its 17 values, in DRAFT_SQL's order from the slug to the Arabic alt texts. */
export const DRAFT_SAVE_REQUEST_SQL = `pg_catalog.jsonb_build_object('slug', $1::text, 'nameFr', $2::text, 'descriptionFr', $3::text, 'nameAr', $4::text,
      'descriptionAr', $5::text, 'collection', $6::integer, 'scene', $7::integer, 'priceMinor', $8::numeric, 'pricingMethod', $9::text,
      'customPriceMinor', $10::numeric, 'customPriceReason', $11::text, 'currency', $12::text, 'expectedUpdatedAt', $13::text,
      'expectedCalculatedActivation', $14::text,
      'images', CASE WHEN $15::integer[] IS NULL THEN NULL ELSE (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(t.m, t.f, t.a) ORDER BY t.n), '[]'::pg_catalog.jsonb)
        FROM ROWS FROM (pg_catalog.unnest($15::integer[]), pg_catalog.unnest($16::text[]), pg_catalog.unnest($17::text[])) WITH ORDINALITY AS t(m, f, a, n)) END)`

/** The move's canonical request over its three values: the collection, the product ids, their revisions (any order). */
export const MOVE_REQUEST_SQL = `pg_catalog.jsonb_build_object('collection', $1::integer, 'items', (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(t.p, t.r) ORDER BY t.p)
      FROM ROWS FROM (pg_catalog.unnest($2::integer[]), pg_catalog.unnest($3::text[])) AS t(p, r)))`

export function draftSaveGrant(args: DraftSaveArgs): GrantBinding {
  const images = args.images
  return {
    target: args.productId,
    expectedRevision: args.expectedRevision,
    requestSql: DRAFT_SAVE_REQUEST_SQL,
    requestValues: [args.slug, args.nameFr, args.descriptionFr, args.nameAr, args.descriptionAr, args.collection, args.scene, args.priceMinor, args.pricingMethod,
      args.customPriceMinor, args.customPriceReason, args.currency, args.expectedUpdatedAt, args.expectedCalculatedActivation,
      images === null ? null : images.map((photo) => photo.media), images === null ? null : images.map((photo) => photo.altFr),
      images === null ? null : images.map((photo) => photo.altAr)],
  }
}

/**
 * A move and its lookup bind the collection and the whole request, as djs_editor_dm_move_request builds it
 * (020): the items in ascending product order, each with its expected revision.
 */
export function moveGrant(args: MoveArgs): GrantBinding {
  return {
    target: args.collectionId,
    expectedRevision: null,
    requestSql: MOVE_REQUEST_SQL,
    requestValues: [args.collectionId, args.items.map((item) => item.productId), args.items.map((item) => item.expectedRevision)],
  }
}

function saveDraftOperation(deps: DraftOperationDependencies): ProductOperation<DraftSaveArgs> {
  // Each read once: a getter on `deps` runs once, and what it answered is what every save uses.
  const check = deps.fileExists
  const fileExists = typeof check === 'function' ? check : null
  const fileCheck = deps.fileCheck ?? {}
  return Object.freeze({
    name: 'product.saveDraft',
    fields: [...DRAFT_SAVE_FIELDS],
    functions: [DRAFT_FUNCTIONS.files, DRAFT_FUNCTIONS.save],
    reasons: DRAFT_SAVE_REASONS,
    parse: parseDraftSave,
    grant: draftSaveGrant,
    async execute(tx, session, operationId, args) {
      const values = draftValues(session.ownerId, session.sessionId, operationId, args)
      let checked: ConfirmedFiles = { media: [], files: [] }
      // Without a photo list there is no photo change, so no file to check.
      if (args.images !== null) {
        const { rows } = await tx.query(DRAFT_SQL.files, values)
        checked = await confirmPhotoFiles(photoFilesOf(rows), fileExists, fileCheck)
      }
      const { rows } = await tx.query(DRAFT_SQL.save, [...values, checked.media, checked.files])
      const row = rows[0]
      if (rows.length !== 1 || typeof row.replayed !== 'boolean' || !isRevision(row.saved_revision) || !(row.saved_at instanceof Date)) throw new WriterContractError()
      return { productId: args.productId, replayed: row.replayed, revision: row.saved_revision, updatedAt: isoOf(row.saved_at) }
    },
  })
}

/** The move's rows, in the request's order, as the answer's products. */
function moveAnswer(rows: readonly WriterRow[], productIds: readonly number[]): { replayed: boolean; moved: number; products: { productId: number; moved: boolean; revision: string; updatedAt: string | null }[] } {
  if (rows.length !== productIds.length) throw new WriterContractError()
  const replayed = rows[0]?.replayed
  if (typeof replayed !== 'boolean') throw new WriterContractError()
  const products = rows.map((row, index) => {
    const at = row.moved_at
    if (row.moved_product !== productIds[index] || typeof row.moved !== 'boolean' || row.replayed !== replayed || !isRevision(row.moved_revision)
      || (row.moved ? !(at instanceof Date) : at !== null)) throw new WriterContractError()
    return { productId: productIds[index], moved: row.moved, revision: row.moved_revision, updatedAt: isoOf(at) }
  })
  return { replayed, moved: products.filter((product) => product.moved).length, products }
}

const MOVE_TO_COLLECTION: ProductOperation<MoveArgs> = Object.freeze({
  name: 'product.moveToCollection',
  fields: [...MOVE_FIELDS],
  functions: [DRAFT_FUNCTIONS.move],
  reasons: MOVE_REASONS,
  parse: parseMove,
  grant: moveGrant,
  async execute(tx, session, operationId, args) {
    const productIds = args.items.map((item) => item.productId)
    const { rows } = await tx.query(DRAFT_SQL.move, [session.ownerId, session.sessionId, operationId, args.collectionId, productIds, args.items.map((item) => item.expectedRevision)])
    return { collectionId: args.collectionId, ...moveAnswer(rows, productIds) }
  },
})

const MOVE_RECEIPT: ProductOperation<MoveArgs> = Object.freeze({
  name: 'product.moveReceipt',
  fields: [...MOVE_FIELDS],
  functions: [DRAFT_FUNCTIONS.moveReceipts],
  reasons: [],
  lookup: true,
  parse: parseMove,
  grant: moveGrant,
  async execute(tx, session, operationId, args) {
    const productIds = args.items.map((item) => item.productId)
    const { rows } = await tx.query(DRAFT_SQL.moveReceipts, [session.ownerId, session.sessionId, operationId, args.collectionId, productIds, args.items.map((item) => item.expectedRevision)])
    if (rows.length !== productIds.length) throw new WriterContractError()
    const found = rows[0]?.receipt_found
    if (typeof found !== 'boolean') throw new WriterContractError()
    const products = rows.map((row, index) => {
      // All found or none (the database refuses anything else).
      if (row.receipt_product !== productIds[index] || row.receipt_found !== found
        || (found ? !isRevision(row.receipt_revision) : row.receipt_revision !== null || row.receipt_at !== null)) throw new WriterContractError()
      const updatedAt = isoOf(row.receipt_at)
      return { productId: productIds[index], moved: updatedAt !== null, revision: row.receipt_revision as string, updatedAt }
    })
    return found ? { found: true, collectionId: args.collectionId, products } : { found: false }
  },
})

/** This file's operations, with the media store's file check (tests inject one). */
export function createDraftOperations(deps: DraftOperationDependencies = {}): readonly ProductOperation[] {
  return Object.freeze([saveDraftOperation(deps), MOVE_TO_COLLECTION, MOVE_RECEIPT] as ProductOperation[])
}

/** What the writer ships: no file check is wired, so a save attaching a photo new to the product is refused (fail closed). */
export const DRAFT_OPERATIONS: readonly ProductOperation[] = createDraftOperations()
