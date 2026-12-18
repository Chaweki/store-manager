import Image from 'next/image'
import Link from 'next/link'

import { catalogueHref } from '@/cms/catalogue-origin'
import { ProductPublicationActions } from './ProductPublicationActions'
import { ProductStatusBadge } from './ProductStatusBadge'
import type { ProductDetailView } from './product-detail-view'
import { Tag } from './v2/Badge'
import { buttonClassName } from './v2/Button'
import { Check } from './v2/Feedback'
import { Icon } from './v2/Icon'
import { Ltr } from './v2/Ltr'
import { Content } from './i18n/Content'
import { T } from './i18n/T'

const notSet = '—'
const blockedId = 'product-publish-blocked'
const statusSentences = {
  published: 'Publié dans la vitrine, en français et en arabe.',
  'published-pending': 'La vitrine garde la version publiée, en français et en arabe. Les modifications en brouillon restent privées tant que vous ne les publiez pas.',
  draft: 'Cette version n’est pas publiée.',
  incomplete: 'Cette version n’est pas publiée.',
} as const

function Lines({ rows }: { rows: [string, string | null][] }) {
  return <dl className="v2-detail__lines">
    {rows.map(([label, value]) => <div key={label} className="v2-detail__line"><dt><T>{label}</T></dt><dd>{value == null ? notSet : <bdi><T>{value}</T></bdi>}</dd></div>)}
  </dl>
}

// The product page. A pending draft leaves the product published here too.
export function ProductDetail({ view, deletable }: { view: ProductDetailView; deletable: boolean }) {
  const publishable = view.status.kind !== 'published'
  const blocked = publishable && view.status.missing > 0
  return <div className="v2-detail">
    <div className="v2-detail__head">
      <div className="v2-detail__titles">
        <p className="v2-detail__pre">
          <ProductStatusBadge status={view.status} />
          {view.slug && <span className="v2-detail__reference"><T m={"Réf. {0}"} v0={<Ltr>{view.slug}</Ltr>} /></span>}
        </p>
        <h1 className="v2-detail__title"><Content>{view.title}</Content></h1>
        {view.modified && <p className="v2-detail__meta"><T m={"Modifié {0}"} v0={view.modified} /></p>}
      </div>
      <ProductPublicationActions
        id={view.id}
        title={view.title}
        live={view.live}
        publishable={publishable}
        blockedBy={blocked ? blockedId : undefined}
        deletable={deletable}
        summary={{ sceneName: view.sceneName ?? notSet, collectionName: view.collectionName ?? notSet, priceLabel: view.priceLabel ?? notSet, priceChange: view.priceChange }}
      />
    </div>

    <div className="v2-detail__body">
      <div className="v2-detail__main">
        <div className="v2-detail__photo">
          {view.photo
            ? <Image unoptimized src={`/jewelry-media/${view.photo.id}?preview=1`} alt={view.photo.alt} width={720} height={476} />
            : <p><T>Aucune photo</T></p>}
          {view.photo && view.photo.count > 1 && <p className="v2-detail__photo-count"><T m={"Photo principale · 1 sur {0}"} v0={view.photo.count} /></p>}
        </div>
        <div className="v2-detail__texts">
          <section className="v2-detail__text" dir="ltr">
            <Tag lang="fr" />
            <h2 className="v2-detail__name">{view.fr.name ? <Content>{view.fr.name}</Content> : <T>{notSet}</T>}</h2>
            <p className="v2-detail__description">{view.fr.description ? <Content>{view.fr.description}</Content> : <T>{notSet}</T>}</p>
          </section>
          <section className="v2-detail__text v2-detail__text--ar" dir="rtl">
            <Tag lang="ar" />
            <h2 className="v2-detail__name">{view.ar.name ? <Content>{view.ar.name}</Content> : <T>{notSet}</T>}</h2>
            <p className="v2-detail__description">{view.ar.description ? <Content>{view.ar.description}</Content> : <T>{notSet}</T>}</p>
          </section>
        </div>
        <p className="manager-muted manager-notice"><T>Produit fictif · aperçu privé sans modification de la vitrine avant publication.</T></p>
      </div>

      <aside className="v2-detail__side" aria-labelledby="product-detail-aside-label">
        <span id="product-detail-aside-label" hidden><T>Informations du bijou</T></span>
        <section className="v2-detail__box">
          <h2 className="v2-detail__box-title"><T>Publication</T></h2>
          <p className="v2-detail__state"><ProductStatusBadge status={view.status} /><span><T>{statusSentences[view.status.kind]}</T></span></p>
          {view.storefrontHref && <a className={buttonClassName('ghost', 'v2-detail__storefront')} href={catalogueHref(view.storefrontHref)}><T m={"{0}Voir dans la vitrine"} v0={<Icon name="arrow-square-out" />} /></a>}
          {publishable && <ul className="v2-editor__checks">
            {view.checks.map((check) => <Check key={check.label} as="li" state={check.done ? 'done' : 'missing'} label={check.label} />)}
          </ul>}
          {blocked && <p className="v2-detail__blocked" id={blockedId}><T m={"Complétez les éléments manquants pour publier ce bijou. {0}"} v0={<Link href={`/manager/${view.id}/edit`}><T>Modifier ce bijou</T></Link>} /></p>}
        </section>
        <section className="v2-detail__box">
          <h2 className="v2-detail__box-title"><T>Prix</T></h2>
          <p className="v2-detail__price">{view.priceLabel ? <Ltr>{view.priceLabel}</Ltr> : <T m={"Prix non défini"} />}</p>
          <Lines rows={[['Méthode', view.priceMethod], ['Devise', view.currency]]} />
        </section>
        <section className="v2-detail__box">
          <h2 className="v2-detail__box-title"><T>Classement</T></h2>
          <Lines rows={[['Collection', view.collectionName], ['Scène', view.sceneName]]} />
        </section>
        <section className="v2-detail__box">
          <h2 className="v2-detail__box-title"><T>Informations</T></h2>
          <Link href={`/manager/${view.id}/history`}><T>Historique des versions</T></Link>
          <Lines rows={[['Référence', view.slug || null], ['Identifiant', view.stableId || null], ['Créé', view.created]]} />
        </section>
      </aside>
    </div>
  </div>
}
