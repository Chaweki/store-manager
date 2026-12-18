'use client'

import Link from 'next/link'
import { useId, useState } from 'react'

import type { RegistryCurrency } from '@/domain/currency-registry'
import { GOLD_QUOTE_FRESHNESS_DAYS } from '@/domain/gold-quote'
import { karatLabel } from './gold-quote-view'
import { chainIn, GOLD_GROUP_TITLES, GOLD_HISTORY_TITLES, GOLD_UPDATE_TITLES, type GoldChainView, type GoldCurrencyGroupView, type GoldQuoteSaved } from './gold/gold-chains'
import { GoldQuoteDialog, type GoldQuotePair, type GoldQuoteSubmitter } from './gold/GoldQuoteDialog'
import { PerGram } from './gold/PerGram'
import { Content } from './i18n/Content'
import { T } from './i18n/T'
import { useTs } from './i18n/useTs'
import { AffectedList } from './pricing/AffectedList'
import { AsideItem, FreshnessBadge, When } from './reference/ReferenceParts'
import { Button } from './v2/Button'
import { Alert } from './v2/Feedback'
import { Icon } from './v2/Icon'
import { EmptyState } from './v2/Layout'
import { Ltr } from './v2/Ltr'

export type { GoldQuoteSubmitter } from './gold/GoldQuoteDialog'

// « Cours de l’or »: one chain per karat and currency, grouped by currency, each with
// its active quote, its age (« Périmé » after GOLD_QUOTE_FRESHNESS_DAYS days, a reminder, never a block) and its author;
// the history of every chain; adding or updating a quote (gold/GoldQuoteDialog.tsx); and « Utilisé par », the approved
// prices not yet active that use the quote the owner picks (pricing/AffectedList, read only for that quote, never on
// load).
// Presentational: the caller gives the chains (read on the server), the instant, the currencies whose quotes may be written,
// the submitter and how to read the page's data again. After a save the result is announced once, in a polite status
// region, and the data is read again.

