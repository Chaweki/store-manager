import { readLatestProductList, readLiveProductIds, readProductDraft, withDraftRelations, type NativeReadSession } from '@/cms/native-reads'
import { publicationChecks, publicationFactsOf, countStatuses } from '@/cms/product-readiness'
import { ALL_PRODUCTS, productStatusesNative } from '@/lib/manager-product-status'

// Every read is native (src/cms/native-reads.ts). The former Payload reads were the same three:
// the live ids and the statuses of every product, every latest version in French by ['-updatedAt', '-id'], and for
// at most five incomplete drafts `findByID` in French at depth 1 and in Arabic at depth 0.

export async function loadDashboard(session: NativeReadSession) {
  const liveIds = await readLiveProductIds(session)
  const [statuses, rows] = await Promise.all([
    productStatusesNative(session, ALL_PRODUCTS, liveIds),
    readLatestProductList(session, { locale: 'fr', sort: 'updated-desc' }),
  ])
  const counts = countStatuses(statuses.values())
  const ordered = rows.filter((row) => statuses.has(row.id))
  const attentionRows = ordered.filter((row) => statuses.get(row.id)?.kind === 'incomplete').slice(0, 5)
  const attention = await Promise.all(attentionRows.map(async (row) => {
    const [fr, ar] = await Promise.all([readProductDraft(session, row.id, 'fr'), readProductDraft(session, row.id, 'ar')])
    // Payload's `findByID` (without `disableErrors`) threw for a product deleted since the list was read.
    if (!fr || !ar) throw new Error('Dashboard product not found')
    const [populated] = await withDraftRelations(session, [fr], 'fr')
    return { id: row.id, name: row.name?.trim() || 'Bijou sans nom', missing: publicationChecks(publicationFactsOf(populated, ar)).filter((check) => !check.done).map((check) => check.label) }
  }))
  return {
    counts: { total: counts.total, published: counts.published, drafts: counts.draft + counts.incomplete, incomplete: counts.incomplete },
    attention,
    // The five most recently changed products (the activity feed relies on this order); the page shows the version
    // activity feed instead.
    recent: ordered.slice(0, 5).map((row) => ({ id: row.id, name: row.name?.trim() || 'Bijou sans nom', updatedAt: row.updatedAt, status: statuses.get(row.id)!.kind })),
    // Published pieces with a newer draft not yet published, at most five, newest change first.
    pending: ordered.filter((row) => statuses.get(row.id)?.kind === 'published-pending').slice(0, 5).map((row) => ({ id: row.id, name: row.name?.trim() || 'Bijou sans nom', updatedAt: row.updatedAt })),
    // Every listed product, newest change first, for the signals (src/lib/manager-dashboard-signals.ts).
    products: ordered.map((row) => ({ id: row.id, name: row.name?.trim() || 'Bijou sans nom', pricingMethod: row.pricingMethod })),
  }
}
