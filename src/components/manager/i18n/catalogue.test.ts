import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

import { catalogueReport, REPORT_PATH } from '../../../../scripts/manager-i18n-report'
import { ArabicReviewBadge } from '../LanguageControls'
import { AFFECTED_AR } from './ar/affected'
import { CALCULATED_AR } from './ar/calculated'
import { DIALOGS_AR } from './ar/dialogs'
import { EDITOR_AR } from './ar/editor'
import { PRICES_AR } from './ar/prices'
import { PRICING_AR } from './ar/pricing'
import { REFERENCE_AR } from './ar/reference'
import { SHELL_AR } from './ar/shell'
import { STORE_SETTINGS_AR } from './ar/store-settings'
import { SUPPLEMENT_AR } from './ar/supplement'
import { ManagerLanguageProvider } from '../useManagerLanguage'
import { BUILT_AR, MESSAGES_AR, PLURAL_ENDINGS } from './catalogue'
import { Content } from './Content'
import { extractMessages, rawJsxTexts } from './extract-messages'
import { T } from './T'
import { ARABIC_REVIEW, arabicOf, builtValueArabic, matchBuilt, placeholdersOf, translateText } from './translate'

// Every interface message of the Manager is in the catalogue, its Arabic keeps its
// values, a missing Arabic shows the French marked and isolated, and the Arabic stays « non relu » until reviewed.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const messages = extractMessages(root)
const inArabic = (node: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(ManagerLanguageProvider, { language: 'ar' }, node))
const inFrench = (node: ReturnType<typeof createElement>) => renderToStaticMarkup(node)

describe('Manager catalogue', () => {
  it('holds every message the source shows, and nothing else', () => {
    const keys = new Set(Object.keys(MESSAGES_AR))
    const missing = [...messages.keys()].filter((message) => !keys.has(message))
    expect(missing, 'add these to i18n/ar/*.ts (Arabic, or null while untranslated)').toEqual([])
    const stale = [...keys].filter((key) => !messages.has(key))
    expect(stale, 'no longer in the source: remove them from i18n/ar/*.ts').toEqual([])
    expect(messages.size).toBeGreaterThan(900)
  })

  it('gives each translation Arabic text and every value of the French, except listed plural endings', () => {
    for (const [french, arabic] of Object.entries(MESSAGES_AR)) {
      if (arabic === null) continue
      expect(arabic.trim(), french).not.toBe('')
      expect(arabic, french).toMatch(/[؀-ۿ]/)
      const wanted = placeholdersOf(french).filter((index) => !(PLURAL_ENDINGS[french] ?? []).includes(index))
      expect([...new Set(placeholdersOf(arabic))], french).toEqual([...new Set(wanted)])
    }
    for (const [french, endings] of Object.entries(PLURAL_ENDINGS)) for (const index of endings) expect(placeholdersOf(french), french).toContain(index)
  })

  it('translates every text shown inside <option>, where a French fallback element could not be rendered', () => {
    const options = [...messages.values()].filter((entry) => entry.inOption)
    expect(options.length).toBeGreaterThan(10)
    for (const entry of options) expect(arabicOf(entry.message), entry.message).not.toBeNull()
    expect([...messages.values()].filter((entry) => entry.markupInOption).map((entry) => entry.message), 'use <T plain> inside <option>').toEqual([])
  })

  it('shows no French text in JSX outside <T>', () => {
    expect(rawJsxTexts(root), 'wrap these in <T>, or use ts() inside <option>').toEqual([])
  })

  it('keeps each message in one file of i18n/ar, so that no file silently overrides another', () => {
    const files = { AFFECTED_AR, BUILT_AR, CALCULATED_AR, DIALOGS_AR, EDITOR_AR, PRICES_AR, PRICING_AR, REFERENCE_AR, SHELL_AR, STORE_SETTINGS_AR, SUPPLEMENT_AR }
    const owners = new Map<string, string[]>()
    for (const [name, table] of Object.entries(files)) for (const key of Object.keys(table)) owners.set(key, [...(owners.get(key) ?? []), name])
    expect([...owners].filter(([, names]) => names.length > 1), 'keep one entry per message').toEqual([])
  })

  it('keeps the record of untranslated messages up to date', () => {
    expect(readFileSync(path.join(root, REPORT_PATH), 'utf8').replace(/\r\n/g, '\n')).toBe(catalogueReport(root))
  })
})

