// « Cours de l’or » and its dialog, rendered on the server in French and in Arabic: the chains by currency, the per-gram
// prices in the interface's format, the decimal rule by language, the read-only page outside V3, the empty page, the
// history, « Utilisé par », the dialog's two modes and every answer's text. The route answers themselves are
// gold-quote-requests.test.ts. Fictional quotes only.
import { createElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('next/link', () => ({ default: ({ children, href, className }: { children: ReactNode; href: string; className?: string }) => createElement('a', { href, className }, children) }))

import type { RegistryCurrency } from '../../../domain/currency-registry'
import type { GoldQuoteRecordV2 } from '../../../domain/gold-quote-v2'
import { formatAmountPerGram } from '../../../domain/pricing-text'
import { GoldQuoteSavedNotice, GoldQuoteSettings } from '../GoldQuoteSettings'
import { ManagerLanguageProvider } from '../useManagerLanguage'
import { GOLD_QUOTE_CURRENCY_ORDER, goldQuoteGroupsOf, type GoldCurrencyGroupView, type GoldQuoteProblemStatus } from './gold-chains'
import { GoldQuoteDialog, GoldQuoteProblemAlert } from './GoldQuoteDialog'

const inFrench = (node: ReactElement) => renderToStaticMarkup(node)
const inArabic = (node: ReactElement) => renderToStaticMarkup(createElement(ManagerLanguageProvider, { language: 'ar' }, node))
const noop = () => {}
const submit = vi.fn(async () => ({ status: 'saved' as const }))
/** <T>'s fallback for a message without Arabic: none of this page's texts may show it. */
const FRENCH_FALLBACK = '<span lang="fr" dir="ltr">'

const OWNER = { id: 1, label: 'proprietaire@exemple.test' }
const NOW = '2026-12-04T12:00:00.000Z'
const RECORDS: GoldQuoteRecordV2[] = [
  { id: 1, karat: 18, currency: 'EUR', form: 'stated', revision: 1, amountPerGram: '100.0000', createdAt: '2026-12-01T09:00:00.000Z', createdBy: OWNER, supersedes: null, supersededAt: '2026-12-03T10:00:00.000Z' },
  { id: 2, karat: 22, currency: 'DZD', form: 'stated', revision: 1, amountPerGram: '15000.0000', createdAt: '2026-12-02T09:00:00.000Z', createdBy: OWNER, supersedes: null, supersededAt: null },
  { id: 3, karat: 18, currency: 'EUR', form: 'stated', revision: 2, amountPerGram: '101.5000', createdAt: '2026-12-03T10:00:00.000Z', createdBy: OWNER, supersedes: 1, supersededAt: null },
  { id: 4, karat: 18, currency: 'USD', form: 'legacy', revision: 1, amountPerGram: '70.0000', createdAt: '2026-11-20T09:00:00.000Z', createdBy: OWNER, supersedes: null, supersededAt: null },
]
const GROUPS = goldQuoteGroupsOf(RECORDS) as GoldCurrencyGroupView[]
const page = (groups: readonly GoldCurrencyGroupView[], writableCurrencies: readonly RegistryCurrency[] = GOLD_QUOTE_CURRENCY_ORDER) => createElement(GoldQuoteSettings, { groups, now: NOW, writableCurrencies, submit, onRefresh: noop })
const dialog = (pair: { karat: 18; currency: 'EUR' } | null, currencies: readonly RegistryCurrency[] = GOLD_QUOTE_CURRENCY_ORDER) => createElement(GoldQuoteDialog, { groups: GROUPS, currencies, pair, now: NOW, submit, onClose: noop, onSaved: noop, onStale: noop })
const count = (html: string, text: string) => html.split(text).length - 1

describe('« Cours de l’or »', () => {
  it('shows one card per currency, one line per karat, with the price per gram, the quote, its author and its age', () => {
    const html = inFrench(page(GROUPS))
    expect(html).toContain('<h1 class="v2-ref__title">Cours de l’or</h1>')
    expect(html).toContain('Le prix d’un gramme d’or, par carat et par monnaie.')
    const titles = ['Cours en euros', 'Cours en dinars algériens', 'Cours en dollars américains']
    expect(titles.map((title) => html.indexOf(title)).every((at, index, all) => at > 0 && (index === 0 || at > all[index - 1]))).toBe(true)
    expect(html).not.toContain('Cours en dirhams')
    expect(html).toContain('<span class="v2-ref__code"><bdi dir="ltr">EUR</bdi></span>')
    expect(html).toContain(`<bdi dir="ltr" class="v2-num">${formatAmountPerGram('101.5000', 'EUR', 'fr')}</bdi> par gramme`)
    expect(html).toContain(formatAmountPerGram('15000.0000', 'DZD', 'fr'))
    expect(html).toContain(formatAmountPerGram('70.0000', 'USD', 'fr'))
    expect(html).not.toContain(formatAmountPerGram('100.0000', 'EUR', 'fr').replace(/\s/g, ' ') + ' par gramme</span>')
    expect(html).toMatch(/Cours n° <bdi dir="ltr">3<\/bdi> · <bdi lang="fr">proprietaire@exemple\.test<\/bdi> · <time dateTime="2026-12-03T10:00:00.000Z">/)
    expect(html).toContain('(heure de Paris)')
    // The USD quote is 14 days old at NOW: « Périmé », a reminder; the others are « À jour ».
    expect(html).toContain('Périmé · <bdi dir="ltr">14</bdi> jours')
    expect(count(html, 'À jour')).toBe(2)
    expect(count(html, 'aria-pressed="false"')).toBe(3)
    expect(html).toContain('aria-label="Mettre à jour le cours de l’or 18 carats en euros"')
    expect(html).toContain('aria-label="Mettre à jour le cours de l’or 22 carats en dinars algériens"')
    expect(count(html, '>Mettre à jour</span>') + count(html, '>Mettre à jour<')).toBeGreaterThanOrEqual(3)
    expect(html).toContain('Ajouter un cours')
    expect(html).not.toContain('Modifications indisponibles')
  })

  it('opens « Historique » on demand: one chain per disclosure, newest first, with author and replacement time', () => {
    const html = inFrench(page(GROUPS))
    expect(html).toMatch(/aria-expanded="false" aria-controls="[^"]+-history"/)
    expect(html).toMatch(/<section id="[^"]+-history" class="v2-panel v2-ref__panel v2-gold__history" aria-labelledby="[^"]+-history-title" hidden="">/)
    expect(html).toContain('Or <bdi dir="ltr">18</bdi> carats en euros · historique')
    expect(html.indexOf('Cours n° <bdi dir="ltr">3</bdi> · Actif')).toBeLessThan(html.indexOf('Cours n° <bdi dir="ltr">1</bdi> · Cours remplacé'))
    expect(html).toMatch(/Saisi le <time dateTime="2026-12-01T09:00:00.000Z">.*<\/time> par <bdi lang="fr">proprietaire@exemple\.test<\/bdi> · remplacé le <time dateTime="2026-12-03T10:00:00.000Z">/)
  })

  it('reads « Utilisé par » only for the quote the owner picks: nothing is asked on load', () => {
    const html = inFrench(page(GROUPS))
    expect(html).toContain('Utilisé par')
    expect(html).toContain('Choisissez un cours dans la liste pour voir les prix approuvés pas encore actifs qui l’utilisent.')
    expect(html).not.toContain('v2-affected')
  })

  it('names the other reference pages without inventing a source, and keeps the reminder rule', () => {
    const html = inFrench(page(GROUPS))
    expect(html).toContain('<a href="/manager/exchange-rates" class="v2-gold__link">Taux de change</a>')
    expect(html).toContain('Après <bdi dir="ltr">7</bdi> jours sans mise à jour, un cours est marqué « Périmé ».')
  })

  it('offers updates only in the writable currencies (USD alone on the V2 stack), with no read-only notice', () => {
    const html = inFrench(page(GROUPS, ['USD']))
    expect(html).toContain('Ajouter un cours')
    expect(html).toContain('aria-label="Mettre à jour le cours de l’or 18 carats en dollars américains"')
    expect(html).not.toContain('Mettre à jour le cours de l’or 18 carats en euros')
    expect(html).not.toContain('Mettre à jour le cours de l’or 22 carats en dinars algériens')
    expect(html).not.toContain('Modifications indisponibles')
    const add = inFrench(dialog(null, ['USD']))
    expect(add).toContain('<option value="USD" selected="">USD</option>')
    for (const code of ['EUR', 'AED', 'DZD']) expect(add).not.toContain(`<option value="${code}">`)
  })

  it('is read only with no writable currency: no add, no update, the reason said, the quotes still shown', () => {
    const html = inFrench(page(GROUPS, []))
    expect(html).toContain('Modifications indisponibles')
    expect(html).toContain('Les cours de l’or s’affichent en lecture seule')
    expect(html).not.toContain('Ajouter un cours')
    expect(html).not.toContain('Mettre à jour le cours')
    expect(html).toContain(formatAmountPerGram('101.5000', 'EUR', 'fr'))
  })

  it('shows the empty state with its action, and neither history nor « Utilisé par »', () => {
    const html = inFrench(page([]))
    expect(html).toContain('Aucun cours de l’or')
    expect(html).toContain('dans la monnaie où vous le recevez')
    expect(count(html, 'Ajouter un cours')).toBe(2)
    expect(html).not.toContain('Utilisé par')
    expect(html).not.toContain('aria-expanded')
    expect(inFrench(page([], []))).not.toContain('Ajouter un cours')
  })

  it('shows the page in Arabic, every text translated, every price in the Arabic format and isolated', () => {
    const html = inArabic(page(GROUPS))
    expect(html).toContain('سعر الذهب')
    expect(html).toContain('الأسعار باليورو')
    expect(html).toContain(`<bdi class="v2-num">${formatAmountPerGram('101.5000', 'EUR', 'ar')}</bdi>`)
    expect(html).toContain('مستخدَم في')
    expect(html).not.toContain(FRENCH_FALLBACK)
    expect(inArabic(page([]))).not.toContain(FRENCH_FALLBACK)
    expect(inArabic(page(GROUPS, []))).not.toContain(FRENCH_FALLBACK)
  })
})

describe('the gold-quote dialog', () => {
  it('updates one chain: the current quote, the new amount with its currency and rule, and what will change', () => {
    const html = inFrench(dialog({ karat: 18, currency: 'EUR' }))
    expect(html).toContain('Mettre à jour le cours de l’or 18 carats en euros')
    expect(html).toContain('Cours actuel')
    expect(html).toContain(formatAmountPerGram('101.5000', 'EUR', 'fr'))
    expect(html).toMatch(/Cours n° <bdi dir="ltr">3<\/bdi> · saisi le <time/)
    expect(html).toContain('>Nouveau cours<')
    expect(html).toContain('inputMode="decimal"')
    expect(html).toContain('En euros (EUR), pour un gramme d’or 18 carats. Une virgule pour les décimales, quatre au plus, sans espace ni séparateur de milliers.')
    expect(html).toContain('Ce qui va changer')
    expect(html).toContain('Les prix approuvés avec le cours n° <bdi dir="ltr">3</bdi> deviendront « Approbation périmée ». Aucun prix en vente ne change. Pas de mot de passe pour un cours de l’or.')
    // AffectedList, kind `quote`, for the quote being replaced; it never disables the button.
    expect(html).toContain('v2-affected')
    expect(html).toContain('Enregistrer le cours')
    expect(html).not.toMatch(/<button[^>]*type="submit"[^>]*disabled/)
    expect(html).not.toContain('Titre de l’or')
    expect(html).not.toContain('Mot de passe')
  })

  it('adds a quote: karat and currency to choose first, the amount field waiting for them', () => {
    const html = inFrench(dialog(null))
    expect(html).toContain('Ajouter un cours de l’or')
    expect(html).toContain('>Titre de l’or<')
    for (const karat of [18, 21, 22, 24]) expect(html).toContain(`<option value="${karat}">Or ${karat} carats</option>`)
    expect(html).toContain('>Monnaie du cours<')
    expect(html.indexOf('<option value="EUR">')).toBeLessThan(html.indexOf('<option value="USD">'))
    for (const code of ['EUR', 'AED', 'DZD', 'USD']) expect(html).toContain(`<option value="${code}">${code}</option>`)
    expect(html).toContain('>Cours par gramme<')
    expect(html).toMatch(/<input[^>]*disabled=""[^>]*placeholder="Choisissez d’abord le titre et la monnaie"/)
    expect(html).not.toContain('Ce qui va changer')
    expect(html).not.toContain('v2-affected')
  })

  it('gives the point rule in Arabic, every text translated', () => {
    const update = inArabic(dialog({ karat: 18, currency: 'EUR' }))
    expect(update).toContain('تحديث سعر الذهب عيار')
    expect(update).toContain('نقطة للكسور العشرية')
    expect(update).not.toContain('فاصلة')
    expect(update).not.toContain(FRENCH_FALLBACK)
    const add = inArabic(dialog(null))
    expect(add).toContain('إضافة سعر للذهب')
    expect(add).not.toContain(FRENCH_FALLBACK)
  })

  it('says what each refused or unconfirmed answer means, offering a reload only when the outcome is unknown', () => {
    const statuses: GoldQuoteProblemStatus[] = ['conflict', 'unchanged', 'invalid', 'session_ended', 'paused', 'unavailable', 'network', 'outcome_unknown']
    for (const status of statuses) {
      const html = inFrench(createElement(GoldQuoteProblemAlert, { status }))
      expect(html, status).toContain('role="alert"')
      expect(html.includes('Recharger la page'), status).toBe(status === 'network' || status === 'outcome_unknown')
      expect(html, status).not.toMatch(/Cours de l’or \d+ carats enregistré/)
      expect(inArabic(createElement(GoldQuoteProblemAlert, { status })), status).not.toContain(FRENCH_FALLBACK)
    }
    expect(inFrench(createElement(GoldQuoteProblemAlert, { status: 'conflict' }))).toContain('Le cours a changé entre-temps')
    expect(inFrench(createElement(GoldQuoteProblemAlert, { status: 'outcome_unknown' }))).toContain('Enregistrement non confirmé')
  })
})

describe('the saved notice', () => {
  it('announces the saved quote with its amount, and what it changes', () => {
    const replaced = inFrench(createElement(GoldQuoteSavedNotice, { notice: { karat: 18, currency: 'USD', amountPerGram: '70.0000', first: false } }))
    // e2e/v3/20-calculated-pricing.spec.ts reads the title and the amount as one text.
    expect(replaced).toContain(`Cours de l’or 18 carats enregistré</p><div class="v2-alert__text"><bdi dir="ltr" lang="fr" class="v2-num">${formatAmountPerGram('70.0000', 'USD', 'fr')}</bdi> par gramme. L’ancien cours reste dans l’historique`)
    expect(replaced).toContain('Aucun prix en vente n’a changé.')
    const first = inFrench(createElement(GoldQuoteSavedNotice, { notice: { karat: 22, currency: 'DZD', amountPerGram: '15000.0000', first: true } }))
    expect(first).toContain('Cours de l’or 22 carats enregistré')
    expect(first).toContain('C’est le premier cours de ce titre dans cette monnaie.')
    const arabic = inArabic(createElement(GoldQuoteSavedNotice, { notice: { karat: 18, currency: 'EUR', amountPerGram: '101.5000', first: false } }))
    expect(arabic).toContain('حُفظ سعر ذهب عيار')
    expect(arabic).not.toContain(FRENCH_FALLBACK)
  })
})
