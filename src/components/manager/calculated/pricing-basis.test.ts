import { describe, expect, it } from 'vitest'

import { R29_ENGINE_ID } from '@/domain/calculated-price-draft-v2'
import type { GoldQuoteRecordV2 } from '@/domain/gold-quote-v2'
import { parseCalculatedDraftSaveRequestV2, type CalculatedDraftInputsV2 } from '@/server/modules/calculated-prices/draft-request-v2'
import type { ExchangeRateRecord } from '@/server/modules/pricing-reference/exchange-rates'
import type { RateProfileRecord } from '@/server/modules/pricing-reference/profiles'
import type { StoreRulesRevisionRecord } from '@/server/modules/pricing-reference/store-rules'
import type { PricingErrorV2 } from '@/domain/calculated-pricing-v2'
import { emptyCharge, emptyDraftForm, type DraftForm } from '../calculated-price-draft-view'
import { translateText } from '../i18n/translate'
import { FIELD_DECIMAL_MESSAGE } from '../typed-decimal'
import { DRAFT_REFUSALS_V2, draftOutcomeV2, saveStatusForReadiness } from './draft-outcome-v2'
import { EMPTY_BASIS, draftErrorsFromEngineV2, draftRequestV2, indicativePerGram, inputsFromFormV2, previewCalculation, resolveBasis, type BasisForm, type PricingChoices, type ReadyBasis } from './pricing-basis'
import { legacyQuotesOf, pricingChoicesOf, referenceStateOf, type PricingReferenceRecords } from './reference-state'

// The pricing basis of a new engine v2 draft, on fictional reference records: what the editor offers, that nothing is
// chosen in advance, the exact request body (the basis by reference, never the « Indicatif » figure), the typed-decimal
// rule's comma in Arabic and the save route's answers. Fictional values only.

const author = { id: 1, label: 'proprietaire@example.test' }
const AT = '2026-12-01T09:00:00.000Z'
const LATER = '2026-12-02T09:00:00.000Z'

function quote(id: number, karat: 18 | 21 | 22 | 24, currency: GoldQuoteRecordV2['currency'], revision: number, amountPerGram: string, supersededAt: string | null = null): GoldQuoteRecordV2 {
  return { id, karat, currency, form: currency === 'USD' ? 'legacy' : 'stated', revision, amountPerGram, createdAt: AT, createdBy: author, supersedes: revision > 1 ? id - 1 : null, supersededAt }
}
function profile(id: number, label: string, deactivated = false): RateProfileRecord {
  return { id, kind: 'supplier', label, createdAt: AT, createdBy: author, deactivation: deactivated ? { at: LATER, by: author } : null }
}
function rate(id: number, profileId: number, revision: number, value: string, supersededAt: string | null = null): ExchangeRateRecord {
  return { id, profileId, base: 'EUR', quote: 'DZD', rate: value, revision, supersedes: revision > 1 ? id - 1 : null, supersededAt, createdAt: AT, createdBy: author }
}

const records: PricingReferenceRecords = {
  storeCurrency: 'DZD',
  quotes: [
    quote(1, 18, 'EUR', 1, '98.2000', LATER),
    quote(2, 18, 'EUR', 2, '100.0000'),
    quote(3, 18, 'DZD', 1, '15200.0000'),
    quote(4, 22, 'EUR', 1, '122.2000'),
    quote(6, 18, 'USD', 1, '62.0000'),
  ],
  profiles: [profile(4, 'Atelier Sud (fictif)'), profile(5, 'Banque A (fictive)'), profile(6, 'Ancienne source (fictive)', true)],
  rates: [rate(7, 4, 1, '150.0000000000', LATER), rate(8, 4, 2, '152.2500000000'), rate(10, 6, 1, '148.0000000000')],
  storeRules: { id: 2, revision: 2, increments: { DZD: 10000 }, supersedes: 1, supersededAt: null, createdAt: AT, createdBy: author } satisfies StoreRulesRevisionRecord,
}
const choices = pricingChoicesOf(records)

function form(values: Partial<DraftForm>): DraftForm {
  return { ...emptyDraftForm(), karat: '18', netWeight: '4,2', makingKind: 'fixed', making: '5000', methodKind: 'cost_plus', markup: '25', taxMode: 'exclusive', taxRate: '0', ...values }
}

function ready(basis: BasisForm): ReadyBasis {
  const state = resolveBasis(choices, basis, 18)
  if (state.kind !== 'ready') throw new Error(`fixture basis must be complete, got ${state.kind}`)
  return state
}

