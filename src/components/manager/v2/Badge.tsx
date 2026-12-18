import type { ReactNode } from 'react'

import { T } from '../i18n/T'

import { Icon, type IconName } from './Icon'
import { classNames } from './class-names'

// q6gi5 "Statuts et étiquettes": the model has only Brouillon and Publié;
// "À compléter" is derived. Every badge pairs a dot or icon with its text.
export type BadgeTone = 'published' | 'draft' | 'incomplete' | 'error' | 'upcoming' | 'approved' | 'pending' | 'illustrative' | 'future'

const badgeMarks: Record<BadgeTone, IconName | 'dot'> = {
  published: 'dot',
  draft: 'dot',
  incomplete: 'warning',
  error: 'warning-circle',
  upcoming: 'clock',
  approved: 'compass',
  pending: 'hourglass',
  illustrative: 'flask',
  future: 'flag',
}

export function Badge({ tone, children, className }: { tone: BadgeTone; children: ReactNode; className?: string }) {
  const mark = badgeMarks[tone]
  return <span className={classNames('v2-badge', `v2-badge--${tone}`, className)}>
    {mark === 'dot' ? <span className="v2-badge__dot" aria-hidden="true" /> : <Icon name={mark} size={14} />}
    <T>{children}</T>
  </span>
}

const languageNames = { fr: 'français', ar: 'arabe' } as const

// q6gi5 V2/Tag/FR and V2/Tag/AR: the language of a localized field. Screen
// readers hear the language name instead of the two letters.
export function Tag({ lang }: { lang: keyof typeof languageNames }) {
  return <span className="v2-tag"><span aria-hidden="true"><T>{lang.toUpperCase()}</T></span><span className="v2-sr-only"><T>{languageNames[lang]}</T></span></span>
}
