import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement, type ReactNode } from 'react'

const mocks = vi.hoisted(() => ({ session: vi.fn(), list: vi.fn(), currency: vi.fn(), quotes: vi.fn(), history: vi.fn(), redirect: vi.fn(), language: vi.fn() }))
vi.mock('@/cms/session', () => ({ ownerSession: mocks.session }))
// The page reads natively (src/cms/native-reads.ts).
vi.mock('@/cms/native-reads', () => ({ readLatestProductList: mocks.list, readStoreCurrency: mocks.currency }))
// The first-use list reads through the existing `@/cms` wrappers only.
vi.mock('@/cms/gold-quotes', () => ({ readGoldQuoteHistoryV2: mocks.quotes }))
vi.mock('@/cms/pricing-reference-writes', () => ({ readPricingReferenceHistory: mocks.history }))
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }))
// The page translates its attributes, and formats its amounts, for the request's language (French without the cookie).
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => mocks.language() }) }))
vi.mock('next/link', () => ({ default: ({ children, href }: { children: ReactNode; href: string }) => createElement('a', { href }, children) }))
vi.mock('@/components/manager/ManagerShell', () => ({
  ManagerShell: ({ children, breadcrumbs }: { children: ReactNode; breadcrumbs: { label: string }[] }) => createElement('main', { 'data-breadcrumbs': breadcrumbs.map((crumb) => crumb.label).join(' › ') }, children),
}))
import PricingPage from './page'

const session = { user: { id: 1 }, db: {} }
const owner = { id: 1, label: 'proprietaire@exemple.test' }
const QUOTE_EUR = { id: 1, karat: 18, currency: 'EUR', form: 'stated', revision: 1, amountPerGram: '100.0000', createdAt: '2026-12-01T09:00:00.000Z', createdBy: owner, supersedes: null, supersededAt: null }
const QUOTE_DZD = { ...QUOTE_EUR, id: 2, currency: 'DZD', amountPerGram: '15200.0000' }
const PROFILES = [{ id: 1, kind: 'official', label: 'Banque A (fictive)', createdAt: '2026-11-28T10:00:00.000Z', createdBy: owner, deactivation: null }]
const RATES = [{ id: 2, profileId: 1, base: 'EUR', quote: 'DZD', rate: '150.0000000000', revision: 1, supersedes: null, supersededAt: null, createdAt: '2026-12-03T09:40:00.000Z', createdBy: owner }]
const RULES = [{ id: 1, revision: 1, increments: { DZD: 10000 }, supersedes: null, supersededAt: null, createdAt: '2026-11-20T11:02:00.000Z', createdBy: owner }]

let reference: { profiles: unknown[]; rates: unknown[]; storeRules: unknown[] }
const plain = (html: string) => html.replace(/[  ]/g, ' ')

beforeEach(() => {
  vi.clearAllMocks()
  mocks.session.mockResolvedValue(session)
  mocks.currency.mockResolvedValue({ currency: 'EUR' })
  mocks.list.mockResolvedValue([])
  mocks.quotes.mockResolvedValue([])
  // English is the default interface language; these assertions read the French interface.
  mocks.language.mockReturnValue({ value: 'fr' })
  reference = { profiles: [], rates: [], storeRules: [] }
  mocks.history.mockImplementation(async (_db: unknown, _user: unknown, kind: 'profiles' | 'rates' | 'storeRules') => ({ [kind]: reference[kind] }))
})

