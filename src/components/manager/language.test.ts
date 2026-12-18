import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

const cookies = vi.hoisted(() => ({ values: {} as Record<string, string> }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (name: string) => (name in cookies.values ? { name, value: cookies.values[name] } : undefined) }) }))
vi.mock('@/lib/manager-fonts', () => ({ managerFontVariables: 'fonts' }))
const router = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))

import ManagerRoot from '@/app/(manager)/layout'
import { DEFAULT_LANGUAGE, SOURCE_LANGUAGE, directionOf, LANGUAGE_COOKIE, LANGUAGE_LABELS, languageCookie, languageOf, MANAGER_LANGUAGES } from './language'
import { LanguageSwitch, PreferencesSettings } from './LanguageControls'
import { applyLanguage, ManagerLanguageProvider } from './useManagerLanguage'
import { Icon, MIRRORED_ICONS } from './v2/Icon'
import { entryDirection, MoneyField, SearchField, TextareaField, TextField, ArabicField } from './v2/Field'
import { Ltr } from './v2/Ltr'

// English by default, French and Arabic, kept per browser in a cookie the Manager layout reads, so the first paint
// already has the chosen direction; a switch changes only the document; entries and values keep their own direction.

afterEach(() => {
  cookies.values = {}
  vi.unstubAllGlobals()
})

const html = async () => renderToStaticMarkup(await ManagerRoot({ children: createElement('p', null, 'x') }))

describe('Manager language', () => {
  it('accepts English, French and Arabic, English by default and for anything else', () => {
    expect(MANAGER_LANGUAGES).toEqual(['en', 'fr', 'ar'])
    expect(DEFAULT_LANGUAGE).toBe('en')
    expect(SOURCE_LANGUAGE).toBe('fr')
    expect(LANGUAGE_LABELS).toEqual({ en: 'English', fr: 'Français', ar: 'العربية' })
    for (const language of MANAGER_LANGUAGES) expect(languageOf(language)).toBe(language)
    for (const value of [undefined, null, '', 'AR', 'EN', 'en-US', 'ar; Path=/', 1]) expect(languageOf(value)).toBe('en')
    expect(directionOf('en')).toBe('ltr')
    expect(directionOf('fr')).toBe('ltr')
    expect(directionOf('ar')).toBe('rtl')
  })

  it('keeps the choice a year, for the Manager only, Secure over HTTPS', () => {
    expect(LANGUAGE_COOKIE).toBe('djs_manager_language')
    expect(languageCookie('ar', false)).toBe('djs_manager_language=ar; Path=/manager; Max-Age=31536000; SameSite=Lax')
    expect(languageCookie('fr', true)).toBe('djs_manager_language=fr; Path=/manager; Max-Age=31536000; SameSite=Lax; Secure')
  })

  it('renders the document in English left to right without the cookie, in French or Arabic with its cookie', async () => {
    expect(await html()).toMatch(/<html lang="en" dir="ltr"[^>]* data-manager-language="en"/)
    cookies.values = { [LANGUAGE_COOKIE]: 'fr' }
    expect(await html()).toMatch(/<html lang="fr" dir="ltr"[^>]* data-manager-language="fr"/)
    cookies.values = { [LANGUAGE_COOKIE]: 'ar' }
    expect(await html()).toMatch(/<html lang="ar" dir="rtl"[^>]* data-manager-language="ar"/)
    cookies.values = { [LANGUAGE_COOKIE]: '"><script>' }
    expect(await html()).toMatch(/<html lang="en" dir="ltr"[^>]* data-manager-language="en"/)
    // Both preferences are read together; neither changes the other.
    cookies.values = { [LANGUAGE_COOKIE]: 'ar', djs_manager_theme: 'dark' }
    expect(await html()).toMatch(/<html lang="ar" dir="rtl"[^>]* data-manager-theme="dark" data-manager-language="ar"/)
  })

  it('applies a choice at once: the language, the direction, the cookie and one change event, nothing else', () => {
    const documentElement = { dataset: {} as Record<string, string>, dir: 'ltr', lang: 'fr' }
    const fakeDocument = { documentElement, cookie: '' }
    const dispatchEvent = vi.fn()
    vi.stubGlobal('document', fakeDocument)
    vi.stubGlobal('window', { location: { protocol: 'https:' }, dispatchEvent })
    applyLanguage('ar')
    expect(documentElement).toEqual({ dataset: { managerLanguage: 'ar' }, dir: 'rtl', lang: 'ar' })
    expect(fakeDocument.cookie).toBe(languageCookie('ar', true))
    expect(dispatchEvent).toHaveBeenCalledTimes(1)
    expect((dispatchEvent.mock.calls[0][0] as Event).type).toBe('djs-manager-language-change')
    applyLanguage('fr')
    expect(documentElement.dir).toBe('ltr')
  })

  it('server-renders the switch in the language the layout read, Arabic named in Arabic', () => {
    const french = renderToStaticMarkup(createElement(LanguageSwitch, { name: 'manager-language' }))
    expect(french).toContain('aria-label="Langue de l’interface"')
    expect(french).toContain('checked="" value="fr"')
    expect(french).toContain('<span lang="ar" dir="rtl">العربية</span>')
    const arabic = renderToStaticMarkup(createElement(ManagerLanguageProvider, { language: 'ar' }, createElement(LanguageSwitch, { name: 'manager-language' })))
    expect(arabic).toContain('checked="" value="ar"')
    expect(arabic.match(/checked=""/g)).toHaveLength(1)
  })

  it('says, in « Langue et apparence », where both choices are kept and that the Arabic is provisional', () => {
    const panel = renderToStaticMarkup(createElement(PreferencesSettings))
    expect(panel).toContain('Langue et apparence')
    expect(panel).toContain('checked="" value="fr"')
    expect(panel).toContain('checked="" value="system"')
    expect(panel).toContain('Changer de langue garde la page affichée et toutes vos saisies non enregistrées.')
    expect(panel).toContain('Les textes arabes sont provisoires (« non relu ») jusqu’à leur approbation par un relecteur arabophone qualifié')
    expect(panel).toContain('Enregistrés dans ce navigateur')
    expect(panel).toContain('Un autre navigateur ou appareil démarre en anglais et en Système.')
  })
})

