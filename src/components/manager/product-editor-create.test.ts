import { describe, expect, it, vi } from 'vitest'

import type { CreateResult } from './create-draft-submission'
import { beyondCreation, createThenSave, hasCreationText } from './product-editor-create'
import { emptyProductValues } from './product-editor-model'
import type { SaveOutcome } from './product-editor-save'

const created: CreateResult = { state: 'created', product: { productId: 41, stableId: 'DEMO-CMS-0369cc29-d375-43c9-9325-d1c0a7bea5ae' } }
const failed: SaveOutcome = { ok: false, message: 'L’enregistrement a échoué.' }

function steps(create: CreateResult, save: SaveOutcome = { ok: true, id: 41 }) {
  return { create: vi.fn(async () => create), save: vi.fn(async () => save) }
}

describe('createThenSave (createDraft, then saveDraft)', () => {
  it('creates, then saves the rest of the form to the new product', async () => {
    const sequence = steps(created)
    const body = new FormData()
    expect(await createThenSave(body, true, sequence)).toEqual({ kind: 'saved', id: 41 })
    expect(sequence.create).toHaveBeenCalledWith(body)
    expect(sequence.save).toHaveBeenCalledWith(41, body)
  })

  it('creates only, when the form holds nothing beyond the creation\'s texts', async () => {
    const sequence = steps(created)
    expect(await createThenSave(new FormData(), false, sequence)).toEqual({ kind: 'saved', id: 41 })
    expect(sequence.save).not.toHaveBeenCalled()
  })

  it('reports a created product whose second save failed or is unconfirmed, so the form saves to it next', async () => {
    expect(await createThenSave(new FormData(), true, steps(created, failed))).toEqual({ kind: 'created', id: 41, failure: failed })
    const lost: SaveOutcome = { ok: false, message: 'perdue', uncertain: true }
    expect(await createThenSave(new FormData(), true, steps(created, lost))).toEqual({ kind: 'created', id: 41, failure: lost })
  })

  it('never saves when the creation was not confirmed', async () => {
    for (const creation of [{ state: 'uncertain', slug: 'x' }, { state: 'blocked', slug: 'x' }, { state: 'conflict' }, { state: 'slug-mismatch' }, { state: 'unavailable' }, { state: 'prepare-failed' }] as const) {
      const sequence = steps(creation)
      expect(await createThenSave(new FormData(), true, sequence), creation.state).toEqual({ kind: 'held', creation })
      expect(sequence.save, creation.state).not.toHaveBeenCalled()
    }
  })
})

describe('what the creation stores', () => {
  it('needs one name or description', () => {
    expect(hasCreationText(emptyProductValues)).toBe(false)
    expect(hasCreationText({ ...emptyProductValues, nameFr: '   ' })).toBe(false)
    for (const field of ['nameFr', 'nameAr', 'descriptionFr', 'descriptionAr'] as const) expect(hasCreationText({ ...emptyProductValues, [field]: 'Bague' }), field).toBe(true)
  })

  it('stores the texts only: photos, collection, scene and prices need the draft save', () => {
    expect(beyondCreation({ ...emptyProductValues, nameFr: 'Bague', slug: 'bague' }, 0)).toBe(false)
    expect(beyondCreation(emptyProductValues, 1)).toBe(true)
    for (const change of [{ collection: '3' }, { scene: '2' }, { price: '1 250,00' }, { customPrice: '900' }, { customPriceReason: 'Remise' }, { pricingMethod: 'custom' }]) {
      expect(beyondCreation({ ...emptyProductValues, ...change }, 0), JSON.stringify(change)).toBe(true)
    }
  })
})
