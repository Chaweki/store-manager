// AffectedList rendered on the server: each state, the first three rows then « Afficher les N », the cap note, the
// panel variant (« Utilisé par »), French and Arabic. Amounts come formatted by formatMoney, names are shown as entered
// (<Content>), and in Arabic every number stays isolated.
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { formatMoney } from '../../../domain/money'
import { arabicOf } from '../i18n/translate'
import { ManagerLanguageProvider } from '../useManagerLanguage'
import { AFFECTED_PREVIEW, AffectedList, AffectedListView, affectedViewOf, type AffectedView, type AffectedViewItem } from './AffectedList'
import type { ImpactChangeKind, ImpactItem } from './impact-contract'

const inFrench = (node: ReactElement) => renderToStaticMarkup(node)
const inArabic = (node: ReactElement) => renderToStaticMarkup(createElement(ManagerLanguageProvider, { language: 'ar' }, node))
const rows = (html: string) => html.split('<li class="v2-affected__item"').length - 1
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const listId = (html: string) => /<ul class="v2-affected__list" id="([^"]+)"/.exec(html)?.[1]

const NAMES = ['Bague Lune (fictive)', 'Chaîne Maille fine (fictive)', 'Créoles Soleil (fictives)', 'Pendentif Goutte (fictif)', 'خاتم القمر (تجريبي)']
const items = (count: number, language: 'fr' | 'ar' = 'fr'): AffectedViewItem[] => Array.from({ length: count }, (_, index) => ({
  key: `${index + 1}-${(index + 1) * 10}`, name: NAMES[index % NAMES.length], amount: formatMoney({ amountMinor: 4430000 + index * 100, currency: 'DZD' }, language),
}))
const ready = (count: number, total = count, language: 'fr' | 'ar' = 'fr'): AffectedView => ({ kind: 'ready', total, items: items(count, language) })
const view = (value: AffectedView, kind: ImpactChangeKind = 'quote', extra: Partial<Parameters<typeof AffectedListView>[0]> = {}) => createElement(AffectedListView, { view: value, kind, ...extra })

describe('AffectedList · states', () => {
  it('loading: the title, a hint and a skeleton, announced once', () => {
    const html = inFrench(view({ kind: 'loading' }))
    expect(html).toContain('data-state="loading"')
    expect(html).toContain('<p class="v2-sr-only" role="status">Recherche des prix approuvés concernés…</p>')
    expect(html).toContain('<p class="v2-affected__title">Prix approuvés concernés</p>')
    expect(html).toContain('<p class="v2-affected__hint" aria-hidden="true">')
    expect(html).toContain('class="v2-affected__skeleton" aria-hidden="true"')
    expect(inFrench(view({ kind: 'loading' }, 'quote', { variant: 'panel' }))).not.toContain('v2-affected__title')
  })

  it('unavailable: a warning that never blocks the save, and « Réessayer » when the caller can ask again', () => {
    const html = inFrench(view({ kind: 'unavailable' }, 'rate', { onRetry: () => undefined }))
    expect(html).toContain('data-state="unavailable"')
    expect(html).toContain('v2-alert--warning')
    expect(html).not.toMatch(/class="v2-alert[^"]*" role=/)
    expect(html).toContain('La liste des prix concernés n’a pas pu être chargée')
    expect(html).toContain('Vous pouvez quand même enregistrer : le changement ne dépend pas de cette liste.')
    expect(html).toContain('Réessayer')
    expect(inFrench(view({ kind: 'unavailable' }))).not.toContain('Réessayer')
  })

  it('none: the text of the change, and the panel’s own text', () => {
    const texts: Record<ImpactChangeKind, string> = {
      quote: 'Aucun prix approuvé n’utilise ce cours : aucune approbation ne deviendra périmée.',
      rate: 'Aucun prix approuvé n’utilise ce taux : aucune approbation ne deviendra périmée.',
      deactivation: 'Aucun prix approuvé n’utilise cette source : aucune approbation ne deviendra périmée.',
      rounding: 'Aucun prix approuvé ne dépend de ce changement d’arrondi : aucune approbation ne deviendra périmée.',
    }
    for (const [kind, text] of Object.entries(texts) as [ImpactChangeKind, string][]) {
      const html = inFrench(view(ready(0), kind))
      expect(html).toContain('data-state="none"')
      expect(html).toContain(`<p class="v2-sr-only" role="status">${text}</p>`)
      expect(html).toContain('class="v2-affected__none"')
      expect(html).not.toContain('<ul')
    }
    expect(inFrench(view(ready(0), 'rate', { variant: 'panel' }))).toContain('Aucun prix approuvé pas encore actif ne l’utilise.')
  })
})

