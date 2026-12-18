'use client'

import { useId, useRef, type FormEvent } from 'react'

import { T } from '../i18n/T'
import { AffectedList } from '../pricing/AffectedList'
import { Button } from '../v2/Button'
import { Dialog } from '../v2/Dialog'
import { Alert } from '../v2/Feedback'
import { Ltr } from '../v2/Ltr'
import { MoneyValue, OldNew, PasswordField, ProblemAlert } from './ReferenceParts'
import { incrementIn, incrementsWith, NO_STEP_EXAMPLE_MINOR, ROUNDING_DIALOG_SUBTITLES, roundingExample, type RoundingView } from './reference-view'
import { useReferenceSubmit } from './useReferenceSubmit'

// « Vérifier avant d’enregistrer » for the rounding: the rule in force and the new one, the consequence said in advance
// (AffectedList, kind `rounding`, for the selling currency: only its step decides which approvals become stale), the
// password. The save sends the whole map of the active revision with this one change (a currency the map omits has
// k = 1): the other currencies come back unchanged.

/** « Multiple de 100 DZD », or « Aucun palier (0,01 DZD) » for k = 1. */
export function RuleText({ increment, currency }: { increment: number; currency: RoundingView['currency'] }) {
  return increment === 1
    ? <T m="Aucun palier ({0})" v0={<MoneyValue minor={1} currency={currency} />} />
    : <T m="Multiple de {0}" v0={<MoneyValue minor={increment} currency={currency} />} />
}

export function RoundingReviewDialog({ view, increment, onClose, onSaved }: { view: RoundingView; increment: number; onClose: () => void; onSaved: (increment: number) => void }) {
  const id = useId()
  const formId = `${id}-form`
  const reviewRef = useRef<HTMLDivElement>(null)
  const write = useReferenceSubmit()
  const { currency } = view
  const current = incrementIn(view.current?.increments, currency)
  const example = roundingExample(currency, increment)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (write.busy) return
    const saved = await write.submit('store-rules-set', {
      increments: incrementsWith(view.current, currency, increment),
      expectedActive: view.current?.id ?? null,
      expectedRevision: view.current?.revision ?? null,
    })
    if (saved !== null) onSaved(increment)
  }

  return <Dialog open onClose={onClose} dismissible={!write.busy} className="v2-ref__dialog" initialFocusRef={reviewRef}
    title="Vérifier avant d’enregistrer"
    description={<T>{ROUNDING_DIALOG_SUBTITLES[currency]}</T>}
    actions={<>
      <Button onClick={onClose} disabled={write.busy}><T>Annuler</T></Button>
      <Button type="submit" form={formId} variant="primary" icon="check" loading={write.busy}><T>Enregistrer l’arrondi</T></Button>
    </>}>
    <form id={formId} className="v2-ref__form" onSubmit={save} noValidate>
      <div ref={reviewRef} tabIndex={-1} className="v2-ref__review">
        <ProblemAlert problem={write.problem} problemRef={write.problemRef} />
        <OldNew
          from={{ label: 'Règle en vigueur', value: <RuleText increment={current} currency={currency} /> }}
          to={{ label: 'Nouvelle règle', value: <RuleText increment={increment} currency={currency} /> }} />
        <section className="v2-ref__changes" aria-labelledby={`${id}-changes`}>
          <h3 id={`${id}-changes`} className="v2-ref__changes-title"><T>Ce qui va changer</T></h3>
          <p>{increment === 1
            ? <T m="Les prochains calculs en {0} seront arrondis au centime près : {1} restera {2}. Le palier en {3} change, donc les prix approuvés en {4} deviendront « Approbation périmée » ; vous les retrouverez dans Prix."
              v0={<Ltr>{currency}</Ltr>} v1={<MoneyValue minor={NO_STEP_EXAMPLE_MINOR} currency={currency} />} v2={<MoneyValue minor={NO_STEP_EXAMPLE_MINOR} currency={currency} />} v3={<Ltr>{currency}</Ltr>} v4={<Ltr>{currency}</Ltr>} />
            : <T m="Les prochains calculs en {0} seront arrondis au multiple de {1} : {2} deviendra {3}. Le palier en {4} change, donc les prix approuvés en {5} deviendront « Approbation périmée » ; vous les retrouverez dans Prix."
              v0={<Ltr>{currency}</Ltr>} v1={<MoneyValue minor={increment} currency={currency} />} v2={<MoneyValue minor={example.before} currency={currency} />} v3={<MoneyValue minor={example.after} currency={currency} />} v4={<Ltr>{currency}</Ltr>} v5={<Ltr>{currency}</Ltr>} />}</p>
          <AffectedList change={{ kind: 'rounding', currency, increment }} />
        </section>
        <Alert tone="success" live="off" title="Aucun prix en vente ne changera. Les bijoux en vitrine gardent leur prix actuel." />
        <PasswordField id={`${id}-password`} value={write.password} onChange={write.setPassword} error={write.passwordError} inputRef={write.passwordRef} disabled={write.busy} />
      </div>
    </form>
  </Dialog>
}
