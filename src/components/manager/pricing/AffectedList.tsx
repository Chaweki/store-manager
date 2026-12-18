'use client'

import { useId, useState, type ReactNode } from 'react'

import { formatMoney } from '../../../domain/money'
import { Content } from '../i18n/Content'
import { T } from '../i18n/T'
import type { ManagerLanguage } from '../language'
import { useManagerLanguage } from '../useManagerLanguage'
import { Button } from '../v2/Button'
import { Alert } from '../v2/Feedback'
import { Icon } from '../v2/Icon'
import { Ltr } from '../v2/Ltr'
import type { ImpactChange, ImpactChangeKind } from './impact-contract'
import { useAffectedApprovals, type AffectedApprovalsState } from './useAffectedApprovals'

/*
 * AffectedList and its items: the approved prices a proposed reference change would make stale.
 *
 * Usage, inside a reference dialog (its « Ce qui va changer » section) or a source's « Utilisé par » panel:
 *
 *   import { AffectedList } from '@/components/manager/pricing/AffectedList'
 *   <AffectedList change={{ kind: 'quote', karat: 18, currency: 'EUR' }} />
 *   <AffectedList change={{ kind: 'rate', profileId, base: 'EUR', quote: 'DZD' }} />
 *   <AffectedList change={{ kind: 'deactivation', profileId }} />
 *   <AffectedList change={{ kind: 'rounding', currency: 'DZD', increment: 100000 }} />  // k in minor units
 *   <AffectedList change={…} variant="panel" labelledBy={panelHeadingId} />           // « Utilisé par »
 *
 * <AffectedList> props:
 * - `change`: the proposed change (`ImpactChange`, impact-contract.ts), or null while there is nothing valid to preview
 *   (nothing is asked and nothing is shown). The list is read when the dialog shows the change, read again when the
 *   change or the interface language changes, and never blocks anything: loading, failure, a slow answer and an empty
 *   list all leave the dialog's confirmation enabled. Render it only while the dialog is open: it reads on mount.
 * - `variant`: 'dialog' (default: the count as the list's title, « deviendra périmée » on each row from 421 px of list
 *   width, said once by the dialog's own text below that) or 'panel' (« Utilisé par »: no count title and no « deviendra
 *   périmée », the caller's heading names the list).
 * - `labelledBy`: the id of the caller's heading that names the list (required in practice for 'panel').
 *
 * <AffectedListView> is the presentational part, for a caller that runs `useAffectedApprovals` itself (for example to
 * adapt its own text to the count): pass `affectedViewOf(state, language)` as `view`, the change's `kind`, and `onRetry`.
 * It receives amounts already formatted (`formatMoney` in the page language) and never formats anything itself.
 *
 * Product names are content, shown as entered (<Content>), never translated. In Arabic the amount is isolated (<bdi>).
 * The state is announced in one polite live region (loading, count, none, failure); « Afficher les N » is a disclosure
 * button (aria-expanded, aria-controls) that shows every listed item in place and keeps the focus.
 */

/** How many rows show before « Afficher les N ». */
export const AFFECTED_PREVIEW = 3

export interface AffectedViewItem {
  readonly key: string
  /** The product name as entered. */
  readonly name: string
  /** The approved price, formatted by `formatMoney` in the page language. */
  readonly amount: string
}

export type AffectedView =
  | { readonly kind: 'loading' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'ready'; readonly total: number; readonly items: readonly AffectedViewItem[] }

/** The view of the hook's state, amounts formatted in `language` (null while idle: nothing to show). */
export function affectedViewOf(state: AffectedApprovalsState, language: ManagerLanguage): AffectedView | null {
  switch (state.status) {
    case 'idle': return null
    case 'loading': return { kind: 'loading' }
    case 'unavailable': return { kind: 'unavailable' }
    case 'ok': return {
      kind: 'ready', total: state.total,
      items: state.items.map((item) => ({ key: `${item.productId}-${item.approvalId}`, name: item.name, amount: formatMoney({ amountMinor: item.amountMinor, currency: item.currency }, language) })),
    }
  }
}

export type AffectedVariant = 'dialog' | 'panel'

export function AffectedList({ change, variant = 'dialog', labelledBy }: { change: ImpactChange | null; variant?: AffectedVariant; labelledBy?: string }) {
  const language = useManagerLanguage()
  const { state, retry } = useAffectedApprovals(change)
  const view = affectedViewOf(state, language)
  if (view === null || change === null) return null
  return <AffectedListView view={view} kind={change.kind} variant={variant} labelledBy={labelledBy} onRetry={retry} />
}

function Amount({ children }: { children: string }) {
  // The Arabic amount (« 44,300 دينار جزائري ») keeps its own direction; the French one reads left to right.
  return useManagerLanguage() === 'ar' ? <bdi>{children}</bdi> : <Ltr>{children}</Ltr>
}

