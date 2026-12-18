import Link from 'next/link'
import type { ReactNode } from 'react'

import type { RegistryCurrency } from '../../../domain/currency-registry'
import { formatMoney } from '../../../domain/money'
import { formatAmountPerGram, formatExchangeRate } from '../../../domain/pricing-text'
import { Content } from '../i18n/Content'
import { T } from '../i18n/T'
import type { ManagerLanguage } from '../language'
import { NO_STEP_EXAMPLE_MINOR } from '../reference/reference-view'
import { Icon } from '../v2/Icon'
import { Ltr } from '../v2/Ltr'
import type { FirstUseKarat, FirstUseRate, FirstUseStatus, FirstUseView, QuoteStep, RateStep, RoundingStep } from './first-use'

// The first-use list on « Prix ». It shows the view `firstUseOf` computed on the server; every amount goes through the
// shared formatters in the interface's language (`formatAmountPerGram`, `formatExchangeRate`, `formatMoney`) and is
// isolated (Ltr). Server-safe: no hook, no state.
// The step marks are drawn in CSS (manager-v2-prices.css); each step's state is also said in words to screen readers.

const GOLD_RATES = '/manager/gold-rates'
const EXCHANGE_RATES = '/manager/exchange-rates'
const PRICE_ROUNDING = '/manager/price-rounding'

/** done: a check; todo: an empty ring (a required step); optional: a dash (optional, or not needed). */
type Mark = 'done' | 'todo' | 'optional'

function Step({ mark, title, status, href, action, children }: { mark: Mark; title: ReactNode; status: ReactNode; href: string; action: ReactNode; children: ReactNode }) {
  return <li className="v2-prices-step" data-state={mark}>
    <span className="v2-prices-step__mark" aria-hidden="true">{mark === 'done' ? <Icon name="check" size={14} /> : null}</span>
    <div className="v2-prices-step__body">
      <h3 className="v2-prices-step__title">{title}<span className="v2-sr-only"> · {status}</span></h3>
      <p className="v2-prices-step__text">{children}</p>
      <Link className="v2-prices-link" href={href}>{action}</Link>
    </div>
  </li>
}

/** « 100,0000 € par gramme (EUR) et 15 200,0000 DZD par gramme (DZD) »; the code only when the currencies differ. */
function KaratQuotes({ karat, codes, language }: { karat: FirstUseKarat; codes: boolean; language: ManagerLanguage }) {
  const items = karat.quotes.map((quote) => {
    const amount = <Ltr className="v2-prices-num">{formatAmountPerGram(quote.amountPerGram, quote.currency, language)}</Ltr>
    return codes ? <T m={"{0} par gramme ({1})"} v0={amount} v1={quote.currency} /> : <T m={"{0} par gramme"} v0={amount} />
  })
  return <T m={"Or {0} carats : {1}."} v0={karat.karat} v1={items.reduceRight((rest, item) => <T m={"{0} et {1}"} v0={item} v1={rest} />)} />
}

function QuoteStepView({ step, language }: { step: QuoteStep; language: ManagerLanguage }) {
  if (step.state === 'missing') {
    return <Step mark="todo" title={<T>1 · Un cours de l’or</T>} status={<T>À faire</T>} href={GOLD_RATES} action={<T>Ajouter un cours</T>}>
      <T>Le prix d’un gramme d’or, pour chaque titre que vous vendez, dans la monnaie où vous le recevez.</T>
    </Step>
  }
  return <Step mark="done" title={<T>1 · Un cours de l’or</T>} status={<T>Fait</T>} href={GOLD_RATES} action={<T>Voir les cours de l’or</T>}>
    {step.karats.map((karat, index) => <span key={karat.karat}>{index > 0 ? ' ' : null}<KaratQuotes karat={karat} codes={step.codes} language={language} /></span>)}
  </Step>
}

function RateLine({ rate, language }: { rate: FirstUseRate; language: ManagerLanguage }) {
  return <T m={"Source {0} : {1}."} v0={<Content>{rate.source}</Content>} v1={<Ltr className="v2-prices-num">{formatExchangeRate(rate.rate, rate.base, rate.quote, language)}</Ltr>} />
}

function RateStepView({ step, currency, language }: { step: RateStep; currency: RegistryCurrency; language: ManagerLanguage }) {
  const title = <T>2 · Une source de taux et son taux</T>
  switch (step.state) {
    case 'not_yet': return <Step mark="optional" title={title} status={<T>Pas nécessaire</T>} href={EXCHANGE_RATES} action={<T>Ajouter une source</T>}>
      <T m={"Seulement si un cours est dans une autre monnaie que le {0}."} v0={currency} />
    </Step>
    case 'not_needed': return <Step mark="optional" title={title} status={<T>Pas nécessaire</T>} href={EXCHANGE_RATES} action={<T>Voir les taux de change</T>}>
      <T m={"Pas nécessaire : tous vos cours sont en {0}, la monnaie de vente."} v0={currency} />
    </Step>
    case 'missing': return <Step mark="todo" title={title} status={<T>À faire</T>} href={EXCHANGE_RATES} action={<T>Ajouter une source de taux</T>}>
      <T m={"Votre cours est en {0} et la boutique vend en {1} : ajoutez une source, puis le taux « {2} ». Inutile si l’or est saisi en {3}."}
        v0={step.currency} v1={currency} v2={<Ltr>{`1 ${step.currency} = … ${currency}`}</Ltr>} v3={currency} />
    </Step>
    case 'done': return <Step mark="done" title={title} status={<T>Fait</T>} href={EXCHANGE_RATES} action={<T>Voir les taux de change</T>}>
      {step.rates.map((rate, index) => <span key={index}>{index > 0 ? ' ' : null}<RateLine rate={rate} language={language} /></span>)}
    </Step>
  }
}

