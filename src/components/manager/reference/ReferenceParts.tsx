'use client'

import { useState, type ReactNode, type RefObject } from 'react'

import type { RegistryCurrency } from '../../../domain/currency-registry'
import { goldQuoteFreshness } from '../../../domain/gold-quote'
import { formatMoney } from '../../../domain/money'
import { formatExchangeRate } from '../../../domain/pricing-text'
import { QuoteInstant } from '../QuoteInstant'
import { clockTime, longDate } from '../manager-time'
import { T } from '../i18n/T'
import { useTs } from '../i18n/useTs'
import { useManagerLanguage } from '../useManagerLanguage'
import { Badge } from '../v2/Badge'
import { Button } from '../v2/Button'
import { Alert } from '../v2/Feedback'
import { Icon } from '../v2/Icon'
import { Ltr } from '../v2/Ltr'
import { classNames } from '../v2/class-names'
import { REFERENCE_PROBLEMS } from './reference-view'
import type { ReferenceProblemStatus } from './useReferenceSubmit'

// The small parts both reference pages share. Every number goes through the shared formatters in the interface's
// language and is isolated (Ltr), so it never reorders inside an Arabic line.

/** « 1 EUR = 150,0000 DZD » (fr) or « 1 EUR = 150.0000 DZD » (ar): `formatExchangeRate`, isolated. */
export function RateValue({ rate, base, quote }: { rate: string; base: RegistryCurrency; quote: RegistryCurrency }) {
  const language = useManagerLanguage()
  return <Ltr className="v2-num">{formatExchangeRate(rate, base, quote, language)}</Ltr>
}

/** An amount in minor units: `formatMoney`, without « ,00 » on a whole amount, isolated. */
export function MoneyValue({ minor, currency }: { minor: number; currency: RegistryCurrency }) {
  const language = useManagerLanguage()
  return <Ltr className="v2-num">{formatMoney({ amountMinor: minor, currency }, language)}</Ltr>
}

/**
 * An instant with its time zone: no time may read as UAE local time. On an Arabic page the date and time are written in
 * Arabic, digits left to right, and the zone label is translated (« 10 ديسمبر 2026، 10:42 (بتوقيت باريس) »), as the
 * homepage editor writes them (homepage-time.ts); French is unchanged.
 */
export function When({ iso }: { iso: string }) {
  const language = useManagerLanguage()
  if (language === 'ar') return <time dateTime={iso}>{`${longDate(iso, 'ar')}، ${clockTime(iso, 'ar')}`} (<T>heure de Paris</T>)</time>
  return <time dateTime={iso}><Ltr><QuoteInstant iso={iso} /></Ltr></time>
}

/** « À jour », or « Périmé · 9 jours » after GOLD_QUOTE_FRESHNESS_DAYS: a reminder, never a block. */
export function FreshnessBadge({ createdAt, now }: { createdAt: string; now: string }) {
  const freshness = goldQuoteFreshness(createdAt, now)
  if (!freshness) return null
  if (!freshness.stale) return <Badge tone="published" className="v2-ref__fresh"><T>À jour</T></Badge>
  return <span className="v2-badge v2-badge--incomplete v2-ref__fresh">
    <Icon name="clock" size={14} />
    <T m="Périmé · {0} jours" v0={<Ltr>{String(freshness.ageDays)}</Ltr>} />
  </span>
}

/**
 * The password of a reference write: asked in the dialog itself, sent to the re-authentication only, never
 * kept. The eye button shows the typed text (aria-pressed); its name stays the same in both states.
 */
export function PasswordField({ id, value, onChange, error, inputRef, disabled = false }: { id: string; value: string; onChange: (value: string) => void; error?: string; inputRef: RefObject<HTMLInputElement | null>; disabled?: boolean }) {
  const ts = useTs()
  const [shown, setShown] = useState(false)
  const messageId = `${id}-message`
  return <div className="v2-field v2-ref__password" data-invalid={error ? '' : undefined}>
    <div className="v2-field__label-row"><label className="v2-field__label" htmlFor={id}><T>Mot de passe</T></label></div>
    <div className="v2-field__box">
      <input ref={inputRef} id={id} name="password" type={shown ? 'text' : 'password'} autoComplete="current-password" required dir="ltr" spellCheck={false}
        className="v2-field__input" value={value} disabled={disabled} aria-invalid={error ? true : undefined} aria-describedby={messageId}
        onChange={(event) => onChange(event.currentTarget.value)} />
      <button type="button" className="v2-ref__reveal" aria-label={ts('Afficher le mot de passe')} aria-pressed={shown} onClick={() => setShown((value) => !value)}>
        <Icon name={shown ? 'eye-slash' : 'eye'} size={18} />
      </button>
    </div>
    {error
      ? <p className="v2-field__help" id={messageId}><Icon name="warning-circle" size={14} /><T>{error}</T></p>
      : <p className="v2-field__help" id={messageId}><T>Chaque changement de source, de taux ou d’arrondi demande votre mot de passe ; il n’est pas conservé.</T></p>}
  </div>
}

/**
 * A refused or unconfirmed write, at the top of its dialog: what happened, and that nothing was recorded — or, after
 * the write was sent without a trustworthy answer, to reload and check (never « saved »). It takes the focus unless the
 * password field does (a refused password).
 */
export function ProblemAlert({ problem, problemRef }: { problem: ReferenceProblemStatus | null; problemRef: RefObject<HTMLDivElement | null> }) {
  if (problem === null) return null
  const { title, body } = REFERENCE_PROBLEMS[problem]
  const unknown = problem === 'outcome_unknown'
  return <div ref={problemRef} tabIndex={-1} className="v2-ref__problem">
    <Alert tone={unknown ? 'warning' : 'danger'} live="assertive" title={title}
      actions={unknown || problem === 'conflict' ? <Button icon="arrows-clockwise" onClick={() => window.location.reload()}><T>Recharger la page</T></Button> : undefined}>
      {body}
    </Alert>
  </div>
}

/** « Avant → Après »: the current value and the proposed one, side by side, the arrow mirrored in Arabic. */
export function OldNew({ from, to }: { from: { label: string; value: ReactNode }; to: { label: string; value: ReactNode } }) {
  return <div className="v2-ref__oldnew">
    <div className="v2-ref__oldnew-side">
      <span className="v2-ref__oldnew-label"><T>{from.label}</T></span>
      <span className="v2-ref__oldnew-old">{from.value}</span>
    </div>
    <Icon name="caret-right" size={18} className="v2-ref__oldnew-arrow" />
    <div className="v2-ref__oldnew-side">
      <span className="v2-ref__oldnew-label"><T>{to.label}</T></span>
      <span className="v2-ref__oldnew-new">{to.value}</span>
    </div>
  </div>
}

/** One line of an aside panel (« Comment lire un taux », « Bon à savoir »): an icon and a sentence. */
export function AsideItem({ icon, children, className }: { icon: Parameters<typeof Icon>[0]['name']; children: ReactNode; className?: string }) {
  return <li className={classNames('v2-ref__aside-item', className)}><Icon name={icon} size={18} /><span>{children}</span></li>
}
