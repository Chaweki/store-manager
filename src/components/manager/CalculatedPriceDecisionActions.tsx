'use client'

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'

import {
  CHARGE_DECISIONS,
  MAKING_SCOPES,
  MAX_EVIDENCE_REFERENCE_LENGTH,
  MAX_REVIEW_REASON_LENGTH,
  freeTextProblem,
  type BasisAcknowledgementRequest,
  type ChargeDecision,
  type MakingScope,
  type ReviewDecision,
  type ReviewedCalculation,
  chargeDecisionText,
  makingScopeText,
} from './calculated-price-review-contract'
import type { BasisAcknowledgementRequestV2 } from '@/cms/calculated-price-reviews'
import type { DecisionOutcome } from './calculated-price-review-requests'
import { ENGINE_V2_MOVED_TEXT, decisionStatusForReadiness, isEngineV2Moved, postBasisAcknowledgementAnyEngine, postOverlapReviewAnyEngine, type DecisionOutcomeV2 } from './calculated/decision-requests-v2'
import { useReadinessActions } from './readiness-actions'
import { Button } from './v2/Button'
import { Checkbox, Choice, ChoiceGroup } from './v2/Choice'
import { Dialog } from './v2/Dialog'
import { Alert } from './v2/Feedback'
import { TextField, TextareaField } from './v2/Field'
import { T } from './i18n/T'
import { useTs } from './i18n/useTs'

/** A pasted control character is named, never read as a missing text. */
const REFUSED_CHARACTER = 'Caractère non admis : retirez les caractères de contrôle (la tabulation et le retour à la ligne restent acceptés).'

/** The French error for a free-text field, or undefined when the text is accepted; the rule is the server parser's. */
function freeTextError(value: string, max: number, tooLong: string, missing: string): string | undefined {
  const problem = freeTextProblem(value, max)
  if (problem === 'too_long') return tooLong
  if (problem === 'refused_character') return REFUSED_CHARACTER
  if (problem === 'nothing_visible') return missing
  return undefined
}

// The owner's two decision controls inside the
// approval-readiness section: one overlap review per line, and the
// below-basis acknowledgement. Each opens a dialog that names the exact
// draft, revision, digest and quote it applies to, and sends one request to
// its owner-only route. Nothing here approves, publishes or changes a price,
// and a review never changes a charge. After an answer the editor decides
// whether the server-rendered section is refreshed or marked out of date
// (readiness-actions.tsx).

/** The answers that recorded nothing, in the owner's words; each says nothing was recorded or that the outcome is unknown. */
const refusalText: Record<Exclude<DecisionOutcome['status'], 'recorded'>, string> = {
  stale_draft: 'Le brouillon a été remplacé depuis l’affichage : rien n’a été enregistré. Rechargez la page pour examiner la révision actuelle.',
  quote_changed: 'Le cours de l’or lié à ce calcul a été remplacé : rien n’a été enregistré. Ce calcul ne peut plus recevoir de décision ; enregistrez un nouveau calcul avec le cours actuel.',
  conflict: 'Un autre examen de cette ligne a été enregistré entre-temps : rien n’a été enregistré. Rechargez la page pour le voir avant de recommencer.',
  already_acknowledged: 'Un accusé de réception est déjà enregistré pour ce brouillon : rien n’a été enregistré. Rechargez la page pour le voir.',
  statement_changed: 'L’énoncé a changé depuis l’affichage : rien n’a été enregistré. Rechargez la page pour lire l’énoncé actuel.',
  invalid: 'Le serveur a refusé cette demande : rien n’a été enregistré.',
  not_found: 'Ce bijou n’existe plus : rien n’a été enregistré.',
  failed: 'Enregistrement non confirmé : rechargez la page pour vérifier ce qui a été enregistré avant de réessayer.',
}

/** A refusal of either engine, in the owner's words (engine v2 adds its own reasons). */
function refusalOf(status: Exclude<DecisionOutcomeV2['status'], 'recorded'>): string {
  return isEngineV2Moved(status) ? ENGINE_V2_MOVED_TEXT[status] : refusalText[status]
}

/** Outside the editor nothing refreshes the section, so the owner is asked to reload. */
function reloadHint(withoutEditor: boolean): string {
  return withoutEditor ? ' Rechargez la page pour voir l’évaluation à jour.' : ''
}

