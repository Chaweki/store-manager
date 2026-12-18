// The « Prix » first-use list: every state the list can show, computed from the readers' records only, and failing
// closed when the records disagree. Then the list as the page shows it, in French and in Arabic, with every amount
// through the shared formatters.
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/link', () => ({ default: ({ children, href, className }: { children: ReactNode; href: string; className?: string }) => createElement('a', { href, className }, children) }))

import type { RegistryCurrency } from '../../../domain/currency-registry'
import type { Karat } from '../../../domain/gold-quote'
import type { GoldQuoteRecordV2 } from '../../../domain/gold-quote-v2'
import type { ProfileInput, RateInput, StoreRulesInput } from '../reference/reference-view'
import { ManagerLanguageProvider } from '../useManagerLanguage'
import { FirstUseList } from './FirstUseList'
import { firstUseOf, type FirstUseInput, type FirstUseView } from './first-use'

const owner = { id: 1, label: 'proprietaire@exemple.test' }
const quote = (id: number, karat: Karat, currency: RegistryCurrency, amountPerGram: string, chain: { revision?: number; supersedes?: number | null; supersededAt?: string | null; createdAt?: string } = {}): GoldQuoteRecordV2 => ({
  id, karat, currency, form: currency === 'USD' ? 'legacy' : 'stated', revision: chain.revision ?? 1, amountPerGram,
  createdAt: chain.createdAt ?? '2026-12-01T09:00:00.000Z', createdBy: owner, supersedes: chain.supersedes ?? null, supersededAt: chain.supersededAt ?? null,
})
const profile = (id: number, label: string, deactivated = false): ProfileInput => ({
  id, kind: 'official', label, createdAt: '2026-11-28T10:00:00.000Z', createdBy: owner,
  deactivation: deactivated ? { at: '2026-11-30T10:00:00.000Z', by: owner } : null,
})
const rate = (id: number, profileId: number, base: RegistryCurrency, quoteCurrency: RegistryCurrency, value: string, superseded = false): RateInput => ({
  id, profileId, base, quote: quoteCurrency, rate: value, revision: 1, supersededAt: superseded ? '2026-12-03T09:40:00.000Z' : null, createdAt: '2026-12-01T09:40:00.000Z', createdBy: owner,
})
const rules = (id: number, increments: StoreRulesInput['increments'], superseded = false): StoreRulesInput => ({
  id, revision: id, increments, supersededAt: superseded ? '2026-12-01T15:10:00.000Z' : null, createdAt: '2026-11-20T11:02:00.000Z', createdBy: owner,
})

// The page's examples (fictional): 18 carats at 100,0000 € and 15 200,0000 DZD per gram, « Banque A (fictive) »,
// 1 EUR = 150,0000 DZD, a 100 DZD step (10 000 minor units).
const EUR_18 = quote(1, 18, 'EUR', '100.0000')
const DZD_18 = quote(2, 18, 'DZD', '15200.0000')
const BANK_A = profile(1, 'Banque A (fictive)')
const EUR_DZD = rate(2, 1, 'EUR', 'DZD', '150.0000000000')
const STEP_100 = rules(1, { DZD: 10000 })

const input = (overrides: Partial<FirstUseInput> = {}): FirstUseInput => ({ currency: 'DZD', quotes: [], profiles: [], rates: [], storeRules: [], ...overrides })

