'use client'

import type { RegistryCurrency } from '../../../domain/currency-registry'
import { formatAmountPerGram } from '../../../domain/pricing-text'
import { T } from '../i18n/T'
import { useManagerLanguage } from '../useManagerLanguage'
import { Ltr } from '../v2/Ltr'

// A gold price per gram: `formatAmountPerGram` in the interface's language, isolated so
// it never reorders inside the line around it. French « 100,0000 € » reads left to right (Ltr); the Arabic
// « 100.0000 يورو » keeps its own direction (<bdi>), as AffectedList shows its amounts.

export function PerGramAmount({ amount, currency }: { amount: string; currency: RegistryCurrency }) {
  const language = useManagerLanguage()
  const text = formatAmountPerGram(amount, currency, language)
  return language === 'ar' ? <bdi className="v2-num">{text}</bdi> : <Ltr className="v2-num">{text}</Ltr>
}

/** « 100,0000 € par gramme ». */
export function PerGram({ amount, currency }: { amount: string; currency: RegistryCurrency }) {
  return <T m="{0} par gramme" v0={<PerGramAmount amount={amount} currency={currency} />} />
}