describe('pricing overview', () => {
  it('redirects without an owner session before querying', async () => {
    mocks.session.mockResolvedValue(null)
    mocks.redirect.mockImplementation(() => { throw new Error('redirect') })
    await expect(PricingPage()).rejects.toThrow('redirect')
    expect(mocks.redirect).toHaveBeenCalledWith('/manager/login')
    for (const read of [mocks.list, mocks.currency, mocks.quotes, mocks.history]) expect(read).not.toHaveBeenCalled()
  })
  it('shows stored currencies and exact minor amounts on latest saved versions, in « Prix et or »', async () => {
    mocks.list.mockResolvedValue(['EUR', 'USD', 'AED', 'DZD'].map((currency, i) => ({ id: i + 1, name: `Bijou ${i + 1}`, priceMinor: 12345, currency, _status: 'draft' })))
    const html = renderToStaticMarkup(await PricingPage())
    expect(html).toContain('data-breadcrumbs="Prix et or › Prix"')
    for (const currency of ['EUR', 'USD', 'AED', 'DZD']) expect(html).toContain(currency)
    expect(html.match(/123,45/g)).toHaveLength(8)
    expect(html).toContain('Brouillon')
    expect(html).not.toContain('Produits et prix fictifs')
    expect(html).toContain('Les montants affichés correspondent aux dernières versions enregistrées, qui peuvent être des brouillons.')
    expect(html).toContain('Un brouillon enregistré peut différer du prix publié')
    // Every latest version in French, by name, for this session's owner.
    expect(mocks.list).toHaveBeenCalledWith(session, { locale: 'fr', sort: 'name' })
    expect(mocks.currency).toHaveBeenCalledWith(session)
  })
  it('shows the custom selling price rather than its fixed reference, a whole amount without « ,00 »', async () => {
    mocks.list.mockResolvedValue([{ id: 1, name: 'Bijou', priceMinor: 12345, pricingMethod: 'custom', customPriceMinor: 8000, customPriceReason: 'Ajustement', currency: 'EUR', _status: 'draft' }])
    const html = plain(renderToStaticMarkup(await PricingPage()))
    expect(html).toContain('Prix personnalisé')
    expect(html).toContain('>80 €<')
    expect(html).not.toContain('80,00')
    expect(html).not.toContain('123,45')
  })
  it('counts calculated prices and shows their activated amount; no « USD only » rule any more (engine v2)', async () => {
    mocks.currency.mockResolvedValue({ currency: 'DZD' })
    mocks.list.mockResolvedValue([
      { id: 1, name: 'Calculé', priceMinor: null, pricingMethod: 'calculated', calculatedPriceMinor: 4430000, calculatedActivation: 3, currency: 'DZD', _status: 'published' },
      { id: 2, name: 'Fixe', priceMinor: 12345, currency: 'DZD', _status: 'draft' },
      { id: 3, name: 'Sans prix', priceMinor: null, currency: 'DZD', _status: 'draft' },
    ])
    const html = plain(renderToStaticMarkup(await PricingPage()))
    expect(html).toMatch(/<h2>Prix calculé<\/h2><strong>1<\/strong>/)
    expect(html).toMatch(/<h2>Prix fixe<\/h2><strong>2<\/strong>/)
    expect(html.match(/>44 300 DZD</g)).toHaveLength(2)
    expect(html.match(/>123,45 DZD</g)).toHaveLength(2)
    expect(html).toContain('Non défini')
    expect(html).toContain('Publié')
    expect(html).not.toContain('data-testid="calculated-rule"')
    expect(html).not.toContain('dollars US')
  })
  it('formats the amounts in Arabic for an Arabic interface', async () => {
    mocks.language.mockReturnValue({ value: 'ar' })
    mocks.currency.mockResolvedValue({ currency: 'DZD' })
    mocks.list.mockResolvedValue([{ id: 1, name: 'Calculé', pricingMethod: 'calculated', calculatedPriceMinor: 4430000, calculatedActivation: 3, currency: 'DZD', _status: 'draft' }])
    const html = plain(renderToStaticMarkup(await PricingPage()))
    expect(html.match(/>44,300 دينار جزائري</g)).toHaveLength(2)
  })
  it('reads the first-use list for this owner through the existing readers, and shows it first', async () => {
    mocks.currency.mockResolvedValue({ currency: 'DZD' })
    mocks.quotes.mockResolvedValue([QUOTE_EUR, QUOTE_DZD])
    const html = plain(renderToStaticMarkup(await PricingPage()))
    expect(mocks.quotes).toHaveBeenCalledWith(session.db, session.user)
    for (const kind of ['profiles', 'rates', 'storeRules']) expect(mocks.history).toHaveBeenCalledWith(session.db, session.user, kind)
    expect(html).toContain('Préparer les prix calculés')
    expect(html).toContain('1 sur 2 requis · l’arrondi est facultatif')
    expect(html).toContain('Votre cours est en EUR et la boutique vend en DZD')
    expect(html.indexOf('data-testid="first-use"')).toBeLessThan(html.indexOf('Résumé des prix'))
  })
  it('shows the compact line once quote, rate source and rounding are in place', async () => {
    mocks.currency.mockResolvedValue({ currency: 'DZD' })
    mocks.quotes.mockResolvedValue([QUOTE_EUR, QUOTE_DZD])
    reference = { profiles: PROFILES, rates: RATES, storeRules: RULES }
    const html = renderToStaticMarkup(await PricingPage())
    expect(html).toContain('Prêt pour les prix calculés')
    expect(html).not.toContain('Préparer les prix calculés')
  })
  it('shows the first visit’s list when nothing exists yet', async () => {
    const html = renderToStaticMarkup(await PricingPage())
    expect(html).toContain('0 sur 1 requis pour commencer')
    expect(html).toContain('Seulement si un cours est dans une autre monnaie que le EUR.')
    expect(html).toMatch(/<h2>Prix calculé<\/h2><strong>0<\/strong>/)
  })
  it('reports a product or currency failure on the whole page, without pretending the list is empty or reading the checklist', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failures = [
      () => mocks.list.mockRejectedValue(new Error('test')),
      () => mocks.currency.mockRejectedValue(new Error('test')),
      () => mocks.currency.mockResolvedValue({ currency: 'XYZ' }),
    ]
    for (const fail of failures) {
      mocks.list.mockResolvedValue([])
      mocks.currency.mockResolvedValue({ currency: 'EUR' })
      mocks.quotes.mockClear()
      fail()
      const html = renderToStaticMarkup(await PricingPage())
      expect(html).toContain('<div role="alert"><h1>Prix indisponibles</h1>')
      expect(html).toContain('data-breadcrumbs="Prix et or › Prix"')
      expect(html).not.toContain('Aucun bijou pour le moment')
      expect(html).not.toContain('Résumé des prix')
      expect(html).not.toContain('Préparer les prix calculés')
      expect(html).not.toContain('Liste de préparation indisponible')
      expect(mocks.quotes).not.toHaveBeenCalled()
    }
    log.mockRestore()
  })
  it('keeps the price list when a checklist read fails or its records disagree: only the checklist slot says so, nothing guessed', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failures = [
      () => mocks.quotes.mockRejectedValue(new Error('test')),
      () => mocks.history.mockRejectedValue(new Error('test')),
      // A reader's answer without the expected history: readFirstUse answers null.
      () => mocks.history.mockResolvedValue({}),
      // A broken quote chain: two active quotes for 18 carats in EUR.
      () => mocks.quotes.mockResolvedValue([QUOTE_EUR, { ...QUOTE_EUR, id: 3 }]),
      // A rate of a source that does not exist.
      () => { reference = { profiles: [], rates: RATES, storeRules: [] } },
      // Two active store-rules revisions.
      () => { reference = { profiles: [], rates: [], storeRules: [...RULES, { ...RULES[0], id: 2, revision: 2 }] } },
    ]
    for (const fail of failures) {
      mocks.list.mockResolvedValue([{ id: 1, name: 'Bague Lune (fictive)', priceMinor: 12345, currency: 'EUR', _status: 'draft' }])
      mocks.currency.mockResolvedValue({ currency: 'EUR' })
      mocks.quotes.mockResolvedValue([])
      reference = { profiles: [], rates: [], storeRules: [] }
      mocks.history.mockImplementation(async (_db: unknown, _user: unknown, kind: 'profiles' | 'rates' | 'storeRules') => ({ [kind]: reference[kind] }))
      fail()
      const html = renderToStaticMarkup(await PricingPage())
      // The page itself: its heading, summary and list, unchanged.
      expect(html).toContain('<h1 class="v2-list__title">Prix</h1>')
      expect(html).not.toContain('Prix indisponibles')
      expect(html).toContain('Résumé des prix')
      // The card, the table row and its action's screen-reader name.
      expect(html.split('Bague Lune (fictive)')).toHaveLength(4)
      expect(html.match(/123,45/g)).toHaveLength(2)
      // The checklist's slot: the V2 alert as a static panel (no role="alert" on the page), with a retry.
      expect(html).toMatch(/<div class="v2-alert v2-alert--danger v2-prices-unavailable">.*Liste de préparation indisponible.*Impossible de vérifier les cours de l’or, les taux de change et l’arrondi\. Rien n’a été modifié\..*<a href="\/manager\/pricing">Réessayer<\/a>/)
      expect(html).not.toContain('role="alert"')
      // Never a guessed checklist.
      for (const text of ['data-testid="first-use"', 'Préparer les prix calculés', 'Prêt pour les prix calculés', 'requis']) expect(html).not.toContain(text)
    }
    expect(log).toHaveBeenCalledWith('Manager pricing first-use list query failed:', 'Error')
    expect(log).toHaveBeenCalledWith('Manager pricing first-use list unavailable')
    log.mockRestore()
  })
})