describe('first-use list · its states', () => {
  it('« Rien n’est prêt »: no quote, so one step is required to begin; rates not needed yet; no rounding', () => {
    expect(firstUseOf(input())).toEqual({
      layout: 'list', currency: 'DZD', status: { kind: 'start', done: 0, required: 1 },
      quote: { state: 'missing' }, rate: { state: 'not_yet' }, rounding: { state: 'none' },
    })
  })

  it('a quote in EUR for a store selling in DZD needs a source and its rate: 1 of 2 required', () => {
    expect(firstUseOf(input({ quotes: [EUR_18, DZD_18] }))).toEqual({
      layout: 'list', currency: 'DZD', status: { kind: 'progress', done: 1, required: 2 },
      quote: { state: 'done', codes: true, karats: [{ karat: 18, quotes: [{ currency: 'EUR', amountPerGram: '100.0000' }, { currency: 'DZD', amountPerGram: '15200.0000' }] }] },
      rate: { state: 'missing', currency: 'EUR' }, rounding: { state: 'none' },
    })
  })

  it('« Or saisi en DZD seulement »: every quote in the selling currency, so step 2 is not needed; ready', () => {
    expect(firstUseOf(input({ quotes: [DZD_18], storeRules: [STEP_100] }))).toEqual({
      layout: 'list', currency: 'DZD', status: { kind: 'ready' },
      quote: { state: 'done', codes: false, karats: [{ karat: 18, quotes: [{ currency: 'DZD', amountPerGram: '15200.0000' }] }] },
      rate: { state: 'not_needed' }, rounding: { state: 'done', increment: 10000 },
    })
  })

  it('« Tout est prêt »: quote, rate source and rounding in place give the compact line', () => {
    expect(firstUseOf(input({ quotes: [EUR_18, DZD_18], profiles: [BANK_A], rates: [EUR_DZD], storeRules: [STEP_100] }))).toEqual({ layout: 'compact', currency: 'DZD' })
  })

  it('required steps done without rounding: ready, with the active rate of each source named', () => {
    const view = firstUseOf(input({ quotes: [EUR_18], profiles: [BANK_A], rates: [rate(1, 1, 'EUR', 'DZD', '149.0000000000', true), EUR_DZD] }))
    expect(view).toMatchObject({ layout: 'list', status: { kind: 'ready' }, rounding: { state: 'none' } })
    expect(view?.layout === 'list' && view.rate).toEqual({ state: 'done', rates: [{ source: 'Banque A (fictive)', base: 'EUR', quote: 'DZD', rate: '150.0000000000' }] })
  })

  it('counts only « 1 quote currency = … selling currency » of an active source: no deactivated source, inverse or other pair', () => {
    const missing = { state: 'missing', currency: 'EUR' }
    const rateOf = (overrides: Partial<FirstUseInput>) => { const view = firstUseOf(input({ quotes: [EUR_18], ...overrides })); return view?.layout === 'list' ? view.rate : view }
    expect(rateOf({ profiles: [profile(1, 'Banque A (fictive)', true)], rates: [EUR_DZD] })).toEqual(missing)
    expect(rateOf({ profiles: [BANK_A], rates: [rate(3, 1, 'DZD', 'EUR', '0.0066000000')] })).toEqual(missing)
    expect(rateOf({ profiles: [BANK_A], rates: [rate(4, 1, 'EUR', 'USD', '1.0800000000')] })).toEqual(missing)
    expect(rateOf({ profiles: [BANK_A] })).toEqual(missing)
  })

  it('needs a rate for every quote currency other than the selling one, and names the first one missing', () => {
    const quotes = [EUR_18, quote(3, 18, 'USD', '61.2500'), quote(4, 22, 'EUR', '120.0000')]
    const view = firstUseOf(input({ quotes, profiles: [BANK_A], rates: [EUR_DZD] }))
    expect(view).toMatchObject({ layout: 'list', status: { kind: 'progress', done: 1, required: 2 }, rate: { state: 'missing', currency: 'USD' } })
    expect(view?.layout === 'list' && view.quote).toEqual({
      state: 'done', codes: true,
      karats: [{ karat: 18, quotes: [{ currency: 'EUR', amountPerGram: '100.0000' }, { currency: 'USD', amountPerGram: '61.2500' }] }, { karat: 22, quotes: [{ currency: 'EUR', amountPerGram: '120.0000' }] }],
    })
    const both = firstUseOf(input({ quotes, profiles: [BANK_A, profile(2, 'Atelier Sud (fictif)')], rates: [EUR_DZD, rate(5, 2, 'USD', 'DZD', '138.5000000000'), rate(6, 2, 'EUR', 'DZD', '152.2500000000')] }))
    expect(both?.layout === 'list' && both.rate).toEqual({ state: 'done', rates: [
      { source: 'Banque A (fictive)', base: 'EUR', quote: 'DZD', rate: '150.0000000000' },
      { source: 'Atelier Sud (fictif)', base: 'EUR', quote: 'DZD', rate: '152.2500000000' },
      { source: 'Atelier Sud (fictif)', base: 'USD', quote: 'DZD', rate: '138.5000000000' },
    ] })
  })

  it('counts only the active quote of each chain, and only the selling currency’s rounding step', () => {
    const replaced = quote(1, 18, 'EUR', '98.0000', { supersededAt: '2026-12-02T09:00:00.000Z' })
    const current = quote(5, 18, 'EUR', '100.0000', { revision: 2, supersedes: 1, createdAt: '2026-12-02T09:00:00.000Z' })
    const view = firstUseOf(input({ quotes: [replaced, current], storeRules: [rules(1, { DZD: 10000 }, true), rules(2, { EUR: 100 })] }))
    expect(view).toMatchObject({ quote: { state: 'done', karats: [{ karat: 18, quotes: [{ currency: 'EUR', amountPerGram: '100.0000' }] }] }, rounding: { state: 'none' } })
    expect(firstUseOf(input({ currency: 'EUR', quotes: [replaced, current], storeRules: [rules(2, { EUR: 100 })] }))).toMatchObject({ rate: { state: 'not_needed' }, rounding: { state: 'done', increment: 100 } })
  })

  it('fails closed: a broken quote history, rates or rules that disagree, an unknown currency or step give null', () => {
    const disagreeing: Partial<FirstUseInput>[] = [
      { quotes: [EUR_18, quote(6, 18, 'EUR', '101.0000', { revision: 2, supersedes: 1 })] },
      { quotes: [EUR_18, EUR_18] },
      { quotes: [{ ...EUR_18, form: 'legacy' }] },
      { profiles: [BANK_A], rates: [rate(9, 99, 'EUR', 'DZD', '150.0000000000')] },
      { profiles: [BANK_A], rates: [rate(1, 1, 'EUR', 'DZD', '149.0000000000'), EUR_DZD] },
      { storeRules: [rules(1, { DZD: 100 }), rules(2, { DZD: 10000 })] },
      { storeRules: [rules(1, { DZD: 100 }, true)] },
      { storeRules: [rules(1, { DZD: 0 })] },
      { storeRules: [rules(1, { DZD: 1.5 })] },
      { quotes: [EUR_18], profiles: [BANK_A], rates: [rate(2, 1, 'EUR', 'DZD', '150')] },
      { currency: 'XYZ' },
    ]
    for (const overrides of disagreeing) expect(firstUseOf(input(overrides)), JSON.stringify(overrides)).toBeNull()
  })
})

