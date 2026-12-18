import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { readCalculatedPriceActivationsEveryEngine } from '@/cms/calculated-price-activations'
import { readCalculatedPriceApprovalsEveryEngine } from '@/cms/calculated-price-approvals'
import { calculationDigest, readCalculatedDraftHistoryEveryEngine } from '@/cms/calculated-price-drafts'
import { readBasisAcknowledgementsEveryEngine, readOverlapReviews } from '@/cms/calculated-price-reviews'
import { readGoldQuoteHistoryV2 } from '@/cms/gold-quotes'
import { readPricingReference } from '@/cms/pricing-impact'
import { readProductDraft, readProductPublished, readStoreCurrency } from '@/cms/native-reads'
import { databaseAuthority } from '@/cms/runtime-boundary'
import { ownerSession } from '@/cms/session'
import { CalculatedPriceDraftManager } from '@/components/manager/CalculatedPriceDraftManager'
import { sellingFactsOf, sellingPriceOf, type SellingPrice } from '@/components/manager/calculated-price-readiness'
import { CalculatedPriceReadinessV2, calculatedPageParts, type CalculatedPriceReadinessV2Props } from '@/components/manager/calculated/CalculatedPriceReadinessV2'
import { pricingChoicesOf, referenceStateOf } from '@/components/manager/calculated/reference-state'
import { ManagerShell } from '@/components/manager/ManagerShell'
import { assessAnyEngineReadiness, draftChainOf } from '@/server/modules/calculated-prices/readiness-v2'

import '../../../manager-v2-calculated.css'
import '../../../manager-v2-readiness.css'
import '../../../manager-v2-calc-dialogs.css'
import { T } from '@/components/manager/i18n/T'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Prix calculé · Maison Ondaine · Gestion', robots: { index: false, follow: false } }

// The calculated-price draft of one product. Owner only, out of search
// indexes. It reads the product (its latest version for the name, its
// published version for the selling price), the store currency, the gold
// quotes and the product's draft history; it writes nothing. A draft never
// changes the product's selling price. The approval-readiness section is
// rendered here on the server from the same reads, with the overlap reviews,
// acknowledgements, approvals and activations.
//
// Every history is read for every engine (the any-engine readers), with the pricing reference the server's verdict
// judges by: the gold quotes in every currency, the rate sources, their entries and the store's current rounding rules
// (existing readers, no new SQL; the reference through `readPricingReferenceHistory`, as the « Taux de change » and
// « Arrondi des prix » pages read it). New drafts are engine v2 drafts. A history holding any engine v2 record is judged
// by the any-engine evaluator (readiness-v2.ts); a history of engine v1 records only keeps engine v1's section,
// unchanged, with the USD quotes only. The page writes nothing.
export default async function CalculatedPricePage({ params }: { params: Promise<{ id: string }> }) {
  const session = await ownerSession()
  if (!session) redirect('/manager/login')
  const id = Number((await params).id)
  if (!Number.isSafeInteger(id) || id <= 0 || id > 2_147_483_647) notFound()
  const { db, user } = session
  const product = await readProductDraft(session, id, 'fr')
  if (!product) notFound()
  const name = product.name || 'Bijou sans nom'
  const breadcrumbs = [{ label: 'Catalogue' }, { label: 'Produits', href: '/manager' }, { label: name, href: `/manager/${id}`, content: true }, { label: 'Prix calculé' }]
  const state = await Promise.all([
    readStoreCurrency(session),
    readGoldQuoteHistoryV2(db, user),
    readCalculatedDraftHistoryEveryEngine(db, user, id),
    readProductPublished(session, id, 'fr'),
    readOverlapReviews(db, user, id),
    readBasisAcknowledgementsEveryEngine(db, user, id),
    readCalculatedPriceApprovalsEveryEngine(db, user, id),
    readCalculatedPriceActivationsEveryEngine(db, user, id),
    readPricingReference(session),
  ]).catch(() => {
    console.error('Manager calculated price draft query failed')
    return null
  })
  if (!state) {
    return <ManagerShell breadcrumbs={breadcrumbs}>
      <div role="alert"><h1><T>Prix calculé indisponible</T></h1><p><T>Impossible de charger le brouillon, les cours, la devise ou les décisions enregistrées. Rien n’a été modifié.</T></p><Link href={`/manager/${id}/calculated-price`}><T>Réessayer</T></Link></div>
    </ManagerShell>
  }
  const [setting, quotes, drafts, live, reviews, acknowledgements, approvals, activations, { profiles, rates, storeRules }] = state
  // The selling price is the published version's: a draft version's price is not on sale.
  const published = live?._status === 'published' ? live : null
  // The main row's raw facts (the calculated amount included): what an approval binds.
  const sellingFacts = sellingFactsOf(live ? { status: live._status, pricingMethod: live.pricingMethod, priceMinor: live.priceMinor, customPriceMinor: live.customPriceMinor, calculatedPriceMinor: live.calculatedPriceMinor, currency: live.currency } : null)
  const sellingState: SellingPrice = !published ? { state: 'unpublished' } : sellingPriceOf(sellingFacts, published.customPriceReason, published.calculatedActivation)
  const evaluatedAt = new Date().toISOString()
  const records = { storeCurrency: String(setting.currency), quotes, profiles, rates, storeRules }
  const ownerEmail = typeof user.email === 'string' ? user.email : null
  const latest = { pricingMethod: product.pricingMethod, calculatedPriceMinor: product.calculatedPriceMinor, calculatedActivation: product.calculatedActivation, updatedAt: product.updatedAt }
  const main = live ? { status: live._status, pricingMethod: live.pricingMethod, calculatedPriceMinor: live.calculatedPriceMinor, calculatedActivation: live.calculatedActivation } : null
  const pendingEdits = live?._status === 'published' && product._status === 'draft'

  // One evaluation for the readiness section, the product's steps and a stale approval's notice.
  const reference = referenceStateOf(records)
  // Every history is judged by the any-engine evaluator. Engine v1 is retired: a history whose current draft is a v1 draft
  // is « unverifiable » (fail closed: no review, acknowledgement, approval or activation is offered), and a new draft is
  // always an engine v2 draft.
  const v2: CalculatedPriceReadinessV2Props = {
    productId: id, productName: name, reference,
    assessment: assessAnyEngineReadiness({ productId: id, drafts, reviews, acknowledgements, approvals, reference, selling: sellingState, sellingFacts, digest: calculationDigest }),
    profileDeactivatedAt: Object.fromEntries(profiles.flatMap((profile) => profile.deactivation ? [[profile.id, profile.deactivation.at]] : [])),
    quoteCreatedAt: Object.fromEntries(quotes.map((quote) => [quote.id, quote.createdAt])),
    selling: sellingState, sellingFacts, ownerEmail, activations, latest, main, pendingEdits, evaluatedAt,
  }
  const parts = calculatedPageParts(v2)
  const readiness = <CalculatedPriceReadinessV2 {...v2} />
  return <ManagerShell breadcrumbs={breadcrumbs}>
    <CalculatedPriceDraftManager product={{ id, name }} choices={pricingChoicesOf(records)} drafts={draftChainOf(drafts, id)} readiness={readiness} evaluatedAt={evaluatedAt}
      lifecycle={parts.lifecycle} stale={parts.stale} writable={databaseAuthority() === 'v3'} />
  </ManagerShell>
}
