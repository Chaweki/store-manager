import type { ReactNode } from 'react'

import { storeMode } from '@/cms/store-mode'
import type { StoreBranding } from '@/domain/types'
import { messages } from '@/i18n/messages'
import { collectionsHref } from '@/lib/routes'
import type { LiveLocale } from '@/lib/seo'
import { storeName } from '@/lib/store-branding'

import { CATALOGUE_LOCALES } from './locales'

const LANGUAGE_NAMES: Record<LiveLocale, string> = { fr: 'Français', ar: 'العربية' }

/**
 * The catalogue's frame: the demonstration notice, the store's name, the two sections and the language links (each to
 * the same page in the other language), the page, then the purchase notice.
 */
export function CatalogueFrame({ locale, store, section, alternates, children }: {
  locale: LiveLocale
  store: StoreBranding
  section: 'catalogue' | 'collections' | null
  alternates: Record<LiveLocale, string>
  children: ReactNode
}) {
  const t = messages[locale]
  const name = storeName(store, locale)
  const live = !store.isFictional && storeMode() === 'live'
  return <>
    <a href="#main" className="cat-skip">{t.skipToContent}</a>
    {store.isFictional && <p className="cat-notice">{t.demoNotice}</p>}
    <header className="cat-header">
      <div className="cat-wrap cat-header__inner">
        <a className="cat-wordmark" href={`/${locale}`} lang={name.lang} dir="auto">{name.text}</a>
        <nav className="cat-nav" aria-label={t.mainNavigation}>
          <a href={`/${locale}`} aria-current={section === 'catalogue' ? 'page' : undefined}>{t.catalogue}</a>
          <a href={collectionsHref(locale)} aria-current={section === 'collections' ? 'page' : undefined}>{t.collections}</a>
        </nav>
        <nav className="cat-langs" aria-label={t.language}>
          {CATALOGUE_LOCALES.map((each) => <a key={each} href={alternates[each]} lang={each} hrefLang={each} aria-current={each === locale ? 'true' : undefined}>{LANGUAGE_NAMES[each]}</a>)}
        </nav>
      </div>
    </header>
    <main id="main" tabIndex={-1} className="cat-wrap cat-main">{children}</main>
    <footer className="cat-footer">
      <div className="cat-wrap">
        <p>{live ? t.noOnlinePurchaseLive : t.noOnlinePurchase}</p>
        {t.translationNotice && <p>{t.translationNotice}</p>}
      </div>
    </footer>
  </>
}
