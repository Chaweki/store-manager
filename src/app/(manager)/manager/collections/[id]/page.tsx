import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { ownerSession } from '@/cms/session'
import { CollectionDetail } from '@/components/manager/CollectionDetail'
import { ManagerShell } from '@/components/manager/ManagerShell'
import { ProductListError } from '@/components/manager/ProductListError'
import { formatModified, modifiedDay } from '@/components/manager/product-list-format'
import { buttonClassName } from '@/components/manager/v2/Button'
import { Icon } from '@/components/manager/v2/Icon'
import { loadCollectionsNative, type CollectionProduct, type CollectionSummary } from '@/lib/manager-collections'
import { T } from '@/components/manager/i18n/T'
import { requestLanguage } from '@/components/manager/i18n/server'

export const dynamic = 'force-dynamic'

export default async function CollectionPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await ownerSession()
  if (!session) redirect('/manager/login')
  const id = Number((await params).id)
  if (!Number.isSafeInteger(id) || id <= 0) notFound()
  let collections: CollectionSummary[] = []
  let products: CollectionProduct[] = []
  let failed = false
  try {
    ({ collections, products } = await loadCollectionsNative(session))
  } catch (error) {
    console.error('Manager collection query failed:', error instanceof Error ? error.name : 'Unknown error')
    failed = true
  }
  const now = new Date()
  const back = <Link href="/manager/collections" className="manager-back-link"><T m={"{0} Collections"} v0={<span className="v2-glyph v2-mirror" aria-hidden="true">←</span>} /></Link>
  if (failed) return <ManagerShell section="collections" breadcrumbs={[{ label: 'Catalogue' }, { label: 'Collections', href: '/manager/collections' }]}><T>{back}</T><ProductListError key={now.getTime()} title="Collection indisponible" actions={<Link className={buttonClassName('primary')} href={`/manager/collections/${id}`}><Icon name="arrows-clockwise" /><span>Réessayer</span></Link>}><T>Impossible de charger cette collection. Rien n’a été modifié ; réessayez.</T></ProductListError></ManagerShell>
  const collection = collections.find((entry) => entry.id === id)
  if (!collection) notFound()
  const language = await requestLanguage()
  const modified = formatModified(collection.updatedAt, now, language)
  return <ManagerShell section="collections" breadcrumbs={[{ label: 'Catalogue' }, { label: 'Collections', href: '/manager/collections' }, { label: collection.nameFr, content: true }]}>
    <T>{back}</T>
    <CollectionDetail
      collection={collection}
      modified={modified && `${modifiedDay(modified.date, language)}, ${modified.time}`}
      targets={collections.filter((entry) => entry.id !== id).map((entry) => ({ id: entry.id, name: entry.nameFr, published: entry.published }))}
      allProducts={products}
      collectionNames={Object.fromEntries(collections.map((entry) => [entry.id, entry.nameFr]))}
    />
  </ManagerShell>
}
