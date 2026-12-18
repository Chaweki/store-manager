'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'

import type { RegistryCurrency } from '../../../domain/currency-registry'
import { formatExchangeRate } from '../../../domain/pricing-text'
import { T } from '../i18n/T'
import { useTs } from '../i18n/useTs'
import { useSourceUsage } from '../pricing/useSourceUsage'
import { useManagerLanguage } from '../useManagerLanguage'
import { Button } from '../v2/Button'
import { Alert } from '../v2/Feedback'
import { EmptyState } from '../v2/Layout'
import { AddSourceDialog } from './AddSourceDialog'
import { DeactivateDialog } from './DeactivateDialog'
import { RateEntryDialog } from './RateEntryDialog'
import { AsideItem, RateValue } from './ReferenceParts'
import { SourceCard } from './SourceCard'
import type { RateChainView, RateSourceView } from './reference-view'

// « Taux de change »: the rate sources and their rates, adding a source, entering a rate,
// deactivating a source. Every write goes through the one reference sequence (reference-write.ts: re-authentication,
// nonce, write); after a save the page's data is read again (router.refresh) and the result is announced once, in a
// polite status region. Under V2 (`writable` false) the page is read only: no write is offered, so none can fail.

type OpenDialog =
  | { readonly kind: 'add-source' }
  | { readonly kind: 'rate'; readonly sourceId: number; readonly chain: RateChainView | null }
  | { readonly kind: 'deactivate'; readonly sourceId: number }

type Notice =
  | { readonly kind: 'source'; readonly label: string }
  | { readonly kind: 'rate'; readonly rate: string; readonly base: RegistryCurrency; readonly quote: RegistryCurrency }
  | { readonly kind: 'deactivated'; readonly label: string }

function NoticeView({ notice }: { notice: Notice }) {
  const ts = useTs()
  const language = useManagerLanguage()
  switch (notice.kind) {
    case 'source': return <Alert tone="success" live="off" title={ts('Source ajoutée : {0}', [notice.label])}><T>Ajoutez maintenant ses taux, paire par paire.</T></Alert>
    case 'rate': return <Alert tone="success" live="off" title={ts('Taux de change enregistré : {0}', [formatExchangeRate(notice.rate, notice.base, notice.quote, language)])}><T>Aucun prix en vente n’a changé. Les prix approuvés concernés sont à revoir dans Prix.</T></Alert>
    case 'deactivated': return <Alert tone="success" live="off" title={ts('Source désactivée : {0}', [notice.label])}><T>Aucun prix en vente n’a changé. La source et ses taux restent dans l’historique.</T></Alert>
  }
}

