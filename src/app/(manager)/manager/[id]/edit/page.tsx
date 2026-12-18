import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { readProductDraft, readProductPublished, readPublishedCollections, readScenes, readStoreCurrency, withDraftRelations } from '@/cms/native-reads'
import { readProductRevisions } from '@/cms/product-revisions'
import { ownerSession } from '@/cms/session'
import { ProductEditor } from '@/components/manager/ProductEditor'
import { ManagerShell } from '@/components/manager/ManagerShell'
import { isCurrencyCode, minorToDecimal } from '@/domain/currency'
import { T } from '@/components/manager/i18n/T'

export const dynamic = 'force-dynamic'

function relationId(value: unknown): number | null {
  if (typeof value === 'number') return value
  if (value && typeof value === 'object' && 'id' in value && typeof value.id === 'number') return value.id
  return null
}

// Native reads (src/cms/native-reads.ts): the store currency, the latest version in both languages (French with the
// photos' media records, as Payload's default-depth read populated them), the main row, the published collections with
// their French name and the scenes, newest first.
export default async function EditProduct({ params }: { params: Promise<{ id: string }> }) {
  const session = await ownerSession()
  if (!session) redirect('/manager/login')
  const id = Number((await params).id)
  if (!Number.isSafeInteger(id) || id <= 0) notFound()
  const setting = await readStoreCurrency(session)
  if (!isCurrencyCode(setting.currency)) throw new Error('Store currency is unavailable')
  // The revision first, so a change made after it can only make the form's save stale, never silently overwritten.
  const revision = (await readProductRevisions(session.db, session.user, [id])).get(id)
  const [fr, ar, liveRow, collectionsResult, scenesResult] = await Promise.all([
    readProductDraft(session, id, 'fr'),
    readProductDraft(session, id, 'ar'),
    readProductPublished(session, id, 'fr'),
    // Collection and scene edits go through the writer's native draft save in every identity.
    readPublishedCollections(session),
    readScenes(session),
  ])
  if (!fr || !ar) notFound()
  if (fr.priceMinor != null && (!Number.isSafeInteger(fr.priceMinor) || fr.currency !== setting.currency)) throw new Error('Stored price is unavailable for editing')
  if (fr.customPriceMinor != null && (!Number.isSafeInteger(fr.customPriceMinor) || fr.currency !== setting.currency)) throw new Error('Stored custom price is unavailable for editing')
  const customPrice = fr.customPriceMinor != null ? minorToDecimal(fr.customPriceMinor, setting.currency) : ''
  const price = fr.priceMinor != null ? minorToDecimal(fr.priceMinor, setting.currency) : ''
  const [latest] = await withDraftRelations(session, [fr], 'fr')
  // The list of the latest version, with each photo's description on its row.
  const photos = latest.images.flatMap((row) => {
    const mediaId = relationId(row.media)
    const name = row.media && typeof row.media === 'object' ? row.media.filename ?? undefined : undefined
    return mediaId ? [{ id: mediaId, name, altFr: row.altFr ?? '', altAr: row.altAr ?? '' }] : []
  })
  const collection = relationId(fr.collection), scene = relationId(fr.scene)
  const collections = collectionsResult.flatMap((doc) => typeof doc.nameFr === 'string' ? [{ id: doc.id, name: doc.nameFr }] : [])
  const scenes = scenesResult.filter((doc) => doc.sceneKey !== 'promotions').map((doc) => ({ id: doc.id, name: doc.sceneKey }))
  // `slug ?? ''` and `updatedAt ?? undefined`: the record types allow null (never for a row Payload or the writer saved).
  return <ManagerShell breadcrumbs={[{ label: 'Catalogue' }, { label: 'Produits', href: '/manager' }, { label: fr.name || 'Vérifier et publier', href: `/manager/${id}`, content: Boolean(fr.name) }]}><Link href={`/manager/${id}`} className="manager-back-link"><T m={"{0} Révision"} v0={<span className="v2-glyph v2-mirror" aria-hidden="true">←</span>} /></Link><ProductEditor collections={collections} scenes={scenes} currency={setting.currency} nonceRequired={process.env.DJS_RUNTIME_IDENTITY === 'manager'} initial={{ id, slug: fr.slug ?? '', nameFr: fr.name ?? '', nameAr: ar.name ?? '', descriptionFr: fr.description ?? '', descriptionAr: ar.description ?? '', collection, scene, price, pricingMethod: fr.pricingMethod ?? 'fixed', customPrice, customPriceReason: fr.customPriceReason ?? '', calculatedPriceMinor: fr.calculatedPriceMinor ?? null, calculatedActivation: relationId(fr.calculatedActivation), stableId: fr.stableId ?? undefined, live: liveRow?._status === 'published', published: fr._status === 'published', photos, updatedAt: fr.updatedAt ?? undefined, revision }} /></ManagerShell>
}
