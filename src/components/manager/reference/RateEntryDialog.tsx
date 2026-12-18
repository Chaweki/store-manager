'use client'

import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from 'react'

import { isRegistryCurrency, REGISTRY_CURRENCY_CODES, type RegistryCurrency } from '../../../domain/currency-registry'
import { Content } from '../i18n/Content'
import { T } from '../i18n/T'
import { useTs } from '../i18n/useTs'
import { AffectedList } from '../pricing/AffectedList'
import { readTypedRate } from '../typed-decimal'
import { usesDecimalComma } from '../language'
import { useManagerLanguage } from '../useManagerLanguage'
import { Button } from '../v2/Button'
import { Dialog } from '../v2/Dialog'
import { SelectField } from '../v2/Field'
import { Alert } from '../v2/Feedback'
import { Icon } from '../v2/Icon'
import { Ltr } from '../v2/Ltr'
import { FreshnessBadge, OldNew, PasswordField, ProblemAlert, RateValue, When } from './ReferenceParts'
import { chainOf, PAIR_ERRORS, PROFILE_KIND_NAMES, RATE_ERRORS, type RateChainView, type RateSourceView } from './reference-view'
import { useReferenceSubmit } from './useReferenceSubmit'

// A rate, in two steps: « Mettre à jour le taux EUR → DZD » (or « Ajouter un taux », with the pair to choose), the typed
// value read by `readTypedRate` and previewed exactly as it will be stored; then « Vérifier avant d’enregistrer »: before
// and after, what will change (AffectedList, kind `rate`), the password. A pair the source already has continues that
// chain: its active entry is the expected head. No inverse or cross rate is ever derived.

type Step = 'entry' | 'review'

