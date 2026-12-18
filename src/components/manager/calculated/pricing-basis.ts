// The pricing basis of a new calculated-price draft. Every new draft is an engine v2 draft, in every store currency, USD
// included.
//
// The retailer chooses how the gold is counted (direct: a quote in the selling currency; converted: a quote in another
// currency and one rate of one active source), then the quote and, converted only, the source. Nothing is chosen in
// advance: no mode, no quote and no source, even when only one is offered. The rate is never chosen: it is the
// source's active entry for (quote currency → selling currency), as the server reads it; no other rate, no inverse and
// no cross rate is ever used.
//
// The « Indicatif » per-gram figure is the quote × the rate, computed here in the browser with the exact
// arithmetic, for comparison only: it is never part of the request (`draftRequestV2` takes no such value) and never
// stored. The calculation itself uses the exact quote and rate (engine v2).
//
// Typed amounts are read by the form's language (src/components/manager/typed-decimal.ts): a comma
// typed in Arabic is refused with the one shared message, never guessed. Pure: no React, no clock, no network.

import { MAX_IDENTITY_COMPONENT_LENGTH, type ChargeCategory, type ChargeInput, type Karat, type MethodInput } from '@/domain/calculated-pricing'
import type { CalculatedDraftInputs } from '@/domain/calculated-price-draft'
import { R29_ENGINE_ID, previewOfV2 } from '@/domain/calculated-price-draft-v2'
import { calculatePriceV2, type ChargeInputV2, type PricingErrorV2, type PricingInputV2, type PricingResultV2 } from '@/domain/calculated-pricing-v2'
import { currencyEntry, type RegistryCurrency } from '@/domain/currency-registry'
import { formatScaled, fromScaled, multiply, parseScaledDecimal, roundHalfUpToScale } from '@/domain/exact-rational'
import { RATE_SCALE } from '@/domain/exchange-rate'
import type { CalculatedDraftInputsV2, CalculatedDraftSaveRequestV2 } from '@/server/modules/calculated-prices/draft-request-v2'
import { formatDecimalText, type DraftErrors, type DraftForm } from '../calculated-price-draft-view'
import { usesDecimalComma, type ManagerLanguage } from '../language'
import { FIELD_DECIMAL_MESSAGE, readTypedDecimal } from '../typed-decimal'

export type GoldMode = 'direct' | 'converted'

/** The active quote of one (karat, currency) chain, as the page read it. */
export interface QuoteOption {
  readonly id: number
  readonly karat: Karat
  readonly currency: RegistryCurrency
  readonly revision: number
  readonly amountPerGram: string
  readonly createdAt: string
}

/** An active rate source (a deactivated one is never offered). */
export interface ProfileOption {
  readonly id: number
  readonly kind: string
  readonly label: string
}

/** The active entry of one source for one pair « 1 base = rate quote ». */
export interface RateOption {
  readonly id: number
  readonly profileId: number
  readonly base: RegistryCurrency
  readonly quote: RegistryCurrency
  readonly rate: string
  readonly revision: number
  readonly createdAt: string
  readonly createdBy: string
}

/** What the editor may offer, read on the server from the existing readers (page.tsx). */
export interface PricingChoices {
  /** The store's selling currency; null when it is not a registry currency (no calculation is possible). */
  readonly sellingCurrency: RegistryCurrency | null
  readonly quotes: readonly QuoteOption[]
  readonly profiles: readonly ProfileOption[]
  readonly rates: readonly RateOption[]
  /** The store's rounding step k for the selling currency, in minor units (1: none). */
  readonly increment: number
  /** Deactivated sources: named when the current draft used one, never offered. */
  readonly deactivatedProfiles: readonly ProfileOption[]
}

/** The three choices of the pricing basis, as the form holds them ('' : not chosen). */
export interface BasisForm {
  readonly mode: GoldMode | ''
  readonly quoteId: string
  readonly profileId: string
}

export const EMPTY_BASIS: BasisForm = Object.freeze({ mode: '', quoteId: '', profileId: '' })