function NoneText({ kind, variant }: { kind: ImpactChangeKind; variant: AffectedVariant }) {
  if (variant === 'panel') return <T>Aucun prix approuvé pas encore actif ne l’utilise.</T>
  switch (kind) {
    case 'quote': return <T>Aucun prix approuvé n’utilise ce cours : aucune approbation ne deviendra périmée.</T>
    case 'rate': return <T>Aucun prix approuvé n’utilise ce taux : aucune approbation ne deviendra périmée.</T>
    case 'deactivation': return <T>Aucun prix approuvé n’utilise cette source : aucune approbation ne deviendra périmée.</T>
    case 'rounding': return <T>Aucun prix approuvé ne dépend de ce changement d’arrondi : aucune approbation ne deviendra périmée.</T>
  }
}

function CountTitle({ total }: { total: number }) {
  return total === 1 ? <T>1 prix approuvé concerné</T> : <T m="{0} prix approuvés concernés" v0={total} />
}

function RestText({ rest }: { rest: number }) {
  return rest === 1 ? <T>+ 1 autre prix approuvé concerné</T> : <T m="+ {0} autres prix approuvés concernés" v0={rest} />
}

export function AffectedListView({ view, kind, variant = 'dialog', labelledBy, onRetry, initiallyExpanded = false }: {
  view: AffectedView
  kind: ImpactChangeKind
  variant?: AffectedVariant
  labelledBy?: string
  onRetry?: () => void
  /** Test seam and restore: the whole list shown at first. */
  initiallyExpanded?: boolean
}) {
  const id = useId()
  const titleId = `${id}-title`
  const listId = `${id}-list`
  const [expanded, setExpanded] = useState(initiallyExpanded)
  const dialog = variant === 'dialog'

  let announcement: ReactNode = null
  let body: ReactNode
  if (view.kind === 'loading') {
    announcement = <T>Recherche des prix approuvés concernés…</T>
    body = <div className="v2-affected__loading">
      {dialog && <p className="v2-affected__title"><T>Prix approuvés concernés</T></p>}
      <p className="v2-affected__hint" aria-hidden="true"><T>Recherche des prix approuvés concernés…</T></p>
      <span className="v2-affected__skeleton" aria-hidden="true"><span /><span /></span>
    </div>
  } else if (view.kind === 'unavailable') {
    announcement = <T>La liste des prix concernés n’a pas pu être chargée</T>
    body = <Alert tone="warning" live="off" title="La liste des prix concernés n’a pas pu être chargée"
      actions={onRetry ? <Button variant="ghost" icon="arrows-clockwise" onClick={onRetry}><T>Réessayer</T></Button> : undefined}>
      <T>Vous pouvez quand même enregistrer : le changement ne dépend pas de cette liste. Les prix concernés seront signalés dans Prix, chacun avec la marche à suivre.</T>
    </Alert>
  } else if (view.total === 0) {
    announcement = <NoneText kind={kind} variant={variant} />
    body = <p className="v2-affected__none"><Icon name="check-circle" size={18} className="v2-affected__none-icon" /><span><NoneText kind={kind} variant={variant} /></span></p>
  } else {
    const { items, total } = view
    const shown = expanded ? items : items.slice(0, AFFECTED_PREVIEW)
    const hidden = total - AFFECTED_PREVIEW
    announcement = <CountTitle total={total} />
    body = <>
      {dialog && <p className="v2-affected__title" id={titleId}><CountTitle total={total} /></p>}
      <ul className="v2-affected__list" id={listId} aria-labelledby={dialog ? titleId : labelledBy}>
        {shown.map((item) => <li className="v2-affected__item" key={item.key}>
          <Icon name="diamond" size={18} className="v2-affected__marker" />
          <span className="v2-affected__body">
            <span className="v2-affected__name"><Content>{item.name}</Content></span>
            <span className="v2-affected__meta"><T m="Approuvé à {0} · pas encore actif" v0={<Amount>{item.amount}</Amount>} /></span>
          </span>
          {dialog && <span className="v2-affected__status"><T>deviendra périmée</T></span>}
        </li>)}
      </ul>
      {expanded && total > items.length && <p className="v2-affected__rest"><T m="Et {0} autres, à retrouver dans Prix." v0={total - items.length} /></p>}
      {hidden > 0 && <div className="v2-affected__more">
        {!expanded && <p className="v2-affected__rest"><RestText rest={hidden} /></p>}
        <Button variant="ghost" icon="caret-down" aria-expanded={expanded} aria-controls={listId} onClick={() => setExpanded((open) => !open)}>
          {expanded ? <T>Réduire la liste</T> : <T m="Afficher les {0}" v0={items.length} />}
        </Button>
      </div>}
    </>
  }
  return <div className={`v2-affected v2-affected--${variant}`} data-state={view.kind === 'ready' ? (view.total === 0 ? 'none' : 'ready') : view.kind}>
    <p className="v2-sr-only" role="status">{announcement}</p>
    {body}
  </div>
}
