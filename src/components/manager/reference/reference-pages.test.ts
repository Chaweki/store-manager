// The reference pages and dialogs, rendered on the server in French and in Arabic: what each state shows, the amounts in
// the interface's format, the typed-number rule by language, the read-only page under V2, and the dialogs' fields,
// actions and focus targets. The write sequence itself is reference-write.test.ts.
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

import { formatMoney } from '../../../domain/money'
import { formatExchangeRate } from '../../../domain/pricing-text'
import { ManagerLanguageProvider } from '../useManagerLanguage'
import { AddSourceDialog } from './AddSourceDialog'
import { DeactivateDialog } from './DeactivateDialog'
import { ExchangeRates } from './ExchangeRates'
import { PriceRounding } from './PriceRounding'
import { RateEntryDialog } from './RateEntryDialog'
import { RoundingReviewDialog } from './RoundingReviewDialog'
import { rateSourcesOf, roundingViewOf, type ProfileInput, type RateInput, type RateSourceView, type StoreRulesInput } from './reference-view'

const inFrench = (node: ReactElement) => renderToStaticMarkup(node)
const inArabic = (node: ReactElement) => renderToStaticMarkup(createElement(ManagerLanguageProvider, { language: 'ar' }, node))
const noop = () => {}

const owner = { label: 'proprietaire@exemple.test' }
const NOW = '2026-12-04T12:00:00.000Z'
const profile = (id: number, label: string, kind: ProfileInput['kind'], deactivated = false): ProfileInput => ({
  id, kind, label, createdAt: '2026-11-28T10:00:00.000Z', createdBy: owner, deactivation: deactivated ? { at: '2026-11-26T10:00:00.000Z', by: owner } : null,
})
const rate = (id: number, profileId: number, base: RateInput['base'], quote: RateInput['quote'], value: string, createdAt: string, superseded = false): RateInput => ({
  id, profileId, base, quote, rate: value, revision: id, supersededAt: superseded ? NOW : null, createdAt, createdBy: owner,
})
const SOURCES = rateSourcesOf(
  [profile(1, 'Banque A (fictive)', 'official'), profile(2, 'Atelier Sud (fictif)', 'supplier'), profile(3, 'Banque B (fictive)', 'official', true)],
  [
    rate(2, 1, 'EUR', 'DZD', '150.0000000000', '2026-12-03T09:40:00.000Z'), rate(4, 1, 'USD', 'DZD', '138.5000000000', '2026-12-03T09:42:00.000Z'),
    rate(6, 2, 'EUR', 'DZD', '152.2500000000', '2026-11-25T11:20:00.000Z'), rate(1, 3, 'EUR', 'DZD', '149.1000000000', '2026-11-20T11:20:00.000Z'),
  ],
) as RateSourceView[]
const [BANK_A, WORKSHOP] = SOURCES
const rules = (id: number, revision: number, increments: StoreRulesInput['increments'], superseded: boolean): StoreRulesInput => ({
  id, revision, increments, supersededAt: superseded ? '2026-12-01T15:10:00.000Z' : null, createdAt: superseded ? '2026-11-20T11:02:00.000Z' : '2026-12-01T15:10:00.000Z', createdBy: owner,
})
const ROUNDING = roundingViewOf([rules(1, 1, {}, true), rules(2, 2, { DZD: 10000, EUR: 5 }, false)], 'DZD')!
const NO_RULE = roundingViewOf([], 'DZD')!
const fr = (minor: number) => formatMoney({ amountMinor: minor, currency: 'DZD' }, 'fr')
const count = (html: string, text: string) => html.split(text).length - 1

