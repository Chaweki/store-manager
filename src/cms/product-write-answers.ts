// The Manager routes' answers to a native product write
// (src/writer/manager-forward.ts `WriterAnswer`).
//
// Every answer is a static text a client already knows (product-editor-errors.ts,
// product-publication.ts, collection-requests.ts, VersionHistory.tsx), chosen
// from the writer's status and rule reason; no writer, database or request text
// ever reaches a response. Each route keeps its own language: the
// draft, publication, delete and move routes answer the English texts the
// clients translate; the restore route answers French, as before.
//
// - A rule refusal answers the text Payload's hook or route gave for the same
//   rule, with its status (an OwnerFacingError was a 400; a database guard 409).
// - The three refusals Payload's hook and routes once answered are written
//   natively too: a calculated-price publication answers the hook's own text
//   for a calculated price going on sale, a published product's move the
//   publication's texts, and a restore that changes the photos the route's
//   French failure, as the Payload routes did.
// - The calculated-price activation (activationWriteOf): the route's own
//   statuses (activationResponse).
// - A stale revision is the existing "changed in another window" conflict.
// - 'unconfirmed' (a lost answer, 'outcome-unknown', 'operation-outcome-pending')
//   is a 503 whose text no client lists, so each client states that the outcome
//   is not confirmed; it is never a success and never a refusal.
// - Nothing was written ('busy', 'unavailable'): the existing "temporarily
//   unavailable" 503.
// - The issuer refused the grant over its issuance rate ('rate-limited'): a
//   429 with a fixed text and the issuer's `Retry-After` when it sent one; the
//   writer was never asked. Never a 503 or a 500.
//
// No import of manager-route.ts: client tests read these tables without Payload.
import { CALCULATED_FIELDS_REFUSAL, CALCULATED_PUBLICATION_REFUSAL, type ActivationMoved } from '../components/manager/calculated-price-activation-contract'
import type { WriterAnswer } from '../writer/manager-forward'
import { REVISION } from '../writer/operations/draft-input'
import type { ActivationWrite } from './calculated-price-activations'

type Answer = readonly [status: number, error: string]
type Table = Readonly<Record<string, Answer>>

/** manager-route.ts `invalidFields` and `duplicateSlug`, the same texts. */
const invalidFields = 'Some product fields are invalid. Please check your entries.'
const duplicateSlug = 'This URL identifier is already used by another product. Check the product list before trying again.'

export const productChanged = 'This product changed in another window. Reload the page before saving again.'
export const managerUnavailable = 'The Manager is temporarily unavailable. Please try again.'
export const signInAsOwner = 'Sign in as the owner'
export const productNotFound = 'Product not found'
/** A 5xx no client lists: the outcome of the write is not known. */
export const unconfirmedChange = 'The outcome of this change could not be confirmed. Reload the page before trying again.'
/** The 429 over the issuance rate; nothing was written. */
export const tooManyChanges = 'Too many changes in a short time. Please wait a moment and try again.'

export const saveFailed = 'Unable to save the draft. Please try again or contact support.'
export const publicationFailed = 'Unable to change the publication status. Please try again or contact support.'
export const deleteFailed = 'Unable to delete the draft. Please try again or contact support.'
export const moveFailed = 'Unable to move the products. Please try again or contact support.'

/** The restore route's French texts (unchanged). */
export const RESTORE_TEXTS = Object.freeze({
  invalid: 'Version invalide. Rechargez la page.',
  missing: 'Ce bijou ou cette version est introuvable.',
  changed: 'Ce bijou a changé depuis l’ouverture de l’historique. Rechargez avant de restaurer.',
  failed: 'La restauration a échoué. Rechargez l’historique et réessayez.',
  signIn: 'Reconnectez-vous pour restaurer une version.',
  unavailable: 'Le gestionnaire est momentanément indisponible. Réessayez.',
  // The 429 over the issuance rate.
  tooMany: 'Trop de modifications en peu de temps. Patientez un instant, puis réessayez.',
  unconfirmed: 'La restauration n’a pas pu être confirmée. Rechargez avant de réessayer.',
  refused: 'Requête refusée.',
})

