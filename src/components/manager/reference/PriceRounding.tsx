'use client'

import { useRouter } from 'next/navigation'
import { useId, useRef, useState, type FormEvent } from 'react'

import { formatMoney } from '../../../domain/money'
import { maxIncrementFor } from '../../../domain/pricing-bounds-v2'
import { Content } from '../i18n/Content'
import { T } from '../i18n/T'
import { useTs } from '../i18n/useTs'
import { readTypedRoundingStep, type RoundingStepFailure } from '../typed-decimal'
import { useManagerLanguage } from '../useManagerLanguage'
import { Button } from '../v2/Button'
import { Choice, ChoiceGroup } from '../v2/Choice'
import { MoneyField } from '../v2/Field'
import { Alert } from '../v2/Feedback'
import { Icon } from '../v2/Icon'
import { Ltr } from '../v2/Ltr'
import { AsideItem, MoneyValue, When } from './ReferenceParts'
import { RoundingReviewDialog, RuleText } from './RoundingReviewDialog'
import {
  CURRENCY_PRICE_TITLES, exampleStep, incrementIn, NO_STEP_EXAMPLE_MINOR, quickSteps, ROUNDING_FORM_ERRORS, roundingExample, STEP_ERRORS, typedStepOf,
  type RoundingView,
} from './reference-view'

// « Arrondi des prix » (owner only, separate from the store settings): the step of the selling currency, typed as an
// amount of it (`readTypedRoundingStep`; whole minor units), with an example computed by the engine's own rounding; then
// the review dialog and the one reference sequence. Amounts are shown by `formatMoney`, without « ,00 » on a whole step.
// Under V2 (`writable` false) the rule is read only.

type Mode = 'none' | 'step'

