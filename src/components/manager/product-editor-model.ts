import { parsePriceMinor } from '@/cms/input'
import { scenes } from '@/data/scenes'
import { activePriceMinor } from '@/domain/active-price'
import type { ManagerLanguage } from './language'

// The editor's field rules, in French. The server stays the authority
// (src/cms/input.ts): prices go through its parsePriceMinor, and a unit test
// checks these rules accept exactly what parseProductInput accepts.

export type ProductValues = {
  slug: string
  nameFr: string
  nameAr: string
  descriptionFr: string
  descriptionAr: string
  collection: string
  scene: string
  price: string
  pricingMethod: string
  customPrice: string
  customPriceReason: string
}

export type EditorField = keyof ProductValues | 'photo' | 'altFr' | 'altAr'
export type FieldErrors = Partial<Record<EditorField, string>>
export type StepKey = 'photo' | 'details' | 'price' | 'review'

export const emptyProductValues: ProductValues = { slug: '', nameFr: '', nameAr: '', descriptionFr: '', descriptionAr: '', collection: '', scene: '', price: '', pricingMethod: 'fixed', customPrice: '', customPriceReason: '' }

export const editorSteps: { key: StepKey; label: string; fields: EditorField[] }[] = [
  { key: 'photo', label: 'Photos', fields: ['photo', 'altFr', 'altAr'] },
  { key: 'details', label: 'Détails', fields: ['nameFr', 'descriptionFr', 'nameAr', 'descriptionAr', 'collection', 'scene', 'slug'] },
  { key: 'price', label: 'Prix', fields: ['pricingMethod', 'price', 'customPrice', 'customPriceReason'] },
  { key: 'review', label: 'Vérification', fields: [] },
]

export const fieldLabels: Record<EditorField, string> = {
  photo: 'Photo du bijou',
  altFr: 'Description de la photo (français)',
  altAr: 'Description de la photo (arabe)',
  nameFr: 'Nom du bijou (français)',
  descriptionFr: 'Description (français)',
  nameAr: 'Nom du bijou (arabe)',
  descriptionAr: 'Description (arabe)',
  collection: 'Collection',
  scene: 'Scène',
  slug: 'Référence',
  price: 'Prix fixe de référence',
  pricingMethod: 'Méthode de prix',
  customPrice: 'Prix personnalisé',
  customPriceReason: 'Motif du prix personnalisé',
}

export const fieldLimits = { slug: 120, name: 120, description: 2000, alt: 200 }

export function stepOfField(field: EditorField): number {
  return editorSteps.findIndex((step) => step.fields.includes(field))
}

/** The errors of one step's fields, in reading order. */
export function errorsOfStep(errors: FieldErrors, stepIndex: number): EditorField[] {
  return editorSteps[stepIndex].fields.filter((field) => errors[field])
}

/** All errors, in the order of the steps. */
export function orderedErrorFields(errors: FieldErrors): EditorField[] {
  return editorSteps.flatMap((step) => step.fields).filter((field) => errors[field])
}

/** Digits grouped by threes with commas, then an optional decimal point: "2,900" or "12,345.50". */
const COMMA_GROUPED = /^\d{1,3}(?:,\d{3})+(?:\.\d*)?$/

/**
 * The amount as the owner types it, in the "2900.00" form the server parses. In French and Arabic "2 900,00": spaces
 * dropped, the decimal comma made a point. In English "2,900.00": spaces dropped, and commas dropped only where they
 * group thousands. Any other comma in English ("2,90") stays, so the amount is refused rather than misread.
 */
export function normalizePriceInput(raw: string, language: ManagerLanguage = 'fr'): string {
  const compact = raw.replace(/\s/g, '')
  if (language === 'en') return COMMA_GROUPED.test(compact) ? compact.replace(/,/g, '') : compact
  return compact.replace(',', '.')
}

/** The stored "2900.00" as the field shows it: "2 900,00" (no-break space) in French and Arabic, "2,900.00" in English. */
export function formatPriceInput(stored: string, language: ManagerLanguage = 'fr'): string {
  if (!stored) return ''
  const [whole, fraction = '00'] = stored.split('.')
  if (language === 'en') return `${whole.replace(/\B(?=(\d{3})+$)/g, ',')}.${fraction}`
  return `${whole.replace(/\B(?=(\d{3})+$)/g, '\u00a0')},${fraction}`
}

export function priceMinorOf(raw: string, language: ManagerLanguage = 'fr'): number | null {
  return parsePriceMinor(normalizePriceInput(raw, language))
}

/** The activated calculated price the latest version carries. The form shows it and never edits it. */
export type CalculatedPrice = { readonly amountMinor: number; readonly activationId: number }

/** The active price of what the form holds, the activated calculated price included. */
export function activeMinorOf(values: ProductValues, calculated: CalculatedPrice | null, language: ManagerLanguage = 'fr'): number | null {
  return activePriceMinor({
    pricingMethod: values.pricingMethod, priceMinor: priceMinorOf(values.price, language), customPriceMinor: priceMinorOf(values.customPrice, language), customPriceReason: values.customPriceReason,
    calculatedPriceMinor: calculated?.amountMinor, calculatedActivation: calculated?.activationId,
  })
}

export function pricingMethodLabel(method: string): string {
  return method === 'custom' ? 'prix personnalisé' : method === 'calculated' ? 'prix calculé' : 'prix fixe'
}

function priceError(raw: string, language: ManagerLanguage): string | undefined {
  const price = normalizePriceInput(raw, language)
  if (!price) return 'Saisissez le prix de vente.'
  if (parsePriceMinor(price) !== null) return undefined
  if (/^0+(?:\.0*)?$/.test(price)) return 'Saisissez un prix supérieur à zéro.'
  if (/^\d+\.\d{3,}$/.test(price)) return 'Deux décimales au plus, par ex. 2 900,00.'
  if (/^\d{9,}(?:\.\d*)?$/.test(price)) return 'Huit chiffres avant la virgule au plus.'
  return 'Saisissez un montant positif, par ex. 2 900,00.'
}