/** The hook's rules that every product write checks (Products.ts beforeChange), and the database guards. */
export const RULE_ANSWERS: Table = Object.freeze({
  'product-slug-format': [400, 'Slug must use lowercase Latin letters, digits and hyphens'],
  'product-store-currency-unavailable': [400, 'Store currency is unavailable'],
  'product-currency-mismatch': [400, 'Product currency must match the store currency'],
  'product-stored-currency-mismatch': [400, 'Stored product currency does not match the store currency'],
  'product-calculated-fields-refused': [400, CALCULATED_FIELDS_REFUSAL],
  'product-pricing-method-invalid': [400, 'Invalid pricing method'],
  'product-custom-reason-too-long': [400, 'Custom price reason is too long'],
  'product-custom-price-invalid': [400, 'Custom price must be a positive whole number of minor units'],
  'product-custom-reason-required': [400, 'Custom price requires a reason'],
  'product-price-invalid': [400, 'Price must be a positive whole number of cents'],
  'product-currency-or-price-refused': [409, 'Currency or price change refused'],
  'product-calculated-price-refused': [400, CALCULATED_PUBLICATION_REFUSAL],
  'product-slug-taken': [400, duplicateSlug],
  'product-fields-invalid': [400, invalidFields],
})

/** The revision precondition and the operation key: the existing conflict. */
const CONFLICT: Table = Object.freeze({
  'mutation-revision-stale': [409, productChanged],
  'mutation-key-reused': [409, productChanged],
})

export const DRAFT_SAVE_ANSWERS: Table = Object.freeze({
  ...RULE_ANSWERS,
  ...CONFLICT,
  'product-changed': [409, productChanged],
  'product-parent-unavailable': [400, 'Selected collection or scene is unavailable'],
  'product-photo-limit': [400, 'A product can have at most 10 photos'],
  'product-photo-duplicate': [400, 'A photo can appear only once on a product'],
  'product-photo-description-too-long': [400, 'Text exceeds the allowed length'],
  'product-photo-unavailable': [400, 'Selected photo is unavailable'],
  'product-photo-owned': [400, 'This photo belongs to another product'],
  'product-photo-storage-unavailable': [400, 'Photo storage is temporarily unavailable'],
})

/** The hook's publication rules (Products.ts beforeChange, product-readiness.ts): a publication's, and a published product's move. */
export const PUBLICATION_RULE_ANSWERS: Table = Object.freeze({
  'product-custom-pricing-incomplete': [400, 'Custom pricing requires a fixed reference, custom price and reason'],
  'product-final-reference-required': [400, 'Publishing requires a final reference'],
  'product-fr-name-required': [400, 'Publishing requires fr name'],
  'product-fr-description-required': [400, 'Publishing requires fr description'],
  'product-ar-name-required': [400, 'Publishing requires ar name'],
  'product-ar-description-required': [400, 'Publishing requires ar description'],
  'product-publication-incomplete': [400, 'Publishing requires a collection, scene, primary image and fixed price'],
  'product-publication-unavailable': [400, 'Publishing requires an available collection, scene and complete image'],
})

export const PUBLICATION_ANSWERS: Table = Object.freeze({
  ...RULE_ANSWERS,
  ...CONFLICT,
  ...PUBLICATION_RULE_ANSWERS,
  'product-not-published': [409, 'Only a published product can be hidden'],
  // The calculated-price drafts guard refuses deletes; a publication that meets it changed nothing.
  'product-calculated-drafts': [500, publicationFailed],
})

export const DELETE_ANSWERS: Table = Object.freeze({
  ...RULE_ANSWERS,
  ...CONFLICT,
  'product-ever-published': [400, 'Only a never-published draft can be deleted'],
  'product-calculated-drafts': [400, 'A product with calculated price drafts cannot be deleted'],
})

export const MOVE_ANSWERS: Table = Object.freeze({
  ...RULE_ANSWERS,
  ...CONFLICT,
  // A published product's move is a publication into the target (moveProductsToCollection's draft: false).
  ...PUBLICATION_RULE_ANSWERS,
  // The calculated-price drafts guard refuses deletes; a move that meets it changed nothing.
  'product-calculated-drafts': [500, moveFailed],
  'collection-move-target-not-found': [400, 'Collection not found'],
  'collection-move-product-not-found': [400, 'A selected product no longer exists'],
  'collection-move-pending-draft': [400, 'A published product with a pending draft cannot be moved. Publish or review its draft first.'],
  'collection-move-target-draft': [400, 'A published product cannot move to a draft collection. Publish the collection first.'],
  'collection-move-replay-mixed': [409, productChanged],
})

export const RESTORE_ANSWERS: Table = Object.freeze({
  ...Object.fromEntries(Object.keys(CONFLICT).map((reason) => [reason, [409, RESTORE_TEXTS.changed] as Answer])),
  'product-changed': [409, RESTORE_TEXTS.changed],
  // Every other refusal (the hook's rules, the photo rules) is the route's French failure, as Payload's route answered it.
})