/** A source's kind, in words; listed in i18n/dynamic-messages.ts, which the catalogue cannot read from here. */
export const PROFILE_KIND_LABELS: Readonly<Record<string, string>> = Object.freeze({ official: 'officiel', supplier: 'fournisseur', market: 'marché', custom: 'personnalisé' })

export function profileKindLabel(kind: string): string {
  return PROFILE_KIND_LABELS[kind] ?? kind
}

/** The quotes a mode offers for one karat: in the selling currency (direct), or in any other currency (converted). */
export function quoteOptionsFor(choices: PricingChoices, mode: GoldMode, karat: Karat): QuoteOption[] {
  const selling = choices.sellingCurrency
  if (selling === null) return []
  return choices.quotes.filter((quote) => quote.karat === karat && (mode === 'direct' ? quote.currency === selling : quote.currency !== selling))
}

/** The source's active entry for (base → selling currency), or null: no other entry is ever used in its place. */
export function activeRateFor(choices: PricingChoices, profileId: number, base: RegistryCurrency): RateOption | null {
  const selling = choices.sellingCurrency
  if (selling === null) return null
  return choices.rates.find((rate) => rate.profileId === profileId && rate.base === base && rate.quote === selling) ?? null
}

export type BasisState =
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'choose_mode' }
  | { readonly kind: 'choose_karat'; readonly mode: GoldMode }
  | { readonly kind: 'no_quote'; readonly mode: GoldMode; readonly karat: Karat }
  | { readonly kind: 'choose_quote'; readonly mode: GoldMode; readonly karat: Karat; readonly options: readonly QuoteOption[] }
  | { readonly kind: 'choose_profile'; readonly mode: 'converted'; readonly karat: Karat; readonly options: readonly QuoteOption[]; readonly quote: QuoteOption }
  | { readonly kind: 'rate_unavailable'; readonly mode: 'converted'; readonly karat: Karat; readonly options: readonly QuoteOption[]; readonly quote: QuoteOption; readonly profile: ProfileOption }
  | ReadyBasis

export type ReadyBasis =
  | { readonly kind: 'ready'; readonly mode: 'direct'; readonly karat: Karat; readonly options: readonly QuoteOption[]; readonly quote: QuoteOption; readonly profile: null; readonly rate: null }
  | { readonly kind: 'ready'; readonly mode: 'converted'; readonly karat: Karat; readonly options: readonly QuoteOption[]; readonly quote: QuoteOption; readonly profile: ProfileOption; readonly rate: RateOption }

/** Where the retailer stands in the basis: what is still to choose, what is missing, or the complete basis. */
export function resolveBasis(choices: PricingChoices, basis: BasisForm, karat: Karat | null): BasisState {
  if (choices.sellingCurrency === null) return { kind: 'unavailable' }
  if (basis.mode === '') return { kind: 'choose_mode' }
  const mode = basis.mode
  if (karat === null) return { kind: 'choose_karat', mode }
  const options = quoteOptionsFor(choices, mode, karat)
  if (options.length === 0) return { kind: 'no_quote', mode, karat }
  const quote = options.find((option) => String(option.id) === basis.quoteId)
  if (!quote) return { kind: 'choose_quote', mode, karat, options }
  if (mode === 'direct') return { kind: 'ready', mode, karat, options, quote, profile: null, rate: null }
  const profile = choices.profiles.find((each) => String(each.id) === basis.profileId)
  if (!profile) return { kind: 'choose_profile', mode, karat, options, quote }
  const rate = activeRateFor(choices, profile.id, quote.currency)
  if (!rate) return { kind: 'rate_unavailable', mode, karat, options, quote, profile }
  return { kind: 'ready', mode, karat, options, quote, profile, rate }
}

/**
 * « Enregistrer le calcul » shows as disabled until the mode, a quote and, converted, a rate source with an
 * active entry are chosen and the fields read; then while the preview equals the saved draft. In the order the retailer
 * resolves it; null: it can be saved.
 */
