'use client'

import { formatQuoteInstant, QUOTE_TIME_ZONE_LABEL, withTimeZone } from './gold-quote-view'
import { T } from './i18n/T'
import { useManagerLanguage } from './useManagerLanguage'
import { Ltr } from './v2/Ltr'

/**
 * A quote, rate or price time with the store's time zone named, in the interface language: "Nov 3, 2026, 11:30 AM
 * (Paris time)" in English; "3 nov. 2026, 11:30 (heure de Paris)" in French and Arabic, as before.
 */
export function QuoteInstant({ iso }: { iso: string }) {
  const language = useManagerLanguage()
  if (language === 'en') return <Ltr>{formatQuoteInstant(iso, 'en')} (<T>{QUOTE_TIME_ZONE_LABEL}</T>)</Ltr>
  return <>{withTimeZone(formatQuoteInstant(iso))}</>
}