describe('the editor\'s offer (reference-state.ts)', () => {
  it('offers active quotes, active sources and their active entries, and the store\'s step', () => {
    expect(choices.sellingCurrency).toBe('DZD')
    expect(choices.quotes.map((each) => each.id)).toEqual([2, 6, 3, 4])
    expect(choices.profiles.map((each) => each.id)).toEqual([4, 5])
    expect(choices.deactivatedProfiles.map((each) => each.id)).toEqual([6])
    expect(choices.rates.map((each) => each.id)).toEqual([8])
    expect(choices.rates[0]).toMatchObject({ createdBy: author.label })
    expect(choices.increment).toBe(10000)
  })

  it('offers no calculation for a currency outside the registry, and no step without a rule', () => {
    const outside = pricingChoicesOf({ ...records, storeCurrency: 'XYZ' })
    expect(outside.sellingCurrency).toBeNull()
    expect(outside.increment).toBe(1)
    expect(resolveBasis(outside, { mode: 'direct', quoteId: '3', profileId: '' }, 18)).toEqual({ kind: 'unavailable' })
    expect(pricingChoicesOf({ ...records, storeRules: null }).increment).toBe(1)
  })

  it('gives the evaluator the superseded and deactivated flags, and engine v1 the USD quotes only', () => {
    const reference = referenceStateOf(records)
    expect(reference.quotes.find((each) => each.id === 1)?.superseded).toBe(true)
    expect(reference.quotes.find((each) => each.id === 2)?.superseded).toBe(false)
    expect(reference.profiles.find((each) => each.id === 6)?.deactivated).toBe(true)
    expect(reference.rates.find((each) => each.id === 7)?.superseded).toBe(true)
    expect(reference.storeRules).toEqual({ id: 2, revision: 2, increments: { DZD: 10000 } })
    expect(legacyQuotesOf(records.quotes).map((each) => each.id)).toEqual([6])
  })
})

describe('the pricing basis: nothing is chosen in advance', () => {
  it('asks for the mode first, even with one quote and one source on offer', () => {
    const single: PricingChoices = { ...choices, quotes: choices.quotes.filter((each) => each.id === 2), profiles: choices.profiles.filter((each) => each.id === 4) }
    expect(EMPTY_BASIS).toEqual({ mode: '', quoteId: '', profileId: '' })
    expect(resolveBasis(single, EMPTY_BASIS, 18)).toEqual({ kind: 'choose_mode' })
    expect(resolveBasis(single, { mode: 'converted', quoteId: '', profileId: '' }, 18)).toMatchObject({ kind: 'choose_quote' })
    expect(resolveBasis(single, { mode: 'converted', quoteId: '2', profileId: '' }, 18)).toMatchObject({ kind: 'choose_profile' })
  })

  it('direct: quotes in the selling currency only; no source and no rate', () => {
    expect(resolveBasis(choices, { mode: 'direct', quoteId: '', profileId: '' }, null)).toEqual({ kind: 'choose_karat', mode: 'direct' })
    const state = resolveBasis(choices, { mode: 'direct', quoteId: '', profileId: '' }, 18)
    expect(state.kind === 'choose_quote' && state.options.map((each) => each.id)).toEqual([3])
    expect(resolveBasis(choices, { mode: 'direct', quoteId: '2', profileId: '' }, 18)).toMatchObject({ kind: 'choose_quote' })
    expect(ready({ mode: 'direct', quoteId: '3', profileId: '4' })).toMatchObject({ mode: 'direct', quote: { id: 3 }, profile: null, rate: null })
    expect(resolveBasis(choices, { mode: 'direct', quoteId: '', profileId: '' }, 22)).toEqual({ kind: 'no_quote', mode: 'direct', karat: 22 })
  })

  it('converted: the source\'s active entry for the pair, never another rate, an inverse or a deactivated source', () => {
    const state = resolveBasis(choices, { mode: 'converted', quoteId: '', profileId: '' }, 18)
    expect(state.kind === 'choose_quote' && state.options.map((each) => each.id)).toEqual([2, 6])
    expect(resolveBasis(choices, { mode: 'converted', quoteId: '2', profileId: '5' }, 18)).toMatchObject({ kind: 'rate_unavailable', profile: { id: 5 } })
    expect(resolveBasis(choices, { mode: 'converted', quoteId: '2', profileId: '6' }, 18)).toMatchObject({ kind: 'choose_profile' })
    expect(resolveBasis(choices, { mode: 'converted', quoteId: '6', profileId: '4' }, 18)).toMatchObject({ kind: 'rate_unavailable' })
    expect(ready({ mode: 'converted', quoteId: '2', profileId: '4' })).toMatchObject({ mode: 'converted', quote: { id: 2 }, profile: { id: 4 }, rate: { id: 8, rate: '152.2500000000' } })
  })
})