/** The exact calculation, as both dialogs show it. */
function Binding({ calculation, quoteText, extra }: { calculation: ReviewedCalculation; quoteText: string; extra?: { label: string; value: string }[] }) {
  return <dl className="v2-ready__binding v2-ready__binding--dialog">
    <div><dt><T>Brouillon</T></dt><dd><T m={"n° {0} · révision {1}"} v0={calculation.draftId} v1={calculation.draftRevision} /></dd></div>
    <div><dt><T>Empreinte du calcul (SHA-256)</T></dt><dd><code className="v2-ready__digest">{calculation.calculationDigest}</code></dd></div>
    <div><dt><T>Cours lié</T></dt><dd><T>{quoteText}</T></dd></div>
    {extra?.map((item) => <div key={item.label}><dt><T>{item.label}</T></dt><dd><T>{item.value}</T></dd></div>)}
  </dl>
}

export interface ReviewChargeOption {
  readonly line: number
  readonly identityKey: string
  readonly title: string
}

export interface OverlapReviewTarget {
  readonly productId: number
  readonly calculation: ReviewedCalculation
  readonly quoteText: string
  readonly line: number
  readonly identityKey: string
  /** "la façon" or "le frais 2", for the button. */
  readonly name: string
  /** "de la façon" or "du frais 2", the same with "de". */
  readonly ofName: string
  readonly title: string
  readonly amount: string
  readonly identity: string
  /** The line's live review for this calculation, replaced by the new one. */
  readonly expectedReviewId: number | null
  /** The draft's charges, offered as the making scope's included items (making line only). */
  readonly charges: readonly ReviewChargeOption[]
}

type ReviewErrors = Partial<Record<'choice' | 'evidence' | 'reason', string>>

