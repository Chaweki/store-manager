import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { readProductDraft, readProductNeverPublished, readProductPublished, withDraftRelations, withSceneRelation } from '@/cms/native-reads'
import { ownerSession } from '@/cms/session'
import { ProductDetail } from '@/components/manager/ProductDetail'
import { ManagerShell } from '@/components/manager/ManagerShell'
import { productDetailView } from '@/components/manager/product-detail-view'
import { T } from '@/components/manager/i18n/T'
import { requestLanguage } from '@/components/manager/i18n/server'

export const dynamic = 'force-dynamic'

// Native reads (src/cms/native-reads.ts). The latest version in French with the
// relations Payload's default-depth read populated (collection, scene, photos), in Arabic for its texts, and the
// main row with its scene (the depth-1 read's only relation the view reads); then `isNeverPublished`'s two reads.
export default async function Review({ params }: { params: Promise<{ id: string }> }) {
  const session = await ownerSession()
  if (!session) redirect('/manager/login')
  const id = Number((await params).id)
  if (!Number.isSafeInteger(id) || id <= 0) notFound()
  const [fr, ar, published] = await Promise.all([
    readProductDraft(session, id, 'fr'),
    readProductDraft(session, id, 'ar'),
    readProductPublished(session, id, 'fr'),
  ])
  if (!fr || !ar) notFound()
  const [[latest], live] = await Promise.all([withDraftRelations(session, [fr], 'fr'), published ? withSceneRelation(session, published) : null])
  const view = productDetailView(id, latest, ar, live, new Date(), await requestLanguage())
  const deletable = await readProductNeverPublished(session, id)
  return <ManagerShell breadcrumbs={[{ label: 'Catalogue' }, { label: 'Produits', href: '/manager' }, { label: view.title, content: true }]}><Link href="/manager" className="manager-back-link"><T m={"{0} Produits"} v0={<span className="v2-glyph v2-mirror" aria-hidden="true">←</span>} /></Link><ProductDetail view={view} deletable={deletable} /></ManagerShell>
}
