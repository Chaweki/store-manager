import Image from 'next/image'
import Link from 'next/link'

import type { CollectionSummary } from '@/lib/manager-collections'

import { formatModified } from './product-list-format'
import { Badge } from './v2/Badge'
import { Icon } from './v2/Icon'
import { Ltr } from './v2/Ltr'
import { Content } from './i18n/Content'
import { T } from './i18n/T'
import type { ManagerLanguage } from './language'

function Thumbs({ collection }: { collection: CollectionSummary }) {
  const photos = collection.products.flatMap((product) => product.mediaId ? [product.mediaId] : []).slice(0, 3)
  return <span className="v2-collections__thumbs" aria-hidden="true">
    {photos.map((id) => <Image key={id} unoptimized src={`/jewelry-media/${id}?preview=1`} alt="" width={36} height={36} />)}
  </span>
}

const statusOf = (collection: CollectionSummary) => <Badge tone={collection.published ? 'published' : 'draft'}>{collection.published ? <T m={"Publié"} /> : <T m={"Brouillon"} />}</Badge>
const arabicName = (collection: CollectionSummary) => collection.nameAr && <span className="v2-collections__arabic" lang="ar" dir="rtl"><Content>{collection.nameAr}</Content></span>

// The collections table. "Publiés" replaces the design's "Visibles": a published product is not visible
// when the store is closed, and this page cannot know that.
export function CollectionTable({ collections, now, language = 'fr' }: { collections: CollectionSummary[]; now: Date; language?: ManagerLanguage }) {
  return <div className="v2-list__table-wrap">
    <table className="v2-table v2-collections__table">
      <thead><tr>
        <th scope="col"><T>Collection</T></th>
        <th scope="col" className="v2-collections__col-products"><T>Bijoux</T></th>
        <th scope="col" className="v2-collections__col-narrow"><T>Publiés</T></th>
        <th scope="col" className="v2-collections__col-narrow"><T>Statut</T></th>
        <th scope="col" className="v2-collections__col-narrow"><T>Modifié</T></th>
      </tr></thead>
      <tbody>{collections.map((collection) => {
        const modified = formatModified(collection.updatedAt, now, language)
        return <tr key={collection.id}>
          <td><span className="v2-collections__names"><Link className="v2-collections__name" href={`/manager/collections/${collection.id}`}><Content>{collection.nameFr}</Content></Link><T>{arabicName(collection)}</T></span></td>
          <td><span className="v2-collections__products"><Thumbs collection={collection} /><T m={collection.products.length < 2 ? '{0} bijou' : '{0} bijoux'} v0={collection.products.length} /></span></td>
          <td><T m={"{0} sur {1}"} v0={collection.publishedCount} v1={collection.products.length} /></td>
          <td><T>{statusOf(collection)}</T></td>
          <td className="v2-table__modified">{modified ? <Ltr><T>{modified.date}</T></Ltr> : '—'}</td>
        </tr>
      })}</tbody>
    </table>
  </div>
}

export function CollectionCards({ collections }: { collections: CollectionSummary[] }) {
  return <ul className="v2-cards">{collections.map((collection) => <li key={collection.id}>
    <Link className="v2-card" href={`/manager/collections/${collection.id}`}>
      <span className="v2-card__body">
        <span className="v2-card__name"><Content>{collection.nameFr}</Content></span>
        <T>{arabicName(collection)}</T>
        <span className="v2-card__meta"><T m={"{0} · {1} publié{2}"} v0={<T m={collection.products.length < 2 ? '{0} bijou' : '{0} bijoux'} v0={collection.products.length} />} v1={collection.publishedCount} v2={collection.publishedCount < 2 ? '' : 's'} /></span>
        <span className="v2-card__row"><T>{statusOf(collection)}</T></span>
      </span>
      <Icon name="caret-right" className="v2-card__chevron" />
    </Link>
  </li>)}</ul>
}
