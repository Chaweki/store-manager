'use client'

import Link from 'next/link'
import type { ChangeEvent } from 'react'
import type { CurrencyCode } from '@/domain/currency'
import { formatMoney } from '@/domain/money'
import type { CalculatedPrice, ProductValues } from './product-editor-model'
import { MoneyField, TextField } from './v2/Field'
import { Choice, ChoiceGroup } from './v2/Choice'
import { Badge } from './v2/Badge'
import { T } from './i18n/T'
import { useManagerLanguage } from './useManagerLanguage'

type Props = {
  currency: CurrencyCode
  /** The saved product, or null before its first save: a calculated-price draft needs a product. */
  productId?: number | null
  headingId: string
  field: (name: keyof ProductValues) => { id: string; name: string; value: string; error?: string; onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => void }
  /** The activated calculated price the latest version sells, when its method is calculated. */
  calculated?: CalculatedPrice | null
}

export function ProductPriceStep({ headingId, field, currency, productId = null, calculated = null }: Props) {
  const method = field('pricingMethod').value
  // A calculated price exists in the store's selling currency, whichever it is; the former US-dollar
  // limit is lifted. Amounts in the interface's format.
  const language = useManagerLanguage()
  return <>
    <section className="v2-panel v2-editor__panel">
      <div className="v2-editor__panel-head">
        <h2 id={headingId} tabIndex={-1} className="v2-editor__heading"><T>Prix de vente</T></h2>
        <p><T m={"Devise de la boutique : {0}. Les prix ne sont jamais convertis."} v0={currency} /></p>
      </div>
      <ChoiceGroup legend="Méthode de prix">
        <Choice {...field('pricingMethod')} value="fixed" checked={method === 'fixed'} title="Prix fixe" description="Vous saisissez le prix de vente." />
        {/* A calculated price is never typed here. It is activated from its own page after approval; once activated, this form can keep it or switch back. */}
        {calculated
          ? <Choice {...field('pricingMethod')} id="product-pricingMethod-calculated" value="calculated" checked={method === 'calculated'} title="Prix calculé"
            description={`Prix calculé activé : ${formatMoney({ amountMinor: calculated.amountMinor, currency }, language)} (activation n° ${calculated.activationId}). Il se met à jour depuis la page Prix calculé.`} />
          : <div className="v2-choice v2-pricing-method--unavailable" aria-disabled="true">
            <span className="v2-choice__radio" aria-hidden="true" />
            <span className="v2-choice__body"><span className="v2-choice__title-row"><span className="v2-choice__title"><T>Prix calculé</T></span><Badge tone="approved"><T>Après approbation</T></Badge></span><span className="v2-choice__description"><T m={"S’active depuis la page Prix calculé, après approbation, avec votre mot de passe. Il ne se choisit pas ici."} /></span></span>
          </div>}
        <Choice {...field('pricingMethod')} id="product-pricingMethod-custom" value="custom" checked={method === 'custom'} title="Prix personnalisé" description="Vous saisissez un autre prix de vente et son motif." />
      </ChoiceGroup>
      <MoneyField {...field('price')} label={method === 'custom' ? 'Prix fixe de référence' : method === 'calculated' ? 'Prix fixe de référence (facultatif)' : 'Prix fixe · prix de vente actif'} currency={currency} placeholder="2 900,00" />
      <div hidden={method !== 'custom'}>
        <MoneyField {...field('customPrice')} label="Prix personnalisé · prix de vente actif" currency={currency} placeholder="2 900,00" />
        <TextField {...field('customPriceReason')} label="Motif du prix personnalisé" maxLength={2000} />
      </div>
      <p><T>Le prix fixe reste conservé lorsque le prix personnalisé ou le prix calculé est actif.</T></p>
      {/* After the price fields, so the keyboard goes from the method straight to the price. */}
      <p className="v2-pricing-method__calculated">{productId ? <Link href={`/manager/${productId}/calculated-price`}>{calculated ? <T m={"Voir le prix calculé et son activation"} /> : <T m={"Préparer un prix calculé (brouillon)"} />}</Link> : <T m={"Enregistrez d’abord le bijou pour préparer un prix calculé."} />}</p>
    </section>
    <p className="v2-editor__notice"><T>Produit fictif. Aucun paiement ni commande n’est envoyé.</T></p>
  </>
}