const noStore = { 'Cache-Control': 'no-store' }

export function answerError(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: noStore })
}

function ok(body: Record<string, unknown>): Response {
  return Response.json(body, { status: 200, headers: noStore })
}

/**
 * The issuer refused the grant over its issuance rate; nothing was written. A fixed text, and the issuer's
 * `Retry-After` (whole seconds, already checked by manager-issue.ts) when it sent one.
 */
export function rateLimitedAnswer(retryAfter: number | null, error = tooManyChanges): Response {
  const seconds = typeof retryAfter === 'number' && Number.isSafeInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 3600 ? retryAfter : null
  return Response.json({ error }, { status: 429, headers: { ...noStore, ...(seconds === null ? {} : { 'Retry-After': String(seconds) }) } })
}

function own(body: Readonly<Record<string, unknown>>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(body, key)
  return descriptor && 'value' in descriptor ? descriptor.value : undefined
}

const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

type Texts = {
  readonly table: Table; readonly failed: string; readonly notFound: Answer; readonly invalid: Answer; readonly signIn: Answer; readonly unavailable: Answer; readonly unconfirmed: Answer
  readonly tooMany: string
}

const ENGLISH = { signIn: [401, signInAsOwner] as Answer, unavailable: [503, managerUnavailable] as Answer, unconfirmed: [503, unconfirmedChange] as Answer, tooMany: tooManyChanges }

/** Every answer but a confirmed success; a rule reason no table lists is the route's own generic failure (nothing written). */
function failure(answer: WriterAnswer, texts: Texts): Response {
  switch (answer.kind) {
    case 'refused': {
      const known = Object.hasOwn(texts.table, answer.reason) ? texts.table[answer.reason] : null
      return known ? answerError(known[0], known[1]) : answerError(500, texts.failed)
    }
    case 'not-found': return answerError(...texts.notFound)
    case 'forbidden': return answerError(...texts.signIn)
    case 'invalid': return answerError(...texts.invalid)
    case 'busy':
    case 'unavailable': return answerError(...texts.unavailable)
    case 'rate-limited': return rateLimitedAnswer(answer.retryAfter, texts.tooMany)
    default: return answerError(...texts.unconfirmed)
  }
}

/** PUT /manager/api/products/:id: `{ id, updatedAt }`. */
export function draftSaveAnswer(answer: WriterAnswer, productId: number): Response {
  if (answer.kind === 'done') {
    const updatedAt = own(answer.body, 'updatedAt')
    // The saved revision, which the editor sends with its next save.
    const revision = own(answer.body, 'revision')
    if (own(answer.body, 'productId') === productId && typeof updatedAt === 'string' && ISO_MS.test(updatedAt)) {
      return ok(typeof revision === 'string' && REVISION.test(revision) ? { id: productId, updatedAt, revision } : { id: productId, updatedAt })
    }
    return answerError(...ENGLISH.unconfirmed)
  }
  return failure(answer, { table: DRAFT_SAVE_ANSWERS, failed: saveFailed, notFound: [404, productNotFound], invalid: [400, invalidFields], ...ENGLISH })
}

/** POST /manager/api/products/:id/publish: `{ status }`. */
export function publicationAnswer(answer: WriterAnswer, productId: number, action: 'publish' | 'hide'): Response {
  const status = action === 'publish' ? 'published' : 'draft'
  if (answer.kind === 'done') {
    if (own(answer.body, 'productId') === productId && own(answer.body, 'status') === status) return ok({ status })
    return answerError(...ENGLISH.unconfirmed)
  }
  return failure(answer, { table: PUBLICATION_ANSWERS, failed: publicationFailed, notFound: [404, productNotFound], invalid: [500, publicationFailed], ...ENGLISH })
}

/** DELETE /manager/api/products/:id: `{ id }`. */
export function deleteAnswer(answer: WriterAnswer, productId: number): Response {
  if (answer.kind === 'done') {
    if (own(answer.body, 'productId') === productId && own(answer.body, 'deleted') === true) return ok({ id: productId })
    return answerError(...ENGLISH.unconfirmed)
  }
  return failure(answer, { table: DELETE_ANSWERS, failed: deleteFailed, notFound: [404, productNotFound], invalid: [500, deleteFailed], ...ENGLISH })
}