export type SaveBlock = 'basis' | 'profile' | 'fields' | 'saved' | 'unavailable'

export function saveBlockOf(state: BasisState, preview: 'ok' | 'incomplete' | 'invalid' | 'basis' | null, sameAsSaved: boolean): SaveBlock | null {
  if (state.kind === 'choose_profile' || state.kind === 'rate_unavailable') return 'profile'
  if (state.kind !== 'ready') return 'basis'
  if (preview !== 'ok') return 'fields'
  return sameAsSaved ? 'saved' : null
}

/** The visible hint next to the button, which it describes (aria-describedby). */
export const SAVE_HINTS: Readonly<Record<SaveBlock | 'ready', string>> = Object.freeze({
  basis: 'Choisissez le mode, puis un cours, pour enregistrer.',
  profile: 'Choisissez une source de taux qui a un taux actif, pour enregistrer.',
  fields: 'Complétez ou corrigez les éléments du calcul pour enregistrer.',
  saved: 'Ce calcul est déjà enregistré.',
  // Outside V3 the editor never saves; saveBlockOf never returns it, the page sets it.
  unavailable: 'Enregistrement indisponible avec cette installation : rien ne peut être enregistré ici.',
  ready: 'Enregistrer ne change aucun prix. Vous pourrez ensuite vérifier et approuver ce calcul.',
})

/**
 * « Indicatif »: the quote converted at the rate, per gram, at the selling currency's per-gram scale (half-up).
 * For comparison on the « Source de taux » panel only; never sent, never stored.
 */
export function indicativePerGram(quote: Pick<QuoteOption, 'amountPerGram' | 'currency'>, rate: Pick<RateOption, 'rate'>, selling: RegistryCurrency): string | null {
  const quoteScale = currencyEntry(quote.currency).arithmetic.perGramScale
  const amount = parseScaledDecimal(quote.amountPerGram, quoteScale)
  const factor = parseScaledDecimal(rate.rate, RATE_SCALE)
  if (!amount.ok || !factor.ok) return null
  const scale = currencyEntry(selling).arithmetic.perGramScale
  return formatScaled(roundHalfUpToScale(multiply(fromScaled(amount.units, quoteScale), fromScaled(factor.units, RATE_SCALE)), scale), scale)
}

/** Engine v2's gold basis for a complete basis: the exact quote and, converted, the exact rate. */
export function goldBasisOf(basis: ReadyBasis): PricingInputV2['gold'] {
  const quote = { karat: basis.quote.karat, currency: basis.quote.currency, amountPerGram: basis.quote.amountPerGram }
  return basis.mode === 'direct'
    ? { mode: 'direct', quote }
    : { mode: 'converted', quote, rate: { base: basis.rate.base, quote: basis.rate.quote, rate: basis.rate.rate } }
}

/** The preview: engine v2 on the typed inputs, the chosen basis and the store's step, exactly as the server repeats it. */
export function previewCalculation(inputs: CalculatedDraftInputsV2, basis: ReadyBasis, choices: PricingChoices): PricingResultV2 | null {
  if (choices.sellingCurrency === null) return null
  return calculatePriceV2({ sellingCurrency: choices.sellingCurrency, ...inputs, gold: goldBasisOf(basis), increment: choices.increment })
}

/**
 * The request of an engine v2 save (src/server/modules/calculated-prices/draft-request-v2.ts), with exactly its fields:
 * the engine, the draft the retailer saw as current, the basis by reference (the server re-reads the quote, the
 * source's active rate and the store's step under its locks), the typed inputs and the preview the retailer saw.
 */
export function draftRequestV2(expectedCurrentDraftId: number | null, basis: ReadyBasis, inputs: CalculatedDraftInputsV2, result: Extract<PricingResultV2, { ok: true }>): CalculatedDraftSaveRequestV2 {
  const quote = { id: basis.quote.id, revision: basis.quote.revision }
  return {
    engine: R29_ENGINE_ID,
    expectedCurrentDraftId,
    gold: basis.mode === 'direct' ? { mode: 'direct', quote } : { mode: 'converted', quote, profile: { id: basis.profile.id } },
    inputs,
    preview: previewOfV2(result.value),
  }
}

