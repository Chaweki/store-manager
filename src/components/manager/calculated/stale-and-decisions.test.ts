import { createHash } from 'node:crypto'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

import { parseApprovalRequestV2 } from '@/cms/calculated-price-approvals'
import { parseActivationRequest } from '@/cms/calculated-price-verdict'
import { R29_ENGINE_ID, calculationDigestTextV2, evidenceOfV2, previewOfV2, type DraftBindingsV2 } from '@/domain/calculated-price-draft-v2'
import { calculatePriceV2 } from '@/domain/calculated-pricing-v2'
import type { GoldQuoteRecordV2 } from '@/domain/gold-quote-v2'
import type { CalculatedDraftRecordV2, CalculatedPriceApprovalRecordV2 } from '@/server/modules/calculated-prices/any-engine'
import type { CalculatedDraftInputsV2 } from '@/server/modules/calculated-prices/draft-request-v2'
import { assessAnyEngineReadiness, engineInputOfV2, type ApprovalBindingV2, type DraftReadinessV2 } from '@/server/modules/calculated-prices/readiness-v2'
import type { ExchangeRateRecord } from '@/server/modules/pricing-reference/exchange-rates'
import type { RateProfileRecord } from '@/server/modules/pricing-reference/profiles'
import type { StoreRulesRevisionRecord } from '@/server/modules/pricing-reference/store-rules'
import { ACTIVATION_STATEMENT_VERSION_V2 } from '../calculated-price-activation-contract-v2'
import { assessCalculatedPriceActivationV2 } from '../calculated-price-activation-state'
import type { SellingFacts } from '../calculated-price-approval-contract'
import { APPROVAL_STALE_REASONS_V2, APPROVAL_STATEMENT_VERSION_V2 } from '../calculated-price-approval-contract-v2'
import { ManagerLanguageProvider } from '../useManagerLanguage'
import { CalculatedPriceDraftEditorV2, EDITOR_ID } from './CalculatedPriceDraftEditorV2'
import { CalculatedPriceReadinessV2 } from './CalculatedPriceReadinessV2'
import { activationRequestV2, approvalRequestV2 } from './decision-bodies'
import { moneyText } from './money-text'
import { SAVE_HINTS, resolveBasis, saveBlockOf } from './pricing-basis'
import { pricingChoicesOf, referenceStateOf, type PricingReferenceRecords } from './reference-state'
import { StaleApprovalNotice, staleReasonText } from './StaleApprovalNotice'
import { staleRecoveryOf } from './stale-recovery'
import { T } from '../i18n/T'
import { arabicOf } from '../i18n/translate'

