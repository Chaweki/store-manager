import { type Karat } from '@/domain/gold-quote'
import type { ManagerLanguage } from './language'

// French presentation of the gold quotes. Amounts are formatted from their exact
// decimal strings, never from a binary number. Times use Europe/Paris like every other Manager date
// (product-list-format.ts, VersionHistory.tsx), always with an explicit label:
// the initial market is the UAE, and no time may read as UAE local time.

const timeZone = 'Europe/Paris'
const usdPerGram = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'USD', minimumFractionDigits: 4, maximumFractionDigits: 4 })
// Quote times: in English with the English month names; in French and Arabic in French, as before.
const instants = {
  en: new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone }),
  fr: new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short', timeZone }),
} as const
// ECMA-402 formats exact decimal strings; the ES2022 TypeScript library omits that overload (see domain/money.ts).
const formatDecimal = usdPerGram.format as (value: number | `${number}`) => string

export function karatLabel(karat: Karat): string {
  return `Or ${karat} carats`
}

/** "61,2500 $US", from the stored four-decimal string. */
export function formatUsdPerGram(stored: string): string {
  return formatDecimal(stored as `${number}`).replace(/\u202f/g, '\u00a0')
}

/** Shown with every quote time, or in the header of a column of times. */
export const QUOTE_TIME_ZONE_LABEL = 'heure de Paris'

/** "3 nov. 2026, 11:30" (French and Arabic) or "Nov 3, 2026, 11:30 AM" (English), in the store's time zone. */
export function formatQuoteInstant(iso: string, language: ManagerLanguage = 'fr'): string {
  return instants[language === 'en' ? 'en' : 'fr'].format(new Date(iso))
}

/** "3 nov. 2026, 11:30 (heure de Paris)". */
export function withTimeZone(time: string): string {
  return `${time} (${QUOTE_TIME_ZONE_LABEL})`
}

/** "il y a moins d’un jour", "il y a 1 jour" (both listed in i18n/dynamic-messages.ts), "il y a 9 jours". */
export function quoteAgeLabel(ageDays: number): string {
  return ageDays < 1 ? 'il y a moins d’un jour' : ageDays === 1 ? 'il y a 1 jour' : `il y a ${ageDays} jours`
}

/** The badge of a quote older than seven days. */
export const STALE_QUOTE_LABEL = 'Périmé'

export function revisionLabel(revision: number): string {
  return `Révision ${revision}`
}