// ---- The typed inputs -----------------------------------------------------------------------------------------

const makingField = (form: DraftForm) => (form.makingKind === 'fixed' ? 'making.amount' : 'making.amountPerGram')

/** The text a field shows for a stored decimal: a decimal comma in French, the point in English and Arabic. */
export function typedText(stored: string, language: ManagerLanguage): string {
  return usesDecimalComma(language) ? stored.replace('.', ',') : stored
}

/** Reopens a v2 draft's inputs exactly as stored (the charge keys are React identities). */
export function formFromInputsV2(inputs: CalculatedDraftInputsV2, key: (index: number) => string, language: ManagerLanguage): DraftForm {
  return {
    karat: String(inputs.karat),
    netWeight: typedText(inputs.netWeightGrams, language),
    makingKind: inputs.making.kind,
    making: typedText(inputs.making.kind === 'fixed' ? inputs.making.amount : inputs.making.amountPerGram, language),
    charges: inputs.charges.map((charge, index) => ({
      key: key(index),
      category: charge.category,
      identityKind: charge.identity.kind,
      supplierId: charge.identity.kind === 'invoice_line' ? charge.identity.supplierId : '',
      invoiceId: charge.identity.kind === 'invoice_line' ? charge.identity.invoiceId : '',
      lineId: charge.identity.kind === 'invoice_line' ? charge.identity.lineId : '',
      serviceId: charge.identity.kind === 'service' ? charge.identity.serviceId : '',
      amount: typedText(charge.amount, language),
    })),
    methodKind: inputs.method.kind,
    markup: inputs.method.kind === 'cost_plus' ? typedText(inputs.method.markupPercent, language) : '',
    multiplier: inputs.method.kind === 'gold_multiplier' ? typedText(inputs.method.multiplier, language) : '',
    taxMode: inputs.tax.mode,
    taxRate: typedText(inputs.tax.ratePercent, language),
  }
}

/** Engine v1's inputs as v2 inputs: the same values, its USD amounts under v2's names (a USD store only). */
export function inputsV2FromV1(inputs: CalculatedDraftInputs): CalculatedDraftInputsV2 {
  return {
    karat: inputs.karat,
    netWeightGrams: inputs.netWeightGrams,
    making: inputs.making.kind === 'fixed' ? { kind: 'fixed', amount: inputs.making.amountUsd } : { kind: 'per_gram', amountPerGram: inputs.making.usdPerGram },
    charges: inputs.charges.map((charge: ChargeInput): ChargeInputV2 => ({ category: charge.category, identity: charge.identity, amount: charge.amountUsd })),
    method: inputs.method,
    tax: inputs.tax,
  }
}

/**
 * The editor's field messages, in one object so that the catalogue reads them (i18n/extract-messages.ts) and an Arabic
 * page shows them in Arabic. The bounds, decimals and length messages are built below.
 */
const FIELD_TEXT = {
  karat: 'Choisissez le titre de l’or.',
  method: 'Choisissez une méthode de calcul.',
  netWeight: 'Saisissez le poids net d’or en grammes.',
  making: 'Saisissez la façon (0 si aucune).',
  chargeCategory: 'Choisissez la nature du frais.',
  chargeAmount: 'Saisissez le montant du frais.',
  supplierId: 'Saisissez la référence du fournisseur.',
  invoiceId: 'Saisissez le numéro de facture.',
  lineId: 'Saisissez la ligne de facture.',
  serviceId: 'Saisissez ou générez l’identifiant du service.',
  markup: 'Saisissez la marge en pourcentage (0 si aucune).',
  multiplier: 'Saisissez le multiplicateur.',
  taxRate: 'Saisissez le taux (0 si aucun).',
  decimals: 'Chiffres et une virgule décimale, sans espace, signe ni séparateur de milliers.',
  notAUuid: 'Identifiant de service attendu au format UUID (générez-en un).',
  invalidCharacter: 'Caractères invisibles ou de contrôle refusés.',
  identityRequired: 'Saisissez cette référence.',
  belowMinimum: 'Le prix calculé serait inférieur à la plus petite unité de la monnaie : il ne peut pas être enregistré.',
  unrepresentable: 'Le prix calculé dépasse ce que le gestionnaire peut représenter exactement.',
  option: 'Choisissez une option.',
  basis: 'Le cours, la source de taux ou l’arrondi choisis ne permettent pas ce calcul. Vérifiez vos choix.',
  refused: 'Ce calcul est refusé. Vérifiez les éléments saisis.',
} as const