describe('Direction of entries and values', () => {
  it('gives each entry its own direction, never the interface’s', () => {
    expect(entryDirection({})).toEqual({})
    expect(entryDirection({ language: 'fr' })).toEqual({ lang: 'fr', dir: 'ltr' })
    expect(entryDirection({ language: 'ar', arabic: true })).toEqual({ lang: 'ar', dir: 'rtl' })
    expect(entryDirection({ ltr: true })).toEqual({ dir: 'ltr' })
    for (const type of ['email', 'url', 'tel', 'password']) expect(entryDirection({ type })).toEqual({ dir: 'ltr' })
  })

  it('renders French, Arabic, value, money and search fields with their direction', () => {
    const render = (element: ReturnType<typeof createElement>) => renderToStaticMarkup(element)
    expect(render(createElement(TextField, { label: 'Nom', language: 'fr' }))).toMatch(/<input[^>]* lang="fr" dir="ltr"/)
    expect(render(createElement(TextareaField, { label: 'Description', language: 'fr' }))).toMatch(/<textarea[^>]* lang="fr" dir="ltr"/)
    expect(render(createElement(ArabicField, { label: 'Nom' }))).toMatch(/<input[^>]* lang="ar" dir="rtl"/)
    expect(render(createElement(TextareaField, { label: 'Description', arabic: true }))).toMatch(/<textarea[^>]* lang="ar" dir="rtl"/)
    expect(render(createElement(TextField, { label: 'Référence', ltr: true }))).toMatch(/<input[^>]* dir="ltr"/)
    expect(render(createElement(TextField, { label: 'Adresse e-mail', type: 'email' }))).toMatch(/<input[^>]* dir="ltr"/)
    expect(render(createElement(TextField, { label: 'Motif' }))).not.toMatch(/<input[^>]* dir=/)
    expect(render(createElement(MoneyField, { label: 'Prix', currency: 'USD' }))).toMatch(/<input[^>]* dir="ltr"/)
    expect(render(createElement(SearchField, { label: 'Rechercher' }))).toMatch(/<input dir="auto"/)
  })

  it('isolates a value left to right', () => {
    expect(renderToStaticMarkup(createElement(Ltr, null, '1 234,56 €'))).toBe('<bdi dir="ltr">1 234,56 €</bdi>')
    // Latin text (a French amount or date, a reference) is marked French for an Arabic page.
    expect(renderToStaticMarkup(createElement(Ltr, null, '1 234,56 $US'))).toBe('<bdi dir="ltr" lang="fr">1 234,56 $US</bdi>')
  })

  it('mirrors only the icons that point along the line', () => {
    // The homepage editor's undo and redo (curved arrows along the line; the Arabic design shows them mirrored).
    expect([...MIRRORED_ICONS].sort()).toEqual(['arrow-clockwise', 'arrow-counter-clockwise', 'arrow-left', 'arrow-square-out', 'caret-left', 'caret-right', 'sign-out'])
    expect(renderToStaticMarkup(createElement(Icon, { name: 'caret-right', className: 'x' }))).toContain('class="v2-icon v2-mirror x"')
    for (const name of ['arrows-clockwise', 'arrow-down', 'caret-down', 'magnifying-glass'] as const) expect(renderToStaticMarkup(createElement(Icon, { name }))).toContain('class="v2-icon"')
  })
})
