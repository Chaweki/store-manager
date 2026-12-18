// The storefront's store name and contact values from the settings the owner saves in « Paramètres ». Pure: no I/O.
//
// - French and English pages show the French name; Arabic pages show the Arabic name, or the French one when none is
//   saved (French fallback). The name's own language goes on the element that shows it.
// - The contact values are kept as the saved text; nothing here turns them into links.
// - The browser title keeps today's form and its « (démonstration) » suffix; only the name changes (a live store has
//   no suffix).

import type { StoreSettingsValues } from '../domain/store-settings'
import type { Locale, StoreBranding } from '../domain/types'
import { messages } from '../i18n/messages'

/** The store with the saved name and contact values; everything else (disclosure, theme, clock…) stays the frame's. */
export function withStoreSettings(store: StoreBranding, settings: StoreSettingsValues): StoreBranding {
  return {
    ...store,
    name: settings.nameFr,
    nameAr: settings.nameAr,
    contact: {
      whatsapp: { ...store.contact.whatsapp, value: settings.whatsapp },
      enquiry: { ...store.contact.enquiry, value: settings.enquiryEmail },
      appointment: { ...store.contact.appointment, value: settings.appointmentUrl },
    },
  }
}

export type StoreName = { readonly text: string; readonly lang: 'fr' | 'ar' }

/** The name a page in `locale` shows, and its language: the Arabic name on Arabic pages when saved, else the French. */
export function storeName(store: StoreBranding, locale: Locale): StoreName {
  return locale === 'ar' && store.nameAr ? { text: store.nameAr, lang: 'ar' } : { text: store.name, lang: 'fr' }
}

/**
 * The title's texts. Arabic pages use the Arabic qualifier and description (provisional, not yet reviewed); French and
 * English pages use the French texts.
 */
const TITLE_TEXTS = {
  fr: { home: 'catalogue', qualifier: '(démonstration)', description: 'Catalogue de démonstration d’une bijouterie fictive. Bijoux, prix et images fictifs ; rien n’est vendu ni envoyé.' },
  ar: { home: 'الكتالوج', qualifier: '(عرض تجريبي)', description: 'كتالوج تجريبي لمحل مجوهرات خيالي. المجوهرات والأسعار والصور افتراضية، ولا يُباع أو يُرسَل أي شيء.' },
} as const
const titleTexts = (locale: Locale) => TITLE_TEXTS[locale === 'ar' ? 'ar' : 'fr']

/**
 * The browser title: « <page> · <name> (démonstration) », or « <name> · catalogue (démonstration) » for the home. A live
 * store's verified catalogue (`isFictional` false) has no demonstration words: « <page> · <name> », and the name alone for
 * the home.
 */
export function storeTitle(store: StoreBranding, locale: Locale, page?: string): string {
  const { text } = storeName(store, locale)
  if (!store.isFictional) return page ? `${page} · ${text}` : text
  const { home, qualifier } = titleTexts(locale)
  return page ? `${page} · ${text} ${qualifier}` : `${text} · ${home} ${qualifier}`
}

/**
 * The title of a missing piece or page: « Page introuvable (démonstration) ». It names no store, as the 404 page does: the
 * layout's default title names the frame's store, never shown in place of the saved one. « Page introuvable » alone in a
 * live store (`live`).
 */
export function notFoundTitle(locale: Locale, live = false): string {
  return live ? messages[locale].notFoundTitle : `${messages[locale].notFoundTitle} ${titleTexts(locale).qualifier}`
}

/** The page description, in the title's language. */
export function storeDescription(locale: Locale): string {
  return titleTexts(locale).description
}