/**
 * The typed form as engine v2's inputs, or the field messages. A required field left empty names itself; a comma typed
 * in Arabic gets the shared typed-decimal message; anything else is handed on as typed (a French comma read as the
 * point), so the engine's own checks decide digits, scale and bounds.
 */
export function inputsFromFormV2(form: DraftForm, language: ManagerLanguage): { readonly ok: true; readonly inputs: CalculatedDraftInputsV2 } | { readonly ok: false; readonly errors: DraftErrors } {
  const errors: Record<string, string> = {}
  const karat = Number(form.karat)
  if (![18, 21, 22, 24].includes(karat)) errors.karat = FIELD_TEXT.karat
  if (!form.methodKind) errors['method.kind'] = FIELD_TEXT.method
  const decimal = (field: string, text: string, required: string): string => {
    if (!text.trim()) { errors[field] = required; return '' }
    const typed = readTypedDecimal(text, language)
    if (typed.ok) return typed.text
    if (typed.reason === 'decimal_comma') errors[field] = FIELD_DECIMAL_MESSAGE
    return text.trim()
  }
  const present = (field: string, text: string, required: string): string => {
    if (!text.trim()) errors[field] = required
    return text
  }
  const netWeightGrams = decimal('netWeightGrams', form.netWeight, FIELD_TEXT.netWeight)
  const making = decimal(makingField(form), form.making, FIELD_TEXT.making)
  const charges = form.charges.map((charge, index): ChargeInputV2 => {
    const field = `charges[${index}]`
    if (!charge.category) errors[`${field}.category`] = FIELD_TEXT.chargeCategory
    const amount = decimal(`${field}.amount`, charge.amount, FIELD_TEXT.chargeAmount)
    const identity: ChargeInputV2['identity'] = charge.identityKind === 'invoice_line'
      ? {
        kind: 'invoice_line',
        supplierId: present(`${field}.identity.supplierId`, charge.supplierId, FIELD_TEXT.supplierId),
        invoiceId: present(`${field}.identity.invoiceId`, charge.invoiceId, FIELD_TEXT.invoiceId),
        lineId: present(`${field}.identity.lineId`, charge.lineId, FIELD_TEXT.lineId),
      }
      : { kind: 'service', serviceId: present(`${field}.identity.serviceId`, charge.serviceId, FIELD_TEXT.serviceId) }
    return { category: charge.category as ChargeCategory, identity, amount }
  })
  let method: MethodInput | null = null
  if (form.methodKind === 'cost_plus') method = { kind: 'cost_plus', markupPercent: decimal('method.markupPercent', form.markup, FIELD_TEXT.markup) }
  if (form.methodKind === 'gold_multiplier') method = { kind: 'gold_multiplier', multiplier: decimal('method.multiplier', form.multiplier, FIELD_TEXT.multiplier) }
  const ratePercent = decimal('tax.ratePercent', form.taxRate, FIELD_TEXT.taxRate)
  if (Object.keys(errors).length || method === null) return { ok: false, errors }
  return {
    ok: true,
    inputs: {
      karat: karat as Karat,
      netWeightGrams,
      making: form.makingKind === 'fixed' ? { kind: 'fixed', amount: making } : { kind: 'per_gram', amountPerGram: making },
      charges,
      method,
      tax: { mode: form.taxMode, ratePercent },
    },
  }
}

