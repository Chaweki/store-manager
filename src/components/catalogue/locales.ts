import type { LiveLocale } from '@/lib/seo'

/** The catalogue's languages: those of the products' own texts. Pure, for server and client modules alike. */
export const CATALOGUE_LOCALES: readonly LiveLocale[] = Object.freeze(['fr', 'ar'])
export const isCatalogueLocale = (value: string): value is LiveLocale => (CATALOGUE_LOCALES as readonly string[]).includes(value)