export function RateEntryDialog({ source, chain, now, onClose, onSaved }: {
  source: RateSourceView
  /** The chain to update (« Mettre à jour »), or null to add a rate and choose its pair. */
  chain: RateChainView | null
  now: string
  onClose: () => void
  onSaved: (rate: string, base: RegistryCurrency, quote: RegistryCurrency) => void
}) {
  const id = useId()
  const ts = useTs()
  const language = useManagerLanguage()
  const [step, setStep] = useState<Step>('entry')
  const [base, setBase] = useState<RegistryCurrency | ''>(chain?.base ?? '')
  const [quote, setQuote] = useState<RegistryCurrency | ''>(chain?.quote ?? '')
  const [text, setText] = useState('')
  const [errors, setErrors] = useState<{ readonly base?: string; readonly quote?: string; readonly rate?: string }>({})
  const firstRef = useRef<HTMLElement>(null)
  const baseRef = useRef<HTMLSelectElement>(null)
  const quoteRef = useRef<HTMLSelectElement>(null)
  const rateRef = useRef<HTMLInputElement>(null)
  const reviewRef = useRef<HTMLDivElement>(null)
  const shownRef = useRef<Step>('entry')
  // The focus on open, the same for both steps: the dialog stays open from one step to the other.
  const initialRef: RefObject<HTMLElement | null> = chain ? rateRef : firstRef
  const write = useReferenceSubmit()

  const pair = base !== '' && quote !== '' && base !== quote ? { base, quote } : null
  const target = chain ?? (pair ? chainOf(source, pair.base, pair.quote) : null)
  const typed = readTypedRate(text, language)

  useEffect(() => {
    // Each step change moves the focus: to the review, or back to the rate.
    if (shownRef.current === step) return
    shownRef.current = step
    if (step === 'review') reviewRef.current?.focus()
    else rateRef.current?.focus()
  }, [step])

  function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const next = {
      base: base === '' ? PAIR_ERRORS.base : undefined,
      quote: quote === '' ? PAIR_ERRORS.quote : base !== '' && base === quote ? PAIR_ERRORS.same : undefined,
      rate: typed.ok ? undefined : RATE_ERRORS[typed.reason],
    }
    setErrors(next)
    if (next.base) return baseRef.current?.focus()
    if (next.quote) return quoteRef.current?.focus()
    if (next.rate) return rateRef.current?.focus()
    setStep('review')
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (write.busy || !pair || !typed.ok) return
    const saved = await write.submit('exchange-rate-set', {
      profile: source.id, base: pair.base, quote: pair.quote, rate: typed.canonical,
      expectedActive: target?.head.id ?? null, expectedRevision: target?.head.revision ?? null,
    })
    if (saved !== null) onSaved(typed.canonical, pair.base, pair.quote)
  }

  const kindLine = <><Content>{source.label}</Content> · <T>{PROFILE_KIND_NAMES[source.kind]}</T></>

  if (step === 'review' && pair && typed.ok) {
    const formId = `${id}-review`
    const same = target !== null && target.head.rate === typed.canonical
    return <Dialog open onClose={onClose} dismissible={!write.busy} className="v2-ref__dialog" initialFocusRef={initialRef}
      title="Vérifier avant d’enregistrer"
      description={<T m="Nouveau taux pour la source « {0} »" v0={<Content>{source.label}</Content>} />}
      actions={<>
        <Button onClick={onClose} disabled={write.busy}><T>Annuler</T></Button>
        <Button type="submit" form={formId} variant="primary" icon="check" loading={write.busy}><T>Enregistrer le taux</T></Button>
      </>}>
      <form id={formId} className="v2-ref__form" onSubmit={save} noValidate>
        <div ref={reviewRef} tabIndex={-1} className="v2-ref__review" aria-label={ts('Vérifier avant d’enregistrer')}>
          <ProblemAlert problem={write.problem} problemRef={write.problemRef} />
          {same && <Alert tone="warning" live="off" title="Ce taux est identique au taux actuel">
            <T m="L’enregistrer crée quand même un nouveau taux. Les prix approuvés avec le taux n° {0} deviendront périmés. Annulez si rien n’a changé." v0={<Ltr>{String(target.head.id)}</Ltr>} />
          </Alert>}
          <OldNew
            from={{ label: 'Avant', value: target ? <RateValue rate={target.head.rate} base={pair.base} quote={pair.quote} /> : <T>Aucun taux</T> }}
            to={{ label: 'Après', value: <RateValue rate={typed.canonical} base={pair.base} quote={pair.quote} /> }} />
          <section className="v2-ref__changes" aria-labelledby={`${id}-changes`}>
            <h3 id={`${id}-changes`} className="v2-ref__changes-title"><T>Ce qui va changer</T></h3>
            {target
              ? <p><T m="Les prochains calculs qui convertissent {0} en {1} utiliseront ce taux. Les prix déjà approuvés avec l’ancien taux deviendront « Approbation périmée » ; vous les retrouverez dans Prix, chacun avec la marche à suivre." v0={<Ltr>{pair.base}</Ltr>} v1={<Ltr>{pair.quote}</Ltr>} /></p>
              : <p><T m="Les prochains calculs qui convertissent {0} en {1} pourront utiliser ce taux. Aucun prix approuvé ne l’utilise encore." v0={<Ltr>{pair.base}</Ltr>} v1={<Ltr>{pair.quote}</Ltr>} /></p>}
            {target && <AffectedList change={{ kind: 'rate', profileId: source.id, base: pair.base, quote: pair.quote }} />}
          </section>
          <Alert tone="success" live="off" title="Aucun prix en vente ne changera. Les bijoux en vitrine gardent leur prix actuel." />
          <PasswordField id={`${id}-password`} value={write.password} onChange={write.setPassword} error={write.passwordError} inputRef={write.passwordRef} disabled={write.busy} />
        </div>
      </form>
    </Dialog>
  }

  const formId = `${id}-entry`
  const rateId = `${id}-rate`
  const prefixId = `${rateId}-prefix`
  const suffixId = `${rateId}-suffix`
  const messageId = `${rateId}-message`
  return <Dialog open onClose={onClose} className="v2-ref__dialog" initialFocusRef={initialRef}
    title={chain ? ts('Mettre à jour le taux {0} → {1}', [chain.base, chain.quote]) : ts('Ajouter un taux')}
    description={<T m="Source : {0}" v0={kindLine} />}
    actions={<>
      <Button onClick={onClose}><T>Annuler</T></Button>
      <Button type="submit" form={formId} variant="primary"><T>Vérifier le taux</T></Button>
    </>}>
    <form id={formId} className="v2-ref__form" onSubmit={check} noValidate>
      {!chain && <div className="v2-ref__pair-fields">
        <SelectField ref={(element) => { baseRef.current = element; firstRef.current = element }} id={`${id}-base`} label="Monnaie de départ" value={base} error={errors.base}
          onChange={(event) => { const value = event.currentTarget.value; setBase(isRegistryCurrency(value) ? value : ''); setErrors((current) => ({ ...current, base: undefined, quote: undefined })) }}>
          <option value=""><T plain>Choisir…</T></option>
          {REGISTRY_CURRENCY_CODES.map((code) => <option key={code} value={code}>{code}</option>)}
        </SelectField>
        <SelectField ref={quoteRef} id={`${id}-quote`} label="Monnaie d’arrivée" value={quote} error={errors.quote}
          onChange={(event) => { const value = event.currentTarget.value; setQuote(isRegistryCurrency(value) ? value : ''); setErrors((current) => ({ ...current, quote: undefined })) }}>
          <option value=""><T plain>Choisir…</T></option>
          {REGISTRY_CURRENCY_CODES.map((code) => <option key={code} value={code}>{code}</option>)}
        </SelectField>
      </div>}
      {target && <div className="v2-ref__current">
        <div className="v2-ref__current-text">
          <span className="v2-ref__current-label"><T>Taux actuel</T></span>
          <strong><RateValue rate={target.head.rate} base={target.base} quote={target.quote} /></strong>
          <span className="v2-ref__meta"><T m="Taux n° {0} · saisi le {1}" v0={<Ltr>{String(target.head.id)}</Ltr>} v1={<When iso={target.head.createdAt} />} /></span>
        </div>
        <FreshnessBadge createdAt={target.head.createdAt} now={now} />
      </div>}
      <div className="v2-field v2-ref__rate-field" data-invalid={errors.rate ? '' : undefined}>
        <div className="v2-field__label-row"><label className="v2-field__label" htmlFor={rateId}><T>Nouveau taux</T></label></div>
        <div className="v2-field__box" dir="ltr">
          {base !== '' && <span className="v2-ref__rate-prefix" id={prefixId}><Ltr>{`1 ${base} =`}</Ltr></span>}
          <input ref={rateRef} id={rateId} name="rate" type="text" inputMode="decimal" dir="ltr" autoComplete="off" spellCheck={false} required
            className="v2-field__input v2-field__input--money" value={text} aria-invalid={errors.rate ? true : undefined}
            aria-describedby={[base !== '' && prefixId, quote !== '' && suffixId, messageId].filter(Boolean).join(' ')}
            onChange={(event) => { setText(event.currentTarget.value); setErrors((current) => ({ ...current, rate: undefined })) }} />
          {quote !== '' && <span className="v2-field__suffix" id={suffixId}><Ltr>{quote}</Ltr></span>}
        </div>
        {errors.rate
          ? <p className="v2-field__help" id={messageId}><Icon name="warning-circle" size={14} /><T>{errors.rate}</T></p>
          : <p className="v2-field__help" id={messageId}>{usesDecimalComma(language)
            ? <T>Une virgule pour les décimales, sans espace ni séparateur de milliers. 10 décimales au plus.</T>
            : <T>Un point pour les décimales, sans espace ni séparateur de milliers. 10 décimales au plus.</T>}</p>}
      </div>
      {pair && typed.ok && <div className="v2-ref__preview" aria-live="polite">
        <span className="v2-ref__current-label"><T>Sera enregistré tel quel</T></span>
        <span className="v2-ref__preview-value"><RateValue rate={typed.canonical} base={pair.base} quote={pair.quote} /></span>
        <span className="v2-ref__meta"><T m="Ce taux sert à convertir la valeur de l’or des cours en {0}. Aucun taux inverse ({1} → {2}) ni croisé n’est calculé." v0={<Ltr>{pair.base}</Ltr>} v1={<Ltr>{pair.quote}</Ltr>} v2={<Ltr>{pair.base}</Ltr>} /></span>
      </div>}
    </form>
  </Dialog>
}