// ---- The list on the page -------------------------------------------------------------------------------------------

const french = (view: FirstUseView) => renderToStaticMarkup(createElement(FirstUseList, { view, language: 'fr' })).replace(/[  ]/g, ' ')
const arabic = (view: FirstUseView) => renderToStaticMarkup(createElement(ManagerLanguageProvider, { language: 'ar' }, createElement(FirstUseList, { view, language: 'ar' })))
const viewOf = (overrides: Partial<FirstUseInput>) => {
  const view = firstUseOf(input(overrides))
  if (!view) throw new Error('the fixture must give a view')
  return view
}

describe('first-use list · as the page shows it', () => {
  it('the three steps with their texts and links, the counter, and the amounts formatted', () => {
    const html = french(viewOf({ quotes: [EUR_18, DZD_18] }))
    expect(html).toContain('<h2 class="v2-prices-setup__title" id="prices-setup-title">Préparer les prix calculés</h2>')
    expect(html).toContain('Trois réglages, une seule fois. Ensuite, chaque bijou se calcule en quelques clics.')
    expect(html).toContain('1 sur 2 requis · l’arrondi est facultatif')
    expect(html).toContain('1 · Un cours de l’or<span class="v2-sr-only"> · Fait</span>')
    expect(html).toMatch(/Or 18 carats : <bdi dir="ltr"[^>]*>100,0000 €<\/bdi> par gramme \(EUR\) et <bdi dir="ltr"[^>]*>15 200,0000 DZD<\/bdi> par gramme \(DZD\)\./)
    expect(html).toContain('<a href="/manager/gold-rates" class="v2-prices-link">Voir les cours de l’or</a>')
    expect(html).toContain('2 · Une source de taux et son taux<span class="v2-sr-only"> · À faire</span>')
    expect(html).toMatch(/Votre cours est en EUR et la boutique vend en DZD : ajoutez une source, puis le taux « <bdi dir="ltr" lang="fr">1 EUR = … DZD<\/bdi> »\. Inutile si l’or est saisi en DZD\./)
    expect(html).toContain('<a href="/manager/exchange-rates" class="v2-prices-link">Ajouter une source de taux</a>')
    expect(html).toContain('3 · Arrondi des prix · facultatif<span class="v2-sr-only"> · Facultatif</span>')
    expect(html).toMatch(/Aucun palier : les prix gardent leurs centimes \(par exemple <bdi dir="ltr"[^>]*>44 268,47 DZD<\/bdi>\)\. Vous pouvez arrondir au multiple de votre choix\./)
    expect(html).toContain('<a href="/manager/price-rounding" class="v2-prices-link">Choisir un arrondi</a>')
    expect(html).toContain('Cette liste se met à jour seule à partir de vos cours, taux et arrondi. Rien de nouveau n’est enregistré.')
    expect(html.match(/data-state="(\w+)"/g)).toEqual(['data-state="done"', 'data-state="todo"', 'data-state="optional"'])
  })

  it('« Or saisi en DZD seulement »: step 2 not needed, the rounding step shown, « Prêt »', () => {
    const html = french(viewOf({ quotes: [DZD_18], storeRules: [STEP_100] }))
    expect(html).toContain('<p class="v2-prices-setup__status" data-ready="">Prêt · l’arrondi est facultatif</p>')
    expect(html).toMatch(/Or 18 carats : <bdi dir="ltr"[^>]*>15 200,0000 DZD<\/bdi> par gramme\./)
    expect(html).toContain('Pas nécessaire : tous vos cours sont en DZD, la monnaie de vente.')
    expect(html).toContain('<a href="/manager/exchange-rates" class="v2-prices-link">Voir les taux de change</a>')
    expect(html).toMatch(/Multiple de <bdi dir="ltr"[^>]*>100 DZD<\/bdi>\./)
    expect(html).toContain('<a href="/manager/price-rounding" class="v2-prices-link">Voir l’arrondi</a>')
    expect(html.match(/data-state="(\w+)"/g)).toEqual(['data-state="done"', 'data-state="optional"', 'data-state="done"'])
  })

  it('« Rien n’est prêt »: what each step is for, and where to start', () => {
    const html = french(viewOf({}))
    expect(html).toContain('0 sur 1 requis pour commencer')
    expect(html).toContain('Le prix d’un gramme d’or, pour chaque titre que vous vendez, dans la monnaie où vous le recevez.')
    expect(html).toContain('<a href="/manager/gold-rates" class="v2-prices-link">Ajouter un cours</a>')
    expect(html).toContain('Seulement si un cours est dans une autre monnaie que le DZD.')
    expect(html).toContain('<a href="/manager/exchange-rates" class="v2-prices-link">Ajouter une source</a>')
    expect(html).toContain('Aucun palier : les prix gardent leurs centimes.<')
    expect(html.match(/data-state="(\w+)"/g)).toEqual(['data-state="todo"', 'data-state="optional"', 'data-state="optional"'])
  })

  it('a converted store without rounding names each active rate and its source, formatted', () => {
    const html = french(viewOf({ quotes: [EUR_18], profiles: [BANK_A], rates: [EUR_DZD] }))
    expect(html).toMatch(/Source <bdi lang="fr">Banque A \(fictive\)<\/bdi> : <bdi dir="ltr"[^>]*>1 EUR = 150,0000 DZD<\/bdi>\./)
    expect(html).toContain('2 · Une source de taux et son taux<span class="v2-sr-only"> · Fait</span>')
  })

  it('« Tout est prêt »: one discreet line, with the three pages', () => {
    const html = french(viewOf({ quotes: [EUR_18, DZD_18], profiles: [BANK_A], rates: [EUR_DZD], storeRules: [STEP_100] }))
    expect(html).toContain('Prêt pour les prix calculés')
    expect(html).toContain('Cours de l’or, source de taux et arrondi sont en place.')
    for (const [href, label] of [['/manager/gold-rates', 'Cours de l’or'], ['/manager/exchange-rates', 'Taux de change'], ['/manager/price-rounding', 'Arrondi des prix']]) {
      expect(html).toContain(`<a href="${href}" class="v2-prices-link">${label}</a>`)
    }
    expect(html).not.toContain('Préparer les prix calculés')
  })

  it('in Arabic: every text translated (« non relu »), amounts in Arabic and isolated left to right', () => {
    for (const view of [viewOf({ quotes: [EUR_18, DZD_18] }), viewOf({ quotes: [DZD_18], storeRules: [STEP_100] }), viewOf({}), viewOf({ quotes: [EUR_18], profiles: [BANK_A], rates: [EUR_DZD] }), viewOf({ quotes: [EUR_18, DZD_18], profiles: [BANK_A], rates: [EUR_DZD], storeRules: [STEP_100] })]) {
      const html = arabic(view)
      // A message without Arabic would show its French, marked this way.
      expect(html).not.toContain('<span lang="fr" dir="ltr">')
    }
    const html = arabic(viewOf({ quotes: [EUR_18, DZD_18] }))
    expect(html).toContain('التحضير للأسعار المحسوبة')
    expect(html).toContain('<bdi>1</bdi> من <bdi>2</bdi> مطلوب · التقريب اختياري')
    expect(html).toMatch(/ذهب عيار <bdi>18<\/bdi>: <bdi>.*100\.0000 يورو.*دينار جزائري.*<\/bdi>\./)
    expect(html).toContain('<bdi dir="ltr" lang="fr">1 EUR = … DZD</bdi>')
    expect(html).toMatch(/44,268\.47 دينار جزائري/)
  })
})
