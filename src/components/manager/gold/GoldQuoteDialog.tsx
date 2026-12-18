'use client'

import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from 'react'

import { isRegistryCurrency, type RegistryCurrency } from '../../../domain/currency-registry'
import { GOLD_QUOTE_KARATS, isKarat, type Karat } from '../../../domain/gold-quote'
import type { GoldQuoteReplacementRequestV2 } from '../../../domain/gold-quote-v2'
import { formatAmountPerGram } from '../../../domain/pricing-text'
import type { GoldQuoteWriteOutcome } from '../gold-quote-requests'
import { karatLabel } from '../gold-quote-view'
import { T } from '../i18n/T'
import { useTs } from '../i18n/useTs'
import { AffectedList } from '../pricing/AffectedList'
import { FreshnessBadge, When } from '../reference/ReferenceParts'
import { readTypedAmountPerGram } from '../typed-decimal'
import { useManagerLanguage } from '../useManagerLanguage'
import { Button } from '../v2/Button'
import { Dialog } from '../v2/Dialog'
import { MoneyField, SelectField } from '../v2/Field'
import { Alert } from '../v2/Feedback'
import { Ltr } from '../v2/Ltr'
import {
  chainIn, GOLD_AMOUNT_HELP, GOLD_CHOICE_MESSAGES, GOLD_DECIMAL_RULES, GOLD_QUOTE_CURRENCY_ORDER, GOLD_QUOTE_PROBLEMS,
  GOLD_UPDATE_TITLES, goldEntryMessage, type GoldAmountMessage, type GoldCurrencyGroupView, type GoldQuoteProblemStatus,
  type GoldQuoteSaved,
} from './gold-chains'
import { PerGram } from './PerGram'

// One gold quote, in one step: « Mettre à jour le cours de l’or 18 carats en euros » (the chain fixed) or « Ajouter un
// cours de l’or » (karat and currency to choose; a pair that already has a quote continues that chain). The typed amount
// is read by `readTypedAmountPerGram` and previewed exactly as it will be stored; the approvals that will become stale
// are listed by AffectedList (kind `quote`), which never blocks the button. No password and no nonce for a gold quote.
// The chain is read from the page's data on every render, so after a conflict, once the page has read its data again,
// « Cours actuel » and the expected quote are the new ones.

export type GoldQuoteSubmitter = (request: GoldQuoteReplacementRequestV2) => Promise<GoldQuoteWriteOutcome>

/** The chain a dialog updates. */
export interface GoldQuotePair {
  readonly karat: Karat
  readonly currency: RegistryCurrency
}

interface EntryErrors {
  readonly karat?: string
  readonly currency?: string
  readonly amount?: GoldAmountMessage
}