describe('<T>', () => {
  it('shows the French unchanged in French', () => {
    expect(inFrench(createElement(T, null, 'Produits'))).toBe('Produits')
    expect(inFrench(createElement(T, { m: 'Réf. {0}', v0: createElement('b', null, 'bague-etoile') }))).toBe('Réf. <b>bague-etoile</b>')
  })

  it('shows the Arabic in Arabic, each value isolated in its own direction, in the Arabic order', () => {
    expect(inArabic(createElement(T, null, 'Produits'))).toBe('المنتجات')
    expect(inArabic(createElement(T, { m: 'Page {0} sur {1}', v0: 2, v1: 5 }))).toBe('الصفحة <bdi>2</bdi> من <bdi>5</bdi>')
    // A Latin value (a reference, a name) inside the Arabic is marked French.
    expect(inArabic(createElement(T, { m: 'Réf. {0}', v0: 'bague-etoile' }))).toBe('المرجع <bdi><span lang="fr" dir="ltr">bague-etoile</span></bdi>')
  })

  it('shows a message without Arabic in French, marked and isolated as one unit; never blank, never a key', () => {
    expect(inArabic(createElement(T, null, 'Texte sans traduction'))).toBe('<span lang="fr" dir="ltr">Texte sans traduction</span>')
    expect(inArabic(createElement(T, { m: 'Valeur {0} sans traduction', v0: 7 }))).toBe('<span lang="fr" dir="ltr">Valeur 7 sans traduction</span>')
  })

  it('leaves a child that is not a message unchanged', () => {
    const element = createElement('em', null, 'x')
    expect(inArabic(createElement(T, null, element))).toBe('<em>x</em>')
  })

  it('translates plain strings for attributes, isolating values and French fallbacks with Unicode isolates', () => {
    expect(translateText('fr', 'Retirer {0}', ['bague.jpg'])).toBe('Retirer bague.jpg')
    expect(translateText('ar', 'Retirer {0}', ['bague.jpg'])).toBe('إزالة ⁨bague.jpg⁩')
    expect(translateText('ar', 'Texte sans traduction')).toBe('⁦Texte sans traduction⁩')
  })
})

describe('messages the code builds from template strings', () => {
  const FSI = String.fromCodePoint(0x2068)
  const PDI = String.fromCodePoint(0x2069)

  it('catalogues every built message, and only those, as a pattern', () => {
    const built = [...messages.values()].filter((entry) => entry.built).map((entry) => entry.message)
    // A floor against a broken extraction, not an exact count (the excluded homepage builder took its own built messages).
    expect(built.length).toBeGreaterThan(130)
    expect(built.filter((message) => !Object.prototype.hasOwnProperty.call(BUILT_AR, message)), 'regenerate i18n/ar/built.ts').toEqual([])
    expect(Object.keys(BUILT_AR).filter((message) => !messages.get(message)?.built), 'no longer built: move them out of i18n/ar/built.ts').toEqual([])
  })

  it('recognises a built text and puts its values in the Arabic', () => {
    expect(translateText('ar', 'Texte trop long : 200 caractères au plus.')).toBe(`النص طويل جدًا: ${FSI}200${PDI} حرفًا على الأكثر.`)
    expect(inArabic(createElement(T, null, 'Texte trop long : 200 caractères au plus.'))).toBe('النص طويل جدًا: <bdi>200</bdi> حرفًا على الأكثر.')
    expect(inFrench(createElement(T, null, 'Texte trop long : 200 caractères au plus.'))).toBe('Texte trop long : 200 caractères au plus.')
  })

  it('translates the counts and phrases a built text holds, and a label lower-cased into it', () => {
    const summary = inArabic(createElement(T, null, 'Brouillon non enregistré : 3 champs à compléter'))
    expect(summary).toContain('حقول')
    expect(summary).not.toMatch(/champs|compléter/)
    expect(translateText('ar', 'Accusé de réception enregistré pour la révision 4.')).toBe(`حُفظ الإقرار بالاستلام للمراجعة ${FSI}4${PDI}.${FSI}${PDI}`)
    expect(translateText('ar', 'Le nouveau mot de passe doit compter au moins 16 caractères.')).not.toMatch(/[A-Za-z]/)
  })

  it('never mistakes a name for a pattern', () => {
    // A one-word pattern takes only values without letters, unless they are quoted.
    expect(inArabic(createElement(T, null, 'Photo 12'))).toBe('الصورة <bdi>12</bdi>')
    expect(inArabic(createElement(T, null, 'Photo studio'))).toBe('<span lang="fr" dir="ltr">Photo studio</span>')
    expect(inArabic(createElement(T, null, 'Supprimer « Colliers » ?'))).toBe('حذف « <bdi><span lang="fr" dir="ltr">Colliers</span></bdi> »؟')
    // A value never spans the text that follows it, and a plain name in a sentence is not translated.
    expect(matchBuilt('Or 18 carats, Or 22 carats')).toBeNull()
    expect(builtValueArabic('Colliers')).toBeNull()
  })
})