describe('the save request (draft-request-v2.ts)', () => {
  const typed = inputsFromFormV2(form({}), 'fr')
  if (!typed.ok) throw new Error('fixture form must read')
  const inputs: CalculatedDraftInputsV2 = typed.inputs

  it('sends the basis by reference and the preview, with exactly the route\'s fields; the server parser accepts it', () => {
    const basis = ready({ mode: 'converted', quoteId: '2', profileId: '4' })
    const preview = previewCalculation(inputs, basis, choices)
    if (!preview?.ok) throw new Error('fixture inputs must price')
    const request = draftRequestV2(41, basis, inputs, preview)
    expect(Object.keys(request).sort()).toEqual(['engine', 'expectedCurrentDraftId', 'gold', 'inputs', 'preview'])
    expect(request.engine).toBe(R29_ENGINE_ID)
    expect(request.expectedCurrentDraftId).toBe(41)
    expect(request.gold).toEqual({ mode: 'converted', quote: { id: 2, revision: 2 }, profile: { id: 4 } })
    expect(request.preview).toEqual({ netMinor: preview.value.netMinor.toString(), taxMinor: preview.value.taxMinor.toString(), grossMinor: preview.value.grossMinor.toString(), belowValuationBasis: preview.value.belowValuationBasis })
    expect(BigInt(request.preview.grossMinor) % 10000n).toBe(0n)
    const parsed = parseCalculatedDraftSaveRequestV2(JSON.parse(JSON.stringify(request)))
    expect(parsed).toEqual({ ok: true, request })
  })

  it('never sends the « Indicatif » figure, the rate or the quote amount', () => {
    const basis = ready({ mode: 'converted', quoteId: '2', profileId: '4' })
    if (basis.mode !== 'converted') throw new Error('fixture basis must be converted')
    const indicative = indicativePerGram(basis.quote, basis.rate, 'DZD')
    expect(indicative).toMatch(/^15225(\.0+)?$/)
    const preview = previewCalculation(inputs, basis, choices)
    if (!preview?.ok) throw new Error('fixture inputs must price')
    const body = JSON.stringify(draftRequestV2(null, basis, inputs, preview))
    expect(body).not.toContain('15225')
    expect(body).not.toContain('152.25')
    expect(body).not.toContain('100.0000')
    expect(body).not.toMatch(/indicati|"rate"|amountPerGram/i)
  })

  it('direct: the quote only', () => {
    const basis = ready({ mode: 'direct', quoteId: '3', profileId: '' })
    const preview = previewCalculation(inputs, basis, choices)
    if (!preview?.ok) throw new Error('fixture inputs must price')
    const request = draftRequestV2(null, basis, inputs, preview)
    expect(request.gold).toEqual({ mode: 'direct', quote: { id: 3, revision: 1 } })
    expect(request.expectedCurrentDraftId).toBeNull()
    expect(parseCalculatedDraftSaveRequestV2(JSON.parse(JSON.stringify(request))).ok).toBe(true)
  })
})

describe('typed amounts by language', () => {
  it('reads a French decimal comma as the point', () => {
    const typed = inputsFromFormV2(form({ netWeight: '4,2', taxRate: '5,5' }), 'fr')
    expect(typed.ok && typed.inputs).toMatchObject({ netWeightGrams: '4.2', tax: { ratePercent: '5.5' } })
  })

  it('refuses a comma typed in Arabic with the one shared message, never guessed', () => {
    const typed = inputsFromFormV2(form({ netWeight: '4,2', making: '5000' }), 'ar')
    expect(typed.ok).toBe(false)
    expect(!typed.ok && typed.errors.netWeightGrams).toBe(FIELD_DECIMAL_MESSAGE)
    expect(FIELD_DECIMAL_MESSAGE).toBe('Utilisez le point pour les décimales, par exemple 152.25')
    const point = inputsFromFormV2(form({ netWeight: '4.2' }), 'ar')
    expect(point.ok && point.inputs.netWeightGrams).toBe('4.2')
  })

  it('names a required field left empty', () => {
    const typed = inputsFromFormV2(form({ netWeight: ' ', methodKind: '' }), 'fr')
    expect(!typed.ok && typed.errors).toMatchObject({ netWeightGrams: 'Saisissez le poids net d’or en grammes.', 'method.kind': 'Choisissez une méthode de calcul.' })
  })
})

