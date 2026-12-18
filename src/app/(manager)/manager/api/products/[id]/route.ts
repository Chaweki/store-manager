import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'

import { relationshipId } from '@/cms/catalog-model'
import { parsePhotoList, parseProductDraftInput, parseProductInput } from '@/cms/input'
import { checkedOwnerSession, invalidFields, jsonError, multipartForm } from '@/cms/manager-route'
import { managerLogger } from '@/cms/manager-logger'
import { managerDraftNonce } from '@/cms/manager-draft-nonce'
import { readProductDraft, readProductPublished } from '@/cms/native-reads'
import { isTrustedOrigin } from '@/cms/origin'
import { readProductRevisions } from '@/cms/product-revisions'
import { deleteAnswer, deleteFailed, draftSaveAnswer, managerUnavailable, productChanged, productNotFound, saveFailed } from '@/cms/product-write-answers'
import { isCurrencyCode } from '@/domain/currency'
import { forwardProductOperation, isOperationId, managerWriterSettings } from '@/writer/manager-forward'
import { REVISION } from '@/writer/operations/draft-input'

// Product writes run only through the native writer (src/writer, run inside the Manager process in local mode). Without a configured
// writer these routes answer 503 and write nothing: there is no Payload fallback.

type Context = { params: Promise<{ id: string }> }

const MAX_ROW_ID = 2_147_483_647

async function authorized(request: NextRequest, { params }: Context) {
  if (!isTrustedOrigin(request)) return Response.json({ error: 'Invalid origin' }, { status: 403 })
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return Response.json({ error: 'Sign in as the owner' }, { status: 401 })
  const id = Number((await params).id)
  if (!Number.isSafeInteger(id) || id <= 0) return Response.json({ error: 'Invalid product' }, { status: 400 })
  return { session, id }
}

type Session = Exclude<Awaited<ReturnType<typeof checkedOwnerSession>>, Response | null>

/** The product's revision token, read natively; null when the product does not exist. */
async function revisionOf({ db, user }: Session, id: number): Promise<string | null> {
  if (id > MAX_ROW_ID) return null
  return (await readProductRevisions(db, user, [id])).get(id) ?? null
}

/** The form's `expectedUpdatedAt` as the writer compares it (UTC, milliseconds); 'changed' for a value that is no date. */
function expectedUpdatedAt(form: FormData): string | null | 'changed' {
  const raw = form.get('expectedUpdatedAt')
  if (typeof raw !== 'string' || !raw) return null
  const time = Date.parse(raw)
  return Number.isFinite(time) ? new Date(time).toISOString() : 'changed'
}

