import Link from 'next/link'
import { redirect } from 'next/navigation'

import { catalogueHref } from '@/cms/catalogue-origin'
import { ownerSession } from '@/cms/session'
import { shouldFailProductListQuery } from '@/cms/test-product-query-failure'
import { relationshipId } from '@/cms/catalog-model'
import { readCollectionDraftList, readFilteredProductList, readLiveProductIds, readProductPage } from '@/cms/native-reads'
import { countStatuses, type PublicationCounts } from '@/cms/product-readiness'
import { ManagerShell } from '@/components/manager/ManagerShell'
import { ProductCards, ProductTable, ProductToolbar, type ListProduct } from '@/components/manager/ProductList'
import { ProductListError } from '@/components/manager/ProductListError'
import { ProductListFlash } from '@/components/manager/ProductListFlash'
import { countByStatus, missingCollectionFilter, noResultsCopy } from '@/components/manager/product-list-format'
import { buttonClassName } from '@/components/manager/v2/Button'
import { Icon } from '@/components/manager/v2/Icon'
import { EmptyState, Pagination } from '@/components/manager/v2/Layout'
import { ALL_PRODUCTS, productStatusesNative } from '@/lib/manager-product-status'
import { parseProductFilters, productListHref, productPageFilters, sortByActivePrice } from '@/lib/manager-products'
import { T } from '@/components/manager/i18n/T'
import { getTs, requestLanguage } from '@/components/manager/i18n/server'

export const dynamic = 'force-dynamic'