describe('« Taux de change »', () => {
  it('shows each source with its type, state, rates, freshness and actions', () => {
    const html = inFrench(createElement(ExchangeRates, { sources: SOURCES, now: NOW, writable: true }))
    expect(html).toContain('<h1 class="v2-ref__title">Taux de change</h1>')
    for (const name of ['Banque A (fictive)', 'Atelier Sud (fictif)', 'Banque B (fictive)']) expect(html).toContain(name)
    expect(html).toContain('Type : officiel')
    expect(html).toContain('Type : fournisseur')
    expect(html).toContain(formatExchangeRate('150.0000000000', 'EUR', 'DZD', 'fr'))
    expect(html).toContain(formatExchangeRate('152.2500000000', 'EUR', 'DZD', 'fr'))
    // Taux n° 2, entered by the account e-mail, with the Paris time label.
    expect(html).toMatch(/Taux n° <bdi dir="ltr">2<\/bdi> · saisi par <bdi lang="fr">proprietaire@exemple\.test<\/bdi> le <time dateTime="2026-12-03T09:40:00.000Z">/)
    expect(html).toContain('(heure de Paris)')
    expect(count(html, '>À jour<')).toBe(2)
    expect(html).toMatch(/Périmé · <bdi dir="ltr">9<\/bdi> jours/)
    // One « Mettre à jour » per active rate, one « Ajouter un taux » and one « Désactiver » per active source.
    expect(count(html, '<span>Mettre à jour</span>')).toBe(3)
    // « Ajouter un taux » sits in the header from 768 px and in the footer below; CSS shows one of the two.
    expect(count(html, '<span>Ajouter un taux</span>')).toBe(4)
    expect(count(html, 'v2-ref__add-rate--wide')).toBe(2)
    expect(count(html, 'v2-ref__add-rate--narrow')).toBe(2)
    // « Désactiver la source » from 768 px, « Désactiver » below; CSS shows one of the two.
    expect(count(html, '<span class="v2-ref__label-wide">Désactiver la source</span>')).toBe(2)
    expect(count(html, '<span class="v2-ref__label-narrow">Désactiver</span>')).toBe(2)
    expect(html).toContain('aria-label="Mettre à jour le taux EUR → DZD de la source Banque A (fictive)"')
    // The deactivated source is read only and says so.
    expect(html).toContain('Désactivée par')
    expect(html).toMatch(/Taux n° <bdi dir="ltr">1<\/bdi> · lecture seule/)
    expect(html).toContain('Une source désactivée ne peut pas être réactivée. Ajoutez une nouvelle source si besoin.')
    // The usage is being read (the impact read runs in the browser); nothing claims a count yet.
    expect(count(html, 'Utilisation en cours de lecture…')).toBe(2)
    expect(html).toContain('Comment lire un taux')
    expect(html).toContain('Les types de source')
    expect(html).toContain('<span>Ajouter une source</span>')
    expect(html).not.toContain('Modifications indisponibles')
  })

  it('is read only under V2: no write offered, and the reason said once', () => {
    const html = inFrench(createElement(ExchangeRates, { sources: SOURCES, now: NOW, writable: false }))
    expect(html).toContain('Modifications indisponibles')
    for (const action of ['Ajouter une source', 'Ajouter un taux', 'Mettre à jour<', 'Désactiver la source', 'Utilisation']) expect(html).not.toContain(action)
    expect(html).toContain(formatExchangeRate('150.0000000000', 'EUR', 'DZD', 'fr'))
  })

  it('says when there is no source yet', () => {
    expect(inFrench(createElement(ExchangeRates, { sources: [], now: NOW, writable: true }))).toContain('Aucune source de taux')
  })

  it('reads in Arabic, right to left, numbers with the point', () => {
    const html = inArabic(createElement(ExchangeRates, { sources: SOURCES, now: NOW, writable: true }))
    expect(html).toContain('أسعار الصرف')
    expect(html).toContain(formatExchangeRate('150.0000000000', 'EUR', 'DZD', 'ar'))
    expect(html).not.toContain('150,0000')
    // Names are content: never translated.
    expect(html).toContain('Banque A (fictive)')
    expect(html).not.toContain('>Ajouter une source<')
  })
})

describe('« Taux de change » dialogs', () => {
  it('adds a source: name, four types with none chosen, the password (autocomplete current-password)', () => {
    const html = inFrench(createElement(AddSourceDialog, { activeLabels: ['Banque A (fictive)'], onClose: noop, onSaved: noop }))
    expect(html).toContain('Ajouter une source de taux')
    expect(html).toContain('Nom de la source')
    for (const kind of ['Officiel', 'Fournisseur', 'Marché', 'Personnalisé']) expect(html).toContain(kind)
    expect(count(html, 'type="radio"')).toBe(4)
    expect(html).not.toContain('checked=""')
    expect(html).toMatch(/type="password" autoComplete="current-password"/)
    expect(html).toContain('aria-pressed="false"')
    expect(html).toContain('Chaque changement de source, de taux ou d’arrondi demande votre mot de passe ; il n’est pas conservé.')
    expect(html).toContain('<span>Ajouter la source</span>')
  })

  it('updates a rate: the current one, the field framed « 1 EUR = … DZD », the comma rule in French', () => {
    const html = inFrench(createElement(RateEntryDialog, { source: BANK_A, chain: BANK_A.chains[0], now: NOW, onClose: noop, onSaved: noop }))
    expect(html).toContain('Mettre à jour le taux EUR → DZD')
    expect(html).toContain('Taux actuel')
    expect(html).toContain('1 EUR =')
    expect(html).toContain('inputMode="decimal"')
    expect(html).toContain('Une virgule pour les décimales, sans espace ni séparateur de milliers. 10 décimales au plus.')
    expect(html).toContain('<span>Vérifier le taux</span>')
    expect(html).not.toContain('<select')
  })

  it('in Arabic, states the point rule for the rate', () => {
    const html = inArabic(createElement(RateEntryDialog, { source: BANK_A, chain: BANK_A.chains[0], now: NOW, onClose: noop, onSaved: noop }))
    expect(html).not.toContain('Une virgule pour les décimales')
    expect(html).toContain(formatExchangeRate('150.0000000000', 'EUR', 'DZD', 'ar'))
  })

  it('adds a rate to a source: the pair is chosen first, among the registry currencies', () => {
    const html = inFrench(createElement(RateEntryDialog, { source: WORKSHOP, chain: null, now: NOW, onClose: noop, onSaved: noop }))
    expect(html).toContain('Ajouter un taux')
    expect(count(html, '<select')).toBe(2)
    for (const code of ['EUR', 'USD', 'AED', 'DZD']) expect(html).toContain(`<option value="${code}">${code}</option>`)
    expect(html).toContain('Monnaie de départ')
    expect(html).toContain('Monnaie d’arrivée')
  })

  it('deactivates a source: definitive first, what will change, the danger action last', () => {
    const html = inFrench(createElement(DeactivateDialog, { source: WORKSHOP, onClose: noop, onSaved: noop }))
    expect(html).toContain('role="alertdialog"')
    expect(html).toContain('Désactiver « Atelier Sud (fictif) » ?')
    expect(html.indexOf('C’est définitif')).toBeLessThan(html.indexOf('Ce qui va changer'))
    expect(html).toContain('v2-button--danger')
    expect(html).toContain('<span>Désactiver définitivement</span>')
    expect(html).toContain('Aucun prix en vente ne change. La source et ses taux restent dans l’historique.')
  })
})

