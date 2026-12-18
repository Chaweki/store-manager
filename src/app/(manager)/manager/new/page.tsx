import Link from 'next/link'
import { redirect } from 'next/navigation'

import { readPublishedCollections, readScenes, readStoreCurrency } from '@/cms/native-reads'
import { ownerSession } from '@/cms/session'
import { ManagerShell } from '@/components/manager/ManagerShell'
import { ProductEditor } from '@/components/manager/ProductEditor'
import { isCurrencyCode } from '@/domain/currency'
import { T } from '@/components/manager/i18n/T'

export const dynamic = 'force-dynamic'

// A new product opens the four-step editor (Photos, Détails, Prix, Vérification), with the reads
// the edit page makes: the store currency, the published collections with their French name and the scenes.
export default async function NewProduct() {
  const session = await ownerSession()
  if (!session) redirect('/manager/login')
  const setting = await readStoreCurrency(session)
  if (!isCurrencyCode(setting.currency)) throw new Error('Store currency is unavailable')
  const [collectionsResult, scenesResult] = await Promise.all([readPublishedCollections(session), readScenes(session)])
  const collections = collectionsResult.flatMap((doc) => typeof doc.nameFr === 'string' ? [{ id: doc.id, name: doc.nameFr }] : [])
  const scenes = scenesResult.filter((doc) => doc.sceneKey !== 'promotions').map((doc) => ({ id: doc.id, name: doc.sceneKey }))
  return <ManagerShell breadcrumbs={[{ label: 'Catalogue' }, { label: 'Produits', href: '/manager' }, { label: 'Nouveau bijou' }]}><Link href="/manager" className="manager-back-link"><T m={"{0} Produits"} v0={<span className="v2-glyph v2-mirror" aria-hidden="true">←</span>} /></Link><ProductEditor collections={collections} scenes={scenes} currency={setting.currency} nonceRequired={process.env.DJS_RUNTIME_IDENTITY === 'manager'} /></ManagerShell>
}
