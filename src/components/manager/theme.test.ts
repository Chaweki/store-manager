import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

const cookie = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (name: string) => (name === 'djs_manager_theme' && cookie.value !== undefined ? { name, value: cookie.value } : undefined) }) }))
vi.mock('@/lib/manager-fonts', () => ({ managerFontVariables: 'fonts' }))

import ManagerRoot from '@/app/(manager)/layout'
import { DEFAULT_THEME, MANAGER_THEMES, THEME_COOKIE, themeCookie, themeOf } from './theme'
import { ThemeChoice, ThemeMenu } from './ThemeControls'
import { applyTheme, ManagerThemeProvider } from './useManagerTheme'

// Clair, Sombre and Système, Système by default, kept per browser in a cookie the Manager
// layout reads, so the first paint is already in the chosen theme.

afterEach(() => {
  cookie.value = undefined
  vi.unstubAllGlobals()
})

describe('Manager theme', () => {
  it('accepts the three choices and falls back to Système for anything else', () => {
    expect(MANAGER_THEMES).toEqual(['light', 'dark', 'system'])
    expect(DEFAULT_THEME).toBe('system')
    for (const theme of MANAGER_THEMES) expect(themeOf(theme)).toBe(theme)
    for (const value of [undefined, null, '', 'Dark', 'auto', 'dark; Path=/', 1]) expect(themeOf(value)).toBe('system')
  })

  it('keeps the choice a year, for the Manager only, Secure over HTTPS', () => {
    expect(THEME_COOKIE).toBe('djs_manager_theme')
    expect(themeCookie('dark', false)).toBe('djs_manager_theme=dark; Path=/manager; Max-Age=31536000; SameSite=Lax')
    expect(themeCookie('light', true)).toBe('djs_manager_theme=light; Path=/manager; Max-Age=31536000; SameSite=Lax; Secure')
  })

  it('renders the Manager document in the theme of the cookie, Système without one or with an unknown value', async () => {
    const html = async () => renderToStaticMarkup(await ManagerRoot({ children: createElement('p', null, 'x') }))
    expect(await html()).toContain('data-manager-theme="system"')
    for (const theme of MANAGER_THEMES) {
      cookie.value = theme
      expect(await html()).toContain(`data-manager-theme="${theme}"`)
    }
    cookie.value = '"><script>'
    expect(await html()).toContain('data-manager-theme="system"')
  })

  it('applies a choice at once: the document, the cookie and one change event, nothing else', () => {
    const documentElement = { dataset: {} as Record<string, string> }
    const fakeDocument = { documentElement, cookie: '' }
    const dispatchEvent = vi.fn()
    vi.stubGlobal('document', fakeDocument)
    vi.stubGlobal('window', { location: { protocol: 'https:' }, dispatchEvent })
    applyTheme('dark')
    expect(documentElement.dataset.managerTheme).toBe('dark')
    expect(fakeDocument.cookie).toBe(themeCookie('dark', true))
    expect(dispatchEvent).toHaveBeenCalledTimes(1)
    expect((dispatchEvent.mock.calls[0][0] as Event).type).toBe('djs-manager-theme-change')
  })

  it('server-renders the controls on Système: the menu names the current choice, the segmented control checks it', () => {
    const menu = renderToStaticMarkup(createElement(ThemeMenu))
    expect(menu).toContain('aria-label="Apparence : Système"')
    expect(menu).toContain('aria-haspopup="menu"')
    const choice = renderToStaticMarkup(createElement(ThemeChoice, { name: 'manager-theme' }))
    expect(choice).toContain('checked="" value="system"')
    expect(choice.match(/checked=""/g)).toHaveLength(1)
  })

  it('server-renders the controls in the theme the layout read, so hydration starts from it', () => {
    const inDark = (element: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(ManagerThemeProvider, { theme: 'dark' }, element))
    expect(inDark(createElement(ThemeMenu))).toContain('aria-label="Apparence : Sombre"')
    expect(inDark(createElement(ThemeChoice, { name: 'manager-theme' }))).toContain('checked="" value="dark"')
  })
})
