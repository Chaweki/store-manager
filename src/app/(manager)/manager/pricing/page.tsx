import { activePriceMinor } from '@/domain/active-price'
import Link from 'next/link'
import Image from 'next/image'
import { redirect } from 'next/navigation'
import { readGoldQuoteHistoryV2 } from '@/cms/gold-quotes'
import { readLatestProductList, readStoreCurrency } from '@/cms/native-reads'
import { readPricingReferenceHistory } from '@/cms/pricing-reference-writes'
import { relationshipId } from '@/cms/catalog-model'
import { ownerSession } from '@/cms/session'
import { ManagerShell } from '@/components/manager/ManagerShell'
import { Badge } from '@/components/manager/v2/Badge'
import { Alert } from '@/components/manager/v2/Feedback'
import { Icon } from '@/components/manager/v2/Icon'
import { Ltr } from '@/components/manager/v2/Ltr'
import { FirstUseList } from '@/components/manager/prices/FirstUseList'
import { firstUseOf, type FirstUseView } from '@/components/manager/prices/first-use'
import type { ManagerLanguage } from '@/components/manager/language'
import { isCurrencyCode } from '@/domain/currency'
import { formatMoney } from '@/domain/money'
import { Content } from '@/components/manager/i18n/Content'
import { T } from '@/components/manager/i18n/T'
import { getTs, requestLanguage } from '@/components/manager/i18n/server'

export const dynamic = 'force-dynamic'

// « Prix » sits in « Prix et or ».
const breadcrumbs = [{ label: 'Prix et or' }, { label: 'Prix' }]

type Session = NonNullable<Awaited<ReturnType<typeof ownerSession>>>
type Product = Awaited<ReturnType<typeof readLatestProductList>>[number]

/**
 * The first-use list, from the existing readers through their `@/cms` wrappers only
 * (`readGoldQuoteHistoryV2`, `readPricingReferenceHistory`: no new SQL, no endpoint, nothing stored). Null when a read
 * answers something else or the records disagree (`firstUseOf`); a failed read throws. Either way only the checklist's
 * slot shows its alert, never a guessed checklist: the price list does not depend on these reads.
 */
async function readFirstUse({ db, user }: Session, currency: string): Promise<FirstUseView | null> {
  const quotes = await readGoldQuoteHistoryV2(db, user)
  const profiles = await readPricingReferenceHistory(db, user, 'profiles')
  const rates = await readPricingReferenceHistory(db, user, 'rates')
  const storeRules = await readPricingReferenceHistory(db, user, 'storeRules')
  if (!('profiles' in profiles) || !('rates' in rates) || !('storeRules' in storeRules)) return null
  return firstUseOf({ currency, quotes, profiles: profiles.profiles, rates: rates.rates, storeRules: storeRules.storeRules })
}

/** The active price in `formatMoney`'s form (« 44 300 DZD », no « ,00 » on a whole amount), or null. */
function priceText(product: Product, language: ManagerLanguage): string | null {
  const amount = activePriceMinor(product)
  return amount != null && isCurrencyCode(product.currency) ? formatMoney({ amountMinor: amount, currency: product.currency }, language) : null
}

