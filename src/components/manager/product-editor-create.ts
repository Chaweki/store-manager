import type { CreateResult } from './create-draft-submission'
import { emptyProductValues, normalizePriceInput, type ProductValues } from './product-editor-model'
import type { SaveOutcome } from './product-editor-save'

// The four-step editor creates a product with the two existing operations, unchanged: the writer's
// `product.createDraft` stores the reference and the four texts (scene-free, photo-free), then its `product.saveDraft`
// stores everything else the form holds (photos and their descriptions, collection, scene, price). Each runs under its
// own one-time grant. Not all or nothing: when the second step fails, the draft exists with its texts, and the form
// goes on saving to it.

/** What one first save did. */
export type CreateThenSave =
  /** Saved; with the draft save's time and revision when the rest of the form was saved too. */
  | { readonly kind: 'saved'; readonly id: number; readonly updatedAt?: string; readonly revision?: string }
  /** Created, but the rest of the form was not saved: the failure, and the product to save it to next. */
  | { readonly kind: 'created'; readonly id: number; readonly failure: Extract<SaveOutcome, { ok: false }> }
  /** Not created (refused, uncertain, held by a pending request): the creation's own notice says which. */
  | { readonly kind: 'held'; readonly creation: Exclude<CreateResult, { state: 'created' }> }

export type CreateSteps = {
  readonly create: (body: FormData) => Promise<CreateResult>
  readonly save: (productId: number, body: FormData) => Promise<SaveOutcome>
}

/** The creation, then, when the form holds more than the creation stores, the draft save of the same form. */
export async function createThenSave(body: FormData, rest: boolean, steps: CreateSteps): Promise<CreateThenSave> {
  const created = await steps.create(body)
  if (created.state !== 'created') return { kind: 'held', creation: created }
  const id = created.product.productId
  if (!rest) return { kind: 'saved', id }
  const saved = await steps.save(id, body)
  if (!saved.ok) return { kind: 'created', id, failure: saved }
  return { kind: 'saved', id, ...(saved.updatedAt ? { updatedAt: saved.updatedAt } : {}), ...(saved.revision ? { revision: saved.revision } : {}) }
}

/** True when the form holds anything the creation does not store: it stores the reference and the four texts only. */
export function beyondCreation(values: ProductValues, photoCount: number): boolean {
  return photoCount > 0 || Boolean(values.collection || values.scene || normalizePriceInput(values.price) || normalizePriceInput(values.customPrice) || values.customPriceReason.trim())
    || values.pricingMethod !== emptyProductValues.pricingMethod
}

/** The creation needs one name or description at least (the creation function refuses four empty texts). */
export function hasCreationText(values: ProductValues): boolean {
  return Boolean(values.nameFr.trim() || values.nameAr.trim() || values.descriptionFr.trim() || values.descriptionAr.trim())
}

export const creationTextRequired = 'Saisissez au moins un nom ou une description avant le premier enregistrement : le bijou est créé à partir de ses textes.'