// ---- Engine v2's refusals, in words, on its field paths ------------------------------------------------------

function boundText(value: string, field: string, currency: RegistryCurrency): string {
  if (field.startsWith('method.markupPercent') || field.startsWith('tax.ratePercent')) return `${formatDecimalText(value)} %`
  if (field === 'netWeightGrams') return `${formatDecimalText(value)} g`
  if (field === 'method.multiplier') return formatDecimalText(value)
  if (field.endsWith('amountPerGram')) return `${formatDecimalText(value)} ${currency}/g`
  return `${formatDecimalText(value)} ${currency}`
}

/** Engine v2's errors as French messages on the form's fields; the basis and the result get their own anchors. */
export function draftErrorsFromEngineV2(errors: readonly PricingErrorV2[], currency: RegistryCurrency): DraftErrors {
  const messages: Record<string, string> = {}
  for (const error of errors) {
    let field: string = error.field
    let message: string
    switch (error.code) {
      case 'invalid_decimal':
        message = error.reason === 'excess_scale' ? `${error.maxScale === 0 ? 'Aucune décimale' : `${error.maxScale} décimale${error.maxScale > 1 ? 's' : ''} au maximum`}, sans zéro inutile.` : FIELD_TEXT.decimals
        break
      case 'out_of_range':
        message = error.minInclusive
          ? `Doit être au moins ${boundText(error.min, error.field, currency)} et au plus ${boundText(error.max, error.field, currency)}.`
          : `Doit être supérieur à ${boundText(error.min, error.field, currency)} et au plus ${boundText(error.max, error.field, currency)}.`
        break
      case 'unsupported_charge_category': message = FIELD_TEXT.chargeCategory; break
      case 'invalid_charge_identity':
        message = error.reason === 'not_a_uuid' ? FIELD_TEXT.notAUuid
          : error.reason === 'too_long' ? `${MAX_IDENTITY_COMPONENT_LENGTH} caractères au maximum.`
            : error.reason === 'invalid_character' ? FIELD_TEXT.invalidCharacter
              : FIELD_TEXT.identityRequired
        break
      case 'duplicate_charge_identity':
        message = `Même identité que le frais ${error.duplicateOf + 1} : un même frais ne peut pas être compté deux fois.`
        break
      case 'below_minimum_price':
        field = 'result'
        message = FIELD_TEXT.belowMinimum
        break
      case 'unrepresentable_amount':
        field = 'result'
        message = FIELD_TEXT.unrepresentable
        break
      case 'unsupported_karat':
      case 'quote_karat_mismatch': field = 'karat'; message = FIELD_TEXT.karat; break
      case 'unsupported_option': message = FIELD_TEXT.option; break
      case 'quote_currency_mismatch':
      case 'rate_required':
      case 'rate_not_allowed':
      case 'rate_pair_mismatch':
      case 'unsupported_currency':
      case 'invalid_increment':
        field = 'basis'
        message = FIELD_TEXT.basis
        break
      default:
        field = 'result'
        message = FIELD_TEXT.refused
    }
    if (!messages[field]) messages[field] = message
  }
  return messages
}

/** The fields in the order of the form, for moving focus to the first error. */
export function orderedErrorFieldsV2(form: DraftForm): string[] {
  const fields = ['basis', 'karat', 'netWeightGrams', makingField(form)]
  form.charges.forEach((_, index) => fields.push(`charges[${index}].category`, `charges[${index}].identity`, `charges[${index}].identity.supplierId`, `charges[${index}].identity.invoiceId`, `charges[${index}].identity.lineId`, `charges[${index}].identity.serviceId`, `charges[${index}].amount`))
  fields.push('method.kind', 'method.markupPercent', 'method.multiplier', 'tax.mode', 'tax.ratePercent', 'result')
  return fields
}

