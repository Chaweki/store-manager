import { activePriceMinor, type PricingState } from '@/domain/active-price'
import { isDraftSlug } from '@/cms/input'
import Image from 'next/image'
import Link from 'next/link'
import type { CSSProperties, ReactNode } from 'react'

import { relationshipId } from '@/cms/catalog-model'
import type { PublicationStatus } from '@/cms/product-readiness'
import type { ProductFilters } from '@/lib/manager-products'

import { ProductFilterDisclosure } from './ProductFilterDisclosure'
import { ProductRowMenu } from './ProductRowMenu'
import { ProductStatusBadge } from './ProductStatusBadge'
import { formatModified, formatPrice } from './product-list-format'
import { buttonClassName } from './v2/Button'
import { Icon, type IconName } from './v2/Icon'
import { Ltr } from './v2/Ltr'
import { Content } from './i18n/Content'
import { T } from './i18n/T'
import type { ManagerLanguage } from './language'

// The product list's presentation. It renders what the list page already loads; it reads
// nothing itself. Each row carries its status, derived on the server.

export type ListProduct = PricingState & {
  id: number
  name?: string | null
  slug?: string | null
  collection?: unknown
  primaryMedia?: unknown
  priceMinor?: number | null
  currency?: string | null
  updatedAt?: string | null
  status: PublicationStatus
}

const displayName = (product: ListProduct) => product.name?.trim() || (product.slug && isDraftSlug(product.slug) ? 'Bijou sans nom' : product.slug) || `Produit ${product.id}`
const reference = (product: ListProduct) => <T m="Réf. {0}" v0={<Ltr>{product.slug || String(product.id)}</Ltr>} />

function Thumb({ product, size, className, decorative = false }: { product: ListProduct; size: number; className: string; decorative?: boolean }) {
  const id = relationshipId(product.primaryMedia)
  if (id) return <Image unoptimized className={className} src={`/jewelry-media/${id}?preview=1`} alt="" width={size} height={size} />
  // In a card link the tile is decorative, so the link's name starts with the product (review).
  return decorative
    ? <span className={`${className} ${className}--empty`} aria-hidden="true"><Icon name="image-square" size={18} /></span>
    : <span className={`${className} ${className}--empty`} role="img" aria-labelledby={`thumb-empty-${product.id}`}><Icon name="image-square" size={18} /><span id={`thumb-empty-${product.id}`} hidden><T>Aucune image</T></span></span>
}

function Price({ product, language }: { product: ListProduct; language: ManagerLanguage }) {
  const formatted = formatPrice(activePriceMinor(product), product.currency, language)
  // A price never wraps; "Prix non défini" may.
  return formatted ? <span className="v2-list__amount"><Ltr>{formatted}</Ltr></span> : <span className="v2-list__missing-price"><T>Prix non défini</T></span>
}

/** ≥ 1024 px: the V2 table; "Modifié" from 1280 px. */
export function ProductTable({ products, collectionOf, sort, now, language = 'fr' }: { products: ListProduct[]; collectionOf: (product: ListProduct) => string; language?: ManagerLanguage; sort: ProductFilters['sort']; now: Date }) {
  const dateSort = sort === 'recent' ? 'descending' : sort === 'oldest' ? 'ascending' : undefined
  // The price column is the design's 120 px, or wider when a price on this page needs it.
  const priceChars = Math.max(0, ...products.map((product) => formatPrice(activePriceMinor(product), product.currency, language)?.length ?? 0))
  // Only a page that shows a longer status gives up the design's 150 px status column.
  const statusWidth = products.some((product) => product.status.kind === 'published-pending') ? 'v2-table--status-pending' : products.some((product) => product.status.kind === 'incomplete') ? 'v2-table--status-incomplete' : undefined
  return <div className="v2-list__table-wrap">
    <table className={statusWidth ? `v2-table ${statusWidth}` : 'v2-table'}>
      <colgroup><col /><col /><col className="v2-table__price-col" style={{ '--v2-price-chars': priceChars } as CSSProperties} /></colgroup>
      <thead><tr>
        <th scope="col"><T>Produit</T></th>
        <th scope="col" className="v2-table__col-collection"><T>Collection</T></th>
        <th scope="col" className="v2-table__col-price v2-table__price"><T>Prix</T></th>
        <th scope="col" className="v2-table__col-status"><T>Statut</T></th>
        <th scope="col" className="v2-table__col-modified v2-table__modified" aria-sort={dateSort}><span className="v2-table__sort"><T m={"Modifié{0}"} v0={dateSort && <Icon name="arrow-down" size={12} className={dateSort === 'ascending' ? 'v2-table__sort-icon--up' : undefined} />} /></span></th>
        <th scope="col" className="v2-table__col-actions"><span className="v2-sr-only"><T>Actions</T></span></th>
      </tr></thead>
      <tbody>{products.map((product) => {
        const modified = formatModified(product.updatedAt, now, language)
        return <tr key={product.id}>
          <td><span className="v2-product"><Thumb product={product} size={48} className="v2-product__thumb" /><span className="v2-product__text"><span className="v2-product__name"><bdi>{product.name?.trim() || product.slug ? <Content>{displayName(product)}</Content> : <T>{displayName(product)}</T>}</bdi></span><span className="v2-product__ref">{reference(product)}</span></span></span></td>
          <td><Content>{collectionOf(product)}</Content></td>
          <td className="v2-table__price"><Price product={product} language={language} /></td>
          <td><ProductStatusBadge status={product.status} /></td>
          <td className="v2-table__modified">{modified ? <><span className="v2-table__date"><Ltr><T>{modified.date}</T></Ltr></span><span className="v2-table__time"><Ltr>{modified.time}</Ltr></span></> : '—'}</td>
          <td className="v2-table__actions"><ProductRowMenu id={product.id} name={displayName(product)} status={product.status} /></td>
        </tr>
      })}</tbody>
    </table>
  </div>
}