export function GoldQuoteSettings({ groups, now, writableCurrencies, submit, onRefresh }: {
  groups: readonly GoldCurrencyGroupView[]
  now: string
  /**
   * The currencies whose quotes may be added or updated: every one on V3, USD only on the V2 stack, none
   * otherwise (the page is then read only). A chain in another currency is shown without « Mettre à jour ».
   */
  writableCurrencies: readonly RegistryCurrency[]
  submit: GoldQuoteSubmitter
  onRefresh: () => void
}) {
  const id = useId()
  const [dialog, setDialog] = useState<{ readonly pair: GoldQuotePair | null } | null>(null)
  const [notice, setNotice] = useState<GoldQuoteSaved | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [picked, setPicked] = useState<GoldQuotePair | null>(null)
  const pickedChain = picked ? chainIn(groups, picked.karat, picked.currency) : null
  const hasChains = groups.length > 0
  const historyId = `${id}-history`
  const writable = writableCurrencies.length > 0

  function open(pair: GoldQuotePair | null) {
    setNotice(null)
    setDialog({ pair })
  }

  function saved(next: GoldQuoteSaved) {
    setDialog(null)
    setNotice(next)
    onRefresh()
  }

  const addButton = writable ? <Button variant="primary" icon="plus" onClick={() => open(null)}><T>Ajouter un cours</T></Button> : null
  const historyButton = hasChains ? <Button icon="clock" aria-expanded={historyOpen} aria-controls={historyId} onClick={() => setHistoryOpen((value) => !value)}><T>Historique</T></Button> : null

  return <div className="v2-ref v2-gold">
    <header className="v2-ref__head">
      <div className="v2-ref__titles">
        <h1 className="v2-ref__title"><T>Cours de l’or</T></h1>
        <p className="v2-ref__lead"><T>Le prix d’un gramme d’or, par carat et par monnaie. Le Manager s’en sert pour calculer vos prix ; il ne modifie jamais un prix déjà en vente.</T></p>
      </div>
      {(hasChains || writable) && <div className="v2-gold__head-actions">
        {historyButton}
        {addButton}
      </div>}
    </header>
    <div className="v2-ref__status" role="status">{notice && <GoldQuoteSavedNotice notice={notice} />}</div>
    {!writable && <Alert tone="info" live="off" title="Modifications indisponibles">
      <T>Les cours de l’or s’affichent en lecture seule : aucun cours ne peut être ajouté ni mis à jour pour le moment.</T>
    </Alert>}
    <div className="v2-ref__layout">
      <div className="v2-ref__main">
        {hasChains
          ? groups.map((group) => <CurrencyCard key={group.currency} group={group} now={now} writable={writableCurrencies.includes(group.currency)} picked={picked}
            onPick={(pair) => setPicked((current) => current && current.karat === pair.karat && current.currency === pair.currency ? null : pair)}
            onUpdate={(pair) => open(pair)} />)
          : <EmptyState title="Aucun cours de l’or" icon="coins" actions={addButton ?? undefined}>
            <T>Ajoutez le cours de chaque titre d’or que vous vendez, dans la monnaie où vous le recevez : en dinars, ou en euros si votre fournisseur facture en euros.</T>
          </EmptyState>}
        {/* Below 768 px the header shows no button; « Ajouter un cours » takes the width under the
            cards, outlined. « Historique » follows it, next to the panel it opens (the narrow layout shows none). */}
        {hasChains && <div className="v2-gold__foot-actions">
          {writable && <Button icon="plus" onClick={() => open(null)}><T>Ajouter un cours</T></Button>}
          {historyButton}
        </div>}
        {hasChains && <section id={historyId} className="v2-panel v2-ref__panel v2-gold__history" aria-labelledby={`${historyId}-title`} hidden={!historyOpen}>
          <h2 id={`${historyId}-title`} className="v2-ref__panel-title"><T>Historique des cours</T></h2>
          {groups.flatMap((group) => group.chains).map((chain) => <ChainHistory key={`${chain.currency}-${chain.karat}`} chain={chain} />)}
        </section>}
      </div>
      <aside className="v2-ref__aside">
        <section className="v2-panel v2-ref__panel" aria-labelledby={`${id}-know`}>
          <h2 id={`${id}-know`} className="v2-ref__panel-title"><T>Bon à savoir</T></h2>
          <ul className="v2-ref__aside-list">
            <AsideItem icon="coins"><T>Chaque cours a sa monnaie, écrite à côté du montant. Un cours en euros n’est jamais lu comme un cours en dinars.</T></AsideItem>
            <AsideItem icon="arrows-left-right"><T m="Pour utiliser un cours en euros dans un prix en dinars, il faut un taux de change : voir « {0} »." v0={<Link className="v2-gold__link" href="/manager/exchange-rates"><T>Taux de change</T></Link>} /></AsideItem>
            <AsideItem icon="clock"><T m="Après {0} jours sans mise à jour, un cours est marqué « Périmé ». C’est un rappel : il reste utilisable." v0={<Ltr>{String(GOLD_QUOTE_FRESHNESS_DAYS)}</Ltr>} /></AsideItem>
            <AsideItem icon="warning"><T>Mettre à jour un cours rend périmées les approbations qui l’utilisent. Les prix en vente ne changent pas.</T></AsideItem>
          </ul>
        </section>
        {/* « Utilisé par » after « Bon à savoir ». */}
        {hasChains && <UsagePanel chain={pickedChain} />}
      </aside>
    </div>
    {dialog && <GoldQuoteDialog groups={groups} currencies={writableCurrencies} pair={dialog.pair} now={now} submit={submit} onClose={() => setDialog(null)} onSaved={saved} onStale={onRefresh} />}
  </div>
}

/** « Cours de l’or 18 carats enregistré », with the amount saved and what it changes. */
export function GoldQuoteSavedNotice({ notice }: { notice: GoldQuoteSaved }) {
  const amount = <PerGram amount={notice.amountPerGram} currency={notice.currency} />
  return <Alert tone="success" live="off" title={`Cours de l’or ${notice.karat} carats enregistré`}>
    {notice.first
      ? <T m="{0}. C’est le premier cours de ce titre dans cette monnaie." v0={amount} />
      : <T m="{0}. L’ancien cours reste dans l’historique ; les prix approuvés qui l’utilisaient sont à revoir dans Prix. Aucun prix en vente n’a changé." v0={amount} />}
  </Alert>
}

/** One currency's card: its title, its code, and one line per karat. */
function CurrencyCard({ group, now, writable, picked, onPick, onUpdate }: {
  group: GoldCurrencyGroupView
  now: string
  writable: boolean
  picked: GoldQuotePair | null
  onPick: (pair: GoldQuotePair) => void
  onUpdate: (pair: GoldQuotePair) => void
}) {
  const headingId = useId()
  return <section className="v2-ref__source v2-gold__card" aria-labelledby={headingId}>
    <div className="v2-ref__source-head">
      <div className="v2-ref__source-titles">
        <div className="v2-ref__source-line">
          <h2 id={headingId} className="v2-ref__source-name"><T>{GOLD_GROUP_TITLES[group.currency]}</T></h2>
          <span className="v2-ref__code"><Ltr>{group.currency}</Ltr></span>
        </div>
        <p className="v2-ref__meta"><T>Prix par gramme d’or</T></p>
      </div>
    </div>
    <ul className="v2-ref__rates">
      {group.chains.map((chain) => <ChainRow key={chain.karat} chain={chain} now={now} writable={writable}
        picked={picked !== null && picked.karat === chain.karat && picked.currency === chain.currency}
        onPick={() => onPick({ karat: chain.karat, currency: chain.currency })}
        onUpdate={() => onUpdate({ karat: chain.karat, currency: chain.currency })} />)}
    </ul>
  </section>
}

