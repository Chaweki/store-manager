import { describe, expect, it } from 'vitest'

import { isDraftSlug, parseProductDraftInput, parseProductInput } from '@/cms/input'

import { emptyProductValues, formatPriceInput, hasDraftContent, newDraftSlug, normalizePriceInput, orderedErrorFields, priceMinorOf, proposeSlug, sceneLabel, stepOfField, validateDraftValues, validateProductValues, type ProductValues } from './product-editor-model'

const complete: ProductValues = {
  slug: 'bague-etoile', nameFr: 'Bague Étoile', nameAr: 'خاتم نجمة', descriptionFr: 'Une pièce fictive.', descriptionAr: 'قطعة خيالية.',
  collection: '1', scene: '2', price: '2 900,00', pricingMethod: 'fixed', customPrice: '', customPriceReason: '',
}
const described = { altFr: 'Photo générée par IA', altAr: 'صورة مولدة' }

function serverVerdict(values: ProductValues): 'accepted' | 'refused' {
  const form = new FormData()
  for (const [key, value] of Object.entries(values)) form.set(key, key === 'price' ? normalizePriceInput(value) : value)
  form.set('photos', JSON.stringify([{ id: 1, ...described }]))
  return typeof parseProductInput(form) === 'string' ? 'refused' : 'accepted'
}

describe('validateProductValues', () => {
  it('accepts a complete product', () => {
    expect(validateProductValues(complete)).toEqual({})
  })

  it('reports every missing field in step order and sends nothing partial', () => {
    const errors = validateProductValues(emptyProductValues, { photoError: 'Ajoutez une photo.', photos: [{ altFr: '', altAr: '' }] })
    expect(orderedErrorFields(errors)).toEqual(['photo', 'altFr', 'altAr', 'nameFr', 'descriptionFr', 'nameAr', 'descriptionAr', 'collection', 'scene', 'slug', 'price'])
  })

  it('names a missing Arabic field in the design\'s words', () => {
    expect(validateProductValues({ ...complete, nameAr: '   ' }).nameAr).toBe('Saisissez le nom en arabe : il est publié avec le nom français.')
  })

  it('needs both descriptions on every photo, not only the first', () => {
    expect(validateProductValues(complete, { photos: [described, described] })).toEqual({})
    expect(validateProductValues(complete, { photos: [described, { ...described, altAr: ' ' }] }).altAr).toBe('Décrivez cette photo en arabe : le texte est lu par les lecteurs d’écran.')
    expect(validateProductValues(complete, { photos: [{ ...described, altFr: '' }, described] }).altFr).toBe('Décrivez cette photo en français : le texte est lu par les lecteurs d’écran.')
    expect(validateProductValues(complete, { photos: [{ ...described, altAr: 'x'.repeat(201) }] }).altAr).toBe('Texte trop long : 200 caractères au plus.')
  })

  it.each([
    ['0', 'Saisissez un prix supérieur à zéro.'],
    ['0,00', 'Saisissez un prix supérieur à zéro.'],
    ['2 900,005', 'Deux décimales au plus, par ex. 2 900,00.'],
    ['123 456 789,00', 'Huit chiffres avant la virgule au plus.'],
    ['-5', 'Saisissez un montant positif, par ex. 2 900,00.'],
    ['2.900,00', 'Saisissez un montant positif, par ex. 2 900,00.'],
    ['abc', 'Saisissez un montant positif, par ex. 2 900,00.'],
    ['', 'Saisissez le prix de vente.'],
  ])('refuses the price %j', (price, message) => {
    expect(validateProductValues({ ...complete, price }).price).toBe(message)
  })

  // The client rules must not let through what the server refuses, or refuse what it accepts.
  it.each<[string, Partial<ProductValues>]>([
    ['complete', {}],
    ['comma price', { price: '123,45' }],
    ['dot price', { price: '123.45' }],
    ['grouped price', { price: '12 345,6' }],
    ['largest price', { price: '99999999,99' }],
    ['nine digits', { price: '100000000' }],
    ['leading zero', { price: '0123' }],
    ['zero', { price: '0' }],
    ['three decimals', { price: '1,234' }],
    ['upper-case slug', { slug: 'Bague' }],
    ['accented slug', { slug: 'bagué' }],
    ['double hyphen', { slug: 'a--b' }],
    ['trailing hyphen', { slug: 'a-' }],
    ['long slug', { slug: 'a'.repeat(121) }],
    ['longest slug', { slug: 'a'.repeat(120) }],
    ['blank name', { nameFr: '  ' }],
    ['long name', { nameAr: 'خ'.repeat(121) }],
    ['longest name', { nameAr: 'خ'.repeat(120) }],
    ['long description', { descriptionFr: 'x'.repeat(2001) }],
    ['no collection', { collection: '' }],
    ['no scene', { scene: '' }],
  ])('agrees with parseProductInput: %s', (_case, change) => {
    const values = { ...complete, ...change }
    expect(Object.keys(validateProductValues(values)).length === 0 ? 'accepted' : 'refused').toBe(serverVerdict(values))
  })
})