export function GoldQuoteDialog({ groups, currencies, pair, now, submit, onClose, onSaved, onStale }: {
  groups: readonly GoldCurrencyGroupView[]
  /** The currencies the owner may choose (GoldQuoteSettings' `writableCurrencies`). */
  currencies: readonly RegistryCurrency[]
  /** The chain to update (« Mettre à jour »), or null to add a quote and choose its karat and currency. */
  pair: GoldQuotePair | null
  now: string
  submit: GoldQuoteSubmitter
  onClose: () => void
  onSaved: (saved: GoldQuoteSaved) => void
  /** The page's data may be out of date (a conflict, an identical quote, an unknown outcome): read it again. */
  onStale: () => void
}) {
  const id = useId()
  const ts = useTs()
  const language = useManagerLanguage()
  const [karat, setKarat] = useState<Karat | ''>(pair?.karat ?? '')
  const [currency, setCurrency] = useState<RegistryCurrency | ''>(pair?.currency ?? (currencies.length === 1 ? currencies[0] : ''))
  const [text, setText] = useState('')
  const [errors, setErrors] = useState<EntryErrors>({})
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<GoldQuoteProblemStatus | null>(null)
  const karatRef = useRef<HTMLSelectElement>(null)
  const currencyRef = useRef<HTMLSelectElement>(null)
  const amountRef = useRef<HTMLInputElement>(null)
  const problemRef = useRef<HTMLDivElement>(null)

  const chosen: GoldQuotePair | null = karat !== '' && currency !== '' ? { karat, currency } : null
  const target = chosen ? chainIn(groups, chosen.karat, chosen.currency) : null
  const read = chosen ? readTypedAmountPerGram(text, chosen.currency, language) : null

  useEffect(() => {
    // A refused or unconfirmed answer takes the focus, so it is read first.
    if (problem !== null) problemRef.current?.focus()
  }, [problem])

  function chooseKarat(value: string) {
    const next = Number(value)
    setKarat(value !== '' && isKarat(next) ? next : '')
    setErrors((current) => ({ ...current, karat: undefined, amount: undefined }))
    setProblem(null)
  }

  function chooseCurrency(value: string) {
    setCurrency(isRegistryCurrency(value) && currencies.includes(value) ? value : '')
    setErrors((current) => ({ ...current, currency: undefined, amount: undefined }))
    setProblem(null)
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const amount = chosen && read ? goldEntryMessage(read, chosen.currency, language, target?.head.amountPerGram ?? null) : null
    const next: EntryErrors = {
      karat: karat === '' ? GOLD_CHOICE_MESSAGES.karat : undefined,
      currency: currency === '' ? GOLD_CHOICE_MESSAGES.currency : undefined,
      amount: amount ?? undefined,
    }
    setErrors(next)
    if (next.karat) return karatRef.current?.focus()
    if (next.currency) return currencyRef.current?.focus()
    if (next.amount || !chosen || !read?.ok) return amountRef.current?.focus()
    const expectedActiveQuoteId = target?.head.id ?? null
    setProblem(null)
    setBusy(true)
    let outcome: GoldQuoteWriteOutcome
    try {
      outcome = await submit({ karat: chosen.karat, currency: chosen.currency, amountPerGram: read.canonical, expectedActiveQuoteId })
    } catch {
      outcome = { status: 'outcome_unknown' }
    }
    setBusy(false)
    if (outcome.status === 'saved') {
      onSaved({ karat: chosen.karat, currency: chosen.currency, amountPerGram: read.canonical, first: expectedActiveQuoteId === null })
      return
    }
    setProblem(outcome.status)
    if (outcome.status === 'conflict' || outcome.status === 'unchanged' || outcome.status === 'network' || outcome.status === 'outcome_unknown') onStale()
  }

  const amountError = errors.amount && chosen
    ? errors.amount.maximum ? ts(errors.amount.message, [formatAmountPerGram(errors.amount.maximum, chosen.currency, language)]) : errors.amount.message
    : undefined
  const help = chosen
    ? [ts(GOLD_AMOUNT_HELP[chosen.currency], [chosen.currency, String(chosen.karat)]), ts(GOLD_DECIMAL_RULES[language])].join(' ')
    : ts(GOLD_DECIMAL_RULES[language])
  const formId = `${id}-form`
  const initialRef: RefObject<HTMLElement | null> = pair ? amountRef : karatRef

  return <Dialog open onClose={onClose} dismissible={!busy} className="v2-ref__dialog v2-gold__dialog" initialFocusRef={initialRef}
    title={pair ? ts(GOLD_UPDATE_TITLES[pair.currency], [String(pair.karat)]) : ts('Ajouter un cours de l’or')}
    description={pair ? undefined : <T>Un cours par titre d’or et par monnaie. Si ce cours existe déjà, il est mis à jour.</T>}
    actions={<>
      <Button onClick={onClose} disabled={busy}><T>Annuler</T></Button>
      <Button type="submit" form={formId} variant="primary" icon="check" loading={busy}><T>Enregistrer le cours</T></Button>
    </>}>
    <form id={formId} className="v2-ref__form" onSubmit={save} noValidate>
      {problem !== null && <GoldQuoteProblemAlert status={problem} problemRef={problemRef} />}
      {!pair && <div className="v2-ref__pair-fields">
        <SelectField ref={karatRef} id={`${id}-karat`} label="Titre de l’or" value={karat === '' ? '' : String(karat)} error={errors.karat}
          onChange={(event) => chooseKarat(event.currentTarget.value)}>
          <option value=""><T plain>Choisir…</T></option>
          {GOLD_QUOTE_KARATS.map((value) => <option key={value} value={String(value)}><T plain>{karatLabel(value)}</T></option>)}
        </SelectField>
        <SelectField ref={currencyRef} id={`${id}-currency`} label="Monnaie du cours" value={currency} error={errors.currency}
          onChange={(event) => chooseCurrency(event.currentTarget.value)}>
          <option value=""><T plain>Choisir…</T></option>
          {GOLD_QUOTE_CURRENCY_ORDER.filter((code) => currencies.includes(code)).map((code) => <option key={code} value={code}>{code}</option>)}
        </SelectField>
      </div>}
      {target && <div className="v2-ref__current">
        <div className="v2-ref__current-text">
          <span className="v2-ref__current-label"><T>Cours actuel</T></span>
          <strong><PerGram amount={target.head.amountPerGram} currency={target.currency} /></strong>
          <span className="v2-ref__meta"><T m="Cours n° {0} · saisi le {1}" v0={<Ltr>{String(target.head.id)}</Ltr>} v1={<When iso={target.head.createdAt} />} /></span>
        </div>
        <FreshnessBadge createdAt={target.head.createdAt} now={now} />
      </div>}
      <MoneyField ref={amountRef} id={`${id}-amount`} name="amountPerGram" label={pair ? 'Nouveau cours' : 'Cours par gramme'} currency={chosen?.currency ?? ''}
        value={text} disabled={chosen === null} placeholder={chosen ? undefined : ts('Choisissez d’abord le titre et la monnaie')} spellCheck={false}
        help={help} error={amountError}
        onChange={(event) => { setText(event.currentTarget.value); setErrors((current) => ({ ...current, amount: undefined })) }} />
      {chosen && read?.ok && <div className="v2-ref__preview">
        <span className="v2-ref__current-label"><T>Sera enregistré tel quel</T></span>
        <span className="v2-ref__preview-value"><PerGram amount={read.canonical} currency={chosen.currency} /></span>
      </div>}
      {chosen && <section className="v2-ref__changes" aria-labelledby={`${id}-changes`}>
        <h3 id={`${id}-changes`} className="v2-ref__changes-title"><T>Ce qui va changer</T></h3>
        {target
          ? <p><T m="Les prix approuvés avec le cours n° {0} deviendront « Approbation périmée ». Aucun prix en vente ne change. Pas de mot de passe pour un cours de l’or." v0={<Ltr>{String(target.head.id)}</Ltr>} /></p>
          : <p><T m="C’est le premier cours de l’or {0} carats dans cette monnaie : aucun prix approuvé ne l’utilise encore. Aucun prix en vente ne change." v0={<Ltr>{String(chosen.karat)}</Ltr>} /></p>}
        {target && <AffectedList key={target.head.id} change={{ kind: 'quote', karat: target.karat, currency: target.currency }} />}
      </section>}
    </form>
  </Dialog>
}

/**
 * A refused or unconfirmed answer, at the top of the dialog: what happened and whether anything was recorded, as the
 * route said it (GOLD_QUOTE_PROBLEMS). After an unknown outcome, « Recharger la page » reads the current quote.
 */
export function GoldQuoteProblemAlert({ status, problemRef }: { status: GoldQuoteProblemStatus; problemRef?: RefObject<HTMLDivElement | null> }) {
  const { tone, title, body, reload } = GOLD_QUOTE_PROBLEMS[status]
  return <div ref={problemRef} tabIndex={-1} className="v2-ref__problem">
    <Alert tone={tone} live="assertive" title={title}
      actions={reload ? <Button icon="arrows-clockwise" onClick={() => window.location.reload()}><T>Recharger la page</T></Button> : undefined}>
      {body}
    </Alert>
  </div>
}