/**
 * One karat's active quote. The line itself is a toggle button that picks the quote for « Utilisé par »; « Mettre à
 * jour » opens the dialog for this chain, its accessible name naming the karat and the currency.
 */
function ChainRow({ chain, now, writable, picked, onPick, onUpdate }: {
  chain: GoldChainView
  now: string
  writable: boolean
  picked: boolean
  onPick: () => void
  onUpdate: () => void
}) {
  const ts = useTs()
  return <li className="v2-ref__rate v2-gold__row" data-picked={picked ? '' : undefined}>
    <button type="button" className="v2-gold__pick" aria-pressed={picked} onClick={onPick}>
      <span className="v2-gold__karat"><T>{karatLabel(chain.karat)}</T></span>
      <span className="v2-ref__rate-value"><PerGram amount={chain.head.amountPerGram} currency={chain.currency} /></span>
      <span className="v2-ref__meta"><T m="Cours n° {0} · {1} · {2}" v0={<Ltr>{String(chain.head.id)}</Ltr>} v1={<Content>{chain.head.createdBy}</Content>} v2={<When iso={chain.head.createdAt} />} /></span>
    </button>
    <div className="v2-ref__rate-actions">
      <FreshnessBadge createdAt={chain.head.createdAt} now={now} />
      {writable && <Button icon="pencil-simple" aria-label={ts(GOLD_UPDATE_TITLES[chain.currency], [String(chain.karat)])} onClick={onUpdate}><T>Mettre à jour</T></Button>}
    </div>
  </li>
}

/** Every quote of one chain, newest first (« Historique »). */
function ChainHistory({ chain }: { chain: GoldChainView }) {
  return <details className="v2-ref__history v2-gold__chain-history">
    <summary className="v2-ref__history-summary">
      <Icon name="caret-right" size={16} className="v2-ref__history-caret" />
      <T m={GOLD_HISTORY_TITLES[chain.currency]} v0={<Ltr>{String(chain.karat)}</Ltr>} />
    </summary>
    <ol className="v2-ref__history-list">
      {chain.history.map((entry) => <li key={entry.id} className="v2-ref__history-item">
        <p className="v2-ref__history-label"><T m="Cours n° {0} · {1}" v0={<Ltr>{String(entry.id)}</Ltr>} v1={entry.supersededAt === null ? <T>Actif</T> : <T>Cours remplacé</T>} /></p>
        <p className="v2-ref__history-rule"><PerGram amount={entry.amountPerGram} currency={chain.currency} /></p>
        <p className="v2-ref__meta">{entry.supersededAt === null
          ? <T m="Saisi le {0} par {1}" v0={<When iso={entry.createdAt} />} v1={<Content>{entry.createdBy}</Content>} />
          : <T m="Saisi le {0} par {1} · remplacé le {2}" v0={<When iso={entry.createdAt} />} v1={<Content>{entry.createdBy}</Content>} v2={<When iso={entry.supersededAt} />} />}</p>
      </li>)}
    </ol>
  </details>
}

/**
 * « Utilisé par »: the approved prices not yet active that use the picked quote. The list is read only once the
 * owner picks a quote, for that quote only; it never delays anything else on the page.
 */
function UsagePanel({ chain }: { chain: GoldChainView | null }) {
  const headingId = useId()
  return <section className="v2-panel v2-ref__panel v2-gold__usage" aria-labelledby={headingId}>
    <h2 id={headingId} className="v2-ref__panel-title"><T>Utilisé par</T></h2>
    {chain === null
      ? <p className="v2-ref__text"><T>Choisissez un cours dans la liste pour voir les prix approuvés pas encore actifs qui l’utilisent.</T></p>
      : <>
        <p className="v2-ref__meta"><T m="{0} · {1} · cours n° {2}" v0={<T>{karatLabel(chain.karat)}</T>} v1={<Ltr>{chain.currency}</Ltr>} v2={<Ltr>{String(chain.head.id)}</Ltr>} /></p>
        <AffectedList key={chain.head.id} change={{ kind: 'quote', karat: chain.karat, currency: chain.currency }} variant="panel" labelledBy={headingId} />
      </>}
  </section>
}