// Engine v2's stale approval and decisions, on one fictional converted draft (gold 18 carats in EUR, converted to DZD by
// source n° 4, rounded to 100 DZD): the facts of each stale reason and the way back, the notice's text, the exact
// approval and activation bodies (statements v2, the check-box label never sent), the activation target, and the editor
// that chooses nothing in advance. Fictional values only.

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
const author = { id: 1, label: 'proprietaire@example.test' }
const AT = '2026-12-01T09:00:00.000Z'
const LATER = '2026-12-02T09:00:00.000Z'
const strip = (html: string) => html.replace(/<[^>]+>/g, '').replace(/[⁦-⁩]/g, '').replace(/&#x27;/g, '\'')

function quote(id: number, revision: number, amountPerGram: string, supersededAt: string | null = null): GoldQuoteRecordV2 {
  return { id, karat: 18, currency: 'EUR', form: 'stated', revision, amountPerGram, createdAt: AT, createdBy: author, supersedes: revision > 1 ? id - 1 : null, supersededAt }
}
function profile(id: number, label: string, deactivated = false): RateProfileRecord {
  return { id, kind: 'supplier', label, createdAt: AT, createdBy: author, deactivation: deactivated ? { at: LATER, by: author } : null }
}
function rate(id: number, revision: number, value: string, supersededAt: string | null = null): ExchangeRateRecord {
  return { id, profileId: 4, base: 'EUR', quote: 'DZD', rate: value, revision, supersedes: revision > 1 ? id - 1 : null, supersededAt, createdAt: AT, createdBy: author }
}
const rules = (revision: number, increment: number): StoreRulesRevisionRecord => ({ id: revision, revision, increments: { DZD: increment }, supersedes: revision > 1 ? revision - 1 : null, supersededAt: null, createdAt: AT, createdBy: author })

const approvedTime: PricingReferenceRecords = { storeCurrency: 'DZD', quotes: [quote(2, 2, '100.0000')], profiles: [profile(4, 'Atelier Sud (fictif)')], rates: [rate(8, 2, '152.2500000000')], storeRules: rules(2, 10000) }
const rateReplaced: PricingReferenceRecords = { ...approvedTime, rates: [rate(8, 2, '152.2500000000', LATER), rate(9, 3, '155.0000000000')] }
const sourceDeactivated: PricingReferenceRecords = { ...approvedTime, profiles: [profile(4, 'Atelier Sud (fictif)', true)] }
const roundingChanged: PricingReferenceRecords = { ...approvedTime, storeRules: rules(3, 5000) }
const quoteReplaced: PricingReferenceRecords = { ...approvedTime, quotes: [quote(2, 2, '100.0000', LATER), quote(3, 3, '101.0000')] }

const inputs: CalculatedDraftInputsV2 = {
  karat: 18, netWeightGrams: '4.2', making: { kind: 'fixed', amount: '5000' }, charges: [], method: { kind: 'cost_plus', markupPercent: '25' }, tax: { mode: 'exclusive', ratePercent: '0' },
}
const bindings: DraftBindingsV2 = {
  quote: { quoteId: 2, karat: 18, currency: 'EUR', revision: 2, amountPerGram: '100.0000' },
  profile: { profileId: 4, kind: 'supplier', label: 'Atelier Sud (fictif)' },
  rateEntry: { rateEntryId: 8, revision: 2, base: 'EUR', quote: 'DZD', rate: '152.2500000000', direction: 'reference_to_selling' },
  storeRules: { kind: 'revision', revisionId: 2, revision: 2, increment: 10000 },
}
const draft: CalculatedDraftRecordV2 = (() => {
  const pricing = { sellingCurrency: 'DZD' as const, mode: 'converted' as const, bindings, inputs }
  const result = calculatePriceV2(engineInputOfV2(pricing))
  if (!result.ok) throw new Error('fixture inputs must price')
  return {
    pricingEngine: R29_ENGINE_ID, id: 41, productId: 9, revision: 2, supersedes: 40, supersededAt: null, createdAt: AT, createdBy: author, ...pricing,
    result: previewOfV2(result.value), evidence: evidenceOfV2(result.value), digest: sha256(calculationDigestTextV2(bindings, result.value)),
  }
})()
const facts: SellingFacts = { status: 'published', pricingMethod: 'fixed', priceMinor: 8_500_000, customPriceMinor: null, calculatedPriceMinor: null, currency: 'DZD' }

describe('a stale engine v2 approval: the facts and the way back (stale-recovery.ts)', () => {
  it('fixture: 4.2 g × 100 EUR × 152.25, plus 5 000 DZD, plus 25 %, rounded to 100 DZD', () => {
    expect(draft.result).toEqual({ netMinor: '8620000', taxMinor: '0', grossMinor: '8620000', belowValuationBasis: false })
  })

  it('rate replaced: the bound and the current entry of the same source, and today\'s indicative price', () => {
    const recovery = staleRecoveryOf(draft, ['rate_changed'], draft.result.grossMinor, referenceStateOf(rateReplaced))
    expect(recovery.lead).toMatchObject({ reason: 'rate_changed', profileLabel: 'Atelier Sud (fictif)', bound: { id: 8, rate: '152.2500000000' }, current: { id: 9, rate: '155.0000000000' } })
    expect(recovery.preview).toMatchObject({ grossMinor: '8760000', rate: { id: 9 }, increment: 10000 })
    expect(recovery.approvedGrossMinor).toBe('8620000')
  })

  it('lists the guided reasons in the notice\'s order and the others in words; the lead is the first', () => {
    const recovery = staleRecoveryOf(draft, ['quote_changed', 'selling_price_changed', 'engine_changed', 'rate_changed'], '8620000', referenceStateOf(rateReplaced))
    expect(recovery.guided.map((each) => each.reason)).toEqual(['rate_changed', 'quote_changed', 'engine_changed'])
    expect(recovery.others).toEqual(['selling_price_changed'])
    expect(recovery.lead?.reason).toBe('rate_changed')
  })

  it('source deactivated: named, and no indicative price (a new draft needs the retailer\'s own choice)', () => {
    const recovery = staleRecoveryOf(draft, ['profile_changed'], '8620000', referenceStateOf(sourceDeactivated))
    expect(recovery.lead).toEqual({ reason: 'profile_changed', profile: { id: 4, label: 'Atelier Sud (fictif)', kind: 'supplier' }, deactivated: true })
    expect(recovery.preview).toBeNull()
  })

  it('rounding changed: the bound and the current step; quote replaced: the current quote of the same chain', () => {
    const rounding = staleRecoveryOf(draft, ['store_rounding_changed'], '8620000', referenceStateOf(roundingChanged))
    expect(rounding.lead).toEqual({ reason: 'store_rounding_changed', currency: 'DZD', bound: 10000, current: 5000 })
    expect(rounding.preview).toMatchObject({ increment: 5000 })
    const replaced = staleRecoveryOf(draft, ['quote_changed'], '8620000', referenceStateOf(quoteReplaced))
    expect(replaced.lead).toMatchObject({ reason: 'quote_changed', bound: { id: 2, amountPerGram: '100.0000' }, current: { id: 3, amountPerGram: '101.0000' } })
  })

  it('the notice says what changed, what stays, and opens the editor; nothing is chosen or sent', () => {
    const recovery = staleRecoveryOf(draft, ['rate_changed'], '8620000', referenceStateOf(rateReplaced))
    const notice = createElement(StaleApprovalNotice, { draft, approvalId: 7, reasons: ['rate_changed'], recovery, sellingFacts: facts, deactivatedAt: null })
    const html = renderToStaticMarkup(notice)
    const text = strip(html)
    expect(html).toContain('data-reasons="rate_changed"')
    expect(html).toContain(`href="#${EDITOR_ID}"`)
    expect(text).toContain('Cette approbation n’est plus valable')
    expect(text).toContain('Le taux de change a changé')
    expect(text).toContain('Ce qui reste en place')
    expect(text).toContain('Indicatif')
    expect(html).not.toMatch(/<form|<button|type="submit"/)
    const arabic = strip(renderToStaticMarkup(createElement(ManagerLanguageProvider, { language: 'ar' }, notice)))
    expect(arabic).toContain('لم يعد هذا الاعتماد ساريًا')
    expect(arabic).toContain('تغيّر سعر الصرف')
  })

  it('in Arabic, the notice\'s safe sentence holds its price on sale in Arabic too, with no French left', () => {
    const recovery = staleRecoveryOf(draft, ['rate_changed'], '8620000', referenceStateOf(rateReplaced))
    const cases: readonly (readonly [SellingFacts, string])[] = [[facts, 'السعر الثابت'], [{ ...facts, pricingMethod: 'calculated', calculatedPriceMinor: 8_620_000 }, 'السعر المحسوب'], [{ ...facts, pricingMethod: 'custom', customPriceMinor: 8_000_000 }, 'السعر المخصص']]
    for (const [sellingFacts, method] of cases) {
      const html = renderToStaticMarkup(createElement(ManagerLanguageProvider, { language: 'ar' }, createElement(StaleApprovalNotice, { draft, approvalId: 7, reasons: ['rate_changed'], recovery, sellingFacts, deactivatedAt: null })))
      const start = html.indexOf('v2-stale__safe')
      const safe = html.slice(start, html.indexOf('</p>', start))
      expect(strip(safe)).toContain('لم يُفعِّل هذا التغيير شيئًا ولم ينشر شيئًا.')
      expect(strip(safe)).toContain(method)
      expect(safe, method).not.toContain('lang="fr"')
    }
  })

  it('every stale reason of either engine, and a replaced approval, has its Arabic; none shows in French', () => {
    const texts = [...APPROVAL_STALE_REASONS_V2.map(staleReasonText), 'l’approbation a été remplacée ou corrigée']
    expect(texts.filter((text) => arabicOf(text) === null), 'add them to i18n/ar (and to dynamic-messages.ts)').toEqual([])
    const html = renderToStaticMarkup(createElement(ManagerLanguageProvider, { language: 'ar' }, createElement(T, null, staleReasonText('selling_price_changed'))))
    expect(html).toBe('تغيّر سعر البيع أو نشر القطعة')
  })
})

const binding: ApprovalBindingV2 = {
  calculation: { draftId: draft.id, draftRevision: draft.revision, calculationDigest: draft.digest },
  sellingCurrency: 'DZD', mode: 'converted', bindings,
  approved: { netMinor: '8620000', taxMinor: '0', grossMinor: '8620000' },
  tax: { mode: 'exclusive', ratePercent: '0.0000' },
  overlapReviewIds: [5], basisAcknowledgementId: null, sellingPrice: facts, expectedApprovalId: null,
}

describe('the approval and activation bodies (decision-bodies.ts)', () => {
  it('approval: the calculation by reference, statement v2, tax.confirmed only; the server parser accepts it', () => {
    const request = approvalRequestV2(binding, 'AE')
    expect(Object.keys(request).sort()).toEqual(['approved', 'basisAcknowledgementId', 'calculation', 'engine', 'expectedApprovalId', 'overlapReviewIds', 'sellingPrice', 'statementVersion', 'tax'])
    expect(request.statementVersion).toBe(APPROVAL_STATEMENT_VERSION_V2)
    expect(request.tax).toEqual({ mode: 'exclusive', ratePercent: '0.0000', statedJurisdiction: 'AE', confirmed: true })
    const body = JSON.stringify(request)
    expect(body).not.toMatch(/Je confirme|152\.25|"rate"|"profile"|storeRules/)
    expect(parseApprovalRequestV2(JSON.parse(body))).toEqual(request)
  })

  const live = {
    id: 7, productId: 9, draftId: draft.id, draftRevision: draft.revision, calculationDigest: draft.digest, sellingCurrency: 'DZD', mode: 'converted', bindings,
    approved: binding.approved, pricingEngine: R29_ENGINE_ID,
  } as unknown as CalculatedPriceApprovalRecordV2
  const readiness = (state: 'approved' | 'stale', staleReasons: string[] = []) => ({ draft, approval: { state, live, staleReasons, binding: null }, checks: [{ id: 'quote_current', outcome: 'satisfied' }] }) as unknown as DraftReadinessV2
  const fixedVersion = { pricingMethod: 'fixed', calculatedPriceMinor: null, calculatedActivation: null, updatedAt: '2026-12-02T10:00:00.000Z' }

  it('activation: offered for the live, valid approval only, once; the body has statement v2 and the parser accepts it', () => {
    const offered = assessCalculatedPriceActivationV2({ readiness: readiness('approved'), latest: fixedVersion, main: { status: 'published', ...fixedVersion }, sellingFacts: facts, activations: [] })
    expect(offered.state).toEqual({ kind: 'none' })
    expect(offered.target).toMatchObject({ approvalId: 7, draftId: 41, quote: { id: 2, revision: 2 }, sellingCurrency: 'DZD', grossMinor: '8620000', replaced: facts, latestUpdatedAt: fixedVersion.updatedAt })
    expect(assessCalculatedPriceActivationV2({ readiness: readiness('stale', ['rate_changed']), latest: fixedVersion, main: null, sellingFacts: facts, activations: [] }).target).toBeNull()
    expect(assessCalculatedPriceActivationV2({ readiness: null, latest: fixedVersion, main: null, sellingFacts: facts, activations: [] }).target).toBeNull()
    const activated = { id: 3, productId: 9, approvalId: 7, amountBasis: 'gross', amountMinor: 8_620_000, statementVersion: ACTIVATION_STATEMENT_VERSION_V2, statementDigest: 'c'.repeat(64), authSignedInAt: LATER, activatedBy: author, activatedAt: LATER, pricingEngine: R29_ENGINE_ID, pricingCurrency: 'DZD' } as const
    const once = assessCalculatedPriceActivationV2({ readiness: readiness('approved'), latest: { ...fixedVersion, pricingMethod: 'calculated', calculatedActivation: 3 }, main: null, sellingFacts: facts, activations: [activated] })
    expect(once.state).toMatchObject({ kind: 'draft', activation: { id: 3 } })
    expect(once.target).toBeNull()

    if (!offered.target) throw new Error('target expected')
    const request = activationRequestV2(offered.target)
    expect(request.statementVersion).toBe(ACTIVATION_STATEMENT_VERSION_V2)
    expect(request.amount).toEqual({ basis: 'gross', minor: '8620000' })
    expect(parseActivationRequest(JSON.parse(JSON.stringify(request)))).toEqual(request)
  })
})

// The revision this fixture's draft supersedes: the chain 40 → 41, so `draft` is a later revision.
const first: CalculatedDraftRecordV2 = { ...draft, id: 40, revision: 1, supersedes: null, supersededAt: AT }
const editorOf = (drafts: readonly CalculatedDraftRecordV2[], writable = true) => renderToStaticMarkup(createElement(CalculatedPriceDraftEditorV2, {
  product: { id: 9, name: 'Bague fictive' }, choices: pricingChoicesOf(approvedTime), drafts, evaluatedAt: AT, submit: async () => ({ status: 'failed' as const }), writable,
}))
const describedText = (html: string, testId: string) => {
  const control = html.match(new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`))?.[0] ?? ''
  const id = /aria-describedby="([^"]+)"/.exec(control)?.[1] ?? '(none)'
  return strip(html.match(new RegExp(`<p[^>]*id="${id}"[^>]*>.*?</p>`))?.[0] ?? '')
}

describe('the editor chooses nothing in advance, on every draft', () => {
  it('a first draft: the mode choice with no option checked, no quote and no rate source', () => {
    const html = editorOf([])
    const modes = html.match(/<input[^>]*name="calc-gold-mode"[^>]*>/g) ?? []
    expect(modes).toHaveLength(2)
    for (const input of modes) expect(input).not.toContain('checked')
    expect(html).not.toContain('name="calc-quote"')
    expect(html).not.toContain('id="calc-profile"')
    expect(strip(html)).toContain('Rien n’est choisi à l’avance')
    expect(html).toContain(`id="${EDITOR_ID}"`)
  })

  it('a later revision (41 after 40) reopens its product facts as engine v1 does, never its mode, quote or rate source', () => {
    const html = editorOf([first, draft])
    const modes = html.match(/<input[^>]*name="calc-gold-mode"[^>]*>/g) ?? []
    expect(modes).toHaveLength(2)
    for (const input of modes) expect(input).not.toContain('checked')
    expect(html).not.toContain('name="calc-quote"')
    expect(html).not.toContain('id="calc-profile"')
    expect(html).not.toMatch(/<input[^>]*name="calc-quote"[^>]*checked/)
    // The product facts, reopened as CalculatedPriceDraftEditor.tsx's `savedForm` does: the weight in the typed form.
    expect(html).toMatch(/<input[^>]*id="calc-netWeightGrams"[^>]*value="4,2"/)
  })

  it('« Enregistrer le calcul » shows as disabled, described by the visible hint (V2 Button aria-disabled)', () => {
    for (const html of [editorOf([]), editorOf([first, draft])]) {
      const save = html.match(/<button[^>]*data-testid="calc-save"[^>]*>/)?.[0] ?? ''
      expect(save).toContain('aria-disabled="true"')
      expect(save).not.toMatch(/\sdisabled=""/)
      expect(describedText(html, 'calc-save')).toBe('Choisissez le mode, puis un cours, pour enregistrer.')
    }
  })
})

describe('what still blocks the save, in the order the retailer resolves it (saveBlockOf)', () => {
  const choices = pricingChoicesOf({ ...approvedTime, profiles: [profile(4, 'Atelier Sud (fictif)'), profile(5, 'Banque fictive')] })
  const state = (mode: '' | 'direct' | 'converted', quoteId = '', profileId = '') => resolveBasis(choices, { mode, quoteId, profileId }, 18)

  it('mode, quote, then a source with an active rate, then the fields, then a change from the saved draft', () => {
    expect(saveBlockOf(state(''), 'basis', false)).toBe('basis')
    expect(saveBlockOf(state('direct'), 'basis', false)).toBe('basis')
    expect(saveBlockOf(state('converted'), 'basis', false)).toBe('basis')
    expect(saveBlockOf(state('converted', '2'), 'basis', false)).toBe('profile')
    expect(state('converted', '2', '5').kind).toBe('rate_unavailable')
    expect(saveBlockOf(state('converted', '2', '5'), 'basis', false)).toBe('profile')
    expect(saveBlockOf(state('converted', '2', '4'), 'incomplete', false)).toBe('fields')
    expect(saveBlockOf(state('converted', '2', '4'), 'invalid', false)).toBe('fields')
    expect(saveBlockOf(state('converted', '2', '4'), 'ok', true)).toBe('saved')
    expect(saveBlockOf(state('converted', '2', '4'), 'ok', false)).toBeNull()
    expect(SAVE_HINTS.basis).toBe('Choisissez le mode, puis un cours, pour enregistrer.')
  })
})

describe('the whole engine v2 readiness section (CalculatedPriceReadinessV2), on the evaluator\'s own assessment', () => {
  const reference = referenceStateOf(approvedTime)
  const selling = { state: 'published', minor: 8_500_000, currency: 'DZD', method: 'fixed' } as const
  const section = (language: 'fr' | 'ar') => {
    const assessment = assessAnyEngineReadiness({ productId: 9, drafts: [first, draft], reviews: [], acknowledgements: [], approvals: [], reference, selling, sellingFacts: facts, digest: sha256 })
    const element = createElement(CalculatedPriceReadinessV2, {
      productId: 9, productName: 'Bague fictive', assessment, reference, profileDeactivatedAt: {}, quoteCreatedAt: { 2: AT }, selling, sellingFacts: facts,
      ownerEmail: 'proprietaire@example.test', activations: [], latest: null, main: null, pendingEdits: false, evaluatedAt: AT,
    })
    return { assessment, html: renderToStaticMarkup(createElement(ManagerLanguageProvider, { language }, element)) }
  }

  it('renders the current revision with its amounts through formatMoney, and approves nothing', () => {
    const { assessment, html } = section('fr')
    expect(assessment.kind).toBe('assessed')
    const text = strip(html)
    expect(html).toContain('data-engine="v2"')
    expect(text).toContain('Préparation à l’approbation')
    expect(text).toContain(moneyText('8620000', 'DZD', 'fr'))
    expect(text).toContain(moneyText(8_500_000, 'DZD', 'fr'))
    expect(text).not.toContain('$US')
    expect(html).not.toMatch(/<form|type="submit"/)
  })

  it('renders in Arabic too, with the same amounts in the Arabic format', () => {
    const { html } = section('ar')
    const text = strip(html)
    expect(text).toContain('الاعتماد')
    expect(text).toContain(moneyText('8620000', 'DZD', 'ar'))
  })

  it('in Arabic, its checks and what lifts a blocker show no French', () => {
    const { html } = section('ar')
    for (const id of ['readiness-checks', 'readiness-blockers']) {
      const start = html.indexOf(`data-testid="${id}"`)
      if (start < 0) continue
      const list = html.slice(start, html.indexOf('</ul>', start))
      expect(list.length).toBeGreaterThan(100)
      expect(list, id).not.toContain('lang="fr"')
    }
    expect(strip(html)).toContain('يقبل محرك الحساب العناصر المحفوظة مع السعر المرتبط.')
  })
})

describe('outside V3 the editor saves nothing and says why', () => {
  it('both save buttons show as disabled, described by the « unavailable » hint, under an explanation', () => {
    for (const html of [editorOf([], false), editorOf([first, draft], false)]) {
      for (const testId of ['calc-save', 'calc-save-bar']) {
        expect(html.match(new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`))?.[0] ?? '').toContain('aria-disabled="true"')
        expect(describedText(html, testId)).toBe(SAVE_HINTS.unavailable)
      }
      expect(strip(html)).toContain('Modifications indisponibles')
      expect(strip(html)).toContain('Le calcul s’affiche en lecture seule')
    }
  })

  it('on V3 the explanation is absent and the hint is the basis hint', () => {
    const html = editorOf([], true)
    expect(strip(html)).not.toContain('Modifications indisponibles')
    expect(describedText(html, 'calc-save')).toBe(SAVE_HINTS.basis)
  })
})
