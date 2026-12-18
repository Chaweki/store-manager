import type { ReactNode } from 'react'

import { T } from '../i18n/T'

import { Icon, type IconName } from './Icon'
import { classNames } from './class-names'

// Feedback ("Retours"): one grammar for every message, icon + active sentence +
// useful action. Status messages use a polite live region; blocking errors
// use role="alert". These components only show what their caller states.

export type AlertTone = 'info' | 'warning' | 'danger' | 'success'

const alertIcons: Record<AlertTone, IconName> = { info: 'info', warning: 'warning', danger: 'warning-circle', success: 'check-circle' }

type AlertProps = {
  tone: AlertTone
  title: string
  children?: ReactNode
  actions?: ReactNode
  /** Defaults to "assertive" (role="alert") for danger and "polite" (role="status") otherwise; "off" renders a static panel. */
  live?: 'assertive' | 'polite' | 'off'
  /** Replaces the tone's icon where the design uses another, for example "wifi-slash" for a lost connection. */
  icon?: IconName
  /** Ids for the title and the text, so another element can be named and described by them. */
  titleId?: string
  textId?: string
  className?: string
}

/** The V2 alert: info, warning, danger and success. */
export function Alert({ tone, title, children, actions, live, icon, titleId, textId, className }: AlertProps) {
  const mode = live ?? (tone === 'danger' ? 'assertive' : 'polite')
  return <div className={classNames('v2-alert', `v2-alert--${tone}`, className)} role={mode === 'assertive' ? 'alert' : mode === 'polite' ? 'status' : undefined}>
    <Icon name={icon ?? alertIcons[tone]} size={20} className="v2-alert__icon" />
    <div className="v2-alert__body">
      <p className="v2-alert__title" id={titleId}><T>{title}</T></p>
      {children && <div className="v2-alert__text" id={textId}><T>{children}</T></div>}
      {actions && <div className="v2-alert__actions"><T>{actions}</T></div>}
    </div>
  </div>
}

export type SaveState = 'saved' | 'saving' | 'unsaved' | 'failed' | 'retrying' | 'offline' | 'conflict'

const saveIcons: Record<SaveState, IconName> = {
  saved: 'cloud-check',
  saving: 'circle-notch',
  unsaved: 'dot-outline',
  failed: 'warning-circle',
  retrying: 'arrows-clockwise',
  offline: 'cloud-slash',
  conflict: 'git-diff',
}

/**
 * The V2 save status and its six states. It shows the state and label its
 * caller supplies and implements no saving itself: the caller owns it.
 */
export function SaveStatus({ state, label, live = 'polite', className }: { state: SaveState; label: string; live?: 'polite' | 'off'; className?: string }) {
  return <p className={classNames('v2-save-status', `v2-save-status--${state}`, className)} role={live === 'polite' ? 'status' : undefined}>
    <Icon name={saveIcons[state]} size={14} className={state === 'saving' ? 'v2-spin' : undefined} />
    <span><T>{label}</T></span>
  </p>
}

export type CheckState = 'done' | 'missing' | 'error'

const checkIcons: Record<CheckState, IconName> = { done: 'check-circle', missing: 'circle-dashed', error: 'warning-circle' }
const checkStateNames: Record<CheckState, string> = { done: 'Rempli', missing: 'Manquant', error: 'Erreur' }

/**
 * The V2 check, the publication-readiness line, and its "manquant" and
 * "erreur" states. The state is also written for screen readers, so it
 * never depends on the icon alone.
 */
export function Check({ state, label, meta, as: Element = 'div', className }: { state: CheckState; label: string; meta?: string; as?: 'div' | 'li'; className?: string }) {
  return <Element className={classNames('v2-check', `v2-check--${state}`, className)}>
    <Icon name={checkIcons[state]} size={18} className="v2-check__icon" />
    <span className="v2-check__body">
      <span className="v2-check__label"><span className="v2-sr-only"><T m="{0} : " v0={<T>{checkStateNames[state]}</T>} /></span><T>{label}</T></span>
      {meta && <span className="v2-check__meta"><T>{meta}</T></span>}
    </span>
  </Element>
}