/** POST /manager/api/products/:id/restore: `{ restored: true }`, French texts. */
export function restoreAnswer(answer: WriterAnswer, productId: number, versionId: number): Response {
  if (answer.kind === 'done') {
    if (own(answer.body, 'productId') === productId && own(answer.body, 'versionId') === versionId && own(answer.body, 'restored') === true) return ok({ restored: true })
    return answerError(503, RESTORE_TEXTS.unconfirmed)
  }
  return failure(answer, {
    table: RESTORE_ANSWERS, failed: RESTORE_TEXTS.failed, notFound: [404, RESTORE_TEXTS.missing], invalid: [400, RESTORE_TEXTS.invalid],
    signIn: [401, RESTORE_TEXTS.signIn], unavailable: [503, RESTORE_TEXTS.unavailable], unconfirmed: [503, RESTORE_TEXTS.unconfirmed], tooMany: RESTORE_TEXTS.tooMany,
  })
}

/** POST /manager/api/collections/:id/products: `{ moved }`. */
export function moveAnswer(answer: WriterAnswer, collectionId: number, count: number): Response {
  if (answer.kind === 'done') {
    const moved = own(answer.body, 'moved')
    if (own(answer.body, 'collectionId') === collectionId && typeof moved === 'number' && Number.isSafeInteger(moved) && moved >= 0 && moved <= count) return ok({ moved })
    return answerError(...ENGLISH.unconfirmed)
  }
  return failure(answer, { table: MOVE_ANSWERS, failed: moveFailed, notFound: [400, 'A selected product no longer exists'], invalid: [400, invalidFields], ...ENGLISH })
}

/**
 * Engine v2's three refusals (database/v3 080 maps them: rate, profile, store rounding) are moved states like v1's,
 * answered 409 with their own status (activationOutcomeV2 reads them). No `activation-engine-changed` exists (the
 * application refuses an engine it does not accept before any write).
 */
type ActivationMovedAnyEngine = ActivationMoved | 'rate_changed' | 'profile_changed' | 'store_rounding_changed'

const ACTIVATION_STATUSES: Readonly<Record<string, ActivationMovedAnyEngine>> = Object.freeze({
  'activation-approval-changed': 'approval_changed', 'activation-stale-draft': 'stale_draft', 'activation-quote-changed': 'quote_changed',
  'activation-reviews-changed': 'reviews_changed', 'activation-acknowledgement-changed': 'acknowledgement_changed',
  'activation-selling-price-changed': 'selling_price_changed', 'activation-product-changed': 'product_changed', 'activation-statement-changed': 'statement_changed',
  'activation-rate-changed': 'rate_changed', 'activation-profile-changed': 'profile_changed', 'activation-store-rounding-changed': 'store_rounding_changed',
  // The revision precondition and the operation key: the product changed since the page read it.
  'mutation-revision-stale': 'product_changed', 'mutation-key-reused': 'product_changed',
})
/** The not_activatable reasons the database decides (the evaluator's own come as the refusal's details). */
const NOT_ACTIVATABLE: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'activation-amount': ['amount'], 'activation-store-currency': ['store_currency'], 'activation-product-rule': ['product_rule'],
})

/**
 * POST /manager/api/products/:id/calculated-price-draft/activation: the writer's answer as the route's own
 * outcome (calculated-price-activations.ts activationResponse), or 'unconfirmed' (the route's unconfirmed 500: a lost
 * or unknown outcome, the writer unavailable or busy, a refusal no table lists). The writer's 403 (the session is no
 * longer an owner's live session) asks for the password again.
 */
export function activationWriteOf(answer: WriterAnswer, productId: number): ActivationWrite | 'unconfirmed' {
  switch (answer.kind) {
    case 'done': {
      const activationId = own(answer.body, 'activationId')
      const amountMinor = own(answer.body, 'amountMinor')
      const rowId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
      return own(answer.body, 'productId') === productId && rowId(activationId) && rowId(amountMinor) ? { status: 'activated', activationId, amountMinor } : 'unconfirmed'
    }
    case 'refused': {
      if (Object.hasOwn(ACTIVATION_STATUSES, answer.reason)) return { status: ACTIVATION_STATUSES[answer.reason] }
      if (answer.reason === 'activation-reauthentication-required') return { status: 'reauthentication_required' }
      if (answer.reason === 'activation-invalid') return { status: 'invalid' }
      if (answer.reason === 'activation-not-activatable') return { status: 'not_activatable', reasons: [...(answer.details ?? [])] }
      if (Object.hasOwn(NOT_ACTIVATABLE, answer.reason)) return { status: 'not_activatable', reasons: NOT_ACTIVATABLE[answer.reason] }
      return 'unconfirmed'
    }
    case 'not-found': return { status: 'not_found' }
    case 'forbidden': return { status: 'reauthentication_required' }
    case 'invalid': return { status: 'invalid' }
    default: return 'unconfirmed'
  }
}
