import Link from 'next/link'
import { redirect } from 'next/navigation'
import { ownerSession } from '@/cms/session'
import { ManagerShell } from '@/components/manager/ManagerShell'
import { ProductListError } from '@/components/manager/ProductListError'
import { buttonClassName } from '@/components/manager/v2/Button'
import { EmptyState } from '@/components/manager/v2/Layout'
import { ActivityPanel, DashboardTime, GoldAndCalculatedPanel, PhotosAndCollectionsPanel } from '@/components/manager/DashboardSignals'
import { loadDashboard } from '@/lib/manager-dashboard'
import { loadDashboardSignals } from '@/lib/manager-dashboard-signals'
import { Content } from '@/components/manager/i18n/Content'
import { T } from '@/components/manager/i18n/T'
import { getTs } from '@/components/manager/i18n/server'

export const dynamic = 'force-dynamic'

export default async function Dashboard() {
  const ts = await getTs()
  const session = await ownerSession()
  if (!session) redirect('/manager/login')
  let data: Awaited<ReturnType<typeof loadDashboard>> | null = null
  // Native reads. A version's `updatedAt` may be null in the record type (never for a row Payload
  // or the writer saved); `?? undefined` and `?? 0` render it exactly as the former `null` rendered.
  try { data = await loadDashboard(session) }
  catch (error) { console.error('Manager dashboard query failed:', error instanceof Error ? error.name : 'Unknown error') }
  // The action signals, each read on its own (a failed one shows as unavailable).
  const signals = data && data.counts.total > 0 ? await loadDashboardSignals(session, data.products, new Date()) : null
  return <ManagerShell section="dashboard" listPage breadcrumbs={[{ label: 'Tableau de bord' }]}>
    <div className="v2-list v2-dashboard">
      <div className="v2-list__head"><div className="v2-list__titles"><h1 className="v2-list__title"><T>Tableau de bord</T></h1><p><T>Ce qui demande votre attention dans le catalogue</T></p></div>{(!data || data.counts.total > 0) && <Link className={buttonClassName('primary')} href="/manager/new"><T>Ajouter un bijou</T></Link>}</div>
      {!data ? <ProductListError title="Chiffres indisponibles" actions={<><Link className={buttonClassName('primary')} href="/manager/dashboard"><T>Réessayer</T></Link><Link className={buttonClassName('secondary')} href="/manager"><T>Aller aux produits</T></Link></>}><T>Impossible de charger les chiffres. La liste des produits reste accessible.</T></ProductListError>
        : data.counts.total === 0 ? <EmptyState title="Bienvenue dans votre Manager" actions={<Link className={buttonClassName('primary')} href="/manager/new"><T>Ajouter un bijou</T></Link>}><T>Ajoutez votre premier bijou : il restera un brouillon privé jusqu’à sa publication.</T></EmptyState>
        : <>
          <section className="v2-dashboard__metrics" aria-label={ts('Chiffres du catalogue')}>{[['Bijoux au catalogue', data.counts.total], ['Publiés', data.counts.published], ['Brouillons', data.counts.drafts], ['À compléter', data.counts.incomplete]].map(([label, value]) => <div className="v2-dashboard__metric" key={label}><span><T>{label}</T></span><strong><T>{value}</T></strong></div>)}</section>
          <div className="v2-dashboard__columns">
            <section className="v2-dashboard__panel"><h2><T>Brouillons à compléter</T></h2><p><T>Ce qu’il reste à faire avant publication</T></p>{data.attention.length ? <ul>{data.attention.map((item) => <li className="v2-dashboard__attention" key={item.id}><div><Link href={`/manager/${item.id}/edit`}><Content>{item.name}</Content></Link><p><T>{item.missing.map((label) => ts(label)).join(' · ')}</T></p></div><Link className="v2-dashboard__attention-action" href={`/manager/${item.id}/edit`} aria-label={ts('Compléter {0}', [item.name])}><T>Compléter</T></Link></li>)}</ul> : <p><T>Aucun brouillon à compléter.</T></p>}</section>
            <section className="v2-dashboard__panel"><h2><T>Modifications non publiées</T></h2><p><T>Bijoux publiés dont un brouillon plus récent attend « Publier »</T></p>{data.pending.length ? <ul>{data.pending.map((item) => <li key={item.id}><div><Link href={`/manager/${item.id}`}><Content>{item.name}</Content></Link><p><DashboardTime at={item.updatedAt} /></p></div><Link className="v2-dashboard__attention-action" href={`/manager/${item.id}`} aria-label={ts('Revoir {0}', [item.name])}><T>Revoir</T></Link></li>)}</ul> : <p><T>Aucune modification en attente de publication.</T></p>}</section>
            {signals && <GoldAndCalculatedPanel gold={signals.gold} calculated={signals.calculated} />}
            {signals && <PhotosAndCollectionsPanel photos={signals.photos} collections={signals.collections} />}
            {signals && <ActivityPanel activity={signals.activity} />}
          </div>
        </>}
      <section className="v2-dashboard__panel"><h2><T>Modules de la boutique</T></h2><div className="v2-dashboard__links"><Link href="/manager/collections"><T>Collections</T></Link><Link href="/manager/photos"><T>Photothèque</T></Link><Link href="/manager/pricing"><T>Prix et devises</T></Link><Link href="/manager/gold-rates"><T>Cours de l’or</T></Link><Link href="/manager/exchange-rates"><T>Taux de change</T></Link><Link href="/manager/price-rounding"><T>Arrondi des prix</T></Link><Link href="/manager/settings"><T>Paramètres</T></Link></div></section>
      <p className="v2-list__note"><T>Produits et prix fictifs. Aucune commande ou publication externe.</T></p>
    </div>
  </ManagerShell>
}
