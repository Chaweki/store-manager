import Link from 'next/link'
import type { ReactNode } from 'react'

import type { CalculatedStep, DashboardSignals as Signals, Signal } from '@/lib/manager-dashboard-signals'
import { GOLD_CHAIN_LABELS } from './gold/gold-chains'
import { Content } from './i18n/Content'
import { T } from './i18n/T'
import { Badge, type BadgeTone } from './v2/Badge'
import { Ltr } from './v2/Ltr'
import { LocalDateTime } from './LocalDateTime'

// The dashboard's action panels. Server-rendered from src/lib/manager-dashboard-signals.ts;
// every entry links to the page where the owner acts. A signal that could not be read says so, never zero.
// A stale gold rate names its currency, as « Cours de l’or » does (GOLD_CHAIN_LABELS).

const STEP: Record<CalculatedStep, { label: string; tone: BadgeTone }> = {
  review: { label: 'Examen à enregistrer', tone: 'pending' },
  approval: { label: 'Approbation à donner', tone: 'pending' },
  activation: { label: 'Activation à faire', tone: 'pending' },
  publication: { label: 'À publier', tone: 'approved' },
  blocked: { label: 'Bloqué', tone: 'error' },
  // This product's reads failed; its calculated-price page says why and offers « Réessayer ».
  unavailable: { label: 'Indisponible', tone: 'draft' },
}

/**
 * The same date as the rest of the dashboard: in the interface language (French in French and Arabic), in UTC, isolated
 * left to right; with the seconds where several
 * entries can fall in the same minute (the activity feed). Without a time, a dash: never an invented date.
 */
export function DashboardTime({ at, seconds = false }: { at: string | null | undefined; seconds?: boolean }) {
  if (!at) return <span>—</span>
  return <time dateTime={at}><Ltr><LocalDateTime at={at} options={{ dateStyle: 'medium', timeStyle: seconds ? 'medium' : 'short', timeZone: 'UTC' }} /> UTC</Ltr></time>
}

function Unavailable() {
  return <p role="status"><T>Information indisponible pour le moment. Rechargez la page pour réessayer.</T></p>
}

function Panel({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return <section className="v2-dashboard__panel"><h2><T>{title}</T></h2><p><T>{description}</T></p>{children}</section>
}

function shown<T>(signal: Signal<T>, render: (value: T) => ReactNode): ReactNode {
  return signal.ok ? render(signal.value) : <Unavailable />
}

/** Stale gold rates (warnings, never blocking) and calculated prices by next step, blockers apart. */
export function GoldAndCalculatedPanel({ gold, calculated }: Pick<Signals, 'gold' | 'calculated'>) {
  return <Panel title="Cours de l’or et prix calculés" description="Les cours périmés sont à vérifier ; seuls les prix marqués « Bloqué » ne peuvent pas avancer.">
    <h3 className="v2-dashboard__subhead"><T>Cours à vérifier</T></h3>
    {shown(gold, (rates) => rates.length
      ? <ul>{rates.map((rate) => <li key={`${rate.currency}-${rate.karat}`}><div><Link href="/manager/gold-rates"><T m={GOLD_CHAIN_LABELS[rate.currency]} v0={<Ltr>{String(rate.karat)}</Ltr>} /></Link><p><T m={"Saisi {0} · un avertissement, qui ne bloque rien"} v0={<T>{rate.age}</T>} /></p></div><Badge tone="incomplete"><T>Périmé</T></Badge></li>)}</ul>
      : <p><T>Aucun cours périmé.</T></p>)}
    <h3 className="v2-dashboard__subhead"><T>Prix calculés en attente</T></h3>
    {shown(calculated, (tasks) => {
      const open = tasks.filter((task) => task.step !== 'blocked')
      const blocked = tasks.filter((task) => task.step === 'blocked')
      return <>
        {open.length ? <ul>{open.map((task) => <li key={task.id}><Link href={`/manager/${task.id}/calculated-price`}><Content>{task.name}</Content></Link><Badge tone={STEP[task.step].tone}><T>{STEP[task.step].label}</T></Badge></li>)}</ul> : <p><T>Aucun prix calculé en attente d’une étape.</T></p>}
        {blocked.length > 0 && <>
          <h3 className="v2-dashboard__subhead"><T>Prix calculés bloqués</T></h3>
          <ul>{blocked.map((task) => <li key={task.id}><div><Link href={`/manager/${task.id}/calculated-price`}><Content>{task.name}</Content></Link><p><T>Voir la préparation à l’approbation pour la cause.</T></p></div><Badge tone="error"><T>Bloqué</T></Badge></li>)}</ul>
        </>}
      </>
    })}
  </Panel>
}

/** Photos no piece uses, and collections with no published piece. */
export function PhotosAndCollectionsPanel({ photos, collections }: Pick<Signals, 'photos' | 'collections'>) {
  return <Panel title="Photos et collections" description="Ce qui n’apparaît nulle part dans la vitrine">
    <h3 className="v2-dashboard__subhead"><T>Photos inutilisées</T></h3>
    {shown(photos, (list) => list.length
      ? <><ul>{list.slice(0, 5).map((photo) => <li key={photo.id}><Content>{photo.filename}</Content><Badge tone="draft"><T>{photo.state === 'unattached' ? 'Non attachée' : 'Retirée'}</T></Badge></li>)}</ul>
        <Link href="/manager/photos"><T m={list.length < 2 ? '{0} photo inutilisée dans la photothèque' : '{0} photos inutilisées dans la photothèque'} v0={list.length} /></Link></>
      : <p><T>Toutes les photos sont utilisées.</T></p>)}
    <h3 className="v2-dashboard__subhead"><T>Collections sans bijou publié</T></h3>
    {shown(collections, (list) => list.length
      ? <ul>{list.map((collection) => <li key={collection.id}><Link href={`/manager/collections/${collection.id}`}><Content>{collection.name}</Content></Link></li>)}</ul>
      : <p><T>Chaque collection a au moins un bijou publié.</T></p>)}
  </Panel>
}

/** The newest saved versions: what each version records, nothing inferred. */
export function ActivityPanel({ activity }: Pick<Signals, 'activity'>) {
  return <Panel title="Activité récente" description="Les dernières versions enregistrées, d’après l’historique des bijoux">
    {shown(activity, (entries) => entries.length
      ? <ul>{entries.map((entry) => <li key={entry.versionId}><div><Link href={`/manager/${entry.productId}/history`}><Content>{entry.name}</Content></Link><p><T>{entry.published ? 'Version publiée enregistrée' : 'Version brouillon enregistrée'}</T></p></div><DashboardTime at={entry.at} seconds /></li>)}</ul>
      : <p><T>Aucune version enregistrée.</T></p>)}
    <Link href="/manager"><T>Tous les produits</T></Link>
  </Panel>
}
