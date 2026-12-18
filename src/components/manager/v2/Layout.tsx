import { useId, type ReactNode } from 'react'
import Link from 'next/link'

import { buttonClassName } from './Button'
import { Icon, type IconName } from './Icon'
import { classNames } from './class-names'
import { T } from '../i18n/T'

/** The V2 resting elevation ("Élévation · Repos"): a v2-surface panel with a v2-line rule and no shadow. */
export function Panel({ children, className, as: Element = 'section', label }: { children: ReactNode; className?: string; as?: 'section' | 'div'; label?: string }) {
  // The name is a translated hidden text, so it follows the interface language.
  const labelId = useId()
  return <Element className={classNames('v2-panel', className)} aria-labelledby={label ? labelId : undefined}>{label && <span id={labelId} hidden><T>{label}</T></span>}{children}</Element>
}

/** The V2 empty state: tile, Newsreader title, sentence, actions. */
export function EmptyState({ title, children, actions, icon = 'diamond', headingLevel = 2, className }: { title: string; children?: ReactNode; actions?: ReactNode; icon?: IconName; headingLevel?: 2 | 3; className?: string }) {
  const Heading = headingLevel === 2 ? 'h2' : 'h3'
  return <div className={classNames('v2-empty', className)}>
    <span className="v2-empty__tile" aria-hidden="true"><Icon name={icon} size={26} /></span>
    <Heading className="v2-empty__title"><T>{title}</T></Heading>
    {children && <p className="v2-empty__text"><T>{children}</T></p>}
    {actions && <div className="v2-empty__actions"><T>{actions}</T></div>}
  </div>
}

/** One bar (or 48 px thumbnail) of the V2 table skeleton. Static: the design specifies no shimmer. */
export function Skeleton({ width, height = 10, shape = 'line' }: { width: number | string; height?: number; shape?: 'line' | 'thumb' }) {
  return <span className={classNames('v2-skeleton', shape === 'thumb' && 'v2-skeleton--thumb')} style={{ width, height }} aria-hidden="true" />
}

/** Announces a loading region once; its skeleton children stay hidden from assistive technology. */
export function SkeletonGroup({ label = 'Chargement…', children, className }: { label?: string; children: ReactNode; className?: string }) {
  return <div className={className} role="status">
    <span className="v2-sr-only"><T>{label}</T></span>
    <div aria-hidden="true">{children}</div>
  </div>
}

type PaginationProps = {
  /** Name of the navigation landmark, for example "Pages de produits". */
  label: string
  /** For example "Page 1 sur 1 · 6 bijoux · 25 par page", composed by the caller (the product list wraps the count to hide it on phones). */
  summary: ReactNode
  previousHref?: string
  nextHref?: string
  previousLabel?: string
  nextLabel?: string
}

function PageLink({ href, label, icon, rel }: { href?: string; label: string; icon: IconName; rel: 'prev' | 'next' }) {
  const content = <><Icon name={icon} /><span><T>{label}</T></span></>
  return href
    ? <Link className={buttonClassName('secondary')} href={href} rel={rel}><T>{content}</T></Link>
    : <a className={buttonClassName('secondary')} role="link" aria-disabled="true"><T>{content}</T></a>
}

/** The V2 pagination: a summary and previous/next links; an unavailable direction is shown, announced as disabled, and not focusable. */
export function Pagination({ label, summary, previousHref, nextHref, previousLabel = 'Précédente', nextLabel = 'Suivante' }: PaginationProps) {
  const labelId = useId()
  return <nav className="v2-pagination" aria-labelledby={labelId}>
    <span id={labelId} hidden><T>{label}</T></span>
    <p className="v2-pagination__summary"><T>{summary}</T></p>
    <div className="v2-pagination__buttons">
      <PageLink href={previousHref} label={previousLabel} icon="caret-left" rel="prev" />
      <PageLink href={nextHref} label={nextLabel} icon="caret-right" rel="next" />
    </div>
  </nav>
}