describe('« Arrondi des prix »', () => {
  it('shows the rule, the step without « ,00 », the quick picks and the worked example', () => {
    const html = inFrench(createElement(PriceRounding, { view: ROUNDING, writable: true }))
    expect(html).toContain('<h1 class="v2-ref__title">Arrondi des prix</h1>')
    expect(html).toContain('Prix en dinars algériens')
    expect(html).toContain('value="100"')
    expect(html).toContain(fr(10000))
    expect(fr(10000)).not.toContain(',00')
    expect(html).toMatch(/aria-pressed="true"><bdi dir="ltr" lang="fr" class="v2-num">100.DZD<\/bdi>/)
    expect(count(html, 'aria-pressed="true"')).toBe(1)
    for (const minor of [4426800, 4430000, 4425000, 3722689]) expect(html).toContain(fr(minor))
    expect(html).toContain('Historique (<bdi dir="ltr">2</bdi> changements)')
    expect(html).toContain(`Aucun palier (<bdi dir="ltr" lang="fr" class="v2-num">${fr(1)}</bdi>)`)
    expect(html).toContain('Le prix est arrondi au centime près : 44 268,47 DZD reste 44 268,47 DZD.'.replace(/ (?=\d{3}|DZD)/g, ' '))
    expect(html).toContain('<span>Vérifier et enregistrer</span>')
    expect(html).toContain('Bon à savoir')
  })

  it('without any rule: no step chosen, and the cents are kept', () => {
    const html = inFrench(createElement(PriceRounding, { view: NO_RULE, writable: true }))
    expect(html).toContain('Aucune règle enregistrée')
    expect(html).toMatch(/checked="" value="none"/)
    expect(html).not.toContain('name="step"')
    expect(html).toContain(fr(4426847))
  })

  it('is read only under V2', () => {
    const html = inFrench(createElement(PriceRounding, { view: ROUNDING, writable: false }))
    expect(html).toContain('Modifications indisponibles')
    expect(html).not.toContain('Vérifier et enregistrer')
    expect(html).not.toContain('type="radio"')
  })

  it('reads in Arabic, the step proposed with the point form', () => {
    const html = inArabic(createElement(PriceRounding, { view: roundingViewOf([rules(2, 1, { DZD: 5 }, false)], 'DZD')!, writable: true }))
    expect(html).toContain('value="0.05"')
    expect(html).toContain('تقريب الأسعار')
  })

  it('reviews a change: the rule in force and the new one, the consequence, the password', () => {
    const html = inFrench(createElement(RoundingReviewDialog, { view: ROUNDING, increment: 100000, onClose: noop, onSaved: noop }))
    expect(html).toContain('Vérifier avant d’enregistrer')
    expect(html).toContain('Arrondi des prix en dinars algériens (DZD)')
    expect(html).toContain('Règle en vigueur')
    expect(html).toContain('Nouvelle règle')
    expect(html).toContain(fr(100000))
    expect(html).toContain(fr(4400000))
    expect(html).toMatch(/type="password" autoComplete="current-password"/)
    expect(html).toContain('<span>Enregistrer l’arrondi</span>')
  })
})