describe('the save route\'s answers (draft-outcome-v2.ts)', () => {
  it('believes a save only with its ids, and each named refusal only on 409', () => {
    expect(draftOutcomeV2(200, { status: 'saved', draftId: 12, revision: 3 })).toEqual({ status: 'saved', draftId: 12, revision: 3 })
    expect(draftOutcomeV2(200, { status: 'saved', draftId: 0, revision: 3 })).toEqual({ status: 'failed' })
    expect(draftOutcomeV2(200, { status: 'saved' })).toEqual({ status: 'failed' })
    for (const refusal of DRAFT_REFUSALS_V2) expect(draftOutcomeV2(409, { status: refusal })).toEqual({ status: refusal })
    expect(draftOutcomeV2(409, { status: 'something_else' })).toEqual({ status: 'failed' })
    expect(draftOutcomeV2(200, { status: 'rate_changed' })).toEqual({ status: 'failed' })
    expect(draftOutcomeV2(400, null)).toEqual({ status: 'invalid' })
    expect(draftOutcomeV2(404, null)).toEqual({ status: 'not_found' })
    expect(draftOutcomeV2(500, { status: 'saved', draftId: 1, revision: 1 })).toEqual({ status: 'failed' })
  })

  it('tells the readiness section that the reference moved for each engine v2 refusal', () => {
    for (const status of ['profile_unavailable', 'rate_unavailable', 'rate_changed', 'store_rules_changed'] as const) expect(saveStatusForReadiness(status)).toBe('quote_changed')
    for (const status of ['saved', 'conflict', 'quote_changed', 'unchanged', 'invalid', 'failed'] as const) expect(saveStatusForReadiness(status)).toBe(status)
  })
})

describe('the editor\'s messages in Arabic', () => {
  const LRI = String.fromCodePoint(0x2066)
  const inArabic = (message: string) => {
    const arabic = translateText('ar', message)
    expect(arabic.startsWith(LRI), `no Arabic for « ${message} »`).toBe(false)
    expect(arabic, message).toMatch(/\p{Script=Arabic}/u)
  }

  it('names every empty required field in Arabic', () => {
    const empty = { ...emptyDraftForm(), methodKind: 'cost_plus' as const, taxRate: '', charges: [emptyCharge('a'), { ...emptyCharge('b'), identityKind: 'service' as const }] }
    const result = inputsFromFormV2(empty, 'ar')
    expect(result.ok).toBe(false)
    const messages = result.ok ? [] : Object.values(result.errors)
    expect(messages.length).toBeGreaterThanOrEqual(10)
    for (const message of messages) inArabic(message)
    const noMethod = inputsFromFormV2({ ...emptyDraftForm(), methodKind: '' }, 'ar')
    for (const message of noMethod.ok ? [] : Object.values(noMethod.errors)) inArabic(message)
  })

  it('says every engine v2 refusal in Arabic, the built ones with their values', () => {
    const errors: PricingErrorV2[] = [
      { code: 'invalid_decimal', field: 'netWeightGrams', reason: 'excess_scale', maxScale: 3 },
      { code: 'invalid_decimal', field: 'netWeightGrams', reason: 'excess_scale', maxScale: 0 },
      { code: 'invalid_decimal', field: 'netWeightGrams', reason: 'malformed', maxScale: 3 },
      { code: 'out_of_range', field: 'netWeightGrams', min: '0.001', minInclusive: true, max: '100000' },
      { code: 'out_of_range', field: 'method.markupPercent', min: '0', minInclusive: false, max: '500' },
      { code: 'unsupported_charge_category', field: 'charges[0].category', allowed: [] },
      ...(['not_a_uuid', 'too_long', 'invalid_character', 'empty'] as const).map((reason): PricingErrorV2 => ({ code: 'invalid_charge_identity', field: 'charges[0].identity.serviceId', reason })),
      { code: 'duplicate_charge_identity', field: 'charges[1].identity', duplicateOf: 0 },
      { code: 'below_minimum_price', field: 'grossMinor', minimum: '1' },
      { code: 'unrepresentable_amount', field: 'grossMinor', maximum: '1' },
      { code: 'unsupported_karat', field: 'karat', supported: [] },
      { code: 'unsupported_option', field: 'method.kind', allowed: [] },
      { code: 'rate_required', field: 'rate' },
      { code: 'invalid_type', field: 'inputs', expected: 'object' },
    ]
    for (const error of errors) for (const message of Object.values(draftErrorsFromEngineV2([error], 'DZD'))) inArabic(message)
  })
})