export default async function PricingPage() {
  const session = await ownerSession()
  if (!session) redirect('/manager/login')
  const ts = await getTs()
  const language = await requestLanguage()
  const data = await (async () => {
    try {
    const [products, setting] = await Promise.all([
      // Native reads: every latest version in French by name, and the store currency, native (src/cms/native-reads.ts).
      readLatestProductList(session, { locale: 'fr', sort: 'name' }),
      readStoreCurrency(session),
    ])
    if (!isCurrencyCode(setting.currency)) throw new Error('Store currency unavailable')
    return { products, currency: setting.currency }
    } catch (error) {
      console.error('Manager pricing query failed:', error instanceof Error ? error.name : 'Unknown error')
      return null
    }
  })()
  if (!data) return <ManagerShell section="currency" breadcrumbs={breadcrumbs}><div role="alert"><h1><T>Prix indisponibles</T></h1><p><T>Impossible de charger les prix. Rien n’a été modifié.</T></p><Link href="/manager/pricing"><T>Réessayer</T></Link></div></ManagerShell>
  const { products, currency } = data
  // The checklist's reads fail on their own: only its slot says so (the products and the currency above fail the page).
  let firstUse: FirstUseView | null = null
  try {
    firstUse = await readFirstUse(session, currency)
    if (!firstUse) console.error('Manager pricing first-use list unavailable')
  } catch (error) {
    console.error('Manager pricing first-use list query failed:', error instanceof Error ? error.name : 'Unknown error')
  }
  const priced = products.filter((product) => activePriceMinor(product) != null).length
  const fixed = products.filter((product) => (product.pricingMethod ?? 'fixed') === 'fixed').length
  const custom = products.filter((product) => product.pricingMethod === 'custom').length
  const calculated = products.filter((product) => product.pricingMethod === 'calculated').length
  const method = (product: Product) => product.pricingMethod === 'custom' ? <T m={"Prix personnalisé"} /> : product.pricingMethod === 'calculated' ? <T m={"Prix calculé"} /> : <T m={"Prix fixe"} />
  const version = (product: Product) => product._status === 'published' ? <Badge tone="published"><T m={"Publié"} /></Badge> : <Badge tone="draft"><T m={"Brouillon"} /></Badge>
  // No price, or an amount whose currency cannot be read: said in words, never a guessed amount.
  const price = (product: Product) => {
    const formatted = priceText(product, language)
    if (formatted) return <Ltr className="v2-prices-num">{formatted}</Ltr>
    return activePriceMinor(product) == null ? <T m={"Non défini"} /> : <T m={"Prix indisponible"} />
  }
    return <ManagerShell section="currency" listPage breadcrumbs={breadcrumbs}>
      <div className="v2-list v2-prices"><div className="v2-list__head"><div className="v2-list__titles"><h1 className="v2-list__title"><T>Prix</T></h1><p><T>Méthode, montant et devise de chaque bijou, au même endroit.</T></p></div></div>
        {/* The first-use list replaces the former « USD only » paragraph, which engine v2 no longer makes true. */}
        {firstUse
          ? <FirstUseList view={firstUse} language={language} />
          : <Alert tone="danger" live="off" className="v2-prices-unavailable" title="Liste de préparation indisponible" actions={<Link className="v2-prices-link" href="/manager/pricing"><T>Réessayer</T></Link>}>
            <T>Impossible de vérifier les cours de l’or, les taux de change et l’arrondi. Rien n’a été modifié.</T>
          </Alert>}
        <div className="v2-pricing-summary" aria-label={ts('Résumé des prix')}>
          <section><h2><T>Devise de la boutique</T></h2><strong><T>{currency}</T></strong><Link href="/manager/currency"><T>Gérer la devise</T></Link></section>
          <section><h2><T>Bijoux avec un prix</T></h2><strong><T m={"{0} sur {1}"} v0={priced} v1={products.length} /></strong><span><T>Dernières versions</T></span></section>
          <section><h2><T>Prix fixe</T></h2><strong><T>{fixed}</T></strong><span><T>Méthode sélectionnée</T></span></section>
          <section><h2><T>Prix personnalisé</T></h2><strong><T>{custom}</T></strong><span><T>Méthode sélectionnée</T></span></section>
          <section><h2><T>Prix calculé</T></h2><strong><T>{calculated}</T></strong><span><T>Méthode sélectionnée</T></span></section>
        </div>
        {products.length === 0 ? <p><T>Aucun bijou pour le moment.</T></p> : <>
        <ul className="v2-pricing-cards">{products.map((product) => {
          const name = product.name?.trim() || product.slug || `Bijou ${product.id}`
          const media = relationshipId(product.primaryMedia)
          return <li key={product.id}><Link className="v2-card v2-pricing-card" href={`/manager/${product.id}/edit`}>
            {media ? <Image unoptimized className="v2-pricing-card__thumb" src={`/jewelry-media/${media}?preview=1`} alt="" width={48} height={48} /> : <span className="v2-pricing-card__thumb v2-pricing-card__thumb--empty" aria-hidden="true"><Icon name="image-square" size={18} /></span>}
            <span className="v2-card__body"><span className="v2-card__name">{product.name?.trim() || product.slug ? <Content>{name}</Content> : <T>{name}</T>}</span><span className="v2-card__meta">{method(product)} · {price(product)}</span>{version(product)}</span>
            <Icon name="caret-right" size={16} className="v2-card__chevron" />
          </Link></li>
        })}</ul>
        <div className="v2-pricing-scroll"><table className="v2-table v2-pricing-table"><thead><tr><th scope="col"><T>Bijou</T></th><th scope="col"><T>Méthode</T></th><th scope="col"><T>Prix</T></th><th scope="col"><T>Devise</T></th><th scope="col"><T>Version</T></th><th scope="col"><T>Action</T></th></tr></thead><tbody>{products.map((product) => {
          const name = product.name?.trim() || product.slug || `Bijou ${product.id}`
          return <tr key={product.id}><td data-label="Bijou">{product.name?.trim() || product.slug ? <Content>{name}</Content> : <T>{name}</T>}</td><td data-label="Méthode">{method(product)}</td><td data-label="Prix">{price(product)}</td><td data-label="Devise"><T>{activePriceMinor(product) == null ? '—' : product.currency || 'Indisponible'}</T></td><td data-label="Version">{version(product)}</td><td data-label="Action"><Link href={`/manager/${product.id}/edit`}><T m={"Modifier {0}"} v0={<span className="v2-sr-only">{product.name?.trim() || product.slug ? <Content>{name}</Content> : <T>{name}</T>}</span>} /></Link></td></tr>
        })}</tbody></table></div></>}
        <p className="v2-list__note"><span><T>Les montants affichés correspondent aux dernières versions enregistrées, qui peuvent être des brouillons.</T> <T>Un brouillon enregistré peut différer du prix publié.</T></span></p>
      </div>
    </ManagerShell>
}
