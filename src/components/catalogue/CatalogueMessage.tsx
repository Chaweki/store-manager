import { messages } from '@/i18n/messages'
import type { LiveLocale } from '@/lib/seo'

/** A missing page or a failed one, in the page's language, with a way back (and, for a failure, a retry). */
export function CatalogueMessage({ locale, kind, onRetry }: { locale: LiveLocale; kind: 'not-found' | 'error'; onRetry?: () => void }) {
  const t = messages[locale]
  return <section className="cat-message" aria-labelledby="cat-message-title">
    <h1 id="cat-message-title" className="cat-title">{kind === 'error' ? t.errorTitle : t.notFoundTitle}</h1>
    <p className="cat-lead">{kind === 'error' ? t.errorText : t.notFoundText}</p>
    <p className="cat-message__actions">
      {onRetry && <button type="button" className="cat-button" onClick={onRetry}>{t.retry}</button>}
      <a className="cat-button cat-button--quiet" href={`/${locale}`}>{t.backToCatalogue}</a>
    </p>
  </section>
}