/** One line's review: a button, then a dialog with the decision, the evidence reference and the reason. */
export function OverlapReviewAction({ target }: { target: OverlapReviewTarget }) {
  const actions = useReadinessActions()
  const making = target.line === 0
  const ids = { choice: useId(), evidence: useId(), reason: useId(), problem: useId() }
  const [open, setOpen] = useState(false)
  const [scope, setScope] = useState<MakingScope | null>(null)
  const [included, setIncluded] = useState<readonly string[]>([])
  const [decision, setDecision] = useState<ChargeDecision | null>(null)
  const [evidence, setEvidence] = useState('')
  const [reason, setReason] = useState('')
  const [errors, setErrors] = useState<ReviewErrors>({})
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [status, setStatus] = useState('')
  const formRef = useRef<HTMLFormElement>(null)
  const replacing = target.expectedReviewId !== null
  const label = replacing ? `Remplacer l’examen ${target.ofName}…` : `Examiner ${target.name}…`

  function start() {
    setScope(null); setIncluded([]); setDecision(null); setEvidence(''); setReason('')
    setErrors({}); setProblem(null); setStatus(''); setOpen(true)
  }

  function validate(): ReviewErrors {
    const found: ReviewErrors = {}
    if (making ? scope === null : decision === null) found.choice = making ? 'Choisissez ce que comprend la façon.' : 'Choisissez une décision pour ce frais.'
    const evidenceError = freeTextError(evidence, MAX_EVIDENCE_REFERENCE_LENGTH, '500 caractères au plus.', 'Indiquez la référence de la pièce justificative.')
    const reasonError = freeTextError(reason, MAX_REVIEW_REASON_LENGTH, '2 000 caractères au plus.', 'Indiquez le motif de la décision.')
    if (evidenceError) found.evidence = evidenceError
    if (reasonError) found.reason = reasonError
    return found
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const found = validate()
    setErrors(found)
    setProblem(null)
    const first = (['choice', 'evidence', 'reason'] as const).find((field) => found[field])
    if (first) {
      const element = first === 'choice' ? formRef.current?.querySelector<HTMLInputElement>(`input[name="${ids.choice}"]`) : document.getElementById(ids[first])
      element?.focus()
      return
    }
    const review: ReviewDecision = making
      ? { kind: 'making', makingScope: scope!, makingIncludedKeys: scope === 'specified' ? included : [] }
      : { kind: 'charge', decision: decision! }
    setBusy(true)
    const outcome = await postOverlapReviewAnyEngine(target.productId, {
      calculation: target.calculation, line: target.line, identityKey: target.identityKey, expectedReviewId: target.expectedReviewId,
      review, evidenceReference: evidence, reason,
    })
    setBusy(false)
    if (outcome.status === 'recorded') {
      setOpen(false)
      setStatus(`Examen ${target.ofName} enregistré pour la révision ${target.calculation.draftRevision}.${reloadHint(actions === null)}`)
    } else {
      setProblem(refusalOf(outcome.status))
    }
    actions?.afterDecision(decisionStatusForReadiness(outcome.status))
  }

  const choiceError = errors.choice
  return <div className="v2-ready__action">
    <Button onClick={start} loading={actions?.locked ?? false}><T>{label}</T></Button>
    <p className="v2-ready__action-status" role="status"><T>{status}</T></p>
    <Dialog
      open={open}
      dismissible={!busy}
      onClose={() => { if (!busy) setOpen(false) }}
      title={`Examen du chevauchement · ${target.title}`}
      description={`Pour ce brouillon, cette révision et ce calcul uniquement. L’examen ne modifie ni les frais, ni le calcul, ni le prix de vente, et n’approuve rien.`}
      className="v2-ready__dialog"
    >
      <form ref={formRef} noValidate onSubmit={(event) => void submit(event)} aria-describedby={problem ? ids.problem : undefined}>
        <Binding calculation={target.calculation} quoteText={target.quoteText} extra={[
          { label: 'Ligne examinée', value: `${target.title} · ${target.amount}` },
          { label: 'Identité', value: target.identity },
          ...(replacing ? [{ label: 'Remplace', value: `l’examen n° ${target.expectedReviewId}` }] : []),
        ]} />
        {making
          ? <ChoiceGroup legend="Contenu de la façon">
            {MAKING_SCOPES.map((value) => <Choice key={value} name={ids.choice} value={value} checked={scope === value} onChange={() => setScope(value)} title={makingScopeText[value].title} description={makingScopeText[value].description} />)}
          </ChoiceGroup>
          : <ChoiceGroup legend="Décision pour ce frais">
            {CHARGE_DECISIONS.map((value) => <Choice key={value} name={ids.choice} value={value} checked={decision === value} onChange={() => setDecision(value)} title={chargeDecisionText[value].title} description={chargeDecisionText[value].description} />)}
          </ChoiceGroup>}
        {choiceError && <p className="v2-calc__error" role="alert"><T>{choiceError}</T></p>}
        {making && scope === 'specified' && (target.charges.length > 0
          ? <fieldset className="v2-ready__included">
            <legend><T>Frais détaillés compris dans la façon</T></legend>
            {target.charges.map((charge) => <Checkbox key={charge.identityKey} label={charge.title} checked={included.includes(charge.identityKey)}
              onChange={(event) => { const checked = event.currentTarget.checked; setIncluded((keys) => checked ? [...keys, charge.identityKey] : keys.filter((key) => key !== charge.identityKey)) }} />)}
            <p className="v2-ready__note"><T>Un frais coché est compté deux fois : son propre examen devra le constater, et une nouvelle révision du calcul devra le corriger.</T></p>
          </fieldset>
          : <p className="v2-ready__note"><T>Ce calcul n’a aucun frais détaillé : décrivez dans le motif ce que comprend la façon.</T></p>)}
        {!making && (decision === 'included_in_making' || decision === 'partially_included') && <Alert tone="warning" live="off" title="Correction par une nouvelle révision">
          <T>Ce frais sera signalé comme compté deux fois. L’approbation restera bloquée jusqu’à une nouvelle révision du calcul qui le corrige ; rien n’est corrigé automatiquement.</T>
        </Alert>}
        <TextField id={ids.evidence} label="Pièce justificative (référence)" help="Facture, devis ou document qui établit la décision ; 500 caractères au plus." maxLength={MAX_EVIDENCE_REFERENCE_LENGTH} value={evidence} error={errors.evidence} onChange={(event) => setEvidence(event.target.value)} />
        <TextareaField id={ids.reason} label="Motif" help="Ce qui établit la décision ; 2 000 caractères au plus." maxLength={MAX_REVIEW_REASON_LENGTH} rows={4} value={reason} error={errors.reason} onChange={(event) => setReason(event.target.value)} />
        {problem && <div id={ids.problem}><Alert tone="danger" title="Rien n’a été enregistré"><T>{problem}</T></Alert></div>}
        <div className="v2-dialog__actions">
          <Button onClick={() => setOpen(false)} disabled={busy}><T>Annuler</T></Button>
          <Button type="submit" variant="primary" loading={busy}><T>Enregistrer l’examen</T></Button>
        </div>
      </form>
    </Dialog>
  </div>
}