export async function PUT(request: NextRequest, context: Context) {
  const access = await authorized(request, context)
  if (access instanceof Response) return access
  const writer = managerWriterSettings()
  if (!writer) return jsonError(managerUnavailable, 503)
  // On V3 the nonce is checked against this verified owner session in the database too (src/cms/manager-draft-nonce.ts).
  const nonce = await managerDraftNonce(request, { db: access.session.db, ownerId: access.session.user.id, sessionId: access.session.user._sid })
  if (nonce) return nonce
  const { session, id } = access
  const { user } = session
  const form = await multipartForm(request)
  if (!form) return jsonError('Send the product form as multipart form data', 400)
  const currency = form.get('currency')
  if (!isCurrencyCode(currency)) return jsonError('Store currency is unavailable', 400)
  // The editor sends its photos as a `photos` list of library photos; a file here is the retired single-photo upload.
  const photo = form.get('photo')
  if (photo instanceof File && photo.size > 0) return jsonError('Use the photo editor to change photos', 400)
  const operationId = form.has('operationId') ? form.get('operationId') : randomUUID()
  if (!isOperationId(operationId)) return jsonError(invalidFields, 400)
  try {
    // The latest version and the main row, read natively in the default locale (src/cms/native-reads.ts), as
    // the former `findByID` reads (draft: true, then draft: false at depth 0) gave them; null when the product does not
    // exist. Only existence, `_status`, `pricingMethod` and the primary photo's id are read from them. An id beyond int4
    // is no product (as `revisionOf` and DELETE treat it): the native reads would refuse it as `invalid`, so it is not sent.
    const [existing, live] = id <= MAX_ROW_ID ? await Promise.all([readProductDraft(session, id, 'fr'), readProductPublished(session, id, 'fr')]) : [null, null]
    // A published product stays complete: only a product that is not public may be saved partially.
    const strict = !existing || live?._status === 'published'
    const input = strict ? parseProductInput(form, currency) : parseProductDraftInput(form, false, currency)
    if (typeof input === 'string') return Response.json({ error: input }, { status: 400 })
    if (!existing) return Response.json({ error: 'Product not found' }, { status: 404 })
    if ((existing.pricingMethod === 'custom' || existing.pricingMethod === 'calculated') && !form.has('pricingMethod')) return jsonError('Pricing method is required', 400)
    const photos = parsePhotoList(form)
    if (typeof photos === 'string') return Response.json({ error: photos }, { status: 400 })
    if (!photos && !relationshipId(existing.primaryMedia) && (input.altFr || input.altAr)) return Response.json({ error: 'Image descriptions need a photo' }, { status: 400 })
    const expected = expectedUpdatedAt(form)
    if (expected === 'changed') return jsonError(productChanged, 409)
    // The revision the editor loaded, so a retry of the same operation replays exactly and a save from a stale tab is
    // refused (the writer's revision check, its 'mutation-revision-stale'). Without one (the first save after this form
    // created the product), the current revision.
    const sent = form.get('expectedRevision')
    if (sent !== null && (typeof sent !== 'string' || !REVISION.test(sent))) return jsonError(invalidFields, 400)
    const expectedRevision = typeof sent === 'string' ? sent : await revisionOf(session, id)
    if (!expectedRevision) return jsonError(productNotFound, 404)
    // The writer's database functions check the rest under 207209: the calculated-price rule, the activation the form
    // showed, the collection and scene, `expectedUpdatedAt`, the hook's rules and the photo rules.
    const answer = await forwardProductOperation(request, writer, String(user.id), 'product.saveDraft', operationId, {
      productId: id, expectedRevision, slug: input.slug, nameFr: input.nameFr, descriptionFr: input.descriptionFr, nameAr: input.nameAr, descriptionAr: input.descriptionAr,
      collection: input.collection, scene: input.scene, priceMinor: input.priceMinor, pricingMethod: input.pricingMethod, customPriceMinor: input.customPriceMinor,
      customPriceReason: input.customPriceReason, currency, expectedUpdatedAt: expected,
      expectedCalculatedActivation: form.has('expectedCalculatedActivation') ? String(form.get('expectedCalculatedActivation')) : null,
      images: photos ? photos.map(({ id: media, altFr, altAr }) => ({ media, altFr, altAr })) : null,
    })
    return draftSaveAnswer(answer, id)
  } catch {
    managerLogger().error('Manager product draft save failed')
    return jsonError(saveFailed, 500)
  }
}

export async function DELETE(request: NextRequest, context: Context) {
  const access = await authorized(request, context)
  if (access instanceof Response) return access
  const writer = managerWriterSettings()
  if (!writer) return jsonError(managerUnavailable, 503)
  const { session, id } = access
  try {
    const expectedRevision = await revisionOf(session, id)
    if (!expectedRevision) return Response.json({ error: 'Product not found' }, { status: 404 })
    // The database refuses a product that was ever published, or that has calculated-price drafts.
    return deleteAnswer(await forwardProductOperation(request, writer, String(session.user.id), 'product.deleteDraft', randomUUID(), { productId: id, expectedRevision }), id)
  } catch {
    managerLogger().error('Manager product delete failed')
    return jsonError(deleteFailed, 500)
  }
}
