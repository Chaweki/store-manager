// Product list: display formats only. Money uses
// Intl.NumberFormat('fr-FR', {style:'currency', currency}), never converted;
// dates are "Aujourd’hui", "Hier", then a short date, with
// the time, in the boutique's fixed Europe/Paris time zone.

import { isCurrencyCode } from '@/domain/currency'
import { currencyEntry } from '@/domain/currency-registry'
import { formatScaled } from '@/domain/exact-rational'
import type { PublicationCounts, PublicationStatus } from '@/cms/product-readiness'
import type { ProductFilters } from '@/lib/manager-products'
import type { ManagerLanguage } from './language'

const timeZone = 'Europe/Paris'
const dayParts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' })
// Short dates and times: English month names and clock in English; French in French and Arabic, as before.
const formatsOf = (locale: string) => ({
  shortDate: new Intl.DateTimeFormat(locale, { timeZone, day: 'numeric', month: 'short' }),
  shortDateWithYear: new Intl.DateTimeFormat(locale, { timeZone, day: 'numeric', month: 'short', year: 'numeric' }),
  clock: new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit' }),
})
const DATE_FORMATS = { en: formatsOf('en-US'), fr: formatsOf('fr-FR') } as const

/**
 * Format the stored currency without conversion, retaining exact minor units; the exponent comes from the currency
 * registry. French separators in French and Arabic (src/domain/money-registry.test.ts); English ones in English.
 */
export function formatPrice(priceMinor: number | null | undefined, currency: string | null | undefined, language: ManagerLanguage = 'fr'): string | null {
  if (typeof priceMinor !== 'number' || !Number.isSafeInteger(priceMinor) || !isCurrencyCode(currency)) return null
  const digits = currencyEntry(currency).exponent
  const formatter = new Intl.NumberFormat(language === 'en' ? 'en-US' : 'fr-FR', { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits })
  const format = formatter.format as (value: number | `${number}`) => string
  return format(formatScaled(BigInt(priceMinor), digits) as `${number}`)
}
/** A collection id in the URL that is not among the owner's collections (deleted, or never existed). The filter
 * stays as the URL states it, and the select (« Collection : introuvable », written in ProductList so that the
 * Arabic catalogue finds it) and the no-results sentence say so. */
export const missingCollectionFilter = 'collection introuvable'

// Days since 1970-01-01 of the calendar day the instant falls on in Paris.
function parisDate(instant: Date): { year: number; month: number; day: number } {
  const parts = Object.fromEntries(dayParts.formatToParts(instant).map((part) => [part.type, part.value]))
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day) }
}

function parisDay(instant: Date): number {
  const { year, month, day } = parisDate(instant)
  return Math.round(Date.UTC(year, month - 1, day) / 86_400_000)
}

/**
 * "Aujourd’hui" / "Hier" (translated where they show) / "27 oct." (with the year when it differs) and "10:42", in
 * Europe/Paris; "Oct 27" and "10:42 AM" in English. Null for a missing or invalid date.
 */
export function formatModified(updatedAt: string | null | undefined, now: Date, language: ManagerLanguage = 'fr'): { date: string; time: string } | null {
  const { shortDate, shortDateWithYear, clock } = DATE_FORMATS[language === 'en' ? 'en' : 'fr']
  if (!updatedAt) return null
  const instant = new Date(updatedAt)
  if (Number.isNaN(instant.getTime())) return null
  const days = parisDay(now) - parisDay(instant)
  const sameYear = parisDate(instant).year === parisDate(now).year
  const date = days === 0 ? 'Aujourd’hui' : days === 1 ? 'Hier' : (sameYear ? shortDate : shortDateWithYear).format(instant)
  return { date, time: clock.format(instant) }
}

/** "Today", "Yesterday" or the short date, for a sentence or a line built in English; the French date otherwise. */
export function modifiedDay(date: string, language: ManagerLanguage): string {
  if (language !== 'en') return date
  return date === 'Aujourd’hui' ? 'Today' : date === 'Hier' ? 'Yesterday' : date
}

/** "0 bijou", "1 bijou", "6 bijoux" (French keeps the singular below 2). */
export function countJewels(count: number): string {
  return `${count} bijou${count < 2 ? '' : 'x'}`
}

/** The owner's four statuses. "À compléter · N": N is the number of unmet publication lines. */
export function publicationStatusLabel(status: PublicationStatus): string {
  if (status.kind === 'published') return 'Publié'
  if (status.kind === 'published-pending') return 'Publié · modifications en brouillon'
  return status.kind === 'draft' ? 'Brouillon' : `À compléter · ${status.missing}`
}

/** The head's "4 publiés · 1 brouillon · 1 à compléter"; every product counts once, so they add up to the total. */
export function countByStatus({ published, draft, incomplete }: PublicationCounts): string {
  return `${published} publié${published < 2 ? '' : 's'} · ${draft} brouillon${draft < 2 ? '' : 's'} · ${incomplete} à compléter`
}

const statusFilterLabel = { published: 'publiés', draft: 'brouillons' } as const

/**
 * "Aucun résultat" with a search, as designed; a text of its own for
 * filters without a search. Sentences for a search with no filter, or
 * with two filters, follow the designed one.
 */
export function noResultsCopy(filters: ProductFilters, collectionName: string | undefined): { title: string; text: string } {
  const active = [filters.status !== 'all' ? statusFilterLabel[filters.status] : undefined, filters.collection ? collectionName : undefined].filter((label): label is string => Boolean(label))
  if (!filters.q) return { title: 'Aucun bijou ne correspond à ces filtres', text: 'Retirez un filtre ou effacez-les tous.' }
  const title = `Aucun bijou ne correspond à «\u00a0${filters.q}\u00a0»`
  if (!active.length) return { title, text: 'Vérifiez l’orthographe ou cherchez une référence.' }
  if (active.length === 1) return { title, text: `Vérifiez l’orthographe, cherchez une référence, ou retirez le filtre «\u00a0${active[0]}\u00a0».` }
  return { title, text: `Vérifiez l’orthographe, cherchez une référence, ou retirez les filtres «\u00a0${active[0]}\u00a0» et «\u00a0${active[1]}\u00a0».` }
}