export interface BasisAcknowledgementTarget {
  readonly productId: number
  /** What the dialog names; the request carries the exact binding of its engine. */
  readonly calculation: ReviewedCalculation
  readonly quoteText: string
  readonly statementVersion: string
  /** The statement's paragraphs, filled on the server with the exact values. */
  readonly statement: readonly string[]
  /** Engine v1's request, or engine v2's (the quote's currency and amount by value). */
  readonly request: BasisAcknowledgementRequest | BasisAcknowledgementRequestV2
}

/**
 * The below-basis acknowledgement: a button, then a confirmation that shows
 * the exact statement and binding. `children` is the server-rendered block of
 * the current state (the explanation, or the recorded acknowledgement). The
 * component stays mounted when the refresh after a record replaces the
 * button by the record, so focus moves to the record instead of falling to
 * the page, and the status message survives.
 */
export function BasisAcknowledgementAction({ target, recorded, children }: { target: BasisAcknowledgementTarget; recorded: boolean; children?: ReactNode }) {
  const ts = useTs()
  const actions = useReadinessActions()
  const problemId = useId()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [status, setStatus] = useState('')
  const awaitingRecord = useRef(false)
  const recordRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // Only after this owner's own record has been rendered by the refresh; a page load never takes focus.
    if (!recorded || !awaitingRecord.current) return
    awaitingRecord.current = false
    recordRef.current?.focus()
  }, [recorded])

  async function confirm() {
    if (busy) return
    setBusy(true)
    setProblem(null)
    const outcome = await postBasisAcknowledgementAnyEngine(target.productId, target.request)
    setBusy(false)
    if (outcome.status === 'recorded') {
      setOpen(false)
      setStatus(`Accusé de réception enregistré pour la révision ${target.calculation.draftRevision}.${reloadHint(actions === null)}`)
    } else {
      setProblem(outcome.status === 'invalid'
        ? 'Le serveur a refusé cet accusé de réception : ce calcul n’est pas sous sa base de valorisation, ou ses valeurs diffèrent. Rien n’a été enregistré.'
        : refusalOf(outcome.status))
    }
    const effect = actions?.afterDecision(decisionStatusForReadiness(outcome.status))
    // Focus follows the record only when this answer starts the refresh that renders it.
    awaitingRecord.current = outcome.status === 'recorded' && effect === 'refresh'
  }

  return <>
    {recorded
      ? <div ref={recordRef} tabIndex={-1} role="group" aria-label={ts("Accusé de réception enregistré")} className="v2-ready__focus-target">{children}</div>
      : children}
    {(!recorded || status) && <div className="v2-ready__action">
      {!recorded && <Button onClick={() => { setProblem(null); setStatus(''); setOpen(true) }} loading={actions?.locked ?? false}><T>Accuser réception du prix sous la base…</T></Button>}
      <p className="v2-ready__action-status" role="status"><T>{status}</T></p>
    </div>}
    <Dialog
      open={open}
      role="alertdialog"
      dismissible={!busy}
      onClose={() => { if (!busy) setOpen(false) }}
      title="Accuser réception du prix sous la base de valorisation ?"
      description="Pour ce brouillon, cette révision et ce calcul uniquement. Ni approbation ni publication ; le prix de vente ne change pas."
      className="v2-ready__dialog"
      actions={<><Button onClick={() => setOpen(false)} disabled={busy}><T>Annuler</T></Button><Button variant="primary" loading={busy} onClick={() => void confirm()}><T>Enregistrer l’accusé de réception</T></Button></>}
    >
      <blockquote className="v2-ready__statement">
        {target.statement.map((paragraph) => <p key={paragraph}><T>{paragraph}</T></p>)}
      </blockquote>
      <Binding calculation={target.calculation} quoteText={target.quoteText} extra={[{ label: 'Énoncé', value: `version ${target.statementVersion}` }]} />
      {problem && <div id={problemId}><Alert tone="danger" title="Rien n’a été enregistré"><T>{problem}</T></Alert></div>}
    </Dialog>
  </>
}
