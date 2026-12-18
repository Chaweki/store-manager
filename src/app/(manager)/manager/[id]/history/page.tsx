import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { readProductDraft, readProductVersions } from '@/cms/native-reads'
import { ownerSession } from '@/cms/session'
import { activePriceMinor } from '@/domain/active-price'
import { formatPrice } from '@/components/manager/product-list-format'
import { isDraftSlug } from '@/cms/input'
import { ManagerShell } from '@/components/manager/ManagerShell'
import { VersionHistory } from '@/components/manager/VersionHistory'
import { T } from '@/components/manager/i18n/T'
import { oneEntryPerSave, withArabicTexts } from '@/lib/version-save-pairs'
import { requestLanguage } from '@/components/manager/i18n/server'

export const dynamic = 'force-dynamic'

const PAGE_SIZE = 25

// Native reads (src/cms/native-reads.ts): the latest version at depth 0 and the
// versions newest id first (one, for the restore's expected latest id, then the page of 25), in the default locale.
export default async function History({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ page?: string }> }) {
  const session = await ownerSession()
  if (!session) redirect('/manager/login')
  const id = Number((await params).id)
  if (!Number.isSafeInteger(id) || id <= 0) notFound()
  const rawPage = (await searchParams).page
  const requested = rawPage && /^[1-9]\d*$/.test(rawPage) ? Number(rawPage) : 1
  const page = Number.isSafeInteger(requested) ? requested : 1
  const [product, latest, versions, newerThanPage, arabic, newerArabic] = await Promise.all([
    readProductDraft(session, id, 'fr'),
    readProductVersions(session, id, { limit: 1, page: 1 }),
    readProductVersions(session, id, { limit: PAGE_SIZE, page }),
    // The entry just newer than this page's first (the last of the page before), for the one-entry-per-save rule,
    // and the Arabic texts of both, which the rule compares too: two saves that differ in Arabic only stay two entries.
    page > 1 ? readProductVersions(session, id, { limit: 1, page: (page - 1) * PAGE_SIZE }) : null,
    readProductVersions(session, id, { limit: PAGE_SIZE, page, locale: 'ar' }),
    page > 1 ? readProductVersions(session, id, { limit: 1, page: (page - 1) * PAGE_SIZE, locale: 'ar' }) : null,
  ])
  if (!product) notFound()
  const expectedLatestId = latest.docs[0] ? String(latest.docs[0].id) : undefined
  // One entry per draft save, at display level only (src/lib/version-save-pairs.ts); every row stays stored.
  const compared = withArabicTexts(versions.docs, arabic.docs)
  const language = await requestLanguage()
  const newerCompared = newerThanPage ? withArabicTexts(newerThanPage.docs, newerArabic?.docs ?? [])[0] ?? null : null
  const items = oneEntryPerSave(compared, newerCompared).map((entry) => {
    const version = entry.version
    const amount = activePriceMinor(version)
    return { id: String(entry.id), timestamp: entry.createdAt, method: version.pricingMethod === 'custom' ? 'Prix personnalisé' : version.pricingMethod === 'calculated' ? 'Prix calculé' : 'Prix fixe', price: formatPrice(amount, version.currency, language) ?? 'Prix indisponible', currency: version.currency ?? 'Non définie', reference: formatPrice(version.priceMinor, version.currency) ?? 'Non défini', reason: version.customPriceReason ?? '', status: version._status === 'published' ? 'Publiée' : 'Brouillon' }
  })
  // `?? ''`: the record type allows a null slug (never for a row Payload or the writer saved).
  // An unnamed product shows the stand-in « Bijou sans nom » (translated by <Content>), as on the product page.
  const productName = product.name || (product.slug && !isDraftSlug(product.slug) ? product.slug : '') || 'Bijou sans nom'
  return <ManagerShell breadcrumbs={[{ label: 'Catalogue' }, { label: 'Produits', href: '/manager' }, { label: productName, href: `/manager/${id}`, content: true }, { label: 'Historique' }]}>
    <Link href={`/manager/${id}`} className="manager-back-link"><T m={"{0} Fiche du bijou"} v0={<span className="v2-glyph v2-mirror" aria-hidden="true">←</span>} /></Link>
    <VersionHistory productId={id} productName={productName} expectedLatestId={expectedLatestId} items={items} page={page} totalPages={versions.totalPages} />
  </ManagerShell>
}
