'use client'

import type { ReactNode } from 'react'

import { parseSignedRationalText } from '@/domain/calculated-price-draft-v2'
import type { RegistryCurrency } from '@/domain/currency-registry'
import { add, rational, type Rational } from '@/domain/exact-rational'
import { formatDecimalText } from '../calculated-price-draft-view'
import { T } from '../i18n/T'
import { Ltr } from '../v2/Ltr'
import { ExactMoney, Money, PerGram, Rate, SignedExact } from './Amounts'
import type { BreakdownFacts } from './breakdown-facts'

// The breakdown of an engine v2 calculation, from a saved draft's evidence or from the editor's live preview alike, in
// the order of the calculation: the gold (converted with taux n°, when it is), the making cost, the charges,
// the margin or multiplier, the net before rounding, the tax, the gross before rounding, then the store's rounding
// step. Each line is an exact term of the evidence or the exact difference of two (the engine rounds once, at the end);
// a term that does not fall on the currency's minor units is shown « ≈ ». Each amount is in the interface's format.

function exact(text: string): Rational | null {
  return parseSignedRationalText(text)
}

function minus(a: Rational, b: Rational): Rational {
  return add(a, rational(-b.numerator, b.denominator))
}

function Exact({ text, currency }: { text: string; currency: RegistryCurrency }) {
  const value = exact(text)
  return value ? <ExactMoney value={value} currency={currency} /> : <Ltr>{text}</Ltr>
}

function Difference({ from, to, currency }: { from: string; to: string; currency: RegistryCurrency }) {
  const a = exact(to)
  const b = exact(from)
  return a && b ? <SignedExact value={minus(a, b)} currency={currency} /> : <T>illisible</T>
}

function Signed({ text, currency }: { text: string; currency: RegistryCurrency }) {
  const value = exact(text)
  return value ? <SignedExact value={value} currency={currency} /> : <Ltr>{text}</Ltr>
}

function Line({ label, detail, children }: { label: ReactNode; detail?: ReactNode; children: ReactNode }) {
  return <div className="v2-calc__fact">
    <dt><span className="v2-calc__fact-label">{label}</span>{detail && <span className="v2-calc__formula">{detail}</span>}</dt>
    <dd>{children}</dd>
  </div>
}

export function DraftBreakdown({ currency, inputs, quote, rate, increment, evidence, testId }: BreakdownFacts & { readonly testId?: string }) {
  const { method, tax, making } = inputs
  const charges = inputs.charges.length
  const rateText = <Ltr>{formatDecimalText(tax.ratePercent)}</Ltr>
  const weight = <Ltr>{formatDecimalText(inputs.netWeightGrams)}</Ltr>
  const perGram = <PerGram amount={quote.amountPerGram} currency={quote.currency} />
  return <dl className="v2-calc__facts" data-testid={testId}>
    <Line label={<T>Valeur de l’or</T>} detail={rate
      ? <T m={"{0} g × {1} par gramme, converti à {2} (taux n° {3})"} v0={weight} v1={perGram} v2={<Rate rate={rate.rate} base={rate.base} quote={rate.quote} />} v3={rate.id} />
      : <T m={"{0} g × {1} par gramme"} v0={weight} v1={perGram} />}>
      <Exact text={evidence.goldValue} currency={currency} />
    </Line>
    <Line label={<T>Façon</T>} detail={making.kind === 'fixed' ? <T>Montant fixe</T> : <T m={"{0} par gramme net"} v0={<PerGram amount={making.amountPerGram} currency={currency} />} />}>
      <Exact text={evidence.makingCost} currency={currency} />
    </Line>
    {charges > 0 && <Line label={<T>Frais détaillés</T>} detail={<T m={"{0} frais"} v0={charges} />}>
      <Exact text={evidence.chargesTotal} currency={currency} />
    </Line>}
    <Line label={method.kind === 'cost_plus' ? <T>Marge</T> : <T>Multiplicateur sur l’or</T>}
      detail={method.kind === 'cost_plus' ? <T m={"Coût + {0} %"} v0={<Ltr>{formatDecimalText(method.markupPercent)}</Ltr>} /> : <T m={"Or × {0}, plus façon et frais"} v0={<Ltr>{formatDecimalText(method.multiplier)}</Ltr>} />}>
      <Difference from={evidence.valuationBasis} to={evidence.formulaOutput} currency={currency} />
    </Line>
    {tax.mode === 'exclusive' ? <>
      <Line label={<T>Hors taxe avant arrondi</T>}><Exact text={evidence.exactNet} currency={currency} /></Line>
      <Line label={<T>Taxe</T>} detail={<T m={"{0} %, ajoutée au hors taxe · aperçu, non validée"} v0={rateText} />}><Difference from={evidence.exactNet} to={evidence.exactGross} currency={currency} /></Line>
      <Line label={<T>TTC avant arrondi</T>}><Exact text={evidence.exactGross} currency={currency} /></Line>
    </> : <>
      <Line label={<T>TTC avant arrondi</T>} detail={<T>Taxe comprise dans le prix</T>}><Exact text={evidence.exactGross} currency={currency} /></Line>
      <Line label={<T>dont taxe</T>} detail={<T m={"{0} %, comprise dans le prix · aperçu, non validée"} v0={rateText} />}><Difference from={evidence.exactNet} to={evidence.exactGross} currency={currency} /></Line>
    </>}
    <Line label={<T>Arrondi de la boutique</T>} detail={<T m={"Au multiple de {0} le plus proche"} v0={<Money minor={increment} currency={currency} />} />}>
      <Signed text={evidence.incrementAdjustment} currency={currency} />
    </Line>
  </dl>
}
