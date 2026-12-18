// The Manager's interface language: English by default, French and Arabic.
//
// The choice is kept per browser, in a cookie the Manager layout reads, so the page is rendered in the chosen direction
// from its first paint. It is a display preference only: no identity, no server-side storage, no synchronization across
// devices. Arabic gives <html lang="ar" dir="rtl">. The interface texts are written in French in the source and
// translated through the catalogue in i18n/; a missing translation shows the French, marked and isolated.
// Server-safe: the layout imports it; the client parts are in useManagerLanguage.ts.

export const LANGUAGE_COOKIE = 'djs_manager_language'

export const MANAGER_LANGUAGES = ['en', 'fr', 'ar'] as const
export type ManagerLanguage = (typeof MANAGER_LANGUAGES)[number]

/** English by default: what the Manager layout renders without a valid language cookie. */
export const DEFAULT_LANGUAGE: ManagerLanguage = 'en'

/**
 * The language the interface texts are written in, which a component renders when nothing names a language: outside the
 * Manager layout only (an isolated render, a unit test), as the layout always provides one and sets it on <html>.
 */
export const SOURCE_LANGUAGE: ManagerLanguage = 'fr'

export function isManagerLanguage(value: unknown): value is ManagerLanguage {
  return typeof value === 'string' && (MANAGER_LANGUAGES as readonly string[]).includes(value)
}

/** Each language named in itself, as a language switch shows it. */
export const LANGUAGE_LABELS: Readonly<Record<ManagerLanguage, string>> = { en: 'English', fr: 'Français', ar: 'العربية' }

/** A stored value, or the default language for anything missing or unknown. */
export function languageOf(value: unknown): ManagerLanguage {
  return isManagerLanguage(value) ? value : DEFAULT_LANGUAGE
}

/** Arabic is right to left. */
export function directionOf(language: ManagerLanguage): 'ltr' | 'rtl' {
  return language === 'ar' ? 'rtl' : 'ltr'
}

/** Typed decimals: a comma (or a point) in French; a point only in English and Arabic, where a comma is refused. */
export function usesDecimalComma(language: ManagerLanguage): boolean {
  return language === 'fr'
}

/** One year, for the Manager's paths only. */
export function languageCookie(language: ManagerLanguage, secure: boolean): string {
  return `${LANGUAGE_COOKIE}=${language}; Path=/manager; Max-Age=31536000; SameSite=Lax${secure ? '; Secure' : ''}`
}