export default async function ProductList({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ts = await getTs()
  const session = await ownerSession()
  if (!session) redirect('/manager/login')
  const filters = parseProductFilters(await searchParams)
  // Native reads (src/cms/native-reads.ts): the latest versions in French at depth 0,
  // 25 per page, filtered and sorted as `productWhere` and `productSort` stated them for Payload.
  const listFilters = productPageFilters(filters)
  const pageQuery = (page: number) => ({ locale: 'fr' as const, sort: filters.sort, filters: listFilters, limit: 25, page })
  let products: ListProduct[] = []
  let totalDocs = 0
  let counts: PublicationCounts = countStatuses([])
  let totalPages = 0
  let currentPage = filters.page
  let catalogueEmpty = false
  let collections: { id: number; name: string }[] = []
  let failed = false
  try {
    const injectQueryFailure = await shouldFailProductListQuery()
    const liveIds = injectQueryFailure ? [] : await readLiveProductIds(session)
    const [result, collectionDocs] = await Promise.all([
      injectQueryFailure ? Promise.reject(new Error('Test product query failure')) : readProductPage(session, pageQuery(1)),
      // The owner's collections in every mode, as the collections pages read them. A guard from the
      // Payload era skipped this read on a local or test Manager, so every row said « Collection indisponible ».
      readCollectionDraftList(session, 'fr'),
    ])
    totalDocs = result.totalDocs
    // Payload's count of pages differed only without any match (1 or 0), where no page count is shown.
    totalPages = result.totalPages
    currentPage = Math.min(filters.page, Math.max(1, totalPages))
    let docs = currentPage === 1 ? result.docs : (await readProductPage(session, pageQuery(currentPage))).docs
    if (filters.sort === 'price-asc' || filters.sort === 'price-desc') {
      const rows = await readFilteredProductList(session, { locale: 'fr', sort: 'id', filters: listFilters })
      docs = sortByActivePrice(rows, filters.sort).slice((currentPage - 1) * 25, currentPage * 25)
    }
    // The counts and the rows state the same read; a row deleted between the reads leaves the page.
    const statuses = await productStatusesNative(session, listFilters, liveIds)
    counts = countStatuses(statuses.values())
    products = docs.flatMap((doc) => {
      const status = statuses.get(doc.id)
      return status ? [{ ...doc, status }] : []
    })
    collections = collectionDocs.map((entry) => ({ id: entry.id, name: entry.name || String(entry.id) }))
    if (totalDocs === 0 && (filters.q || filters.collection || filters.status !== 'all')) {
      catalogueEmpty = (await readProductPage(session, { locale: 'fr', sort: filters.sort, filters: ALL_PRODUCTS, limit: 1, page: 1 })).totalDocs === 0
    } else catalogueEmpty = totalDocs === 0
  } catch (error) {
    console.error('Manager product list query failed:', error instanceof Error ? error.name : 'Unknown error')
    failed = true
  }
  const collectionNames = new Map(collections.map((entry) => [entry.id, entry.name]))
  const collectionOf = (product: ListProduct) => {
    const id = relationshipId(product.collection)
    return id == null ? 'Sans collection' : collectionNames.get(id) ?? 'Collection indisponible'
  }
  const now = new Date()
  const language = await requestLanguage()
  // The empty catalogue ("Catalogue vide"): the head keeps only its title; the empty state carries the one "Ajouter un bijou".
  const emptyCatalogue = !failed && !products.length && catalogueEmpty
  const noResults = noResultsCopy(filters, filters.collection ? collectionNames.get(filters.collection) ?? missingCollectionFilter : undefined)
  return <ManagerShell listPage breadcrumbs={[{ label: 'Catalogue' }, { label: 'Produits' }]}>
    <div className="v2-list">
      <div className="v2-list__head">
        <div className="v2-list__titles"><h1 className="v2-list__title"><T>Produits</T></h1><p className="v2-list__count">{failed ? <T m={"Catalogue indisponible"} /> : <><span><T m={counts.total < 2 ? '{0} bijou' : '{0} bijoux'} v0={counts.total} /></span>{counts.total > 0 && <span className="v2-list__count-detail"> · <T>{countByStatus(counts)}</T></span>}</>}</p></div>
        {!emptyCatalogue && <Link href="/manager/new" className={buttonClassName('primary', 'v2-list__add')}><Icon name="plus" /><span className="v2-list__add-label"><T>Ajouter un bijou</T></span></Link>}
      </div>
      {!failed && <ProductToolbar filters={filters} collections={collections} searchPlaceholder={ts('Rechercher un nom ou une référence…')} />}
      {failed ? <ProductListError key={now.getTime()} title="Espace de gestion indisponible" actions={<>
          <Link className={buttonClassName('primary')} href={productListHref(filters, filters.page)}><Icon name="arrows-clockwise" /><span><T>Réessayer</T></span></Link>
          <Link className={buttonClassName('ghost')} href={catalogueHref('/fr')}><Icon name="arrow-square-out" /><span><T>Voir la vitrine</T></span></Link>
        </>}><T>Impossible de charger les produits pour le moment. Rien n’a été modifié. Réessayez ; si le problème continue, revenez dans quelques minutes.</T></ProductListError>
        : products.length ? <>
          <ProductTable products={products} collectionOf={collectionOf} sort={filters.sort} now={now} language={language} />
          <ProductCards products={products} collectionOf={collectionOf} now={now} language={language} />
          <div className="v2-list__footer">
            <Pagination label="Pages de produits" summary={<><T m={"Page {0} sur {1}{2} · 25 par page"} v0={currentPage} v1={totalPages} v2={<span className="v2-list__pagination-count"> · <T m={totalDocs < 2 ? '{0} bijou' : '{0} bijoux'} v0={totalDocs} /></span>} /></>} previousHref={currentPage > 1 ? productListHref(filters, currentPage - 1) : undefined} nextHref={currentPage < totalPages ? productListHref(filters, currentPage + 1) : undefined} />
          </div>
        </>
        : <div className="v2-list__state">{emptyCatalogue
          ? <EmptyState title="Votre vitrine attend son premier bijou" actions={<Link className={buttonClassName('primary', 'v2-list__empty-add')} href="/manager/new"><Icon name="plus" /><span><T>Ajouter un bijou</T></span></Link>}><T>Ajoutez une photo, les textes en français et en arabe, puis un prix. Le bijou reste un brouillon privé tant que vous ne le publiez pas.</T></EmptyState>
          : <EmptyState icon="magnifying-glass" title={noResults.title} actions={<Link className={buttonClassName('secondary')} href="/manager"><Icon name="x" /><span><T>Effacer la recherche et les filtres</T></span></Link>}><T>{noResults.text}</T></EmptyState>}</div>}
      <ProductListFlash />
      <p className="v2-list__note"><T m={"{0}Produits et prix fictifs. Aucune commande ou publication externe."} v0={<Icon name="flask" size={14} />} /></p>
    </div>
  </ManagerShell>
}