describe('validateDraftValues', () => {
  const draftVerdict = (values: ProductValues, photo = false) => {
    const form = new FormData()
    for (const [key, value] of Object.entries(values)) form.set(key, key === 'price' ? normalizePriceInput(value) : value)
    return typeof parseProductDraftInput(form, photo) === 'string' ? 'refused' : 'accepted'
  }

  it('lets everything be missing', () => {
    expect(validateDraftValues(emptyProductValues)).toEqual({})
  })

  it.each([
    ['a long name', { nameFr: 'x'.repeat(121) }, 'nameFr'],
    ['a long Arabic description', { descriptionAr: 'x'.repeat(2001) }, 'descriptionAr'],
    ['a bad reference', { slug: 'Bague' }, 'slug'],
    ['a zero price', { price: '0' }, 'price'],
    ['too many decimals', { price: '10,005' }, 'price'],
  ])('still refuses %s', (_case, change, field) => {
    expect(Object.keys(validateDraftValues({ ...emptyProductValues, ...change }))).toEqual([field])
    expect(draftVerdict({ ...emptyProductValues, nameAr: 'خاتم', slug: 'bague', ...change })).toBe('refused')
  })

  it('lets a photo\'s descriptions follow its upload, and still limits their length', () => {
    expect(validateDraftValues(emptyProductValues, { photos: [{ altFr: '', altAr: '' }] })).toEqual({})
    expect(validateDraftValues(emptyProductValues, { photos: [{ altFr: 'x'.repeat(201), altAr: '' }] }).altFr).toBe('Texte trop long : 200 caractères au plus.')
  })

  it('reports a photo that was refused or is still being checked', () => {
    expect(validateDraftValues(emptyProductValues, { photoError: 'Refusée.' }).photo).toBe('Refusée.')
  })

  it('agrees with the server on what is empty', () => {
    expect(hasDraftContent(emptyProductValues, false)).toBe(false)
    expect(draftVerdict({ ...emptyProductValues, slug: 'brouillon-1a2b3c4d' })).toBe('refused')
    expect(hasDraftContent({ ...emptyProductValues, slug: 'bague' }, false)).toBe(false)
    expect(hasDraftContent({ ...emptyProductValues, price: '10' }, false)).toBe(true)
    expect(draftVerdict({ ...emptyProductValues, slug: 'bague', price: '10' })).toBe('accepted')
    expect(hasDraftContent(emptyProductValues, true)).toBe(true)
    expect(draftVerdict({ ...emptyProductValues, slug: 'bague' }, true)).toBe('accepted')
  })

  it('generates a reference it can recognize, and that no name proposes by accident in a normal form', () => {
    const slug = newDraftSlug()
    expect(isDraftSlug(slug)).toBe(true)
    expect(slug).not.toBe(newDraftSlug())
    expect(isDraftSlug('brouillon-de-bague')).toBe(false)
  })
})

describe('prices', () => {
  it('turns French input into the format the server parses', () => {
    expect(normalizePriceInput('2 900,50')).toBe('2900.50')
    expect(normalizePriceInput('2 900,50')).toBe('2900.50')
    expect(normalizePriceInput('2 900,50')).toBe('2900.50')
    expect(priceMinorOf('2 900,50')).toBe(290050)
  })

  it('shows a stored price in French without changing its value', () => {
    expect(formatPriceInput('2900.00')).toBe('2 900,00')
    expect(formatPriceInput('123.45')).toBe('123,45')
    expect(formatPriceInput('')).toBe('')
    expect(priceMinorOf(formatPriceInput('1234567.89'))).toBe(123456789)
  })
})

describe('proposeSlug', () => {
  it.each([
    ['Bague Étoile', 'bague-etoile'],
    ['  Cœur & Âme !  ', 'coeur-ame'],
    ['خاتم', ''],
  ])('%s', (name, slug) => {
    expect(proposeSlug(name)).toBe(slug)
  })

  it('never ends on a hyphen when cut to the limit', () => {
    const slug = proposeSlug(`${'a'.repeat(119)} b`)
    expect(slug).toHaveLength(119)
    expect(slug.endsWith('-')).toBe(false)
  })
})

describe('labels and steps', () => {
  it('gives the French scene title and keeps an unknown key', () => {
    expect(sceneLabel('new-arrivals')).toBe('Nouveautés')
    expect(sceneLabel('rings')).toBe('Bagues')
    expect(sceneLabel('unknown-scene')).toBe('unknown-scene')
  })

  it('finds the step of a field', () => {
    expect(stepOfField('altAr')).toBe(0)
    expect(stepOfField('slug')).toBe(1)
    expect(stepOfField('price')).toBe(2)
  })
})

describe('custom price publication requirements', () => {
  it('requires the retained reference, custom amount and reason for complete products', () => {
    const custom = { ...complete, pricingMethod: 'custom', customPrice: '80,00', customPriceReason: 'Décision' }
    expect(validateProductValues({ ...custom, price: '' }).price).toBeTruthy()
    expect(validateProductValues({ ...custom, customPrice: '' }).customPrice).toBeTruthy()
    expect(validateProductValues({ ...custom, customPriceReason: ' ' }).customPriceReason).toBeTruthy()
    expect(validateProductValues(custom).price).toBeUndefined()
    expect(validateDraftValues({ ...custom, price: '', customPrice: '', customPriceReason: '' }).customPrice).toBeUndefined()
    expect(validateProductValues({ ...custom, pricingMethod: 'fixed' }).customPrice).toBeUndefined()
  })
})