export function PriceRounding({ view, writable }: { view: RoundingView; writable: boolean }) {
  const router = useRouter()
  const ts = useTs()
  const language = useManagerLanguage()
  const id = useId()
  const { currency } = view
  const current = incrementIn(view.current?.increments, currency)
  const [mode, setMode] = useState<Mode>(current > 1 ? 'step' : 'none')
  const [text, setText] = useState(() => (current > 1 ? typedStepOf(current, currency, language) : ''))
  const [stepReason, setStepReason] = useState<RoundingStepFailure | null>(null)
  const [formError, setFormError] = useState<string | undefined>(undefined)
  const [review, setReview] = useState<number | null>(null)
  const [notice, setNotice] = useState<number | null>(null)
  const stepRef = useRef<HTMLInputElement>(null)

  const typed = mode === 'step' ? readTypedRoundingStep(text, currency, language) : null
  const proposed = mode === 'none' ? 1 : typed?.ok ? typed.minorUnits : null
  const money = (minor: number) => formatMoney({ amountMinor: minor, currency }, language)
  const stepError = stepReason === null ? undefined : ts(STEP_ERRORS[stepReason], [money(1), money(Number(maxIncrementFor(currency)))])
  const example = proposed !== null && proposed > 1 ? roundingExample(currency, proposed) : null
  const hundred = exampleStep(currency)

  function choose(next: Mode) {
    setMode(next)
    setStepReason(null)
    setFormError(undefined)
  }

  function pick(step: number) {
    choose('step')
    setText(typedStepOf(step, currency, language))
  }

  function reset() {
    choose(current > 1 ? 'step' : 'none')
    setText(current > 1 ? typedStepOf(current, currency, language) : '')
  }

  function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFormError(undefined)
    if (typed && !typed.ok) {
      setStepReason(typed.reason)
      stepRef.current?.focus()
      return
    }
    if (proposed === null) return
    if (proposed === current) {
      setFormError(ROUNDING_FORM_ERRORS.unchanged)
      return
    }
    setNotice(null)
    setReview(proposed)
  }

  function saved(increment: number) {
    setReview(null)
    setNotice(increment)
    router.refresh()
  }

  return <div className="v2-ref v2-ref--rounding">
    <header className="v2-ref__head">
      <div className="v2-ref__titles">
        <h1 className="v2-ref__title"><T>Arrondi des prix</T></h1>
        <p className="v2-ref__lead"><T>Choisissez comment arrondir le prix TTC calculé. La règle vaut pour les prochains calculs ; un prix déjà en vente ne change pas.</T></p>
      </div>
    </header>
    <div className="v2-ref__status" role="status">{notice !== null && <Alert tone="success" live="off"
      title={notice === 1 ? ts('Arrondi enregistré : aucun palier') : ts('Arrondi enregistré : multiple de {0}', [money(notice)])}>
      <T m="Aucun prix en vente n’a changé. Les prix approuvés en {0} sont à revoir dans Prix." v0={<Ltr>{currency}</Ltr>} />
    </Alert>}</div>
    {!writable && <Alert tone="info" live="off" title="Modifications indisponibles">
      <T>La règle d’arrondi s’affiche en lecture seule : elle ne peut pas être modifiée pour le moment.</T>
    </Alert>}
    <div className="v2-ref__layout">
      <div className="v2-ref__main">
        <form className="v2-panel v2-ref__rounding" onSubmit={check} noValidate aria-labelledby={`${id}-title`}>
          <div className="v2-ref__rounding-head">
            <h2 id={`${id}-title`} className="v2-ref__panel-title"><T>{CURRENCY_PRICE_TITLES[currency]}</T></h2>
            <span className="v2-ref__code"><Ltr>{currency}</Ltr></span>
          </div>
          <p className="v2-ref__text"><T m="Votre boutique vend en {0}. Le Manager calcule d’abord le prix exact, puis applique cette règle une seule fois, à la fin." v0={<Ltr>{currency}</Ltr>} /></p>
          {writable
            ? <>
              <ChoiceGroup legend="Règle d’arrondi" className="v2-ref__modes">
                <Choice name={`${id}-mode`} value="none" checked={mode === 'none'} onChange={() => choose('none')} title="Pas de palier"
                  description={ts('Le prix est arrondi au centime près : {0} reste {1}.', [money(NO_STEP_EXAMPLE_MINOR), money(NO_STEP_EXAMPLE_MINOR)])} />
                <Choice name={`${id}-mode`} value="step" checked={mode === 'step'} onChange={() => choose('step')} title="Arrondir le prix TTC au multiple de…"
                  description={ts('Pour des prix ronds en vitrine, par exemple au multiple de {0}.', [money(hundred)])} />
              </ChoiceGroup>
              {mode === 'step' && <div className="v2-ref__step-row">
                <MoneyField ref={stepRef} id={`${id}-step`} name="step" label="Multiple de" currency={currency} value={text} error={stepError}
                  help={ts('Un montant positif en {0}, au centime près.', [currency])}
                  onChange={(event) => { setText(event.currentTarget.value); setStepReason(null); setFormError(undefined) }} />
                <div className="v2-ref__picks" role="group" aria-labelledby={`${id}-picks`}>
                  <span id={`${id}-picks`} className="v2-ref__picks-label"><T>Courants :</T></span>
                  {quickSteps(currency).map((step) => <button key={step} type="button" className="v2-button v2-button--secondary v2-ref__pick" aria-pressed={proposed === step} onClick={() => pick(step)}>
                    <MoneyValue minor={step} currency={currency} />
                  </button>)}
                </div>
              </div>}
              <section className="v2-ref__example" aria-labelledby={`${id}-example`}>
                <h3 id={`${id}-example`} className="v2-ref__example-title"><T>Exemple avec cette règle</T></h3>
                {proposed === null
                  ? <p className="v2-ref__text"><T>L’exemple réapparaît dès que le palier est valide.</T></p>
                  : example === null
                    ? <>
                      <p className="v2-ref__example-figures" aria-hidden="true"><span className="v2-ref__example-before"><MoneyValue minor={NO_STEP_EXAMPLE_MINOR} currency={currency} /></span><Icon name="caret-right" size={20} /><span className="v2-ref__example-after"><MoneyValue minor={NO_STEP_EXAMPLE_MINOR} currency={currency} /></span></p>
                      {/* The arrow is an image; a screen reader hears the figures in words. */}
                      <p className="v2-sr-only"><T m={"{0} devient {1}"} v0={<MoneyValue minor={NO_STEP_EXAMPLE_MINOR} currency={currency} />} v1={<MoneyValue minor={NO_STEP_EXAMPLE_MINOR} currency={currency} />} /></p>
                      <p className="v2-ref__text"><T>Sans palier, le prix TTC exact est seulement arrondi au centime près : il garde ses centimes.</T></p>
                    </>
                    : <>
                      <p className="v2-ref__example-figures" aria-hidden="true"><span className="v2-ref__example-before"><MoneyValue minor={example.before} currency={currency} /></span><Icon name="caret-right" size={20} /><span className="v2-ref__example-after"><MoneyValue minor={example.after} currency={currency} /></span></p>
                      <p className="v2-sr-only"><T m={"{0} devient {1}"} v0={<MoneyValue minor={example.before} currency={currency} />} v1={<MoneyValue minor={example.after} currency={currency} />} /></p>
                      <p className="v2-ref__text">{example.halfway
                        ? <T m="Le prix TTC exact est arrondi au multiple de {0} le plus proche ; à mi-chemin, vers le haut ({1} devient {2}). Le hors taxe est ensuite recalculé à partir de ce prix arrondi : {3} avec une taxe fictive de 19 %, choisie pour l’exemple."
                          v0={<MoneyValue minor={proposed} currency={currency} />} v1={<MoneyValue minor={example.halfway.before} currency={currency} />} v2={<MoneyValue minor={example.halfway.after} currency={currency} />} v3={<MoneyValue minor={example.net} currency={currency} />} />
                        : <T m="Le prix TTC exact est arrondi au multiple de {0} le plus proche. Le hors taxe est ensuite recalculé à partir de ce prix arrondi : {1} avec une taxe fictive de 19 %, choisie pour l’exemple."
                          v0={<MoneyValue minor={proposed} currency={currency} />} v1={<MoneyValue minor={example.net} currency={currency} />} />}</p>
                    </>}
              </section>
              {formError && <p className="v2-field__help v2-ref__form-error" role="alert"><Icon name="warning-circle" size={14} /><T>{formError}</T></p>}
              <div className="v2-ref__actions">
                <Button onClick={reset}><T>Annuler</T></Button>
                <Button type="submit" variant="primary" icon="check"><T>Vérifier et enregistrer</T></Button>
              </div>
            </>
            : <p className="v2-ref__rule"><RuleText increment={current} currency={currency} /></p>}
        </form>
      </div>
      <aside className="v2-ref__aside">
        <section className="v2-panel v2-ref__panel" aria-labelledby={`${id}-rule`}>
          <h2 id={`${id}-rule`} className="v2-ref__panel-title"><T>Règle en vigueur</T></h2>
          {view.current === null
            ? <>
              <p className="v2-ref__rule"><T>Aucune règle enregistrée</T></p>
              <p className="v2-ref__text"><T m="Les prix gardent leurs centimes : {0} reste {1}. Choisir un palier est facultatif." v0={<MoneyValue minor={NO_STEP_EXAMPLE_MINOR} currency={currency} />} v1={<MoneyValue minor={NO_STEP_EXAMPLE_MINOR} currency={currency} />} /></p>
            </>
            : <>
              <p className="v2-ref__rule"><RuleText increment={current} currency={currency} /></p>
              <p className="v2-ref__meta"><T m="Depuis le {0} · {1}" v0={<When iso={view.current.createdAt} />} v1={<Content>{view.current.createdBy}</Content>} /></p>
            </>}
          {view.history.length > 0 && <details className="v2-ref__history">
            <summary className="v2-ref__history-summary"><Icon name="caret-right" size={16} className="v2-ref__history-caret" />{view.history.length === 1
              ? <T>Historique (1 changement)</T>
              : <T m="Historique ({0} changements)" v0={<Ltr>{String(view.history.length)}</Ltr>} />}</summary>
            <ol className="v2-ref__history-list">
              {view.history.map((revision) => <li key={revision.id} className="v2-ref__history-item">
                <p className="v2-ref__history-label">{revision.current
                  ? <T m="Révision {0} · en vigueur" v0={<Ltr>{String(revision.revision)}</Ltr>} />
                  : <T m="Révision {0}" v0={<Ltr>{String(revision.revision)}</Ltr>} />}</p>
                <p className="v2-ref__history-rule"><RuleText increment={revision.increment} currency={currency} /></p>
                <p className="v2-ref__meta"><When iso={revision.createdAt} /> · <Content>{revision.createdBy}</Content></p>
              </li>)}
            </ol>
          </details>}
        </section>
        <section className="v2-panel v2-ref__panel" aria-labelledby={`${id}-notes`}>
          <h2 id={`${id}-notes`} className="v2-ref__panel-title"><T>Bon à savoir</T></h2>
          <ul className="v2-ref__aside-list">
            <AsideItem icon="lock-simple"><T>Seul le propriétaire peut changer cette règle, avec son mot de passe.</T></AsideItem>
            <AsideItem icon="gear"><T>Ces règles sont séparées des paramètres de la boutique.</T></AsideItem>
            <AsideItem icon="warning"><T>Changer la règle rend périmées les approbations qui ne sont pas encore actives. Les prix en vente ne changent pas.</T></AsideItem>
          </ul>
        </section>
      </aside>
    </div>
    {review !== null && <RoundingReviewDialog view={view} increment={review} onClose={() => setReview(null)} onSaved={saved} />}
  </div>
}