describe('AffectedList · the list', () => {
  it('shows up to three rows in full: the count as title, each name as entered, its amount and « deviendra périmée »', () => {
    const one = inFrench(view(ready(1)))
    expect(one).toContain('1 prix approuvé concerné')
    const html = inFrench(view(ready(3)))
    expect(html).toContain('data-state="ready"')
    expect(rows(html)).toBe(3)
    expect(html).toContain('3 prix approuvés concernés')
    expect(html).toMatch(/<p class="v2-affected__title" id="([^"]+)">3 prix approuvés concernés<\/p><ul class="v2-affected__list" id="[^"]+" aria-labelledby="\1">/)
    for (const item of items(3)) {
      expect(html).toContain(`<bdi lang="fr">${item.name}</bdi>`)
      expect(html).toMatch(new RegExp(`Approuvé à <bdi dir="ltr"[^>]*>${escaped(item.amount)}</bdi> · pas encore actif`))
    }
    expect(html.split('deviendra périmée').length - 1).toBe(3)
    expect(html).not.toContain('Afficher les')
    expect(html).not.toContain('autre')
  })

  it('shows the first three, then « + N autres » and « Afficher les N », a disclosure of the list', () => {
    const html = inFrench(view(ready(5)))
    expect(rows(html)).toBe(AFFECTED_PREVIEW)
    expect(html).toContain('+ 2 autres prix approuvés concernés')
    expect(html).toContain(`aria-expanded="false" aria-controls="${listId(html)}"`)
    expect(html).toContain('Afficher les 5')
    expect(inFrench(view(ready(4)))).toContain('+ 1 autre prix approuvé concerné')

    const open = inFrench(view(ready(5), 'quote', { initiallyExpanded: true }))
    expect(rows(open)).toBe(5)
    expect(open).toContain(`aria-expanded="true" aria-controls="${listId(open)}"`)
    expect(open).toContain('Réduire la liste')
    expect(open).not.toContain('autres prix approuvés concernés')
  })

  it('beyond the 200 listed, says how many more there are and where to find them', () => {
    const closed = inFrench(view(ready(200, 205)))
    expect(closed).toContain('205 prix approuvés concernés')
    expect(closed).toContain('+ 202 autres prix approuvés concernés')
    expect(closed).toContain('Afficher les 200')
    const open = inFrench(view(ready(200, 205), 'quote', { initiallyExpanded: true }))
    expect(rows(open)).toBe(200)
    expect(open).toContain('Et 5 autres, à retrouver dans Prix.')
  })

  it('panel (« Utilisé par »): named by the caller’s heading, no count title and no status column', () => {
    const html = inFrench(view(ready(2), 'deactivation', { variant: 'panel', labelledBy: 'used-by-heading' }))
    expect(html).toContain('class="v2-affected v2-affected--panel"')
    expect(html).toContain('aria-labelledby="used-by-heading"')
    expect(html).not.toContain('v2-affected__title')
    expect(html).not.toContain('deviendra périmée')
    expect(html).toContain('<p class="v2-sr-only" role="status">2 prix approuvés concernés</p>')
  })
})

describe('AffectedList · Arabic', () => {
  it('translates every text, isolates each number and amount, and shows names as entered', () => {
    const html = inArabic(view(ready(5, 5, 'ar')))
    expect(html).toContain('الأسعار المعتمدة المعنية: <bdi>5</bdi>')
    expect(html).toContain('عرض الكل (<bdi>5</bdi>)')
    expect(html).toContain('+ <bdi>2</bdi> أسعار معتمدة أخرى معنية')
    expect(html).toContain(arabicOf('deviendra périmée')!)
    const [first] = items(1, 'ar')
    expect(html).toContain(`معتمد بـ <bdi><bdi>${first.amount}</bdi></bdi> · غير مفعّل بعد`)
    expect(html).toContain('<bdi lang="fr">Bague Lune (fictive)</bdi>')
    expect(html).not.toMatch(/lang="fr" dir="ltr"/)
    const named = inArabic(view(ready(5, 5, 'ar'), 'quote', { initiallyExpanded: true }))
    expect(named).toContain('<bdi lang="ar">خاتم القمر (تجريبي)</bdi>')
    expect(named).toContain(arabicOf('Réduire la liste')!)
  })

  it('has the Arabic of every state, « Réessayer » included', () => {
    for (const node of [view({ kind: 'loading' }), view({ kind: 'unavailable' }, 'rounding', { onRetry: () => undefined }), view(ready(1, 1, 'ar')), view(ready(0), 'rounding'), view(ready(0), 'quote', { variant: 'panel' })]) {
      expect(inArabic(node)).not.toMatch(/lang="fr" dir="ltr"/)
    }
    expect(inArabic(view({ kind: 'unavailable' }, 'rounding', { onRetry: () => undefined }))).toContain(arabicOf('Réessayer')!)
  })
})

describe('AffectedList · the hook’s view', () => {
  const item: ImpactItem = { productId: 3, name: 'Bague Lune (fictive)', approvalId: 31, amountMinor: 4430000, currency: 'DZD' }

  it('formats each amount in the page language and keys each row by product and approval', () => {
    expect(affectedViewOf({ status: 'idle' }, 'fr')).toBeNull()
    expect(affectedViewOf({ status: 'loading' }, 'fr')).toEqual({ kind: 'loading' })
    expect(affectedViewOf({ status: 'unavailable' }, 'ar')).toEqual({ kind: 'unavailable' })
    for (const language of ['fr', 'ar'] as const) {
      expect(affectedViewOf({ status: 'ok', total: 1, items: [item] }, language)).toEqual({
        kind: 'ready', total: 1, items: [{ key: '3-31', name: item.name, amount: formatMoney({ amountMinor: 4430000, currency: 'DZD' }, language) }],
      })
    }
  })

  it('shows nothing without a valid change, and the loading state before the first answer (no read on the server)', () => {
    expect(inFrench(createElement(AffectedList, { change: null }))).toBe('')
    expect(inFrench(createElement(AffectedList, { change: { kind: 'rounding', currency: 'DZD', increment: 0 } }))).toBe('')
    expect(inFrench(createElement(AffectedList, { change: { kind: 'quote', karat: 18, currency: 'EUR' } }))).toContain('data-state="loading"')
  })
})
