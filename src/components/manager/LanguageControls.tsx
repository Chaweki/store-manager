'use client'

import { useRouter } from 'next/navigation'

import { ARABIC_REVIEW } from './i18n/translate'
import { T } from './i18n/T'
import { LANGUAGE_LABELS, MANAGER_LANGUAGES, languageOf } from './language'
import { ThemeChoice } from './ThemeControls'
import { applyLanguage, useManagerLanguage } from './useManagerLanguage'
import { Badge } from './v2/Badge'
import { Alert } from './v2/Feedback'
import { Segmented } from './v2/Segmented'

/**
 * The language switch: the V2 segmented control, each language named in
 * itself. Used in the top bar from 768 px, in the « Plus » sheet below, and in « Compte et sécurité »; each instance has
 * its own radio name, and shows « non relu » beside it while the Arabic is provisional.
 *
 * A switch must keep the page and all unsaved work. The texts rendered by <T> follow the client store
 * at once; router.refresh() then renders the server components again with the new cookie (their attributes and the
 * document's lang), which keeps the client state: entries, the editor's step, open dialogs, pending saves.
 */
export function LanguageSwitch({ name }: { name: string }) {
  const language = useManagerLanguage()
  const router = useRouter()
  return <div className="v2-language-switch">
    <Segmented
      label="Langue de l’interface"
      name={name}
      value={language}
      options={MANAGER_LANGUAGES.map((option) => ({ value: option, label: LANGUAGE_LABELS[option], lang: option }))}
      onChange={(value) => { applyLanguage(languageOf(value)); router.refresh() }}
    />
    <ArabicReviewBadge />
  </div>
}

/**
 * « non relu », clear but small, while Arabic is selected and its texts are provisional. It goes
 * once a qualified Arabic reviewer approves them (ARABIC_REVIEW in i18n/translate.ts).
 */
export function ArabicReviewBadge() {
  const language = useManagerLanguage()
  if (language !== 'ar' || ARABIC_REVIEW.status !== 'provisional') return null
  return <Badge tone="incomplete" className="v2-review-badge">
    <span lang="ar" dir="rtl">غير مُراجَع</span> · <span lang="fr" dir="ltr">non relu</span>
    <span className="v2-sr-only" lang="fr" dir="ltr"> : textes arabes provisoires, en attente d’un relecteur arabophone</span>
  </Badge>
}

/**
 * In « Compte et sécurité »: « Langue et apparence », where both choices are kept, and the
 * provisional status of the Arabic.
 */
export function PreferencesSettings() {
  return <section className="v2-settings__panel" aria-labelledby="manager-preferences-title">
    <h2 id="manager-preferences-title"><T>Langue et apparence</T></h2>
    <div className="v2-settings__form">
      <div className="v2-settings__preference">
        <p className="v2-text-label"><T>Langue de l’interface</T></p>
        <LanguageSwitch name="manager-language" />
        <p className="v2-text-meta"><T>Anglais par défaut. Changer de langue garde la page affichée et toutes vos saisies non enregistrées.</T></p>
        <p className="v2-text-meta"><T>Les textes arabes sont provisoires (« non relu ») jusqu’à leur approbation par un relecteur arabophone qualifié, que le propriétaire nommera. Un texte sans traduction s’affiche en français.</T></p>
      </div>
      <div className="v2-settings__preference">
        <p className="v2-text-label"><T>Apparence</T></p>
        <ThemeChoice name="manager-theme" />
        <p className="v2-text-meta"><T>Système suit le réglage clair ou sombre de l’appareil. Par défaut&nbsp;: Système.</T></p>
      </div>
      <Alert tone="info" live="off" title="Enregistrés dans ce navigateur"><T>Un autre navigateur ou appareil démarre en anglais et en Système. La synchronisation entre appareils est reportée.</T></Alert>
    </div>
  </section>
}