function RoundingStepView({ step, currency, language, first }: { step: RoundingStep; currency: RegistryCurrency; language: ManagerLanguage; first: boolean }) {
  const title = <T>3 · Arrondi des prix · facultatif</T>
  if (step.state === 'done') {
    return <Step mark="done" title={title} status={<T>Fait</T>} href={PRICE_ROUNDING} action={<T>Voir l’arrondi</T>}>
      <T m={"Multiple de {0}"} v0={<Ltr className="v2-prices-num">{formatMoney({ amountMinor: step.increment, currency }, language)}</Ltr>} />.
    </Step>
  }
  // The first visit shows the short text; once a quote exists, the example and the choice are added.
  return <Step mark="optional" title={title} status={<T>Facultatif</T>} href={PRICE_ROUNDING} action={<T>Choisir un arrondi</T>}>
    {first
      ? <T>Aucun palier : les prix gardent leurs centimes.</T>
      : <T m={"Aucun palier : les prix gardent leurs centimes (par exemple {0}). Vous pouvez arrondir au multiple de votre choix."}
        v0={<Ltr className="v2-prices-num">{formatMoney({ amountMinor: NO_STEP_EXAMPLE_MINOR, currency }, language)}</Ltr>} />}
  </Step>
}

function StatusLine({ status }: { status: FirstUseStatus }) {
  switch (status.kind) {
    case 'start': return <p className="v2-prices-setup__status"><T m={"{0} sur {1} requis pour commencer"} v0={status.done} v1={status.required} /></p>
    case 'progress': return <p className="v2-prices-setup__status"><T m={"{0} sur {1} requis · l’arrondi est facultatif"} v0={status.done} v1={status.required} /></p>
    case 'ready': return <p className="v2-prices-setup__status" data-ready=""><T>Prêt · l’arrondi est facultatif</T></p>
  }
}

/**
 * The checklist (including « Or saisi en DZD seulement » and « Rien n'est prêt »), or the compact line once the quote,
 * the rate source and the rounding are all in place (« Tout est prêt »). It never hides itself: nothing is stored.
 */
export function FirstUseList({ view, language }: { view: FirstUseView; language: ManagerLanguage }) {
  if (view.layout === 'compact') {
    return <section className="v2-prices-ready" aria-labelledby="prices-ready-title" data-testid="first-use">
      <span className="v2-prices-step__mark" data-state="done" aria-hidden="true"><Icon name="check" size={14} /></span>
      <div className="v2-prices-ready__text">
        <h2 className="v2-prices-ready__title" id="prices-ready-title"><T>Prêt pour les prix calculés</T></h2>
        <p><T>Cours de l’or, source de taux et arrondi sont en place.</T></p>
      </div>
      <ul className="v2-prices-ready__links">
        <li><Link className="v2-prices-link" href={GOLD_RATES}><T>Cours de l’or</T></Link></li>
        <li><Link className="v2-prices-link" href={EXCHANGE_RATES}><T>Taux de change</T></Link></li>
        <li><Link className="v2-prices-link" href={PRICE_ROUNDING}><T>Arrondi des prix</T></Link></li>
      </ul>
    </section>
  }
  return <section className="v2-prices-setup" aria-labelledby="prices-setup-title" data-testid="first-use">
    <div className="v2-prices-setup__head">
      <div className="v2-prices-setup__titles">
        <h2 className="v2-prices-setup__title" id="prices-setup-title"><T>Préparer les prix calculés</T></h2>
        <p className="v2-prices-setup__lead"><T>Trois réglages, une seule fois. Ensuite, chaque bijou se calcule en quelques clics.</T></p>
      </div>
      <StatusLine status={view.status} />
    </div>
    <ol className="v2-prices-setup__steps">
      <QuoteStepView step={view.quote} language={language} />
      <RateStepView step={view.rate} currency={view.currency} language={language} />
      <RoundingStepView step={view.rounding} currency={view.currency} language={language} first={view.quote.state === 'missing'} />
    </ol>
    <p className="v2-prices-setup__note"><T>Cette liste se met à jour seule à partir de vos cours, taux et arrondi. Rien de nouveau n’est enregistré.</T></p>
  </section>
}