function slugError(raw: string): string | undefined {
  const slug = raw.trim()
  if (!slug) return 'Saisissez une référence, par ex. bague-etoile.'
  if (slug.length > fieldLimits.slug) return `Référence trop longue : ${fieldLimits.slug} caractères au plus.`
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ? undefined : 'Minuscules, chiffres et tirets seulement, par ex. bague-etoile.'
}

function textError(raw: string, limit: number, missing: string): string | undefined {
  const value = raw.trim()
  if (!value) return missing
  return value.length > limit ? `Texte trop long : ${limit} caractères au plus.` : undefined
}

type PhotoDescriptions = { altFr: string; altAr: string }

/** The first photo's problem with one description. An empty one counts only when `missing` is given. */
function descriptionError(photos: PhotoDescriptions[], language: keyof PhotoDescriptions, missing?: string): string | undefined {
  for (const photo of photos) {
    const value = photo[language].trim()
    if (!value && missing) return missing
    if (value.length > fieldLimits.alt) return `Texte trop long : ${fieldLimits.alt} caractères au plus.`
  }
  return undefined
}

/**
 * Every rule a complete product must meet. `photoError` comes from the photo step's
 * state, and every photo needs both descriptions.
 */
export function validateProductValues(values: ProductValues, { photoError, photos = [], language = 'fr' }: { photoError?: string; photos?: PhotoDescriptions[]; language?: ManagerLanguage } = {}): FieldErrors {
  const found: FieldErrors = {
    photo: photoError,
    altFr: descriptionError(photos, 'altFr', 'Décrivez cette photo en français : le texte est lu par les lecteurs d’écran.'),
    altAr: descriptionError(photos, 'altAr', 'Décrivez cette photo en arabe : le texte est lu par les lecteurs d’écran.'),
    nameFr: textError(values.nameFr, fieldLimits.name, 'Saisissez le nom en français : il est publié avec le nom arabe.'),
    descriptionFr: textError(values.descriptionFr, fieldLimits.description, 'Saisissez la description en français.'),
    nameAr: textError(values.nameAr, fieldLimits.name, 'Saisissez le nom en arabe : il est publié avec le nom français.'),
    descriptionAr: textError(values.descriptionAr, fieldLimits.description, 'Saisissez la description en arabe.'),
    collection: values.collection ? undefined : 'Choisissez une collection.',
    scene: values.scene ? undefined : 'Choisissez une scène.',
    slug: slugError(values.slug),
    // A calculated price needs no fixed reference; one that is typed must still be valid.
    price: values.pricingMethod === 'calculated' && !normalizePriceInput(values.price, language) ? undefined : priceError(values.price, language),
    customPrice: values.pricingMethod === 'custom' ? priceError(values.customPrice, language) : undefined,
    customPriceReason: values.pricingMethod === 'custom' && !values.customPriceReason.trim() ? 'Saisissez un motif.' : undefined,
  }
  return Object.fromEntries(Object.entries(found).filter(([, message]) => message)) as FieldErrors
}

/**
 * What a draft that is not public must meet: what is present must be valid, and
 * anything may be missing, photo descriptions included (they can follow the upload).
 * `validateProductValues` stays the rule for publishing and for a published product.
 */
export function validateDraftValues(values: ProductValues, { photoError, photos = [], language = 'fr' }: { photoError?: string; photos?: PhotoDescriptions[]; language?: ManagerLanguage } = {}): FieldErrors {
  const present = (raw: string, limit: number) => raw.trim() ? textError(raw, limit, '') : undefined
  const found: FieldErrors = {
    photo: photoError,
    altFr: descriptionError(photos, 'altFr'),
    altAr: descriptionError(photos, 'altAr'),
    nameFr: present(values.nameFr, fieldLimits.name),
    descriptionFr: present(values.descriptionFr, fieldLimits.description),
    nameAr: present(values.nameAr, fieldLimits.name),
    descriptionAr: present(values.descriptionAr, fieldLimits.description),
    slug: values.slug.trim() ? slugError(values.slug) : undefined,
    price: normalizePriceInput(values.price, language) ? priceError(values.price, language) : undefined,
    customPrice: values.customPrice ? priceError(values.customPrice, language) : undefined,
    customPriceReason: values.customPrice && !values.customPriceReason.trim() ? 'Saisissez un motif.' : undefined,
  }
  return Object.fromEntries(Object.entries(found).filter(([, message]) => message)) as FieldErrors
}

/** Whether there is anything to save: one real value, or a photo. An empty form stays refused. */
export function hasDraftContent(values: ProductValues, photoReady: boolean): boolean {
  return photoReady || Boolean(values.nameFr.trim() || values.nameAr.trim() || values.descriptionFr.trim() || values.descriptionAr.trim() || values.collection || values.scene || normalizePriceInput(values.price) || normalizePriceInput(values.customPrice))
}

/** One per form: a retry after a lost answer sends the same reference, so the server refuses a duplicate. */
export function newDraftSlug(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4))
  return `brouillon-${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

/** Proposes a reference from the French name; the owner can still change it. */
export function proposeSlug(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, fieldLimits.slug)
    .replace(/^-+|-+$/g, '')
}

/** The French title of a stored scene key; a key the storefront does not know stays as it is. */
export function sceneLabel(sceneKey: string): string {
  return scenes.find((scene) => scene.id === sceneKey)?.title.fr ?? sceneKey
}

export function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`
}
