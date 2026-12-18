import Link from 'next/link'
import { redirect } from 'next/navigation'

import { ownerSession } from '@/cms/session'
import { CollectionCards, CollectionTable } from '@/components/manager/CollectionList'
import { CollectionListActions } from '@/components/manager/CollectionListActions'
import { ManagerShell } from '@/components/manager/ManagerShell'
import { ProductListError } from '@/components/manager/ProductListError'
import { countJewels } from '@/components/manager/product-list-format'
import { buttonClassName } from '@/components/manager/v2/Button'
import { Icon } from '@/components/manager/v2/Icon'
import { EmptyState } from '@/components/manager/v2/Layout'
import { loadCollectionsNative, type CollectionSummary } from '@/lib/manager-collections'
import { T } from '@/components/manager/i18n/T'
import { requestLanguage } from '@/components/manager/i18n/server'

export const dynamic = 'force-dynamic'

export default async function Collections() {
  const session = await ownerSession()
  if (!session) redirect('/manager/login')
  let collections: CollectionSummary[] = []
  let failed = false
  try {
    collections = (await loadCollectionsNative(session)).collections
  } catch (error) {
    console.error('Manager collection list query failed:', error instanceof Error ? error.name : 'Unknown error')
    failed = true
  }
  const now = new Date()
  const language = await requestLanguage()
  const classified = collections.reduce((total, collection) => total + collection.products.length, 0)
  const empty = !failed && collections.length === 0
  return <ManagerShell listPage section="collections" breadcrumbs={[{ label: 'Catalogue' }, { label: 'Collections' }]}>
    <div className="v2-list v2-collections">
      <div className="v2-list__head">
        <div className="v2-list__titles">
          <h1 className="v2-list__title"><T>Collections</T></h1>
          <p className="v2-list__count">{failed ? <T m={"Collections indisponibles"} /> : <T m={"{0} collection{1} · {2} classé{3}"} v0={collections.length} v1={collections.length < 2 ? '' : 's'} v2={countJewels(classified)} v3={classified < 2 ? '' : 's'} />}</p>
        </div>
        {!failed && !empty && <CollectionListActions />}
      </div>
      {failed
        ? <ProductListError key={now.getTime()} title="Collections indisponibles" actions={<Link className={buttonClassName('primary')} href="/manager/collections"><Icon name="arrows-clockwise" /><span>Réessayer</span></Link>}><T>Impossible de charger les collections. Rien n’a été modifié ; réessayez.</T></ProductListError>
        : empty
          ? <div className="v2-list__state"><EmptyState icon="folders" title="Aucune collection pour l’instant" actions={<CollectionListActions />}><T>Une collection regroupe des bijoux. Il en faut au moins une publiée pour publier un bijou.</T></EmptyState></div>
          : <>
            <CollectionTable collections={collections} now={now} language={language} />
            <CollectionCards collections={collections} />
          </>}
      <p className="v2-list__note"><T m={"{0}Chaque bijou appartient à une seule collection. Modifier l’appartenance change le bijou, pas une liste séparée."} v0={<Icon name="info" size={14} />} /></p>
      <p className="v2-list__note"><T m={"{0}Collections et produits fictifs. Noms à relire ; aucune publication externe."} v0={<Icon name="flask" size={14} />} /></p>
    </div>
  </ManagerShell>
}
