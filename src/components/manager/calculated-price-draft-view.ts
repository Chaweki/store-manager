import { CALCULATED_PRICING_BOUNDS, CHARGE_CATEGORIES, type ChargeCategory, type TaxMode } from '@/domain/calculated-pricing'
import { formatScaled, type Rational } from '@/domain/exact-rational'

// French presentation of calculated-price drafts. Amounts are
// formatted from exact decimal strings or exact fractions, never from a binary
// number. The form keeps the owner's text; the only change before the engine
// sees it is one decimal comma read as a point, as the gold-rate page does.

const usd = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 20 })
// ECMA-402 formats exact decimal strings; the ES2022 TypeScript library omits that overload (see domain/money.ts).
const formatDecimal = usd.format as (value: number | `${number}`) => string
const plain = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 20 })
const formatPlain = plain.format as (value: number | `${number}`) => string
const nbsp = (text: string) => text.replace(/ /g, ' ')

/** "1 234,56 $US" from a cent amount stored as integer text. */
export function formatUsdMinor(minor: string): string {
  return nbsp(formatDecimal(formatScaled(BigInt(minor), 2) as `${number}`))
}

/** A plain decimal from the engine's canonical text, French style: "12,500" stays "12,5". */
export function formatDecimalText(canonical: string): string {
  return nbsp(formatPlain(canonical as `${number}`))
}

/** How many decimal places a reduced fraction needs, or null when its decimal expansion never ends. */
function terminatingScale(value: Rational): number | null {
  let denominator = value.denominator
  let twos = 0, fives = 0
  while (denominator % 2n === 0n) { denominator /= 2n; twos++ }
  while (denominator % 5n === 0n) { denominator /= 5n; fives++ }
  return denominator === 1n ? Math.max(twos, fives) : null
}

export type ExactAmount = { readonly text: string; readonly exact: boolean }

/**
 * An exact intermediate in dollars. A terminating fraction is shown in full
 * (at least two decimals); a repeating one, which only an inclusive tax
 * extraction produces, is shown rounded half-up to ten decimals with "≈".
 */
export function formatExactUsd(value: Rational): ExactAmount {
  const scale = terminatingScale(value)
  if (scale !== null) {
    const shown = Math.max(scale, 2)
    return { text: nbsp(formatDecimal(formatScaled(value.numerator * (10n ** BigInt(shown)) / value.denominator, shown) as `${number}`)), exact: true }
  }
  const units = (value.numerator * (10n ** 10n) * 2n + value.denominator) / (value.denominator * 2n)
  return { text: `≈ ${nbsp(formatDecimal(formatScaled(units, 10) as `${number}`))}`, exact: false }
}

/** Reads the owner's typed decimal: surrounding white space ignored, one decimal comma read as a point. The engine judges the rest. */
export function ownerDecimal(text: string): string {
  return text.trim().replace(',', '.')
}

/** The stored text shown back in the form: the point becomes a comma again. */
export function typedDecimal(stored: string): string {
  return stored.replace('.', ',')
}

export const chargeCategoryLabels: Record<ChargeCategory, string> = {
  gemstone: 'Pierres',
  setting: 'Sertissage',
  finishing: 'Finition',
  certification: 'Certification',
  packaging: 'Emballage',
  third_party_production: 'Production par un tiers',
}

export const taxModeLabels: Record<TaxMode, string> = {
  exclusive: 'Hors taxe : la taxe s’ajoute au résultat',
  inclusive: 'Taxe comprise : le résultat inclut la taxe',
}

export type MakingKind = 'fixed' | 'per_gram'
export type MethodKind = 'cost_plus' | 'gold_multiplier'
export type IdentityKind = 'invoice_line' | 'service'

export interface ChargeForm {
  readonly key: string
  readonly category: string
  readonly identityKind: IdentityKind
  readonly supplierId: string
  readonly invoiceId: string
  readonly lineId: string
  readonly serviceId: string
  readonly amount: string
}

export interface DraftForm {
  readonly karat: string
  readonly netWeight: string
  readonly makingKind: MakingKind
  readonly making: string
  readonly charges: readonly ChargeForm[]
  readonly methodKind: MethodKind | ''
  readonly markup: string
  readonly multiplier: string
  readonly taxMode: TaxMode
  readonly taxRate: string
}

/**
 * The form of a product with no draft yet. Nothing is prefilled except the tax
 * mode and rate: new calculated products start hors taxe at 0 %, an owner
 * decision recorded as a draft starting point, never as a legally valid rate.
 */
export function emptyDraftForm(): DraftForm {
  return { karat: '', netWeight: '', makingKind: 'fixed', making: '', charges: [], methodKind: '', markup: '', multiplier: '', taxMode: 'exclusive', taxRate: '0' }
}

export function emptyCharge(key: string): ChargeForm {
  return { key, category: '', identityKind: 'invoice_line', supplierId: '', invoiceId: '', lineId: '', serviceId: '', amount: '' }
}

/** Form errors keyed by the engine's field paths ("netWeightGrams", "charges[2].amountUsd"), plus "karat" and "method.kind". */
export type DraftErrors = Readonly<Record<string, string>>

/** Field ids in form order, so the first error can be focused. */
export function orderedErrorFields(form: DraftForm): string[] {
  const fields = ['karat', 'netWeightGrams', form.makingKind === 'fixed' ? 'making.amountUsd' : 'making.usdPerGram']
  form.charges.forEach((_, index) => fields.push(`charges[${index}].category`, `charges[${index}].identity`, `charges[${index}].identity.supplierId`, `charges[${index}].identity.invoiceId`, `charges[${index}].identity.lineId`, `charges[${index}].identity.serviceId`, `charges[${index}].amountUsd`))
  fields.push('method.kind', 'method.markupPercent', 'method.multiplier', 'tax.mode', 'tax.ratePercent', 'result')
  return fields
}

/** The DOM id of a field path ("charges[2].amountUsd" → "calc-charges-2-amountUsd"). */
export function fieldId(field: string): string {
  return `calc-${field.replace(/\[(\d+)\]/g, '-$1').replace(/\./g, '-')}`
}

export function draftRevisionLabel(revision: number): string {
  return `Révision ${revision}`
}

export const bounds = CALCULATED_PRICING_BOUNDS
export const chargeCategories = CHARGE_CATEGORIES
