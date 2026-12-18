'use client'

import { useId } from 'react'

import { Content } from '../i18n/Content'
import { T } from '../i18n/T'
import { useTs } from '../i18n/useTs'
import type { SourceUsageState } from '../pricing/useSourceUsage'
import { Badge } from '../v2/Badge'
import { Button } from '../v2/Button'
import { Icon } from '../v2/Icon'
import { Ltr } from '../v2/Ltr'
import { FreshnessBadge, RateValue, When } from './ReferenceParts'
import { PROFILE_KIND_BADGES, type RateChainView, type RateSourceView } from './reference-view'

// One rate source: its name (content, never translated), type and state; its rates, one per pair, each with its
// freshness and « Mettre à jour »; and, for an active source, how many approved prices not yet active use it (the impact
// read) and « Désactiver la source ». A deactivated source is read only.
// « Désactiver la source » sits right of « Utilisée par … » with the prohibition glyph; below 768 px it reads
// « Désactiver », on one line with « Ajouter un taux ». Its accessible name stays the full one.

/**
 * « Utilisée par 3 prix approuvés pas encore actifs »: the count of a deactivation's impact, never blocking anything.
 * The page reads every active source's count in one request (useSourceUsage) and hands each card its own.
 */
function SourceUsage({ state }: { state: SourceUsageState }) {
  switch (state.status) {
    case 'loading': return <T>Utilisation en cours de lecture…</T>
    case 'unavailable': return <T>Utilisation indisponible pour le moment</T>
    case 'ok': return state.total === 0
      ? <T>Utilisée par aucun prix approuvé pas encore actif</T>
      : state.total === 1
        ? <T>Utilisée par 1 prix approuvé pas encore actif</T>
        : <T m="Utilisée par {0} prix approuvés pas encore actifs" v0={<Ltr>{String(state.total)}</Ltr>} />
  }
}

export function SourceCard({ source, now, writable, usage, onAddRate, onUpdateRate, onDeactivate }: {
  source: RateSourceView
  now: string
  writable: boolean
  /** The source's usage, from the page's one read. */
  usage: SourceUsageState
  onAddRate: () => void
  onUpdateRate: (chain: RateChainView) => void
  onDeactivate: () => void
}) {
  const id = useId()
  const ts = useTs()
  const active = source.deactivation === null
  return <article className="v2-ref__source" data-deactivated={active ? undefined : ''} aria-labelledby={`${id}-name`}>
    <header className="v2-ref__source-head">
      <div className="v2-ref__source-titles">
        <div className="v2-ref__source-line">
          <h2 className="v2-ref__source-name" id={`${id}-name`}><Content>{source.label}</Content></h2>
          <span className="v2-ref__kind"><T>{PROFILE_KIND_BADGES[source.kind]}</T></span>
          {active
            ? <Badge tone="published"><T>Active</T></Badge>
            : <span className="v2-badge v2-badge--draft"><Icon name="prohibit" size={14} /><T>Désactivée</T></span>}
        </div>
        <p className="v2-ref__meta">{active
          ? <T m="Ajoutée par {0} le {1} · {2} taux" v0={<Content>{source.createdBy}</Content>} v1={<When iso={source.createdAt} />} v2={<Ltr>{String(source.chains.length)}</Ltr>} />
          : <T m="Désactivée par {0} le {1} · conservée dans l’historique" v0={<Content>{source.deactivation?.by ?? ''}</Content>} v1={<When iso={source.deactivation?.at ?? source.createdAt} />} />}</p>
      </div>
      {writable && active && <Button icon="plus" className="v2-ref__add-rate v2-ref__add-rate--wide" onClick={onAddRate} aria-label={ts('Ajouter un taux à la source {0}', [source.label])}><T>Ajouter un taux</T></Button>}
    </header>
    {source.chains.length > 0
      ? <ul className="v2-ref__rates">
        {source.chains.map((chain) => <li key={`${chain.base}-${chain.quote}`} className="v2-ref__rate">
          <div className="v2-ref__rate-main">
            <p className="v2-ref__pair" aria-hidden="true"><Ltr>{`${chain.base} → ${chain.quote}`}</Ltr></p>
            <p className="v2-ref__rate-value"><RateValue rate={chain.head.rate} base={chain.base} quote={chain.quote} /></p>
            <p className="v2-ref__meta">{active
              ? <T m="Taux n° {0} · saisi par {1} le {2}" v0={<Ltr>{String(chain.head.id)}</Ltr>} v1={<Content>{chain.head.createdBy}</Content>} v2={<When iso={chain.head.createdAt} />} />
              : <T m="Taux n° {0} · lecture seule" v0={<Ltr>{String(chain.head.id)}</Ltr>} />}</p>
          </div>
          {active && <div className="v2-ref__rate-actions">
            <FreshnessBadge createdAt={chain.head.createdAt} now={now} />
            {writable && <Button icon="pencil-simple" onClick={() => onUpdateRate(chain)} aria-label={ts('Mettre à jour le taux {0} → {1} de la source {2}', [chain.base, chain.quote, source.label])}><T>Mettre à jour</T></Button>}
          </div>}
        </li>)}
      </ul>
      : active && <p className="v2-ref__empty"><T m="Aucun taux pour l’instant. Ajoutez la paire dont vos calculs ont besoin, par exemple « {0} »." v0={<Ltr>1 EUR = … DZD</Ltr>} /></p>}
    <footer className="v2-ref__source-foot">
      {active
        ? <>
          <p className="v2-ref__meta">{writable ? <SourceUsage state={usage} /> : null}{writable ? ' · ' : null}<T>aucun taux inverse ni croisé n’est calculé</T></p>
          {writable && <div className="v2-ref__foot-actions">
            <Button variant="ghost" icon="plus" className="v2-ref__add-rate v2-ref__add-rate--narrow" onClick={onAddRate} aria-label={ts('Ajouter un taux à la source {0}', [source.label])}><T>Ajouter un taux</T></Button>
            <Button variant="ghost" icon="prohibit" className="v2-ref__deactivate" onClick={onDeactivate} aria-label={ts('Désactiver la source {0}', [source.label])}><span className="v2-ref__label-wide"><T>Désactiver la source</T></span><span className="v2-ref__label-narrow"><T>Désactiver</T></span></Button>
          </div>}
        </>
        : <p className="v2-ref__meta"><T>Une source désactivée ne peut pas être réactivée. Ajoutez une nouvelle source si besoin.</T></p>}
    </footer>
  </article>
}
