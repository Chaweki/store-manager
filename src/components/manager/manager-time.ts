// The Manager's dates and times, as server components and client components write them alike.
//
// One time zone for the whole Manager, the store's: the server and the owner's browser then render the same time, so a
// page rendered on the server never changes when it hydrates in a browser set to another zone.
import type { ManagerLanguage } from './language'

const TIME_ZONE = 'Europe/Paris'

const LOCALES: Readonly<Record<ManagerLanguage, string>> = { en: 'en-US', fr: 'fr-FR', ar: 'ar-u-nu-latn' }

/** HH:MM in the Manager's language, digits left to right. */
export function clockTime(at: string, language: ManagerLanguage): string {
  return new Intl.DateTimeFormat(LOCALES[language], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: TIME_ZONE }).format(new Date(at))
}

/** A day, written out, in the Manager's language. */
export function longDate(at: string, language: ManagerLanguage): string {
  return new Intl.DateTimeFormat(LOCALES[language], { dateStyle: 'long', timeZone: TIME_ZONE }).format(new Date(at))
}
