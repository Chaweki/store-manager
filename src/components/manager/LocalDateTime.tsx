'use client'

import { useManagerLanguage } from './useManagerLanguage'

/** A date and time in the interface language: English in English; French in French and Arabic, as before. */
export function LocalDateTime({ at, options }: { at: string; options: Intl.DateTimeFormatOptions }) {
  const language = useManagerLanguage()
  return <>{new Intl.DateTimeFormat(language === 'en' ? 'en-US' : 'fr-FR', options).format(new Date(at))}</>
}
