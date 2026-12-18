'use client'

import type { ReactNode } from 'react'

import type { CurrencyCode } from '@/domain/currency'
import { formatMoney } from '@/domain/money'

import { activeMinorOf, editorSteps, orderedErrorFields, pricingMethodLabel, type CalculatedPrice, type FieldErrors, type ProductValues } from './product-editor-model'
import { Button, buttonClassName } from './v2/Button'
import { Alert, Check, type CheckState } from './v2/Feedback'
import { Ltr } from './v2/Ltr'
import { Content } from './i18n/Content'
import { T } from './i18n/T'
import { useTs } from './i18n/useTs'

export type ReadinessItem = { label: string; state: CheckState; meta?: string }

/** The five items of the publication checklist, from the same field errors that block a save. */
export function readinessItems(errors: FieldErrors): ReadinessItem[] {
  const item = (label: string, stepIndex: number, fields: (keyof FieldErrors)[]): ReadinessItem => fields.some((field) => errors[field])
    ? { label, state: 'missing', meta: `Étape ${editorSteps[stepIndex].label}` }
    : { label, state: 'done' }
  return [
    item('Photo principale et descriptions FR · AR', 0, ['photo', 'altFr', 'altAr']),
    item('Nom en français et en arabe', 1, ['nameFr', 'nameAr']),
    item('Description en français et en arabe', 1, ['descriptionFr', 'descriptionAr']),
    item('Collection et scène', 1, ['collection', 'scene']),
    item('Prix de vente', 2, ['price', 'customPrice', 'customPriceReason']),
  ]
}

function RecapRow({ label, stepIndex, onEdit, children }: { label: string; stepIndex: number; onEdit: (index: number) => void; children: ReactNode }) {
  const ts = useTs()
  return <div className="v2-editor__recap-row">
    <dt><T>{label}</T></dt>
    <dd>{children}</dd>
    <dd><Button variant="ghost" aria-label={ts('Modifier : {0}', [ts(label)])} onClick={() => onEdit(stepIndex)}><T>Modifier</T></Button></dd>
  </div>
}

type Props = {
  currency: CurrencyCode
  headingId: string
  values: ProductValues
  collectionName?: string
  sceneName?: string
  photoLabel: string
  /** The saved product's id: its private preview exists only once it is saved. */
  savedId?: number
  dirty: boolean
  errors: FieldErrors
  /** A published product must stay complete; a draft may be saved with fields missing. */
  strict: boolean
  onEdit: (index: number) => void
  /** The activated calculated price the latest version carries. */
  calculated?: CalculatedPrice | null
}

// The editor's last step. Publication stays on the product's review page, so this step
// checks what will be saved and offers no publish action.
export function ProductReviewStep({ currency, headingId, values, collectionName, sceneName, photoLabel, savedId, dirty, errors, strict, onEdit, calculated = null }: Props) {
  const minor = activeMinorOf(values, calculated)
  const price = (locale: 'fr' | 'ar') => minor === null ? '—' : formatMoney({ amountMinor: minor, currency }, locale)
  const missing = orderedErrorFields(errors).length

  return <>
    {missing === 0
      ? <Alert tone="success" live="off" title="Prêt à enregistrer"><T>Tous les champs requis sont remplis, en français et en arabe. La publication se fait ensuite sur la page de révision.</T></Alert>
      : <Alert tone="warning" live="off" title={missing === 1 ? '1 champ à compléter' : `${missing} champs à compléter`}>{strict ? <T m={"Ce bijou est publié : ses modifications ne s’enregistrent qu’avec tous les champs requis."} /> : <T m={"Vous pouvez enregistrer ce brouillon ainsi. Ces champs seront requis pour publier."} />}</Alert>}

    <section className="v2-panel v2-editor__panel">
      <div className="v2-editor__panel-head v2-editor__panel-head--split">
        <div>
          <h2 id={headingId} tabIndex={-1} className="v2-editor__heading"><T>Ce que verront les visiteurs</T></h2>
          <p><T>Rendu indicatif de la fiche dans la vitrine, après publication.</T></p>
        </div>
        {savedId && missing === 0 && <div className="v2-editor__preview-links">
          <a className={buttonClassName('secondary')} href={`/fr/preview/${savedId}`}><T>Aperçu privé FR</T></a>
          <a className={buttonClassName('secondary')} href={`/ar/preview/${savedId}`}><T>Aperçu privé AR</T></a>
        </div>}
      </div>
      {savedId && missing === 0 && dirty && <p className="v2-editor__panel-note"><T>L’aperçu privé montre la dernière version enregistrée, sans vos modifications en cours.</T></p>}
      {!savedId && <p className="v2-editor__panel-note"><T>L’aperçu privé sera disponible après l’enregistrement.</T></p>}
      {savedId && missing > 0 && <p className="v2-editor__panel-note"><T>L’aperçu privé sera disponible quand tous les champs seront remplis.</T></p>}
      <div className="v2-editor__columns">
        <article className="v2-editor__recap-card" dir="ltr">
          <p className="v2-editor__recap-tag" dir="auto"><T>Vitrine en français</T></p>
          <h3>{values.nameFr ? <Content>{values.nameFr}</Content> : '—'}</h3>
          <p className="v2-editor__recap-price"><T>{price('fr')}</T></p>
          <p className="v2-editor__recap-text">{values.descriptionFr ? <Content>{values.descriptionFr}</Content> : '—'}</p>
        </article>
        <article className="v2-editor__recap-card v2-editor__recap-card--ar" dir="rtl">
          <p className="v2-editor__recap-tag" dir="auto"><T>Vitrine en arabe · de droite à gauche</T></p>
          <h3>{values.nameAr ? <Content>{values.nameAr}</Content> : '—'}</h3>
          <p className="v2-editor__recap-price"><T>{price('ar')}</T></p>
          <p className="v2-editor__recap-text">{values.descriptionAr ? <Content>{values.descriptionAr}</Content> : '—'}</p>
        </article>
      </div>
    </section>

    <section className="v2-panel v2-editor__panel">
      <div className="v2-editor__panel-head">
        <h2 className="v2-editor__heading"><T>Récapitulatif</T></h2>
      </div>
      <dl className="v2-editor__recap">
        <RecapRow label="Photos" stepIndex={0} onEdit={onEdit}><T>{photoLabel}</T></RecapRow>
        <RecapRow label="Collection et scène" stepIndex={1} onEdit={onEdit}>{[collectionName, sceneName].filter(Boolean).join(' · ') || '—'}</RecapRow>
        <RecapRow label="Référence" stepIndex={1} onEdit={onEdit}>{values.slug ? <Ltr>{values.slug}</Ltr> : '—'}</RecapRow>
        <RecapRow label="Prix de vente" stepIndex={2} onEdit={onEdit}>{minor === null ? '—' : <>{price('fr')} · <T>{pricingMethodLabel(values.pricingMethod)}</T> · {currency}</>}</RecapRow>
      </dl>
    </section>

    <section className="v2-panel v2-editor__panel">
      <div className="v2-editor__panel-head">
        <h2 className="v2-editor__heading"><T>Pour publier</T></h2>
      </div>
      <ul className="v2-editor__checks">
        {readinessItems(errors).map((item) => <Check key={item.label} as="li" state={item.state} label={item.label} meta={item.meta} />)}
      </ul>
    </section>

    <p className="v2-editor__notice"><T>Produit fictif · aperçu privé sans modification de la vitrine avant publication.</T></p>
  </>
}