export function ExchangeRates({ sources, now, writable }: { sources: readonly RateSourceView[]; now: string; writable: boolean }) {
  const router = useRouter()
  const [dialog, setDialog] = useState<OpenDialog | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const sourceOf = (id: number) => sources.find((source) => source.id === id) ?? null
  const activeLabels = sources.filter((source) => source.deactivation === null).map((source) => source.label)
  // Every active source's usage in one read (one request, the readers once), read again whenever a source's
  // rates change (a save refreshes the page's data). Under V2 (not writable) no usage is shown, so none is read.
  const active = writable ? sources.filter((source) => source.deactivation === null) : []
  const usageOf = useSourceUsage(active.map((source) => source.id), active.map((source) => `${source.id}:${source.chains.map((chain) => chain.head.id).join('-')}`).join(';'))

  function saved(next: Notice) {
    setDialog(null)
    setNotice(next)
    router.refresh()
  }

  function open(next: OpenDialog) {
    setNotice(null)
    setDialog(next)
  }

  const rateSource = dialog?.kind === 'rate' ? sourceOf(dialog.sourceId) : null
  const deactivated = dialog?.kind === 'deactivate' ? sourceOf(dialog.sourceId) : null

  return <div className="v2-ref">
    <header className="v2-ref__head">
      <div className="v2-ref__titles">
        <h1 className="v2-ref__title"><T>Taux de change</T></h1>
        <p className="v2-ref__lead"><T>Les taux servent seulement quand le cours de l’or est dans une autre monnaie que vos prix. Vous les saisissez vous-même, source par source.</T></p>
      </div>
      {writable && <Button variant="primary" icon="plus" onClick={() => open({ kind: 'add-source' })}><T>Ajouter une source</T></Button>}
    </header>
    <div className="v2-ref__status" role="status">{notice && <NoticeView notice={notice} />}</div>
    {!writable && <Alert tone="info" live="off" title="Modifications indisponibles">
      <T>Les taux de change s’affichent en lecture seule : aucune source ni aucun taux ne peut être ajouté, mis à jour ou désactivé pour le moment.</T>
    </Alert>}
    <div className="v2-ref__layout">
      <div className="v2-ref__main">
        {sources.length === 0
          ? <EmptyState title="Aucune source de taux" icon="arrows-left-right"
            actions={writable ? <Button variant="primary" icon="plus" onClick={() => open({ kind: 'add-source' })}><T>Ajouter une source</T></Button> : undefined}>
            <T>Ajoutez une source, par exemple votre banque, puis le taux dont vos calculs ont besoin. Rien n’est converti tant qu’aucun taux n’est saisi.</T>
          </EmptyState>
          : sources.map((source) => <SourceCard key={source.id} source={source} now={now} writable={writable} usage={usageOf(source.id)}
            onAddRate={() => open({ kind: 'rate', sourceId: source.id, chain: null })}
            onUpdateRate={(chain) => open({ kind: 'rate', sourceId: source.id, chain })}
            onDeactivate={() => open({ kind: 'deactivate', sourceId: source.id })} />)}
      </div>
      <aside className="v2-ref__aside">
        <section className="v2-panel v2-ref__panel" aria-labelledby="v2-ref-reading">
          <h2 id="v2-ref-reading" className="v2-ref__panel-title"><T>Comment lire un taux</T></h2>
          <ul className="v2-ref__aside-list">
            <AsideItem icon="arrows-left-right"><T m="« {0} » : un euro vaut 150 dinars. Le taux sert dans ce sens seulement." v0={<RateValue rate="150.0000000000" base="EUR" quote="DZD" />} /></AsideItem>
            <AsideItem icon="x"><T>Le Manager ne calcule ni taux inverse (DZD vers EUR) ni taux croisé (USD vers EUR via DZD). Saisissez chaque sens dont vous avez besoin.</T></AsideItem>
            <AsideItem icon="clock"><T>Après 7 jours, un taux est marqué « Périmé ». C’est un rappel : il reste utilisable.</T></AsideItem>
            <AsideItem icon="user"><T>Chaque changement demande votre mot de passe et apparaît dans l’historique, avec son auteur et l’heure.</T></AsideItem>
          </ul>
        </section>
        <section className="v2-panel v2-ref__panel v2-ref__types" aria-labelledby="v2-ref-types">
          <h2 id="v2-ref-types" className="v2-ref__panel-title"><T>Les types de source</T></h2>
          <ul className="v2-ref__aside-list">
            <AsideItem icon="flag"><T>Officiel : un taux publié par une banque ou une autorité.</T></AsideItem>
            <AsideItem icon="tag"><T>Fournisseur : le taux de votre fournisseur d’or.</T></AsideItem>
            <AsideItem icon="sliders-horizontal"><T>Marché : un taux relevé sur un marché.</T></AsideItem>
            <AsideItem icon="pencil-simple"><T>Personnalisé : votre propre taux.</T></AsideItem>
            <AsideItem icon="info"><T>Le type sert à vous repérer. Il ne change pas le calcul.</T></AsideItem>
          </ul>
        </section>
      </aside>
    </div>
    {dialog?.kind === 'add-source' && <AddSourceDialog activeLabels={activeLabels} onClose={() => setDialog(null)} onSaved={(label) => saved({ kind: 'source', label })} />}
    {rateSource && dialog?.kind === 'rate' && <RateEntryDialog source={rateSource} chain={dialog.chain} now={now} onClose={() => setDialog(null)}
      onSaved={(rate, base, quote) => saved({ kind: 'rate', rate, base, quote })} />}
    {deactivated && <DeactivateDialog source={deactivated} onClose={() => setDialog(null)} onSaved={(label) => saved({ kind: 'deactivated', label })} />}
  </div>
}