/** Below 1024 px: one link per card to the product page. */
export function ProductCards({ products, collectionOf, now, language = 'fr' }: { products: ListProduct[]; collectionOf: (product: ListProduct) => string; now: Date; language?: ManagerLanguage }) {
  return <ul className="v2-cards">{products.map((product) => {
    const modified = formatModified(product.updatedAt, now, language)
    return <li key={product.id}>
      <Link className="v2-card" href={`/manager/${product.id}`}>
        <Thumb product={product} size={64} className="v2-card__thumb" decorative />
        <span className="v2-card__body">
          <span className="v2-card__name"><bdi>{product.name?.trim() || product.slug ? <Content>{displayName(product)}</Content> : <T>{displayName(product)}</T>}</bdi></span>
          <span className="v2-card__meta"><Content>{collectionOf(product)}</Content><span className="v2-card__meta-extra"> · {reference(product)}{modified && <> · <Ltr><T>{modified.date}</T></Ltr></>}</span></span>
          <span className="v2-card__row"><span className="v2-card__price"><Price product={product} language={language} /></span><ProductStatusBadge status={product.status} /></span>
        </span>
        <Icon name="caret-right" className="v2-card__chevron" />
      </Link>
    </li>
  })}</ul>
}

function ToolbarSelect({ id, label, name, defaultValue, icon = 'caret-down', children }: { id: string; label: string; name: string; defaultValue: string; icon?: IconName; children: ReactNode }) {
  return <div className="v2-field">
    <label className="v2-sr-only" htmlFor={id}><T>{label}</T></label>
    <div className="v2-field__box v2-field__box--select">
      <select id={id} name={name} defaultValue={defaultValue} className="v2-field__input">{children}</select>
      <Icon name={icon} size={18} className="v2-field__icon" />
    </div>
  </div>
}

/** The toolbar: a GET form with the list's parameter names (q, collection, status, sort); each select shows its own prefix. */
/** `searchPlaceholder` is translated by the page, as a placeholder is an attribute. */
export function ProductToolbar({ filters, collections, searchPlaceholder = 'Rechercher un nom ou une référence…' }: { filters: ProductFilters; collections: { id: number; name: string }[]; searchPlaceholder?: string }) {
  const activeFilters = (filters.collection ? 1 : 0) + (filters.status !== 'all' ? 1 : 0)
  // Review: a collection id the owner no longer has stays selected, so the select is truthful and "Appliquer" keeps the URL's filter.
  const missingCollection = filters.collection !== null && !collections.some((entry) => entry.id === filters.collection) ? filters.collection : null
  return <form action="/manager" method="get" role="search" className="v2-list__toolbar">
    <div className="v2-field v2-list__search">
      <label className="v2-sr-only" htmlFor="product-search"><T>Rechercher</T></label>
      <div className="v2-field__box">
        <Icon name="magnifying-glass" size={18} className="v2-field__icon" />
        <input id="product-search" className="v2-field__input" type="search" dir="auto" name="q" defaultValue={filters.q} placeholder={searchPlaceholder} maxLength={100} />
      </div>
    </div>
    <ProductFilterDisclosure activeCount={activeFilters}>
      <ToolbarSelect id="product-filter-collection" label="Collection" name="collection" defaultValue={filters.collection ? String(filters.collection) : ''}>
        <option value=""><T>Collection : toutes</T></option>
        {missingCollection !== null && <option value={missingCollection}><T plain m={"Collection : introuvable"} /></option>}
        {collections.map((entry) => <option key={entry.id} value={entry.id}><T plain m={"Collection : {0}"} v0={entry.name} /></option>)}
      </ToolbarSelect>
      <ToolbarSelect id="product-filter-status" label="Statut" name="status" defaultValue={filters.status}>
        <option value="all"><T>Statut : tous</T></option>
        <option value="published"><T>Statut : publiés</T></option>
        <option value="draft"><T>Statut : brouillons</T></option>
      </ToolbarSelect>
      <ToolbarSelect id="product-filter-sort" label="Trier par" name="sort" defaultValue={filters.sort} icon="sort-descending">
        <option value="recent"><T>Trier : plus récents</T></option>
        <option value="oldest"><T>Trier : plus anciens</T></option>
        <option value="name"><T>Trier : nom A–Z</T></option>
        <option value="price-asc"><T>Trier : prix croissant</T></option>
        <option value="price-desc"><T>Trier : prix décroissant</T></option>
      </ToolbarSelect>
      <button className={buttonClassName('secondary')} type="submit"><T>Appliquer</T></button>
      <Link className={buttonClassName('ghost')} href="/manager"><T>Effacer</T></Link>
    </ProductFilterDisclosure>
  </form>
}