describe('<Content> (store content)', () => {
  it('shows a name as entered, even one that reads like an interface text, marked with its language', () => {
    expect(inArabic(createElement(Content, null, 'Produits'))).toBe('<bdi lang="fr">Produits</bdi>')
    expect(inArabic(createElement(Content, null, 'خاتم النجمة'))).toBe('<bdi lang="ar">خاتم النجمة</bdi>')
    expect(inFrench(createElement(Content, null, 'Produits'))).toBe('<bdi lang="fr">Produits</bdi>')
  })

  it('translates only an interface text that stands in for missing content', () => {
    expect(inArabic(createElement(Content, null, 'Bijou sans nom'))).not.toContain('Bijou')
    expect(inFrench(createElement(Content, null, 'Bijou sans nom'))).toBe('Bijou sans nom')
    // A numbered name could be the owner's own: shown as entered.
    expect(inArabic(createElement(Content, null, 'Photo 12'))).toBe('<bdi lang="fr">Photo 12</bdi>')
  })

  it('never translates a name given to ts() or a lower-cased word given to <T>', () => {
    expect(translateText('ar', 'Compléter {0}', ['Photo 12'])).toContain('Photo 12')
    expect(inArabic(createElement(T, { m: 'Continuer · {0}', v0: 'collier' }))).toContain('collier')
  })

  it('refuses an element as a value of <T plain>', () => {
    expect(() => inArabic(createElement(T, { plain: true, m: 'Collection : {0}', v0: createElement('b', null, 'x') }))).toThrow('<T plain>')
  })

  it('translates an interface label passed as a text value, and gives an <option> plain text', () => {
    expect(inArabic(createElement(T, { m: 'Continuer · {0}', v0: 'Détails' }))).not.toContain('Détails')
    const option = inArabic(createElement(T, { plain: true, m: 'Collection : {0}', v0: 'Produits' }))
    expect(option).not.toContain('<')
    expect(option).toContain('Produits')
  })

  it('isolates a code without marking it French', () => {
    expect(inArabic(createElement(T, null, 'EUR'))).toBe('<bdi dir="ltr">EUR</bdi>')
  })
})

describe('« non relu »', () => {
  it('keeps the Arabic provisional until a named reviewer approves it', () => {
    expect(ARABIC_REVIEW).toEqual({ status: 'provisional', reviewer: null })
  })

  it('shows the marker in Arabic only', () => {
    expect(inFrench(createElement(ArabicReviewBadge))).toBe('')
    const badge = inArabic(createElement(ArabicReviewBadge))
    expect(badge).toContain('<span lang="ar" dir="rtl">غير مُراجَع</span>')
    expect(badge).toContain('<span lang="fr" dir="ltr">non relu</span>')
    expect(badge).toContain('textes arabes provisoires')
  })
})
