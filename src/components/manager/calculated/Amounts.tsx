'use client'

import type { RegistryCurrency } from '@/domain/currency-registry'
import { compare, rational, type Rational } from '@/domain/exact-rational'
import type { SellingFacts } from '../calculated-price-approval-contract'
import { T } from '../i18n/T'
import { useManagerLanguage } from '../useManagerLanguage'
import { Ltr } from '../v2/Ltr'
import { exactMoneyText, moneyText, perGramText, rateText, type MinorAmount } from './money-text'

// The amounts of the calculated-price page in the interface's language, through the shared formatters (money-text.ts):
// each one isolated, so a number never reorders inside an Arabic line (`Ltr`). Usable from the server-rendered readiness
// section too.

export function Money({ minor, currency }: { minor: MinorAmount; currency: RegistryCurrency }) {
  const language = useManagerLanguage()
  return <Ltr className="v2-num">{moneyText(minor, currency, language)}</Ltr>
}

export function ExactMoney({ value, currency }: { value: Rational; currency: RegistryCurrency }) {
  const language = useManagerLanguage()
  return <Ltr className="v2-num">{exactMoneyText(value, currency, language).text}</Ltr>
}

/** A signed exact term (« + 6 200 DZD », « − 12 DZD », « 0 DZD »), for the steps of the breakdown. */
export function SignedExact({ value, currency }: { value: Rational; currency: RegistryCurrency }) {
  const language = useManagerLanguage()
  const sign = compare(value, rational(0n))
  const magnitude: Rational = sign < 0 ? { numerator: -value.numerator, denominator: value.denominator } : value
  const { text, exact } = exactMoneyText(magnitude, currency, language)
  const core = exact ? text : text.replace(/^≈ /, '')
  return <Ltr className="v2-num">{`${exact ? '' : '≈ '}${sign > 0 ? '+ ' : sign < 0 ? '− ' : ''}${core}`}</Ltr>
}

export function PerGram({ amount, currency }: { amount: string; currency: RegistryCurrency }) {
  const language = useManagerLanguage()
  return <Ltr className="v2-num">{perGramText(amount, currency, language)}</Ltr>
}

export function Rate({ rate, base, quote }: { rate: string; base: RegistryCurrency; quote: RegistryCurrency }) {
  const language = useManagerLanguage()
  return <Ltr className="v2-num">{rateText(rate, base, quote, language)}</Ltr>
}

/**
 * The price on sale from the main row's facts, read as the approval service reads them (`sellingFactsText`, whose
 * statement wording stays unchanged), shown in the interface's format. The method's words are inline in <T>, so that the
 * catalogue reads them; « {0}, {1} » and « illisible » are listed in i18n/dynamic-messages.ts.
 */
export function SellingNow({ facts }: { facts: SellingFacts | null }) {
  if (!facts) return <T>illisible</T>
  if (facts.status !== 'published') return <T>aucun : bijou non publié</T>
  const method = facts.pricingMethod ?? 'fixed'
  const minor = method === 'custom' ? facts.customPriceMinor : method === 'calculated' ? facts.calculatedPriceMinor : facts.priceMinor
  if (minor === null || !Number.isSafeInteger(minor) || minor < 0 || facts.currency === null) return <T>aucun prix de vente lisible</T>
  return <T m={"{0}, {1}"} v0={<Money minor={minor} currency={facts.currency} />} v1={<T>{method === 'custom' ? 'prix personnalisé' : method === 'calculated' ? 'prix calculé' : 'prix fixe'}</T>} />
}
