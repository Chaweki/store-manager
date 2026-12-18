// The Manager's display theme.
//
// Three choices, Clair, Sombre and Système; Système follows the device and is the default. The choice is kept per
// browser for the signed-in owner, in a cookie the Manager layout reads, so
// the page is rendered in the chosen theme from its first paint. It is a display preference only: no identity, no
// server-side storage, nothing sent anywhere. Account-level synchronization across devices is not implemented.
// Server-safe: the layout imports it; the client parts are in useManagerTheme.ts.

export const THEME_COOKIE = 'djs_manager_theme'

export const MANAGER_THEMES = ['light', 'dark', 'system'] as const
export type ManagerTheme = (typeof MANAGER_THEMES)[number]

/** Système by default. */
export const DEFAULT_THEME: ManagerTheme = 'system'

export const THEME_LABELS: Readonly<Record<ManagerTheme, string>> = { light: 'Clair', dark: 'Sombre', system: 'Système' }
export const THEME_ICONS = { light: 'sun', dark: 'moon', system: 'monitor' } as const

/** A stored value, or the default for anything missing or unknown. */
export function themeOf(value: unknown): ManagerTheme {
  return typeof value === 'string' && (MANAGER_THEMES as readonly string[]).includes(value) ? value as ManagerTheme : DEFAULT_THEME
}

/** One year, for the Manager's paths only. */
export function themeCookie(theme: ManagerTheme, secure: boolean): string {
  return `${THEME_COOKIE}=${theme}; Path=/manager; Max-Age=31536000; SameSite=Lax${secure ? '; Secure' : ''}`
}
